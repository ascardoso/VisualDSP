import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FaustCompiler, FaustMonoDspGenerator, FaustPolyDspGenerator, LibFaust, instantiateFaustModule } from '../node_modules/@grame/faustwasm/dist/esm/index.js';
import FaustModule from '../node_modules/@grame/faustwasm/libfaust-wasm/libfaust-wasm.mjs';
import { BLOCKS, DEFAULT_CODE } from '../src/blocks.ts';
import { compile, inspectSource, knobPath, readIface, type GNode, type Graph, type Wire } from '../src/compile.ts';
import { PATCHES } from '../src/patches.ts';

const SR = 48000;
const lib = (f: string) => readFileSync(new URL(`../node_modules/@grame/faustwasm/libfaust-wasm/${f}`, import.meta.url));
const faust = new FaustCompiler(new LibFaust(await instantiateFaustModule(FaustModule, { wasm: lib('libfaust-wasm.wasm'), data: lib('libfaust-wasm.data') })));
let uid = 0;

async function inspect(code: string) {
  const gen = new FaustMonoDspGenerator();
  if (!(await gen.compile(faust, `i${uid++}`, inspectSource(code), '-ftz 2'))) throw new Error(faust.getErrorMessage());
  return readIface(code, gen.getMeta() as never);
}
async function withIfaces(g: Graph): Promise<Graph> {
  return { ...g, nodes: await Promise.all(g.nodes.map(async (n) => (n.type === 'code' ? { ...n, iface: await inspect(n.code!) } : n))) };
}
async function mono(g: Graph, probe?: { node: string; port: string }) {
  const c = compile(g, probe);
  assert.ok(c.ok, JSON.stringify(c.problems));
  const gen = new FaustMonoDspGenerator();
  assert.ok(await gen.compile(faust, `m${uid++}`, c.source, '-ftz 2'), faust.getErrorMessage() + c.source);
  return { c, p: await gen.createOfflineProcessor(SR, 128) };
}
async function poly(g: Graph, probe?: { node: string; port: string }) {
  const c = compile(g, probe);
  assert.ok(c.ok && c.poly, JSON.stringify(c.problems));
  const gen = new FaustPolyDspGenerator();
  assert.ok(await gen.compile(faust, `p${uid++}`, c.source, '-ftz 2'), faust.getErrorMessage() + c.source);
  return { c, p: await gen.createOfflineProcessor(SR, 128, 8) };
}
const wire = (a: string, b: string): Wire => {
  const [n1, p1] = a.split('.'), [n2, p2] = b.split('.');
  return { id: `${a}>${b}`, from: { node: n1, port: p1 }, to: { node: n2, port: p2 } };
};
const rms = (x: Float32Array, a = 0, b = x.length) => Math.sqrt(x.subarray(a, b).reduce((s, v) => s + v * v, 0) / (b - a));
const pitch = (x: Float32Array) => { let n = 0; for (let i = 1; i < x.length; i++) if (x[i - 1] < 0 && x[i] >= 0) n++; return (n * SR) / x.length; };
const out: GNode = { id: 'out', type: 'output' };

test('every block and option compiles', async () => {
  for (const [type, b] of Object.entries(BLOCKS)) {
    if (['output', 'note', 'code', 'group', 'inlet', 'outlet'].includes(type)) continue;
    for (const choice of b.choice?.options ?? ['']) {
      const { p } = await mono({ nodes: [{ id: 'x', type, choice }, out], wires: b.outs.map((o) => wire(`x.${o}`, `out.${o === 'R' ? 'R' : 'L'}`)) });
      const y = p.render([new Float32Array(1024).fill(0.1), new Float32Array(1024)], 1024);
      assert.ok(y.every((ch) => ch.every(Number.isFinite)), `${type} ${choice}`);
    }
  }
});

test('knob ids avoid the names Faust reserves for notes', () => {
  for (const b of Object.values(BLOCKS)) for (const kb of b.knobs ?? []) assert.ok(!['freq', 'gain', 'gate', 'key', 'vel', 'velocity'].includes(kb.id));
});

test('oscillator plays its knob pitch, and the knob can be moved live', async () => {
  const g: Graph = { nodes: [{ id: 'o', type: 'osc', choice: 'sine', values: { hz: 500 } }, out], wires: [wire('o.out', 'out.L')] };
  const { p } = await mono(g);
  assert.ok(Math.abs(pitch(p.render([], SR)[0]) - 500) < 3);
  const path = p.getParams().find((a) => a.endsWith(knobPath(g, 'o', 'hz')))!;
  p.setParamValue(path, 1000);
  p.render([], SR / 4);
  assert.ok(Math.abs(pitch(p.render([], SR)[0]) - 1000) < 3);
});

test('moving a knob changes the source but not the recompile key', () => {
  const g = (hz: number): Graph => ({ nodes: [{ id: 'o', type: 'osc', values: { hz } }, out], wires: [wire('o.out', 'out.L')] });
  assert.equal(compile(g(100)).key, compile(g(200)).key);
  assert.notEqual(compile(g(100)).source, compile(g(200)).source);
});

test('several wires into one input are summed', async () => {
  const v = (id: string, x: number): GNode => ({ id, type: 'value', values: { v: x } });
  const { p } = await mono({ nodes: [v('a', 0.25), v('b', 0.5), out], wires: [wire('a.out', 'out.L'), wire('b.out', 'out.L')] });
  const y = p.render([], 256);
  assert.ok(Math.abs(y[0][200] - 0.75) < 1e-4);
  assert.ok(Math.abs(y[1][200] - 0.75) < 1e-4, 'R follows L when unwired');
});

test('a feedback loop echoes at the expected times and levels', async () => {
  const g: Graph = {
    nodes: [{ id: 'in', type: 'audioin' }, { id: 'd', type: 'delay', values: { ms: 10 } }, { id: 'f', type: 'amp', values: { level: 0.5 } }, out],
    wires: [wire('in.L', 'd.in'), wire('d.out', 'f.in'), wire('f.out', 'd.in'), wire('d.out', 'out.L')],
  };
  const { c, p } = await mono(g);
  assert.equal(c.feedback.length, 1);
  const x = new Float32Array(2048); x[0] = 0.8;
  const y = p.render([x], 2048)[0];
  assert.ok(Math.abs(y[480] - 0.8) < 1e-3);
  assert.ok(Math.abs(y[961] - 0.4) < 1e-3, 'second echo: two delays plus one sample for the loop');
});

test('runaway feedback stays finite and clipped', async () => {
  const { p } = await mono({ nodes: [{ id: 'in', type: 'audioin' }, { id: 'f', type: 'amp', values: { level: 2 } }, out], wires: [wire('in.L', 'f.in'), wire('f.out', 'f.in'), wire('f.out', 'out.L')] });
  const y = p.render([new Float32Array(9600).fill(0.5)], 9600)[0];
  assert.ok(y.every((v) => Number.isFinite(v) && Math.abs(v) <= 1));
});

test('poly synth: silent, then sounds, then frees its voice', async () => {
  const { p } = await poly(PATCHES[0]);
  assert.ok(rms(p.render([], 4800)[0]) < 1e-6);
  p.keyOn(0, 69, 100);
  assert.ok(rms(p.render([], 24000)[0]) > 0.01);
  p.keyOff(0, 69, 0);
  p.render([], SR * 6);
  assert.ok(rms(p.render([], 4800)[0]) < 1e-3);
});

test('a probed pitch reads in Hz and does not hold the voice open', async () => {
  const { p } = await poly(PATCHES[0], { node: 'note', port: 'pitch' });
  p.keyOn(0, 69, 100);
  const y = p.render([], 9600);
  assert.ok(Math.abs(y[2][9000] - 440) < 0.5, `probe was ${y[2][9000]}`);
  p.keyOff(0, 69, 0);
  p.render([], SR * 6);
  assert.equal(p.render([], 4800)[2][4000], 0);
});

test('code block: named inputs, knobs, stereo, errors', async () => {
  const i = await inspect(DEFAULT_CODE);
  assert.deepEqual([i.ins, i.outs, i.knobs.map((x) => x.id)], [['x'], ['out'], ['fold']]);
  assert.deepEqual((await inspect('process = _, _ : *;')).ins, ['in1', 'in2']);
  assert.deepEqual((await inspect('process(x) = x, x;')).outs, ['out1', 'out2']);
  await assert.rejects(inspect('process = nonsense;'));
  await assert.rejects(inspect('process = _ * hslider("gain", 0, 0, 1, 0.1);'), /reserved/);
});

test('code block knobs are reachable in a running poly patch', async () => {
  const g = await withIfaces(PATCHES[2]);
  const { p } = await poly(g);
  assert.ok(p.getParams().some((a) => a.endsWith(knobPath(g, 'fold', 'folds'))), p.getParams().join());
  p.keyOn(0, 60, 100);
  assert.ok(rms(p.render([], 24000)[0]) > 0.01);
});

test('effect patch processes audio; export has two channels', async () => {
  const { p } = await mono(PATCHES[1]);
  const x = Float32Array.from({ length: SR }, (_, n) => 0.5 * Math.sin(n / 10));
  assert.ok(rms(p.render([x, x], SR)[0], 24000) > 0.05);
  const gen = new FaustMonoDspGenerator();
  await gen.compile(faust, 'export', compile(PATCHES[1], null, false).source, '-ftz 2');
  assert.equal((gen.getMeta() as { outputs: number }).outputs, 2);
});

test('invalid patches explain themselves', () => {
  assert.match(compile({ nodes: [], wires: [] }).problems[0].message, /Output/);
  const g: Graph = { nodes: [{ id: 'n', type: 'note' }, { id: 'vm', type: 'voicemix' }, out], wires: [wire('n.vel', 'vm.L'), wire('vm.L', 'out.L'), wire('n.vel', 'out.R')] };
  assert.match(compile(g).problems[0].message, /Voice Mix/);
  const l: Graph = { nodes: [{ id: 'n', type: 'note' }, { id: 'vm', type: 'voicemix' }, out], wires: [wire('n.vel', 'vm.L'), wire('vm.L', 'out.L'), wire('vm.L', 'vm.L')] };
  assert.match(compile(l).problems[0].message, /loop/);
});

test('broken code keeps the last good version playing', async () => {
  const g = await withIfaces(PATCHES[2]);
  const good = g.nodes.find((n) => n.type === 'code')!.code!;
  const broken = { ...g, nodes: g.nodes.map((n) => (n.type === 'code' ? { ...n, good, code: 'process = nope;', error: 'undefined symbol' } : n)) };
  assert.equal(compile(broken).source, compile(g).source);
});
