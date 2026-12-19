import { readDesign, rebuild } from './origin.ts';
import { compile, readIface, type Iface, type Patch, type Placed, type Wire } from './compile.ts';

type Item = { type: string; address?: string; items?: Item[] };
/** Compiles code the way a Code block does and returns Faust's description of it. Throws Faust's message if it fails. */
export type Meta = (code: string) => Promise<unknown>;

/** Sliders that Faust reserves for notes: the Note jack that replaces each one, and the conversion it needs. */
const NOTE: Record<string, [port: string, convert: string]> = {
  freq: ['pitch', '_'], key: ['pitch', 'ba.hz2midikey'], gate: ['gate', '_'],
  gain: ['vel', '_'], vel: ['vel', '*(127)'], velocity: ['vel', '*(127)'],
};

/** Plain Faust, or the first program inside a Markdown file. */
const programIn = (text: string) => {
  const t = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const fences = [...t.matchAll(/^```[^\n]*\n([\s\S]*?)^```/gm)].map((m) => m[1]);
  return (fences.find((f) => /\bprocess\b/.test(f)) ?? fences[0] ?? t).trim();
};

/** Turns a Faust program into a patch. Programs this app exported become their blocks again. Others become a Code block wired to Audio In or Note, and to Output. */
export async function importFaust(text: string, file: string, meta: Meta): Promise<Patch> {
  const { code, design } = readDesign(programIn(text));
  if (design) return { ...design, name: design.name || file.replace(/\.[^.]+$/, '') };
  if (!/\bprocess\b/.test(code)) throw new Error(`${file} is not a Faust program: it has no "process" line.`);

  const blocks = await rebuild(code, meta);
  if (blocks) return { ...blocks, name: file.replace(/\.[^.]+$/, '') };

  const found = new Set<string>();
  const walk = (it: Item) => {
    it.items?.forEach(walk);
    const label = it.address?.split('/').pop();
    if (label && Object.hasOwn(NOTE, label)) found.add(label);
  };
  const about = (await meta(code)) as { inputs: number; ui: Item[] };
  about.ui.forEach(walk);
  // "gain" alone is a plain volume knob in many effects, so it only means a note beside freq, key or gate.
  const synth = ['freq', 'key', 'gate'].some((l) => found.has(l));
  if (!synth && found.size) throw new Error(`Rename the slider "${[...found].join('", "')}" in ${file}, for example to "level": Faust Blocks keeps that name for notes.`);

  if (synth && about.inputs) throw new Error(`${file} is a synth that also takes audio input. Notes and Audio In cannot be used in the same patch yet.`);

  const nodes: Placed[] = [], wires: Wire[] = [];
  const add = (id: string, type: string, x: number, more: Partial<Placed> = {}) => { nodes.push({ id, type, x, y: 0, ...more }); };
  const wire = (a: string, p: string, b: string, q: string) => { wires.push({ id: `${a}.${p}>${b}.${q}`, from: { node: a, port: p }, to: { node: b, port: q } }); };
  const stereo = (a: string, outs: string[], b: string) => { wire(a, outs[0], b, 'L'); if (outs[1]) wire(a, outs[1], b, 'R'); };
  const codeBlock = async (id: string, c: string, x: number): Promise<Iface> => {
    const iface = readIface(c, (await meta(c)) as never);
    add(id, 'code', x, { code: c, good: c, iface });
    return iface;
  };

  if (synth) {
    const src = `src = environment {\n${code}\n};`;
    const args = [...found];
    add('note', 'note', 0);
    const voice = await codeBlock('faust', `process(${args.join(', ')}) = ${args.join(', ')} : [${args.map((a) => `"${a}":(!, ${NOTE[a][1]})`).join(', ')} -> src.process];\n\n${src}`, 260);
    args.forEach((a, i) => wire('note', NOTE[a][0], 'faust', voice.ins[i]));
    add('vm', 'voicemix', 860);
    stereo('faust', voice.outs, 'vm');
    // A synth may define "effect", which Faust runs once after all the voices.
    const bare = code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    if (/(?:^|[;\n])\s*effect\s*[=(]/.test(bare)) {
      const fx = await codeBlock('effect', `process = src.effect;\n\n${src}`, 1100);
      fx.ins.slice(0, 2).forEach((p, i) => wire('vm', i ? 'R' : 'L', 'effect', p));
      add('out', 'output', 1700);
      stereo('effect', fx.outs, 'out');
    } else {
      add('out', 'output', 1100);
      stereo('vm', ['L', 'R'], 'out');
    }
  } else {
    const f = await codeBlock('faust', code, 260);
    if (f.ins.length) add('in', 'audioin', 0);
    f.ins.slice(0, 2).forEach((p, i) => wire('in', i ? 'R' : 'L', 'faust', p));
    add('out', 'output', 860);
    stereo('faust', f.outs, 'out');
  }

  const name = (/^\s*declare\s+name\s+"([^"]+)"/m.exec(code)?.[1] ?? file.replace(/\.[^.]+$/, '')).trim() || 'Imported Faust';
  const patch: Patch = { name, nodes, wires };
  const c = compile(patch);
  if (!c.ok) throw new Error(c.problems.map((p) => p.message).join(' '));
  return patch;
}
