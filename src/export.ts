// Turns a patch into a Faust program meant to leave the app: readable knob names and the knobs where you left them.
import { compile, type GNode, type Patch, type Problem } from './compile.ts';
import { BLOCKS } from './blocks.ts';
import { flatten, knobsOf, titleOf } from './group.ts';

export type OutKnob = { name: string; label: string; min: number; max: number; value: number; unit?: string; log?: boolean };
export type Program = { ok: boolean; problems: Problem[]; warnings: string[]; source: string; poly: boolean; usesInput: boolean; knobs: OutKnob[]; cards: Card[] };
/** One block on a plugin's panel. knobs: positions in the program's knob list. */
export type Card = { title: string; type: string; choice?: string; knobs: number[] };

// Claimed by Faust's note handling, or by messages that Faust's Max wrapper already understands.
const TAKEN = ['freq', 'gain', 'gate', 'key', 'vel', 'velocity', 'panic', 'mute', 'init', 'dump', 'osc', 'polyphony', 'midievent', 'assist', 'anything', 'signal', 'bang', 'int', 'float', 'list', 'dsp64', 'dblclick'];
export const slug = (s: string, sep = '_') => s.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, sep).replace(new RegExp(`^${sep}+|${sep}+$`, 'g'), '');
const word = (s: string) => { const w = slug(s); return /^[a-z]/.test(w) ? w : `k${w}`; };

export function program(p: Patch): Program {
  const { graph } = flatten(p);
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const first = compile(graph, null, false);
  if (!first.ok) return { ok: false, problems: first.problems, warnings: [], source: '', poly: false, usesInput: false, knobs: [], cards: [] };
  const warnings: string[] = [];

  /** What the user would call the place a block is in: its group if it has one, else the block. */
  const place = (id: string) => {
    const path = id.split('/');
    if (path.length === 1) return titleOf(byId.get(id)!);
    let nodes: GNode[] = p.nodes, at: GNode | undefined;
    for (const seg of path.slice(0, -1)) { at = nodes.find((n) => n.id === seg); nodes = at?.group?.nodes ?? []; }
    return titleOf(at!);
  };
  const faces = first.sliders.map((s) => ({ ...s, face: knobsOf(byId.get(s.node)!).find((k) => k.id === s.knob)! }));
  const used = new Set(TAKEN), names = new Map<string, string>();
  const labels = faces.map((f) => word(f.face.label));
  const clash = (l: string) => used.has(l) || labels.filter((x) => x === l).length > 1;
  // Number blocks, not knobs, so envelope_2_attack and envelope_2_decay belong together.
  const owners = new Map<string, string>();
  faces.forEach((f, i) => {
    if (!clash(labels[i]) || owners.has(f.node)) return;
    const base = word(place(f.node)), same = [...owners.values()].filter((o) => o === base || new RegExp(`^${base}_\\d+$`).test(o)).length;
    owners.set(f.node, same ? `${base}_${same + 1}` : base);
  });
  const wanted = faces.map((f, i) => (clash(labels[i]) ? `${owners.get(f.node)}_${labels[i]}` : labels[i]));
  faces.forEach((f, i) => {
    let name = wanted[i];
    for (let n = 2; used.has(name); n++) name = `${wanted[i]}_${n}`;
    used.add(name);
    names.set(`${f.node}/${f.knob}`, name);
  });

  // Code blocks carry their own sliders: rename those and move their starting value in the text.
  const nodes = graph.nodes.map((n) => {
    if (n.type !== 'code') return n;
    let code = n.good ?? n.code ?? '';
    for (const k of knobsOf(n)) {
      const key = `${n.id}/${k.id}`, name = names.get(key);
      if (!name) continue;
      const label = k.id.split('/').pop()!.split('_').map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[ _]');
      const re = new RegExp(`\\b((?:hslider|vslider|nentry)\\s*\\(\\s*")((?:[^"/\\[]*/)*)\\s*${label}\\s*((?:\\[[^"]*)?"\\s*,\\s*)(-?[\\d.]+)(\\s*,)`, 'g');
      const hits = [...code.matchAll(re)].length;
      if (hits === 1) code = code.replace(re, (_m, open, groups, rest, _init, end) => `${open}${groups}${name}${rest.startsWith('[') ? ' ' : ''}${rest}${Number(k.value.toFixed(6))}${end}`);
      else {
        names.set(key, k.label);
        if (k.value !== k.init) warnings.push(`"${k.label}" in a Code block starts at ${k.init}, the value written in the code, instead of ${k.value}.`);
      }
    }
    return { ...n, code, good: code };
  });
  const blocks = new Map<string, string>();
  const block = (id: string) => {
    if (!blocks.has(id)) { const b = word(place(id)), n = [...blocks.values()].filter((x) => x === b || x.startsWith(`${b}_`)).length; blocks.set(id, n ? `${b}_${n + 1}` : b); }
    return blocks.get(id)!;
  };
  const out = compile({ ...graph, nodes }, null, false, { knob: (n, k) => names.get(`${n}/${k}`)!, block });
  for (const s of first.shared) warnings.push(`"${names.get(`${s.node}/${s.knob}`)}" is used both before and after Voice Mix. Outside the app it only moves one of the two.`);
  const where = (id: string) => {
    let nodes: GNode[] = p.nodes; const order: number[] = [], groups: string[] = [];
    for (const seg of id.split('/')) {
      const at = nodes.find((n) => n.id === seg) as (GNode & { x?: number; y?: number }) | undefined;
      order.push(at?.x ?? 0, at?.y ?? 0);
      if (at?.group) groups.push(titleOf(at));
      nodes = at?.group?.nodes ?? [];
    }
    return { order, group: groups.at(-1) };
  };
  const cards = new Map<string, Card & { order: number[] }>();
  faces.forEach((f, i) => {
    if (!cards.has(f.node)) {
      const n = byId.get(f.node)!, { order, group } = where(f.node), base = group ? `${group}: ${BLOCKS[n.type].name}` : titleOf(n);
      const same = [...cards.values()].filter((c) => c.title === base || c.title.replace(/ \d+$/, '') === base).length;
      cards.set(f.node, { title: same ? `${base} ${same + 1}` : base, type: n.type, choice: n.choice ?? BLOCKS[n.type].choice?.options[0], knobs: [], order });
    }
    cards.get(f.node)!.knobs.push(i);
  });
  // Left to right as the blocks are placed, which is how the sound flows.
  const placed = [...cards.values()].sort((a, b) => { for (let i = 0; i < Math.min(a.order.length, b.order.length); i++) if (a.order[i] !== b.order[i]) return a.order[i] - b.order[i]; return a.order.length - b.order.length; });
  return {
    ok: true, problems: [], warnings, source: out.source, poly: out.poly, usesInput: out.usesInput,
    knobs: faces.map(({ face: k, node, knob }) => ({ name: names.get(`${node}/${knob}`)!, label: k.label, min: k.min, max: k.max, value: k.value, unit: k.unit, log: k.log })),
    cards: placed.map(({ order: _o, ...c }) => c),
  };
}
