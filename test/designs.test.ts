import test from 'node:test';
import assert from 'node:assert/strict';
import { asDesign, sync, uniqueName } from '../src/designs.ts';
import { groupAt, ungroupAt, writeScope } from '../src/group.ts';
import { PATCHES } from '../src/patches.ts';

test('a menu entry follows its design through edits and renames', () => {
  const a = asDesign({ ...PATCHES[0], name: 'B' }, 'a'), b = asDesign({ ...PATCHES[1], name: 'C' }, 'b');
  const l = sync([a, b], { ...a, name: 'Z', nodes: [] });
  assert.deepEqual(l.map((d) => [d.id, d.name, d.nodes.length]), [['b', 'C', b.nodes.length], ['a', 'Z', 0]]);
  assert.equal(sync(l, { ...a, name: ' ' })[1].name, 'Z');
  assert.equal(sync(l, asDesign(PATCHES[0])), l);
  assert.equal(sync(l, l[0]), l);
});

test('names in the menu stay unique', () => {
  assert.equal(uniqueName('Pad', ['Pad', 'Pad 2']), 'Pad 3');
  assert.equal(uniqueName(' ', []), 'Untitled');
});

test('editing a design keeps its id', () => {
  const p = asDesign(PATCHES[0], 'x'), g = groupAt(p, [], ['o1', 'o2'], 'g');
  assert.equal(g.id, 'x');
  assert.equal(ungroupAt(g, [], 'g').id, 'x');
  assert.equal(writeScope(p, [], { nodes: [], wires: [] }).id, 'x');
});
