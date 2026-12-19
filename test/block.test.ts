import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FaustCompiler, FaustMonoDspGenerator, FaustPolyDspGenerator, LibFaust, instantiateFaustModule } from '../node_modules/@grame/faustwasm/dist/esm/index.js';
import FaustModule from '../node_modules/@grame/faustwasm/libfaust-wasm/libfaust-wasm.mjs';
import { compile, inspectSource, readIface, type Patch, type Placed, type Wire } from '../src/compile.ts';
import { program } from '../src/export.ts';
import { asBlock, flatten, groupAt, jacksOf, knobsOf } from '../src/group.ts';
import { PATCHES } from '../src/patches.ts';

const lib = (f: string) => readFileSync(new URL(`../node_modules/@grame/faustwasm/libfaust-wasm/${f}`, import.meta.url));
const faust = new FaustCompiler(new LibFaust(await instantiateFaustModule(FaustModule, { wasm: lib('libfaust-wasm.wasm'), data: lib('libfaust-wasm.data') })));
let uid = 0;
const ready = async (p: Patch): Promise<Patch> => ({ ...p, nodes: await Promise.all(p.nodes.map(async (n) => {
  if (n.type !== 'code') return n;
  const gen = new FaustMonoDspGenerator();
  assert.ok(await gen.compile(faust, `i${uid++}`, inspectSource(n.code!), '-ftz 2'));
  return { ...n, good: n.code, iface: readIface(n.code!, gen.getMeta() as never) };
})) });
const [synth, dub, folder] = await Promise.all(PATCHES.map(ready));

/** Wires designs one after the other, both sides, into an Output. */
const chain = (...ps: Patch[]): Patch => {
  const nodes: Placed[] = ps.map((p, i) => ({ ...asBlock(p)!, id: `d${i}`, x: i * 200, y: 0 })), wires: Wire[] = [];
  const jack = (n: Placed, t: 'inlet' | 'outlet', side: string) => jacksOf(n.group!, t).find((j) => j.label === side)!.id;
  nodes.forEach((n, i) => { for (const s of ['L', 'R']) {
    const next = nodes[i + 1];
    wires.push({ id: `${i}${s}`, from: { node: n.id, port: jack(n, 'outlet', s) }, to: next ? { node: next.id, port: jack(next, 'inlet', s) } : { node: 'out', port: s } });
  } });
  return { name: 'Chain', nodes: [...nodes, { id: 'out', type: 'output', x: 999, y: 0 }], wires };
};
async function play(p: Patch) {
  const c = compile(flatten(p).graph);
  assert.ok(c.ok, JSON.stringify(c.problems));
  assert.ok(c.poly);
  const gen = new FaustPolyDspGenerator();
  assert.ok(await gen.compile(faust, `p${uid++}`, c.source, '-ftz 2'), faust.getErrorMessage());
  const d = (await gen.createOfflineProcessor(48000, 128, 8))!;
  d.keyOn(0, 60, 100);
  const a = d.render([], 12800)[0].slice();
  d.keyOff(0, 60, 0);
  return { held: a, after: d.render([], 96000)[0].slice() };
}
const rms = (x: Float32Array, a = 0, b = x.length) => Math.sqrt(x.subarray(a, b).reduce((s, v) => s + v * v, 0) / (b - a));
const apart = (x: Float32Array, y: Float32Array) => x.reduce((m, v, i) => Math.max(m, Math.abs(v - y[i])), 0);

test('a design sounds the same as a block', async () => {
  for (const p of [synth, folder, groupAt(synth, [], ['fenv', 'rng', 'flt'], 'g')]) {
    const [a, b] = [await play(p), await play(chain(p))];
    assert.ok(rms(a.held) > 0.01 && apart(a.held, b.held) < 1e-4, `${p.name}: ${apart(a.held, b.held)}`);
  }
});

test('Poly synth plays through Dub echo, and the chain exports', async () => {
  const p = chain(synth, dub), [dry, wet] = [await play(synth), await play(p)];
  assert.ok(rms(wet.after, 84000, 96000) > 5 * rms(dry.after, 84000, 96000));
  const out = program(p);
  assert.ok(out.ok && out.poly);
  assert.equal(new Set(out.knobs.map((k) => k.name)).size, program(synth).knobs.length + program(dub).knobs.length);
});

test('a block has its design\'s jacks and up to six free knobs', () => {
  const [s, d] = [synth, dub].map((p) => ({ ...asBlock(p)!, id: 'x' }));
  assert.deepEqual([jacksOf(s.group!, 'inlet').length, jacksOf(s.group!, 'outlet').map((j) => j.label)], [0, ['L', 'R']]);
  assert.deepEqual([jacksOf(d.group!, 'inlet').map((j) => j.label), jacksOf(d.group!, 'outlet').map((j) => j.label)], [['L', 'R'], ['L', 'R']]);
  assert.equal(knobsOf(s).length, 6);
  assert.equal(s.name, 'Poly synth');
});

test('a synth without Voice Mix gets one, so the effect after it runs once', async () => {
  const plain: Patch = { name: 'Plain', nodes: [{ id: 'n', type: 'note', x: 0, y: 0 }, { id: 'o', type: 'osc', x: 1, y: 0 }, { id: 'a', type: 'amp', x: 2, y: 0, values: { level: 0.2 } }, { id: 'out', type: 'output', x: 3, y: 0 }],
    wires: [['n.pitch', 'o.hz'], ['o.out', 'a.in'], ['n.gate', 'a.level'], ['a.out', 'out.L']].map(([a, b]) => { const [x, y] = a.split('.'), [z, w] = b.split('.'); return { id: a + b, from: { node: x, port: y }, to: { node: z, port: w } }; }) };
  const p = chain(plain, dub), source = compile(flatten(p).graph).source;
  assert.ok(source.indexOf('de.fdelay') > source.indexOf('process = voice;'));
  assert.ok(apart((await play(plain)).held, (await play(chain(plain))).held) < 1e-4);
});

test('what cannot work says so', () => {
  assert.equal(asBlock({ name: '', nodes: [{ id: 'o', type: 'osc', x: 0, y: 0 }], wires: [] }), null);
  const two = chain(synth);
  two.nodes.push({ ...asBlock(synth)!, id: 'more', x: 0, y: 300 });
  assert.match(compile(flatten(two).graph).problems[0].message, /only one synth/);
});
