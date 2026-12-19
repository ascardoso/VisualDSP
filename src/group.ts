// Groups are sub-patches. Before compiling, every group is expanded in place, so Faust never sees one.
import { BLOCKS } from './blocks.ts';
import type { GNode, Graph, Patch, Placed, Port, Sub, Wire } from './compile.ts';

type Scope = { nodes: Placed[]; wires: Wire[] };
export type Face = { id: string; label: string; min: number; max: number; init: number; step: number; unit?: string; log?: boolean; value: number; jack: boolean; owner: string };
export type Jack = { id: string; label: string };
/** A wire or probe position: which group it is in (ids joined by /), and the port. */
export type Tap = Port & { scope: string };

const isIO = (n: GNode) => n.type === 'inlet' || n.type === 'outlet';
const fresh = (p: string) => `${p}-${crypto.randomUUID().slice(0, 8)}`;
export const titleOf = (n: GNode) => n.name || BLOCKS[n.type].name;

/** Jacks of a group, top to bottom as its Inlet and Outlet blocks are placed. */
export const jacksOf = (g: Sub, type: 'inlet' | 'outlet'): Jack[] =>
  g.nodes.filter((n) => n.type === type).sort((a, b) => a.y - b.y).map((n) => ({ id: n.id, label: titleOf(n) }));

/** Knobs a block shows. For a group: the inner knobs marked as shown, unless something inside drives them. */
export function knobsOf(n: GNode): Face[] {
  if (n.group) {
    const g = n.group;
    const list = g.exposed.flatMap((id) => {
      const cut = id.indexOf('/'), head = id.slice(0, cut), rest = id.slice(cut + 1);
      const inner = g.nodes.find((x) => x.id === head);
      const k = inner && knobsOf(inner).find((x) => x.id === rest);
      return !k || g.wires.some((w) => w.to.node === head && w.to.port === rest) ? [] : [{ ...k, id, owner: titleOf(inner) }];
    });
    // Tell equal names apart: first by block, then by number.
    const count = (xs: string[], x: string) => xs.filter((y) => y === x).length;
    const plain = list.map((k) => k.label);
    const named = list.map((k) => (count(plain, k.label) > 1 ? `${k.owner} ${k.label}` : k.label));
    return list.map((k, i) => ({ ...k, label: count(named, named[i]) > 1 ? `${named[i]} ${count(named.slice(0, i + 1), named[i])}` : named[i] }));
  }
  const code = n.type === 'code';
  return (code ? n.iface?.knobs ?? [] : BLOCKS[n.type].knobs ?? []).map((k) => ({ ...k, value: n.values?.[k.id] ?? k.init, jack: !code, owner: titleOf(n) }));
}

/** Follows a knob shown on a group to the block that owns it. */
export function ownerOf(n: GNode, knob: string): { path: string[]; knob: string } {
  if (!n.group) return { path: [n.id], knob };
  const cut = knob.indexOf('/'), inner = n.group.nodes.find((x) => x.id === knob.slice(0, cut));
  if (!inner) return { path: [n.id], knob };
  const r = ownerOf(inner, knob.slice(cut + 1));
  return { path: [n.id, ...r.path], knob: r.knob };
}

export function scopeAt(p: Scope, path: string[]): Scope | null {
  let s: Scope | undefined = p;
  for (const id of path) { s = s.nodes.find((n) => n.id === id)?.group; if (!s) return null; }
  return s;
}
export function updateIn(nodes: Placed[], path: string[], fn: (n: Placed) => Placed): Placed[] {
  const [head, ...rest] = path;
  return nodes.map((n) => (n.id !== head ? n : !rest.length ? fn(n) : n.group ? { ...n, group: { ...n.group, nodes: updateIn(n.group.nodes, rest, fn) } } : n));
}
export const writeScope = (p: Patch, path: string[], s: Scope): Patch =>
  path.length ? { ...p, nodes: updateIn(p.nodes, path, (n) => ({ ...n, group: { ...n.group!, nodes: s.nodes, wires: s.wires } })) } : { ...p, nodes: s.nodes, wires: s.wires };

type VWire = Wire & { via: string[] };

/** Removes pass-through blocks by joining each wire in to each wire out. An unwired one simply disappears, so what it fed keeps its own knob. */
function splice(wires: VWire[], ids: string[]): VWire[] {
  for (const id of ids) {
    const a = wires.filter((w) => w.to.node === id && w.from.node !== id), b = wires.filter((w) => w.from.node === id && w.to.node !== id);
    wires = wires.filter((w) => w.to.node !== id && w.from.node !== id);
    for (const x of a) for (const y of b) wires.push({ id: `${x.id}|${y.id}`, from: x.from, to: y.to, via: [...x.via, ...y.via] });
  }
  return wires;
}

/** Moves wires that touch group g onto the blocks inside it. */
function reroute<W extends Wire>(wires: W[], g: GNode, name: (inner: string) => string): W[] {
  return wires.flatMap((w) => {
    let { from, to } = w;
    if (from.node === g.id) from = { node: name(from.port), port: 'out' };
    if (to.node === g.id) {
      if (to.port.includes('/')) {
        if (!knobsOf(g).some((k) => k.id === to.port)) return [];
        const cut = to.port.indexOf('/');
        to = { node: name(to.port.slice(0, cut)), port: to.port.slice(cut + 1) };
      } else to = { node: name(to.port), port: 'in' };
    }
    return [{ ...w, from, to }];
  });
}

const PROBE = '~probe';
export type Flat = { graph: Graph; probe: Port | null; via: Map<string, string[]> };

/** Expands all groups. Block ids become paths such as "echo/delay". */
export function flatten(p: Scope, tap?: Tap | null): Flat {
  let nodes: GNode[] = p.nodes;
  let wires: VWire[] = p.wires.map((w) => ({ ...w, via: [`|${w.id}`] }));
  if (tap) {
    // Probe through an ordinary Add block, so any port can be tapped, a group's jacks included.
    nodes = [...nodes, { id: PROBE, type: 'add' }];
    wires.push({ id: PROBE, from: { node: tap.scope ? `${tap.scope}/${tap.node}` : tap.node, port: tap.port }, to: { node: PROBE, port: 'a' }, via: [] });
  }
  const io: string[] = [];
  for (let g; (g = nodes.find((n) => n.group)); ) {
    const at = (id: string) => `${g!.id}/${id}`, sub = g.group!, i = nodes.indexOf(g);
    // The probe may already point deeper; only its exact matches are rewritten.
    wires = reroute(wires, g, at);
    wires.push(...sub.wires.map((w) => ({ id: at(w.id), from: { ...w.from, node: at(w.from.node) }, to: { ...w.to, node: at(w.to.node) }, via: [`${g!.id}|${w.id}`] })));
    nodes = [...nodes.slice(0, i), ...sub.nodes.map((n) => ({ ...n, id: at(n.id) })), ...nodes.slice(i + 1)];
  }
  for (const n of nodes) if (isIO(n)) io.push(n.id);
  wires = splice(wires, io);
  nodes = nodes.filter((n) => !isIO(n));
  const heard = wires.some((w) => w.to.node === PROBE);
  if (tap) nodes = [...nodes.filter((n) => n.id !== PROBE), ...(heard ? [{ id: PROBE, type: 'add' }] : [])];
  return { graph: { nodes, wires }, probe: heard ? { node: PROBE, port: 'out' } : null, via: new Map(wires.map((w) => [w.id, w.via])) };
}

const middle = (ns: Placed[]) => {
  const xs = ns.map((n) => n.x), ys = ns.map((n) => n.y);
  return { x: Math.round((Math.min(...xs) + Math.max(...xs)) / 2), y: Math.round((Math.min(...ys) + Math.max(...ys)) / 2) };
};

/** When knobs shown on the enclosing group move, keeps it and the wires into them pointing at the right place. */
function renameShown(p: Patch, path: string[], rename: (port: string) => string): Patch {
  if (!path.length) return p;
  const self = path[path.length - 1], up = path.slice(0, -1);
  p = { ...p, nodes: updateIn(p.nodes, path, (n) => ({ ...n, group: { ...n.group!, exposed: n.group!.exposed.map(rename) } })) };
  const s = scopeAt(p, up)!;
  p = writeScope(p, up, { nodes: s.nodes, wires: s.wires.map((w) => (w.to.node === self && w.to.port.includes('/') ? { ...w, to: { node: self, port: rename(w.to.port) } } : w)) });
  return renameShown(p, up, (port) => (port.startsWith(`${self}/`) ? `${self}/${rename(port.slice(self.length + 1))}` : port));
}

/** Turns the chosen blocks into one group. Every wire crossing the edge becomes a jack. */
export function groupAt(p: Patch, path: string[], chosen: string[], gid = fresh('group'), name = 'Group'): Patch {
  const s = scopeAt(p, path)!;
  const inside = s.nodes.filter((n) => chosen.includes(n.id) && !isIO(n)).sort((a, b) => a.x - b.x);
  if (!inside.length) return p;
  const ids = new Set(inside.map((n) => n.id));
  const get = (id: string) => s.nodes.find((n) => n.id === id)!;
  const portLabel = (q: Port, dir: 'inlet' | 'outlet') => {
    const n = get(q.node);
    const l = n.group ? jacksOf(n.group, dir).find((j) => j.id === q.port)?.label ?? knobsOf(n).find((k) => k.id === q.port)?.label : knobsOf(n).find((k) => k.id === q.port)?.label;
    return l ?? (isIO(n) ? titleOf(n) : q.port);
  };
  const used = new Set<string>();
  const unique = (l: string) => { let u = l; for (let i = 2; used.has(u); i++) u = `${l} ${i}`; used.add(u); return u; };
  const key = (q: Port) => `${q.node}.${q.port}`;
  const left = Math.min(...inside.map((n) => n.x)) - 220, right = Math.max(...inside.map((n) => n.x + (n.type === 'code' ? 160 : 0))) + 240;

  const inner: Wire[] = s.wires.filter((w) => ids.has(w.from.node) && ids.has(w.to.node));
  const outer: Wire[] = s.wires.filter((w) => !ids.has(w.from.node) && !ids.has(w.to.node));
  const io: Placed[] = [];
  const jacks = (crossing: Wire[], type: 'inlet' | 'outlet') => {
    const by = new Map<string, Wire[]>();
    for (const w of crossing) by.set(key(w.from), [...(by.get(key(w.from)) ?? []), w]);
    used.clear();
    const inEnd = (w: Wire) => (type === 'inlet' ? w.to : w.from);
    const sets = [...by.values()].sort((a, b) => get(inEnd(a[0]).node).y - get(inEnd(b[0]).node).y);
    let y = -Infinity;
    for (const ws of sets) {
      const id = fresh(type === 'inlet' ? 'in' : 'out');
      y = Math.max(get(inEnd(ws[0]).node).y, y + 90);
      const label = type === 'inlet' ? (ws.length === 1 ? portLabel(ws[0].to, 'inlet') : portLabel(ws[0].from, 'outlet')) : portLabel(ws[0].from, 'outlet');
      io.push({ id, type, name: unique(label), x: type === 'inlet' ? left : right, y });
      if (type === 'inlet') {
        outer.push({ id: fresh('w'), from: ws[0].from, to: { node: gid, port: id } });
        for (const w of ws) inner.push({ id: fresh('w'), from: { node: id, port: 'out' }, to: w.to });
      } else {
        inner.push({ id: fresh('w'), from: ws[0].from, to: { node: id, port: 'in' } });
        for (const w of ws) outer.push({ id: fresh('w'), from: { node: gid, port: id }, to: w.to });
      }
    }
  };
  jacks(s.wires.filter((w) => !ids.has(w.from.node) && ids.has(w.to.node)), 'inlet');
  jacks(s.wires.filter((w) => ids.has(w.from.node) && !ids.has(w.to.node)), 'outlet');

  // Knobs already shown one level up must stay reachable; then fill up with free knobs.
  const shown = path.length ? scopeAtGroup(p, path).exposed.filter((e) => ids.has(e.slice(0, e.indexOf('/')))) : [];
  const free = inside.flatMap((n) => knobsOf(n).map((k) => ({ node: n.id, port: k.id }))).filter((k) => !s.wires.some((w) => w.to.node === k.node && w.to.port === k.port)).map((k) => `${k.node}/${k.port}`);
  const exposed = [...new Set([...shown, ...free.slice(0, 6)])];
  const g: Placed = { id: gid, type: 'group', name, ...middle(inside), group: { nodes: [...inside, ...io], wires: inner, exposed } };
  const done = writeScope(p, path, { nodes: [...s.nodes.filter((n) => !ids.has(n.id)), g], wires: outer });
  return renameShown(done, path, (port) => (ids.has(port.slice(0, port.indexOf('/'))) ? `${gid}/${port}` : port));
}
const scopeAtGroup = (p: Patch, path: string[]) => scopeAt(p, path) as Sub;

/** Puts a group's blocks back into the patch around it. */
export function ungroupAt(p: Patch, path: string[], gid: string): Patch {
  const s = scopeAt(p, path)!, g = s.nodes.find((n) => n.id === gid)!, sub = g.group!;
  const taken = new Set(s.nodes.map((n) => n.id));
  const names = new Map(sub.nodes.map((n) => [n.id, taken.has(n.id) ? fresh(n.type) : n.id]));
  const name = (id: string) => names.get(id) ?? id;
  const body = sub.nodes.filter((n) => !isIO(n));
  const c = body.length ? middle(body) : { x: 0, y: 0 };
  let wires: VWire[] = reroute(s.wires, g, name).map((w) => ({ ...w, via: [] }));
  wires.push(...sub.wires.map((w) => ({ id: fresh('w'), from: { ...w.from, node: name(w.from.node) }, to: { ...w.to, node: name(w.to.node) }, via: [] })));
  wires = splice(wires, sub.nodes.filter(isIO).map((n) => name(n.id)));
  const nodes = [...s.nodes.filter((n) => n.id !== gid), ...body.map((n) => ({ ...n, id: name(n.id), x: n.x - c.x + g.x, y: n.y - c.y + g.y }))];
  const done = writeScope(p, path, { nodes, wires: wires.map(({ via: _v, ...w }) => w) });
  return renameShown(done, path, (port) => {
    if (!port.startsWith(`${gid}/`)) return port;
    const rest = port.slice(gid.length + 1), cut = rest.indexOf('/');
    return `${name(rest.slice(0, cut))}${rest.slice(cut)}`;
  });
}

/** The sound of a design has to leave through one Output, outside any group, to be a block's output. */
export const canBeBlock = (p: Patch) => p.nodes.some((n) => n.type === 'output') && flatten(p).graph.nodes.filter((n) => n.type === 'output').length === 1;

/** A whole design as one block: its Audio In becomes jacks on the left, its Output jacks on the right. Null if canBeBlock says no. */
export function asBlock(p: Patch): Omit<GNode, 'id'> | null {
  if (!canBeBlock(p)) return null;
  const inner = flatten(p).graph.nodes, out = p.nodes.find((n) => n.type === 'output')!;
  const sources = p.nodes.filter((n) => n.type === 'audioin');
  const jack = (type: 'inlet' | 'outlet', name: 'L' | 'R', at: Placed): Placed => ({ id: fresh(type), type, name, x: at.x, y: at.y + (name === 'R' ? 90 : 0) });
  const ins = sources.length ? { L: jack('inlet', 'L', sources[0]), R: jack('inlet', 'R', sources[0]) } : null;
  const outs = { L: jack('outlet', 'L', out), R: jack('outlet', 'R', out) };
  // A synth without Voice Mix ends in separate voices. Mix them here, so what follows the block runs once for all of them.
  const mix: Placed | null = inner.some((n) => n.type === 'note') && !inner.some((n) => n.type === 'voicemix') ? { id: fresh('voicemix'), type: 'voicemix', x: out.x, y: out.y } : null;
  if (mix) { outs.L.x += 220; outs.R.x += 220; }

  const wire = (from: Port, to: Port): Wire => ({ id: fresh('w'), from, to });
  const wires: Wire[] = [];
  const last = p.wires.filter((w) => w.to.node === out.id), stereo = last.some((w) => w.to.port === 'R');
  for (const w of p.wires) {
    const from = ins && sources.some((n) => n.id === w.from.node) ? { node: ins[w.from.port as 'L' | 'R'].id, port: 'out' } : w.from;
    if (w.to.node !== out.id) { wires.push({ ...w, from }); continue; }
    // Like the Output block, the left side feeds the right if nothing else does.
    for (const side of stereo ? [w.to.port as 'L' | 'R'] : (['L', 'R'] as const)) wires.push(wire(from, mix ? { node: mix.id, port: side } : { node: outs[side].id, port: 'in' }));
  }
  if (mix) for (const side of ['L', 'R'] as const) wires.push(wire({ node: mix.id, port: side }, { node: outs[side].id, port: 'in' }));

  const body = p.nodes.filter((n) => n !== out && n.type !== 'audioin');
  const exposed = [...body].sort((a, b) => a.x - b.x).flatMap((n) => knobsOf(n).map((k) => ({ node: n.id, port: k.id })))
    .filter((k) => !wires.some((w) => w.to.node === k.node && w.to.port === k.port)).map((k) => `${k.node}/${k.port}`).slice(0, 6);
  return { type: 'group', name: p.name, group: structuredClone({ nodes: [...body, ...(ins ? [ins.L, ins.R] : []), ...(mix ? [mix] : []), outs.L, outs.R], wires, exposed }) };
}
