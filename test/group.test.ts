import test from 'node:test';
import assert from 'node:assert/strict';
import { compile, type Patch, type Wire } from '../src/compile.ts';
import { flatten, groupAt, jacksOf, knobsOf, ownerOf, scopeAt, ungroupAt, writeScope } from '../src/group.ts';
import { PATCHES } from '../src/patches.ts';

const wire = (a: string, b: string): Wire => {
  const cut = (s: string) => { const i = s.indexOf('.'); return { node: s.slice(0, i), port: s.slice(i + 1) }; };
  return { id: `${a}>${b}`, from: cut(a), to: cut(b) };
};
/** Connections and settings only, with group paths removed from ids: equal means the same sound. */
const meaning = (p: Patch) => {
  const { graph } = flatten(p), short = (id: string) => id.split('/').pop();
  return { wires: graph.wires.map((w) => `${short(w.from.node)}.${w.from.port}>${short(w.to.node)}.${w.to.port}`).sort(), nodes: graph.nodes.map((n) => JSON.stringify([short(n.id), n.type, n.values, n.choice])).sort() };
};
const [synth, dub] = PATCHES;

test('grouping any pair of blocks never changes the sound, and ungrouping restores the patch', () => {
  for (const p of PATCHES) for (const a of p.nodes) for (const b of p.nodes) {
    const g = groupAt(p, [], [a.id, b.id], 'g');
    assert.deepEqual(meaning(g), meaning(p), `${p.name}: ${a.id}+${b.id}`);
    const u = ungroupAt(g, [], 'g');
    assert.deepEqual(meaning(u), meaning(p));
    const at = (q: Patch) => q.nodes.map((n) => [n.id, n.x, n.y].join()).sort();
    assert.deepEqual(at(u), at(p));
  }
});

test('nested groups keep the sound, through every ungroup order', () => {
  let p = groupAt(synth, [], ['flt', 'rng', 'fenv', 'vca', 'aenv'], 'voice');
  p = groupAt(p, ['voice'], ['flt', 'rng', 'fenv'], 'tone');
  p = groupAt(p, ['voice', 'tone'], ['rng', 'fenv'], 'mod');
  assert.deepEqual(meaning(p), meaning(synth));
  assert.ok(compile(flatten(p).graph).ok);
  assert.deepEqual(meaning(ungroupAt(p, ['voice'], 'tone')), meaning(synth));
  assert.deepEqual(meaning(ungroupAt(p, [], 'voice')), meaning(synth));
});

test('the echo loop becomes a block with sensible jacks and knobs', () => {
  const g = groupAt(synth, [], ['echo', 'fb'], 'g').nodes.find((n) => n.id === 'g')!;
  assert.deepEqual(jacksOf(g.group!, 'inlet').map((j) => j.label), ['in']);
  assert.deepEqual(jacksOf(g.group!, 'outlet').map((j) => j.label), ['out']);
  assert.deepEqual(knobsOf(g).map((k) => [k.label, k.value]), [['time', 330], ['level', 0.4]]);
  assert.deepEqual(ownerOf(g, 'fb/level'), { path: ['g', 'fb'], knob: 'level' });
});

test('equal knob names are told apart', () => {
  const g = groupAt(synth, [], ['lvl', 'fb', 'flt'], 'g').nodes.find((n) => n.id === 'g')!;
  assert.deepEqual(knobsOf(g).map((k) => k.label), ['resonance', 'Gain level 1', 'Gain level 2']);
});

test('a wire into a knob shown on a group reaches the inner block, also through nesting', () => {
  let p = groupAt(dub, [], ['dl', 'flt', 'sat', 'fb'], 'outer');
  p = groupAt(p, ['outer'], ['dl', 'fb'], 'inner');
  const shown = knobsOf(p.nodes.find((n) => n.id === 'outer')!).map((k) => k.id);
  assert.ok(shown.includes('inner/dl/ms'), shown.join());
  p = { ...p, nodes: [...p.nodes, { id: 'lfo', type: 'lfo', x: 0, y: 0 }], wires: [...p.wires, wire('lfo.out', 'outer.inner/dl/ms')] };
  assert.ok(meaning(p).wires.includes('lfo.out>dl.ms'));
  // The wire survives both regrouping steps.
  assert.ok(meaning(ungroupAt(p, ['outer'], 'inner')).wires.includes('lfo.out>dl.ms'));
  assert.ok(meaning(ungroupAt(p, [], 'outer')).wires.includes('lfo.out>dl.ms'));
  assert.ok(meaning(groupAt(p, ['outer'], ['inner', 'flt'], 'third')).wires.includes('lfo.out>dl.ms'));
});

test('an unwired inlet leaves the inner knob in charge', () => {
  let p: Patch = { name: '', nodes: [{ id: 'v', type: 'value', x: 0, y: 0 }, { id: 'o', type: 'osc', values: { hz: 500 }, x: 9, y: 0 }, { id: 'out', type: 'output', x: 20, y: 0 }], wires: [wire('v.out', 'o.hz'), wire('o.out', 'out.L')] };
  p = groupAt(p, [], ['o'], 'g');
  p = { ...p, wires: p.wires.filter((w) => w.from.node !== 'v') };
  assert.match(compile(flatten(p).graph).source, /hslider\("v:b\d\/hz[^"]*", 500/);
});

test('copies of a group stay independent', () => {
  const p = groupAt(dub, [], ['dl', 'fb'], 'a');
  const a = p.nodes.find((n) => n.id === 'a')!;
  const two = { ...p, nodes: [...p.nodes, { ...a, id: 'b' }] };
  const ids = flatten(two).graph.nodes.map((n) => n.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.includes('a/dl') && ids.includes('b/dl'));
  assert.deepEqual(new Set(ungroupAt(ungroupAt(two, [], 'a'), [], 'b').nodes.map((n) => n.id)).size, ids.length);
});

test('a loop wired from a group to itself with nothing inside does not hang', () => {
  const s = { nodes: [{ id: 'i', type: 'inlet', x: 0, y: 0 }, { id: 'o', type: 'outlet', x: 1, y: 0 }], wires: [wire('i.out', 'o.in')], exposed: [] };
  const p: Patch = { name: '', nodes: [{ id: 'g', type: 'group', group: s, x: 0, y: 0 }, { id: 'out', type: 'output', x: 0, y: 0 }], wires: [wire('g.o', 'g.i'), wire('g.o', 'out.L')] };
  assert.ok(compile(flatten(p).graph).ok);
});

test('probing works on a group jack and inside a group', () => {
  const p = groupAt(dub, [], ['dl', 'flt', 'sat', 'fb'], 'g');
  const outlet = jacksOf(p.nodes.find((n) => n.id === 'g')!.group!, 'outlet')[0].id;
  const inlet = jacksOf(p.nodes.find((n) => n.id === 'g')!.group!, 'inlet')[0].id;
  const fed = (f: ReturnType<typeof flatten>) => f.graph.wires.filter((w) => w.to.node === '~probe').map((w) => w.from.node);
  assert.deepEqual(fed(flatten(p, { scope: '', node: 'g', port: outlet })), ['g/sat']);
  assert.deepEqual(fed(flatten(p, { scope: 'g', node: 'flt', port: 'out' })), ['g/flt']);
  assert.deepEqual(fed(flatten(p, { scope: 'g', node: inlet, port: 'out' })), ['in']);
  // Probing must not disturb knob addresses.
  const ids = (t?: Parameters<typeof flatten>[1]) => flatten(p, t).graph.nodes.map((n) => n.id).filter((i) => i !== '~probe');
  assert.deepEqual(ids({ scope: 'g', node: 'flt', port: 'out' }), ids());
  assert.equal(flatten(p, { scope: 'g', node: 'flt', port: 'out' }).graph.nodes.at(-1)!.id, '~probe');
});

test('feedback inside a group is reported on the inner wire', () => {
  const p = groupAt(synth, [], ['echo', 'fb'], 'g');
  const f = flatten(p), c = compile(f.graph);
  assert.equal(c.feedback.length, 1);
  assert.ok(f.via.get(c.feedback[0])!.every((v) => v.startsWith('g|')));
});

test('writeScope and scopeAt round-trip', () => {
  const p = groupAt(synth, [], ['echo', 'fb'], 'g');
  assert.deepEqual(writeScope(p, ['g'], scopeAt(p, ['g'])!), p);
  assert.equal(scopeAt(p, ['nope']), null);
});
