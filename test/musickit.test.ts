import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FaustCompiler, FaustMonoDspGenerator, FaustPolyDspGenerator, LibFaust, instantiateFaustModule } from '../node_modules/@grame/faustwasm/dist/esm/index.js';
import FaustModule from '../node_modules/@grame/faustwasm/libfaust-wasm/libfaust-wasm.mjs';
import { compile, type GNode, type Patch, type Wire } from '../src/compile.ts';
import { PATCHES } from '../src/patches.ts';

const lib = (f: string) => readFileSync(new URL(`../node_modules/@grame/faustwasm/libfaust-wasm/${f}`, import.meta.url));
const faust = new FaustCompiler(new LibFaust(await instantiateFaustModule(FaustModule, { wasm: lib('libfaust-wasm.wasm'), data: lib('libfaust-wasm.data') })));
const SR = 48000;
let uid = 0;
const wire = (s: string): Wire => { const [from, to] = s.split('>').map((p) => { const [node, port] = p.split('.'); return { node, port }; }); return { id: s, from, to }; };

/** Runs one block. in: what Audio In's left side carries. The block's first output comes back. */
async function run(type: string, o: Partial<GNode> & { to?: string[]; from?: string } = {}, input = new Float32Array(SR)) {
  const { to = ['in'], from = 'out', ...node } = o;
  const c = compile({ nodes: [{ id: 'in', type: 'audioin' }, { ...node, id: 'x', type }, { id: 'out', type: 'output' }], wires: [...to.map((p) => wire(`in.L>x.${p}`)), wire(`x.${from}>out.L`)] });
  assert.ok(c.ok, JSON.stringify(c.problems));
  const gen = new FaustMonoDspGenerator();
  assert.ok(await gen.compile(faust, `k${uid++}`, c.source, '-ftz 2'), faust.getErrorMessage());
  return (await gen.createOfflineProcessor(SR, 128))!.render(c.usesInput ? [input, input] : [], input.length)[0].slice();
}
const impulse = (v = 0.5) => { const x = new Float32Array(2048); x[0] = v; return x; };
const near = (a: number, b: number, e = 1e-3, why = '') => assert.ok(Math.abs(a - b) < e, `${why} ${a} is not ${b}`);
/** Amplitude at f, seen through a Hann window. */
const level = (x: Float32Array, f: number) => { let r = 0, i = 0; const n = x.length; x.forEach((v, k) => { const h = v * (1 - Math.cos((2 * Math.PI * k) / n)), a = (2 * Math.PI * f * k) / SR; r += h * Math.cos(a); i += h * Math.sin(a); }); return (2 * Math.hypot(r, i)) / n; };

test('table oscillators have the right pitch and harmonics', async () => {
  for (const type of ['mkosc', 'mkraw']) for (const [choice, want] of Object.entries({ sine: [0.5, 0, 0], saw: [0.275, 0.1375, 0.0917], square: [0.45, 0, 0.15], triangle: [0.405, 0, 0.045] })) {
    const y = await run(type, { choice, to: [], values: { hz: 250, ratio: 2 } });
    want.forEach((a, i) => near(level(y, 500 * (i + 1)), a, 0.006, `${type} ${choice} ${i + 1}`));
    near(level(y, 500 * 9), 0, 0.006);
  }
});

test('filters do what their formulas say', async () => {
  const one = await run('mkonepole', { values: { b0: 0.5, a1: -0.5 } }, impulse());
  [0.25, 0.125, 0.0625].forEach((v, i) => near(one[i], v));
  const zero = await run('mkonezero', { values: { b0: 0.5, b1: -0.25 } }, impulse());
  [0.25, -0.125, 0].forEach((v, i) => near(zero[i], v));
  near((await run('mkbright', { values: { b: 0.1 } }, new Float32Array(SR).fill(0.5)))[SR - 1], 0.5);
  const bi = await run('mkbiquad', { values: { g: 1, a1: -0.5, a2: 0.25, b1: 1, b2: 0.5 } }, impulse());
  for (let n = 0, y1 = 0, y2 = 0; n < 8; n++) { const x = (k: number) => (k === 0 ? 0.5 : 0), y = x(n) + x(n - 1) + 0.5 * x(n - 2) + 0.5 * y1 - 0.25 * y2; near(bi[n], y); y2 = y1; y1 = y; }
  const sine = Float32Array.from({ length: SR }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 1000 * i) / SR));
  near(level((await run('mkallpass', { values: { c: 0.7 } }, sine)).subarray(4800), 1000), 0.5);
});

test('filters stay finite with any knob setting', async () => {
  const noise = Float32Array.from({ length: SR }, () => Math.random() - 0.5);
  for (const [type, values] of [['mkbiquad', { a1: -2, a2: 1 }], ['mkbiquad', { a1: 2, a2: -1 }], ['mkonepole', { a1: -0.999, b0: 1 }], ['mkallpass', { c: -0.999 }]] as const)
    assert.ok((await run(type, { values }, noise)).every(Number.isFinite), type);
});

test('delay, switch, follower, shaper and arithmetic', async () => {
  const d = await run('mkdelay', { values: { n: 100 } }, impulse());
  assert.deepEqual([d.findIndex((v) => v > 0.4), d.filter((v) => v !== 0).length], [100, 1]);
  const gate = new Float32Array(2048).fill(1, 200, 1200);
  for (const [choice, n, samples] of [['samples', 100, 101], ['ticks of 16', 10, 161]] as const) {
    const y = await run('mkswitch', { choice, values: { n, ga: 0.5 }, to: ['trigger', 'a'] }, gate);
    assert.deepEqual([y.findIndex((v) => v > 0.4), y.filter((v) => v > 0.4).length], [200, samples], choice);
  }
  const f = await run('mkfollow', { values: { r: 0.99 } }, impulse(-0.5));
  near(f[0], 0.5); near(f[100], 0.5 * 0.99 ** 100);
  near((await run('mkshaper', { choice: 'soft clip' }, impulse(0.6)))[0], 0.6 - 0.6 ** 3 / 3);
  near((await run('mkshaper', { choice: 'Chebyshev' }, impulse(0.6)))[0], 4 * 0.6 ** 3 - 3 * 0.6);
  near((await run('mkmuladd', { values: { times: 3, plus: -0.5 } }, impulse(0.2)))[0], 0.1);
  near((await run('mkscaleadd', { values: { ga: 1.5, gb: -0.5 }, to: ['a', 'b'] }, impulse(0.2)))[0], 0.2);
});

test('envelopes reach -48 dB of their target in the time set', async () => {
  const y = await run('mkglide', { values: { t: 0.1 } }, new Float32Array(SR).fill(1));
  near(1 - y[4799], 10 ** -2.4, 2e-4);
  const ar = await run('mkar', { values: { a: 0.01, r: 0.2, level: 0.5 }, to: ['gate'] }, new Float32Array(SR).fill(1, 0, 9600));
  near(ar[480], 0.498, 2e-3); near(ar[9600 + 9600], 0.5 * 10 ** -2.4, 2e-4);
});

test('both noises are loud, centred and change when they should', async () => {
  for (const [choice, hold] of [['every sample', 1], ['every 16 samples', 16]] as const) {
    const y = await run('mknoise', { choice, to: [] }), changes = y.filter((v, i) => i > 0 && v !== y[i - 1]).length;
    near(Math.sqrt(y.reduce((s, v) => s + v * v, 0) / SR), 0.577, 0.02); near(y.reduce((s, v) => s + v, 0) / SR, 0, 0.03); near(changes * hold, SR, 50);
  }
});

async function synth(p: Patch, key: number) {
  const c = compile(p), gen = new FaustPolyDspGenerator();
  assert.ok(c.ok && c.poly, JSON.stringify(c.problems));
  assert.ok(await gen.compile(faust, `s${uid++}`, c.source, '-ftz 2'), faust.getErrorMessage());
  const d = (await gen.createOfflineProcessor(SR, 128, 8))!;
  const before = d.render([], 4800)[0].slice();
  d.keyOn(0, key, 100);
  const held = d.render([], SR)[0].slice();
  d.keyOff(0, key, 0); d.render([], SR * 12);
  return { before, held, after: d.render([], 4800)[0].slice() };
}
const peak = (x: Float32Array) => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
test('the MusicKit designs play in tune at every pitch, then fall silent', async () => {
  const mk = PATCHES.filter((p) => p.name.startsWith('MusicKit'));
  assert.equal(mk.length, 3);
  for (const p of mk) for (const key of [36, 57, 69, 81, 93]) {
    const hz = 440 * 2 ** ((key - 69) / 12), { before, held, after } = await synth(p, key), x = held.subarray(2400, 26400);
    assert.equal(peak(before), 0);
    assert.ok(peak(held) > 0.05 && peak(held) < 0.9, `${p.name} ${key}: peak ${peak(held)}`);
    let best = [0, 0];
    for (let cents = -40; cents <= 40; cents++) { const l = level(x, hz * 2 ** (cents / 1200)); if (l > best[0]) best = [l, cents]; }
    if (process.env.SHOW) console.log(p.name, key, 'peak', peak(held).toFixed(3), 'cents', best[1], 'after', peak(after));
    assert.ok(Math.abs(best[1]) <= 3, `${p.name} ${key}: ${best[1]} cents off`);
    assert.ok(peak(after) < 1e-3, `${p.name} ${key}: ${peak(after)} left`);
  }
});
