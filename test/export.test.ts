import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FaustCompiler, FaustMonoDspGenerator, FaustPolyDspGenerator, LibFaust, instantiateFaustModule } from '../node_modules/@grame/faustwasm/dist/esm/index.js';
import FaustModule from '../node_modules/@grame/faustwasm/libfaust-wasm/libfaust-wasm.mjs';
import { compile, inspectSource, readIface, type Patch } from '../src/compile.ts';
import { program } from '../src/export.ts';
import { flatten, groupAt } from '../src/group.ts';
import { ICONS, lines } from '../src/icons.ts';
import { maxpat } from '../src/maxpat.ts';
import { PATCHES } from '../src/patches.ts';
import { buildAU } from '../server/au.ts';
import { buildVST3, vst3Kit } from '../server/vst3.ts';

const lib = (f: string) => readFileSync(new URL(`../node_modules/@grame/faustwasm/libfaust-wasm/${f}`, import.meta.url));
const faust = new FaustCompiler(new LibFaust(await instantiateFaustModule(FaustModule, { wasm: lib('libfaust-wasm.wasm'), data: lib('libfaust-wasm.data') })));
let uid = 0;
async function ready(p: Patch): Promise<Patch> {
  return { ...p, nodes: await Promise.all(p.nodes.map(async (n) => {
    if (n.type !== 'code') return n;
    const gen = new FaustMonoDspGenerator();
    await gen.compile(faust, `x${uid++}`, inspectSource(n.code!), '-ftz 2');
    return { ...n, good: n.code, iface: readIface(n.code!, gen.getMeta() as never) };
  })) };
}
const set = (p: Patch, node: string, knob: string, v: number): Patch => ({ ...p, nodes: p.nodes.map((n) => (n.id === node ? { ...n, values: { ...n.values, [knob]: v } } : n)) });

test('exported knobs have unique, readable names and current values', () => {
  const s = program(PATCHES[0]);
  const names = s.knobs.map((k) => k.name);
  assert.equal(new Set(names).size, names.length);
  for (const n of ['time', 'resonance', 'envelope_attack', 'envelope_2_attack', 'envelope_2_release']) assert.ok(names.includes(n), `${n} in ${names}`);
  assert.equal(s.knobs.find((k) => k.name === 'time')!.value, 330);
  assert.match(s.source, /hslider\("time \[unit:ms\]", 330,/);
  const g = groupAt(PATCHES[0], [], ['echo', 'fb'], 'g', 'Echo');
  assert.ok(program(g).knobs.some((k) => k.name === 'echo_level'));
});

test('a Code block knob starts where it was left', async () => {
  const p = program(set(await ready(PATCHES[2]), 'fold', 'folds', 4.5));
  assert.deepEqual(p.warnings, []);
  assert.match(p.source, /hslider\("folds", 4.5, 0, 8, 0.01\)/);
  const odd = await ready({ ...PATCHES[2], nodes: PATCHES[2].nodes.map((n) => (n.id === 'fold' ? { ...n, code: 'process(x, env) = x * env * hslider("v:Box/My Amount [style:knob]", 1, 0, 8, 0.01);' } : n)) });
  const q = program(set(odd, 'fold', 'Box/My_Amount', 3));
  assert.match(q.source, /hslider\("v:Box\/my_amount \[style:knob\]", 3, 0, 8, 0.01\)/);
});

test('the Max demo patch only wires objects that exist, and sets every knob', () => {
  for (const p of PATCHES.slice(0, 2)) {
    const prog = program(p), { patcher } = JSON.parse(maxpat('x', prog));
    const ids = new Map<string, { numinlets: number; numoutlets: number }>(patcher.boxes.map((b: { box: { id: string } }) => [b.box.id, b.box]));
    for (const { patchline: l } of patcher.lines) {
      assert.ok(l.source[1] < ids.get(l.source[0])!.numoutlets);
      assert.ok(l.destination[1] < ids.get(l.destination[0])!.numinlets);
    }
    const texts = patcher.boxes.map((b: { box: { text?: string } }) => b.box.text);
    for (const k of prog.knobs) assert.ok(texts.includes(`prepend ${k.name}`));
  }
});

test('a panel has every knob once, on its own block, in patch order', () => {
  for (const p of [PATCHES[0], PATCHES[1], groupAt(PATCHES[0], [], ['echo', 'fb'], 'g', 'Echo')]) {
    const { cards, knobs } = program(p);
    assert.deepEqual(cards.flatMap((c) => c.knobs).sort((a, b) => a - b), knobs.map((_, i) => i));
    assert.equal(new Set(cards.map((c) => c.title)).size, cards.length);
  }
  assert.deepEqual(program(PATCHES[1]).cards.map((c) => c.title), ['Delay', 'Filter', 'Gain', 'Drive', 'Mix', 'Reverb']);
  const { cards, knobs } = program(PATCHES[0]);
  assert.equal(knobs[cards.find((c) => c.title === 'Envelope 2')!.knobs[0]].name, 'envelope_2_attack');
  assert.ok(program(groupAt(PATCHES[0], [], ['echo', 'fb'], 'g', 'Echo')).cards.some((c) => c.title === 'Echo: Delay'));
});

test('every icon can be drawn outside the browser and stays on its grid', () => {
  for (const [name, shapes] of Object.entries(ICONS)) for (const s of shapes) for (const l of lines(s.d)) {
    assert.ok(l.length > 1, name);
    for (const [x, y] of l) assert.ok(x >= 0 && x <= 24 && y >= 0 && y <= 16, `${name}: ${x}, ${y}`);
  }
});

const root = new URL('..', import.meta.url).pathname.replace(/%20/g, ' ');
const bin = join(root, 'tools/faust/bin/faust');
for (const i of [0, 1, 2, 4, 5]) {
  test(`${PATCHES[i].name}: C++ and the plugins match the app`, { skip: !existsSync(bin) && 'desktop Faust not present' }, async () => {
    const patch = await ready(PATCHES[i]), prog = program(patch);
    const dir = mkdtempSync(join(tmpdir(), 'fb-test-')), share = join(root, 'tools/faust/share/faust');
    const N = 128 * 600, off = 128 * 250;
    const cpp = (cls: string, arch: string, src: string, out: string) => { writeFileSync(join(dir, `${cls}.dsp`), src); execFileSync(bin, ['-I', share, '-A', share, '-lang', 'cpp', '-double', '-i', '-cn', cls, '-a', arch, `${cls}.dsp`, '-o', out], { cwd: dir }); };
    cpp('mydsp', join(root, 'test/native.cpp'), prog.source, 'main.cpp');
    if (prog.poly) cpp('effect', join(share, 'minimal-effect.cpp'), prog.source.replace('\nprocess = voice;', '\nprocess = effect;'), 'effect.h');
    execFileSync('clang++', ['-std=c++17', '-O3', '-ffast-math', '-w', '-fbracket-depth=1024', '-DFAUSTFLOAT=double', ...(prog.poly ? ['-DPOLY2'] : []), '-I', dir, '-I', join(root, 'tools/faust/include'), '-I', share, 'main.cpp', '-o', 'native'], { cwd: dir });
    const x = Float32Array.from({ length: N }, (_, n) => (n % 12000 < 2000 ? 0.5 * Math.sin(n * n * 1e-5) : 0));
    const raw = execFileSync(join(dir, 'native'), [String(N), String(off)], { input: Buffer.from(x.buffer), maxBuffer: 1 << 28 });
    const y = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));

    // Reference: exactly what the app plays.
    const c = compile(flatten(patch).graph);
    let a: Float32Array[];
    if (c.poly) {
      const gen = new FaustPolyDspGenerator(); await gen.compile(faust, `r${uid++}`, c.source, '-ftz 2');
      const p = await gen.createOfflineProcessor(48000, 128, 8);
      p.keyOn(0, 69, 100); const h = p.render([], off); p.keyOff(0, 69, 0); const t = p.render([], N - off);
      a = [0, 1].map((ch) => Float32Array.from([...h[ch], ...t[ch]]));
    } else {
      const gen = new FaustMonoDspGenerator(); await gen.compile(faust, `r${uid++}`, c.source, '-ftz 2');
      a = (await gen.createOfflineProcessor(48000, 128)).render([x, x], N);
    }
    const differ = (what: string, y: Float32Array) => {
      let err = 0, sig = 0;
      for (let ch = 0; ch < 2; ch++) for (let n = 0; n < N; n++) { err += (y[ch * N + n] - a[ch][n]) ** 2; sig += a[ch][n] ** 2; }
      const db = 10 * Math.log10(err / sig);
      console.log(`${PATCHES[i].name}, ${what}: difference ${db.toFixed(1)} dB relative to the signal`);
      assert.ok(sig > 1 && db < -50, `${what}: ${db} dB`);
    };
    differ('C++', y);

    // The Audio Unit in a small host, beside another of these plugins, before and after saving and restoring it.
    const [au, other] = [await buildAU({ ...patch, name: `Test ${i}` }, root, dir), await buildAU({ ...(await ready(PATCHES[(i + 1) % 3])), name: 'Other' }, root, dir)];
    const exe = (u: typeof au) => [u.type, join(u.dir, `${u.name}.component/Contents/MacOS/${u.name}`)];
    execFileSync('clang++', ['-std=c++17', '-O2', '-framework', 'AudioToolbox', '-framework', 'CoreFoundation', join(root, 'test/auhost.cpp'), '-o', 'auhost'], { cwd: dir });
    const out = execFileSync(join(dir, 'auhost'), [String(N), String(off), ...exe(au), ...exe(other)], { input: Buffer.from(x.buffer), maxBuffer: 1 << 28 });
    const both = new Float32Array(out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength));
    assert.equal(both.length, N * 4);
    differ('Audio Unit', both.subarray(0, N * 2));
    differ('Audio Unit restored', both.subarray(N * 2));

    // Its panel: every knob moves its own parameter, hosts hear about it, and the keys play.
    execFileSync('clang++', ['-std=c++17', '-fobjc-arc', '-framework', 'Cocoa', '-framework', 'AudioToolbox', join(root, 'test/panelhost.mm'), '-o', 'panelhost'], { cwd: dir });
    const panel = JSON.parse(execFileSync(join(dir, 'panelhost'), [...exe(au), join(dir, 'panel.png')], { encoding: 'utf8' }));
    assert.equal(panel.knobs, prog.knobs.length);

    // The same for VST3, which has also passed Steinberg's validator by the time it is built.
    if (!existsSync(join(root, 'tools/vst3sdk'))) return console.log(`${PATCHES[i].name}, VST3: skipped, the SDK is not present`);
    const kit = await vst3Kit(root), at = (u: { dir: string; name: string }) => join(u.dir, `${u.name}.vst3`);
    const [vst, next] = [await buildVST3({ ...patch, name: `Test ${i}` }, root, dir), await buildVST3({ ...(await ready(PATCHES[(i + 1) % 3])), name: 'Other' }, root, dir)];
    execFileSync('clang++', ['-std=c++17', '-O2', '-w', '-fobjc-arc', '-DRELEASE=1', '-DNDEBUG=1', '-I', join(root, 'tools/vst3sdk'), '-framework', 'Cocoa', '-framework', 'CoreAudio', join(root, 'test/vst3host.mm'), join(kit, 'hosting.a'), join(kit, 'sdk.a'), '-o', 'vst3host'], { cwd: dir });
    const twice = execFileSync(join(dir, 'vst3host'), ['play', String(N), String(off), at(vst), at(next)], { input: Buffer.from(x.buffer), maxBuffer: 1 << 28 });
    const v = new Float32Array(twice.buffer.slice(twice.byteOffset, twice.byteOffset + twice.byteLength));
    assert.equal(v.length, N * 4);
    differ('VST3', v.subarray(0, N * 2));
    differ('VST3 restored', v.subarray(N * 2));
    assert.equal(JSON.parse(execFileSync(join(dir, 'vst3host'), ['panel', at(vst), join(dir, 'vst3.png')], { encoding: 'utf8' })).knobs, prog.knobs.length);
    if (process.env.KEEP) console.log(dir);
  });
}
