import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FaustCompiler, FaustMonoDspGenerator, FaustPolyDspGenerator, LibFaust, instantiateFaustModule } from '../node_modules/@grame/faustwasm/dist/esm/index.js';
import FaustModule from '../node_modules/@grame/faustwasm/libfaust-wasm/libfaust-wasm.mjs';
import { compile, inspectSource, readIface, type Patch } from '../src/compile.ts';
import { program } from '../src/export.ts';
import { importFaust } from '../src/import.ts';
import { groupAt } from '../src/group.ts';
import { withDesign } from '../src/origin.ts';
import { BLOCKS } from '../src/blocks.ts';
import { PATCHES } from '../src/patches.ts';

const lib = (f: string) => readFileSync(new URL(`../node_modules/@grame/faustwasm/libfaust-wasm/${f}`, import.meta.url));
const faust = new FaustCompiler(new LibFaust(await instantiateFaustModule(FaustModule, { wasm: lib('libfaust-wasm.wasm'), data: lib('libfaust-wasm.data') })));
let uid = 0;
const meta = async (code: string) => {
  const gen = new FaustMonoDspGenerator();
  let ok; try { ok = await gen.compile(faust, `i${uid++}`, inspectSource(code), '-ftz 2'); } catch { /* reported below */ }
  if (!ok) throw new Error(faust.getErrorMessage());
  return gen.getMeta();
};
const load = (code: string, file = 'My file.dsp') => importFaust(code, file, meta);
const wires = (p: Patch) => p.wires.map((w) => w.id);
const peak = (x: Float32Array) => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
async function play(p: Patch) {
  const c = compile(p);
  assert.ok(c.ok, JSON.stringify(c.problems));
  if (c.poly) {
    const gen = new FaustPolyDspGenerator();
    assert.ok(await gen.compile(faust, `p${uid++}`, c.source, '-ftz 2'), faust.getErrorMessage());
    const d = (await gen.createOfflineProcessor(48000, 128, 8))!;
    d.keyOn(0, 69, 100);
    return d.render([], 24000);
  }
  const gen = new FaustMonoDspGenerator();
  assert.ok(await gen.compile(faust, `m${uid++}`, c.source, '-ftz 2'), faust.getErrorMessage());
  const x = new Float32Array(48000).fill(0.5, 0, 2000);
  return (await gen.createOfflineProcessor(48000, 128))!.render([x, x], 48000);
}

test('an effect is fed by Audio In and takes the name of its file', async () => {
  const p = await load('import("stdfaust.lib");\nprocess = *(hslider("level", 0.5, 0, 1, 0.01)), _;');
  assert.equal(p.name, 'My file');
  assert.deepEqual(p.nodes.map((n) => n.type).sort(), ['audioin', 'code', 'output']);
  assert.equal(p.wires.length, 4);
  const y = await play(p);
  assert.ok(Math.abs(y[0][1000] - 0.25) < 0.01 && Math.abs(y[1][1000] - 0.5) < 0.01);
});

test('a synth is played by Note, with its effect after Voice Mix', async () => {
  const p = await load(`declare name "Bell";
process = os.osc(hslider("freq", 440, 20, 9000, 1)) * button("gate") * hslider("gain", 0.5, 0, 1, 0.01) * 0.5;
effect = *(0.5) <: _, _;`);
  assert.equal(p.name, 'Bell');
  for (const w of ['note.pitch>faust.freq', 'note.gate>faust.gate', 'note.vel>faust.gain', 'vm.L>effect.']) assert.ok(wires(p).some((x) => x.startsWith(w)), `${w} in ${wires(p)}`);
  assert.ok(peak((await play(p))[0]) > 0.05);
});

const ready = async (p: Patch): Promise<Patch> => ({ ...p, nodes: await Promise.all(p.nodes.map(async (n) => (n.type === 'code' ? { ...n, good: n.code, iface: readIface(n.code!, (await meta(n.code!)) as never) } : n))) });
const kinds = (p: Patch) => p.nodes.map((n) => n.type).sort();

test('an export carries its design: blocks, positions and groups come back as they were', async () => {
  for (const e of PATCHES) {
    const p = await ready(e), grouped = groupAt(p, [], p.nodes.slice(1, 4).map((n) => n.id), 'g', 'Mine');
    for (const q of [p, grouped]) assert.deepEqual(await load(withDesign(program(q).source, q).replace(/\n/g, '\r\n'), 'x.dsp'), JSON.parse(JSON.stringify(q)));
  }
});

test('code edited after the export wins over the design in it', async () => {
  const p = await ready(PATCHES[1]), text = withDesign(program(p).source, p);
  const knob = await load(text.replace('("level", 0.6,', '("level", 0.3,'), 'x.dsp');
  assert.deepEqual(kinds(knob), kinds(p));
  assert.equal(knob.nodes.find((n) => n.type === 'amp')!.values!.level, 0.3);
  const other = await load(text.replace('ma.tanh(', 'sin('), 'x.dsp');
  assert.deepEqual(kinds(other), ['audioin', 'code', 'output']);
  assert.ok(!other.nodes.find((n) => n.type === 'code')!.code!.includes('Faust Blocks design'));
});

test('exports without a design are rebuilt block by block', async () => {
  for (const e of PATCHES) {
    const p = await ready(e), q = await load(program(p).source, 'Old one.dsp');
    assert.equal(q.name, 'Old one');
    assert.deepEqual(kinds(q), kinds(p), e.name);
    assert.ok(peak((await play(q))[0]) > 0.005, e.name);
    for (const a of q.nodes) for (const b of q.nodes) assert.ok(a === b || Math.abs(a.x - b.x) >= 168 || Math.abs(a.y - b.y) >= 80, `${e.name}: ${a.type} and ${b.type} overlap`);
  }
});

test('every block and choice can be rebuilt, also with wires into knobs and unused blocks around', async () => {
  for (const [type, b] of Object.entries(BLOCKS)) {
    if (['output', 'note', 'code', 'group', 'inlet', 'outlet', 'voicemix', 'audioin'].includes(type)) continue;
    for (const choice of b.choice?.options ?? [undefined]) for (const wired of [false, true]) {
      const ports = [...b.ins, ...(wired ? (b.knobs ?? []).map((k) => k.id) : [])];
      const p: Patch = {
        name: 'x',
        nodes: [{ id: 'spare', type: 'osc', x: 0, y: 0 }, { id: 'in', type: 'audioin', x: 0, y: 0 }, { id: 'l', type: 'lfo', x: 0, y: 0 }, { id: 'b', type, choice, x: 0, y: 0 }, { id: 'out', type: 'output', x: 0, y: 0 }],
        wires: [...ports.flatMap((q) => [['in', 'R', 'b', q], ['l', 'out', 'b', q]]), ...b.outs.map((o, i) => ['b', o, 'out', i ? 'R' : 'L'])].map(([a, o, c, i]) => ({ id: `${a}${o}${c}${i}`, from: { node: a, port: o }, to: { node: c, port: i } })),
      };
      const q = await load(program(p).source), got = q.nodes.find((n) => n.type === type && (type !== 'lfo' || n.id === 'b3'));
      assert.ok(got, `${type} ${choice} ${wired}: ${kinds(q)}`);
      if (choice) assert.equal(got.choice, choice);
      const twins = ports.filter((x) => b.normals?.[x]).length * 2;
      assert.equal(q.wires.length, p.wires.length - twins, `${type} ${choice} ${wired}`);
    }
  }
});

test('code is found inside Markdown', async () => {
  const p = await load('# Notes\n\n```faust\nprocess = no.noise * 0.1;\n```\nBye', 'a.md');
  assert.equal(p.nodes.find((n) => n.type === 'code')!.code, 'process = no.noise * 0.1;');
});

test('files that cannot be used say why', async () => {
  await assert.rejects(load('hello'), /no "process" line/);
  await assert.rejects(load('process = nonsense;'), /nonsense/);
  await assert.rejects(load('process = *(hslider("gain", 1, 0, 1, 0.1));'), /Rename the slider "gain"/);
  await assert.rejects(load('process = *(button("gate"));'), /also takes audio input/);
});
