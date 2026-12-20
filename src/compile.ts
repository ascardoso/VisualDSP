import { BLOCKS } from './blocks.ts';
import { MUSICKIT } from './musickit.ts';

export type CodeKnob = { id: string; label: string; min: number; max: number; init: number; step: number; unit?: string };
export type Iface = { ins: string[]; outs: string[]; knobs: CodeKnob[] };
export type GNode = { id: string; type: string; values?: Record<string, number>; choice?: string; code?: string; /** Last version of code that Faust accepted; iface describes this one. */ good?: string; iface?: Iface; error?: string; /** Given by the user to groups and jacks. */ name?: string; group?: Sub };
export type Placed = GNode & { x: number; y: number };
/** Contents of a group. exposed lists the inner knobs shown on it, as "block/knob". */
export type Sub = { nodes: Placed[]; wires: Wire[]; exposed: string[] };
export type Patch = { /** Set by the app, to find the design in its menu. */ id?: string; name: string; nodes: Placed[]; wires: Wire[] };
export type Port = { node: string; port: string };
export type Wire = { id: string; from: Port; to: Port };
export type Graph = { nodes: GNode[]; wires: Wire[] };
export type Problem = { node?: string; message: string };
export type Compiled = {
  ok: boolean;
  problems: Problem[];
  /** Complete Faust program. */
  source: string;
  /** Same program with knob positions blanked out: only a change here needs a recompile. */
  key: string;
  poly: boolean;
  usesInput: boolean;
  /** Wires that close a loop and so carry a one-sample delay. */
  feedback: string[];
  /** Knobs that ended up as Faust sliders. shared: those that exist both per voice and after Voice Mix. */
  sliders: { node: string; knob: string }[];
  shared: { node: string; knob: string }[];
};
/** Readable names for an exported program. Without them, names are short block addresses. */
export type Names = { knob(node: string, knob: string): string; block(node: string): string };

export const insOf = (n: GNode) => (n.type === 'code' ? n.iface?.ins ?? [] : BLOCKS[n.type].ins);
export const outsOf = (n: GNode) => (n.type === 'code' ? n.iface?.outs ?? [] : BLOCKS[n.type].outs);

const num = (x: number) => {
  const s = x.toFixed(6).replace(/\.?0+$/, '');
  return s === '-0' ? '0' : s;
};

const PRELUDE = `import("stdfaust.lib");
// Knob smoothing that starts on target, so a fresh voice does not sweep up from zero.
knob(x) = loop ~ _ with { loop(y) = select2(1 - 1', y + (x - y) * (1 - ba.tau2pole(0.01)), x); };
// Keeps runaway feedback finite.
bound = max(-1000000) : min(1000000);
clip = max(-1) : min(1);
`;

/** Takes a patch without groups: run flatten first. */
export function compile(g: Graph, probe?: Port | null, withProbe = true, names?: Names): Compiled {
  const real = emit(g, probe, withProbe, false, names);
  return { ...real, key: emit(g, probe, withProbe, true).source };
}

function emit(g: Graph, probe: Port | null | undefined, withProbe: boolean, blank: boolean, named?: Names): Omit<Compiled, 'key'> {
  const problems: Problem[] = [];
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  const wires = g.wires.filter((w) => {
    const a = byId.get(w.from.node), b = byId.get(w.to.node);
    return a && b && outsOf(a).includes(w.from.port)
      && (insOf(b).includes(w.to.port) || BLOCKS[b.type].knobs?.some((x) => x.id === w.to.port));
  });
  const into = new Map<string, Wire[]>();
  for (const w of wires) into.set(w.to.node, [...(into.get(w.to.node) ?? []), w]);
  const fail = (): Omit<Compiled, 'key'> => ({ ok: false, problems, source: '', poly: false, usesInput: false, feedback: [], sliders: [], shared: [] });

  const outputs = g.nodes.filter((n) => n.type === 'output');
  const mixes = g.nodes.filter((n) => n.type === 'voicemix');
  if (outputs.length !== 1) problems.push({ message: outputs.length ? 'Use a single Output block.' : 'Add an Output block to hear something.' });
  if (mixes.length > 1) problems.push({ node: mixes[1].id, message: 'Only one Voice Mix per patch, so only one synth. Remove this one or the other.' });
  if (problems.length) return fail();

  /** Everything that feeds the given nodes, themselves included. */
  const upstream = (roots: string[], stop?: string) => {
    const seen = new Set<string>(), todo = [...roots];
    while (todo.length) {
      const id = todo.pop()!;
      if (seen.has(id)) continue;
      seen.add(id);
      if (id !== stop) for (const w of into.get(id) ?? []) todo.push(w.from.node);
    }
    return seen;
  };
  const isNote = (ids: Set<string>) => [...ids].some((id) => byId.get(id)!.type === 'note');

  const out = outputs[0].id;
  const all = upstream([out]);
  const poly = isNote(all);
  const mixId = poly ? mixes.find((m) => all.has(m.id))?.id : undefined;
  const shared = upstream([out], mixId);

  for (const id of all) {
    const n = byId.get(id)!;
    if (n.type === 'code' && !n.iface) problems.push({ node: id, message: n.error ?? 'Checking code…' });
  }
  if (mixId) {
    for (const id of shared) if (byId.get(id)!.type === 'note') problems.push({ node: id, message: 'Note reaches the output around Voice Mix. Route everything that depends on Note through it.' });
    if ((into.get(mixId) ?? []).some((w) => upstream([w.from.node]).has(mixId))) problems.push({ node: mixId, message: 'A loop runs through Voice Mix. Shared blocks cannot feed back into single voices.' });
  }
  if (poly && [...all].some((id) => byId.get(id)!.type === 'audioin')) problems.push({ message: 'Audio In and Note cannot be used in the same patch yet.' });
  if (problems.length) return fail();

  // The probe taps one output port. It lives in whichever section owns its block.
  let tap = withProbe && probe && byId.has(probe.node) && outsOf(byId.get(probe.node)!).includes(probe.port) ? probe : null;
  if (tap) {
    const up = upstream([tap.node], mixId);
    const bad = [...up].some((id) => { const n = byId.get(id)!; return (n.type === 'code' && !n.iface) || (poly ? n.type === 'audioin' : n.type === 'note'); });
    if (bad) tap = null;
  }
  const tapInVoice = !!tap && poly && (!mixId || (tap.node !== mixId && isNote(upstream([tap.node], mixId)) ));
  if (tapInVoice && mixId && upstream([tap!.node]).has(mixId)) tap = null;

  const feedback = new Set<string>();
  const sliders = new Map<string, { node: string; knob: string; sections: Set<string> }>();
  const slider = (node: string, knob: string, where: string) => {
    const key = `${node}/${knob}`;
    if (!sliders.has(key)) sliders.set(key, { node, knob, sections: new Set() });
    sliders.get(key)!.sections.add(where);
  };
  const envs = new Map<string, string>();
  let musickit = false;

  const section = (name: string, root: string, tapHere: Port | null, args: string[], stop?: string, passProbe?: string) => {
    const defs: string[] = [];
    const loops = new Map<string, string>(); // source port -> feedback argument
    const state = new Map<string, 'open' | 'done'>();
    const names = new Map(g.nodes.map((n, i) => [n.id, `b${i}`]));
    const tapOf = (p: Port) => {
      const n = byId.get(p.node)!, outs = outsOf(n), v = names.get(n.id)!;
      return outs.length === 1 ? v : `(${v} : ba.selector(${outs.indexOf(p.port)}, ${outs.length}))`;
    };
    const visit = (id: string) => {
      if (state.has(id)) return;
      state.set(id, 'open');
      const n = byId.get(id)!, b = BLOCKS[n.type], v = names.get(id)!;
      const uid = g.nodes.indexOf(n);
      const inputs: Record<string, string> = {};
      const mine = id === stop ? [] : into.get(id) ?? [];
      const read = (port: string) => {
        const terms = mine.filter((w) => w.to.port === port).map((w) => {
          if (state.get(w.from.node) === 'open') {
            feedback.add(w.id);
            const key = `${w.from.node}.${w.from.port}`;
            if (!loops.has(key)) loops.set(key, `fb${loops.size}`);
            return loops.get(key)!;
          }
          visit(w.from.node);
          return tapOf(w.from);
        });
        return terms.length ? terms.join(' + ') : null;
      };
      for (const p of insOf(n)) inputs[p] = read(p) ?? (b.normals?.[p] ? inputs[b.normals[p]] : '0');
      for (const kb of b.knobs ?? []) {
        const wired = read(kb.id);
        const init = blank ? kb.init : Math.min(kb.max, Math.max(kb.min, n.values?.[kb.id] ?? kb.init));
        if (wired === null) slider(id, kb.id, name);
        inputs[kb.id] = wired ?? `(hslider("${named ? named.knob(id, kb.id) : `v:${v}/${kb.id}`}${kb.unit ? ` [unit:${kb.unit}]` : ''}", ${num(init)}, ${num(kb.min)}, ${num(kb.max)}, ${num(kb.step)}) : knob)`;
      }
      if (b.group === 'MusicKit') musickit = true;
      let body: string;
      if (id === stop) body = 'mixL, mixR';
      else if (n.type === 'note') body = 'nentry("freq", 440, 20, 20000, 0.01), button("gate"), nentry("gain", 0.5, 0, 1, 0.01)';
      else if (n.type === 'audioin') body = 'inL, inR';
      else if (n.type === 'voicemix' || n.type === 'output') body = `${inputs.L}, ${inputs.R}`;
      else if (n.type === 'code') {
        for (const c of n.iface!.knobs) slider(id, c.id, name);
        envs.set(v, `code_${v} = environment {\nimport("stdfaust.lib");\n${n.good ?? n.code}\n};`);
        const ins = insOf(n).map((p) => `(${inputs[p]})`).join(', ');
        body = `${ins ? ins + ' : ' : ''}vgroup("${named ? named.block(id) : v}", code_${v}.process)`;
      } else body = b.faust!(inputs, n.choice ?? b.choice?.options[0] ?? '', uid);
      defs.push(`    ${v} = ${body}; // ${b.name}`);
      state.set(id, 'done');
    };
    visit(root);
    if (tapHere) visit(tapHere.node);
    const fbs = [...loops.keys()].map((key) => { const i = key.lastIndexOf('.'); return `(${tapOf({ node: key.slice(0, i), port: key.slice(i + 1) })} : bound)`; });
    const r = names.get(root)!;
    const outs = [`(${r} : _, !)`, `(${r} : !, _)`];
    if (withProbe) {
      let p = tapHere ? tapOf(tapHere) : passProbe ?? '0';
      // A constant probe (pitch, say) would keep the host from ever freeing a released voice.
      if (tapHere && name === 'voice') p = `${p} * ((max(abs((${r} : (_, !))), abs((${r} : (!, _)))) : an.amp_follower(0.05)) + button("gate") > 0.0001)`;
      outs.push(p);
    }
    const params = [...loops.values(), ...args];
    const n = loops.size;
    const body = `core${params.length ? `(${params.join(', ')})` : ''} = ${[...fbs, ...outs].join(',\n      ')}\n  with {\n${defs.join('\n')}\n  };`;
    const call = n ? `(core ~ (${Array(n).fill('_').join(', ')})) : (${[...Array(n).fill('!'), ...outs.map(() => '_')].join(', ')})` : 'core';
    return `${name} = ${call}\nwith {\n  ${body}\n};`;
  };

  const parts: string[] = [];
  const usesInput = !poly && all.has(g.nodes.find((n) => n.type === 'audioin' && all.has(n.id))?.id ?? '');
  const finish = `(clip, clip${withProbe ? ', _' : ''})`;
  if (poly) {
    parts.push(section('voice', mixId ?? out, tapInVoice ? tap : null, []), 'process = voice;');
    if (mixId) parts.push(section('shared', out, tapInVoice ? null : tap, ['mixL', 'mixR', ...(withProbe ? ['mixP'] : [])], mixId, 'mixP'), `effect = shared : ${finish};`);
    else parts.push(`effect = ${finish};`);
  } else {
    parts.push(section('patch', out, tap, usesInput ? ['inL', 'inR'] : []), `process = patch : ${finish};`);
  }
  const source = [poly ? 'declare options "[midi:on][nvoices:8]";' : '', PRELUDE, musickit ? MUSICKIT : '', ...envs.values(), ...parts].filter(Boolean).join('\n') + '\n';
  return { ok: true, problems, source, poly, usesInput, feedback: [...feedback],
    sliders: [...sliders.values()].map(({ node, knob }) => ({ node, knob })),
    shared: [...sliders.values()].filter((s) => s.sections.size > 1).map(({ node, knob }) => ({ node, knob })) };
}

/** Faust address suffix of a knob, as the running DSP reports it. */
export const knobPath = (g: Graph, node: string, knob: string) => `/b${g.nodes.findIndex((n) => n.id === node)}/${knob}`;

const RESERVED = ['freq', 'gain', 'gate', 'key', 'vel', 'velocity'];

/** Wraps a Code block so Faust can report its inputs, outputs and knobs. */
export const inspectSource = (code: string) => `code = environment {\nimport("stdfaust.lib");\n${code}\n};\nprocess = vgroup("code", code.process);\n`;

type UIItem = { type: string; label?: string; address?: string; items?: UIItem[]; init?: number; min?: number; max?: number; step?: number; meta?: Record<string, string>[] };

export function readIface(code: string, json: { inputs: number; outputs: number; ui: unknown }): Iface {
  const bare = code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  const names = /(?:^|[;\s])process\s*\(([^)]*)\)\s*=/.exec(bare)?.[1].split(',').map((s) => s.trim()) ?? [];
  const usable = names.length === json.inputs && new Set(names).size === names.length;
  const ins = Array.from({ length: json.inputs }, (_, i) => (usable ? names[i] : `in${i + 1}`));
  const outs = Array.from({ length: json.outputs }, (_, i) => (json.outputs === 1 ? 'out' : `out${i + 1}`));
  const knobs: CodeKnob[] = [];
  const walk = (it: UIItem) => {
    it.items?.forEach(walk);
    if (!it.address || /bargraph/.test(it.type)) return;
    const id = it.address.replace(/^\/code\//, '');
    if (RESERVED.includes(id.split('/').pop()!)) throw new Error(`"${it.label}" is a reserved slider name: Faust uses it for notes. Rename it.`);
    const toggle = it.type === 'button' || it.type === 'checkbox';
    const unit = it.meta?.find((m) => m.unit)?.unit;
    knobs.push({ id, label: it.label ?? id, min: toggle ? 0 : it.min!, max: toggle ? 1 : it.max!, init: toggle ? 0 : it.init!, step: toggle ? 1 : it.step!, unit });
  };
  (json.ui as UIItem[]).forEach(walk);
  if (!json.outputs) throw new Error('process needs at least one output.');
  return { ins, outs, knobs };
}
