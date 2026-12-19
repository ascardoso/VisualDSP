// Gets the original blocks back from Faust code that this app exported.
import { BLOCKS } from './blocks.ts';
import { insOf, outsOf, readIface, type GNode, type Patch, type Placed, type Port, type Wire } from './compile.ts';
import { program } from './export.ts';

type Scope = { nodes: Placed[]; wires: Wire[] };
export const isScope = (p: unknown): p is Scope => {
  const q = p as Scope;
  return !!q && Array.isArray(q.nodes) && Array.isArray(q.wires)
    && q.nodes.every((n) => typeof n?.id === 'string' && !n.id.includes('/') && Object.hasOwn(BLOCKS, n.type) && (n.type === 'group' ? Array.isArray(n.group?.exposed) && isScope(n.group) : !n.group))
    && q.wires.every((w) => w?.from?.node && w.to?.node);
};
export const isPatch = (p: unknown): p is Patch => isScope(p);

// --- New exports carry the design in their last line, with a checksum of the code above it.
const TAG = '// Faust Blocks design ';
const tidy = (s: string) => s.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
const checksum = (s: string) => {
  let a = 0x811c9dc5, b = 5381;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 16777619); b = Math.imul(b, 33) ^ c; }
  return [a, b].map((x) => (x >>> 0).toString(16).padStart(8, '0')).join('');
};
export const withDesign = (source: string, p: Patch) => `${source.trimEnd()}\n\n${TAG}${checksum(tidy(source))}: ${JSON.stringify({ ...p, id: undefined })}\n`;

/** Splits a file into its code and the design it carries. Code edited since the export no longer matches the design, so the code wins. */
export function readDesign(text: string): { code: string; design: Patch | null } {
  const t = tidy(text), at = t.lastIndexOf(`\n${TAG}`);
  if (at < 0) return { code: t, design: null };
  const line = t.slice(at + 1).split('\n', 1)[0], code = tidy(t.slice(0, at) + t.slice(at + 1 + line.length));
  const m = /^([0-9a-f]{16}): (.*)$/.exec(line.slice(TAG.length));
  let design: unknown;
  try { if (m && m[1] === checksum(code)) design = JSON.parse(m[2]); } catch { /* damaged: use the code */ }
  return { code, design: isPatch(design) ? design : null };
}

// --- Older exports: read the blocks and wires back out of the generated code.
/** Cuts at a separator, but not inside brackets. */
const cut = (s: string, sep: string) => {
  const parts: string[] = []; let depth = 0, from = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '(') depth++; else if (s[i] === ')') depth--;
    else if (!depth && s.startsWith(sep, i)) { parts.push(s.slice(from, i)); from = i + sep.length; i = from - 1; }
  }
  return [...parts, s.slice(from)];
};
const MARK = /\u27e6(\w+)\u27e7/;
/** Fits text to a block's template and returns what stands in each input's place. */
function fit(text: string, template: string): Record<string, string> | null {
  const bits = template.split(MARK); // literal, input, literal, input, ..., literal
  const go = (i: number, at: number, got: Record<string, string>): Record<string, string> | null => {
    if (!text.startsWith(bits[i], at)) return null;
    at += bits[i].length;
    if (i === bits.length - 1) return at === text.length ? got : null;
    const id = bits[i + 1], known = got[id];
    if (known !== undefined) return text.startsWith(known, at) ? go(i + 2, at + known.length, got) : null;
    for (let end = at, depth = 0; end <= text.length; end++) {
      if (!depth && end > at) { const r = go(i + 2, end, { ...got, [id]: text.slice(at, end) }); if (r) return r; }
      if (text[end] === '(') depth++; else if (text[end] === ')' && --depth < 0) return null;
    }
    return null;
  };
  return go(0, 0, {});
}
const KNOB = /^\(hslider\("[^"]*", (-?[\d.]+), [^()]*\) : knob\)$/;
/** Knob names depend on what groups and blocks were called, which the code does not tell. */
const nameless = (s: string) => s.replace(/((?:hslider|vslider|nentry|vgroup)\s*\(\s*")[^"]*"/g, '$1"').trim();

/** Returns null unless exporting the result gives the same program again. */
export async function rebuild(code: string, meta: (code: string) => Promise<unknown>): Promise<Patch | null> {
  const text = tidy(code);
  if (!text.includes('\nbound = max(-1000000) : min(1000000);\nclip = ')) return null;
  const inner = new Map([...text.matchAll(/^code_(b\d+) = environment \{\nimport\("stdfaust\.lib"\);\n([\s\S]*?)\n\};\n(?=code_b\d+ = environment \{\n|patch = |voice = )/gm)].map((m) => [m[1], m[2]]));
  const nodes = new Map<string, GNode>(), bodies = new Map<string, { body: string; loops: string[] }>();
  for (const s of text.matchAll(/^(?:patch|voice|shared) = .*\nwith \{\n {2}core(?:\([^)]*\))? = ([\s\S]*?)\n {2}with \{\n([\s\S]*?)\n {2}\};\n\};$/gm)) {
    const loops = s[1].split(',\n').flatMap((l) => /^\s*\((.*) : bound\)$/.exec(l)?.[1] ?? []);
    for (const line of s[2].split('\n')) {
      const m = /^ {4}(b\d+) = (.*); \/\/ (.*)$/.exec(line);
      const type = m && Object.keys(BLOCKS).find((t) => BLOCKS[t].name === m[3]);
      if (!m || !type) return null;
      if (m[2] === 'mixL, mixR') continue; // Voice Mix seen from the shared part
      if (bodies.has(m[1])) continue; // used on both sides of Voice Mix
      nodes.set(m[1], { id: m[1], type });
      bodies.set(m[1], { body: m[2], loops });
    }
  }
  if (!nodes.size) return null;
  for (const n of nodes.values()) if (n.type === 'code') {
    const c = inner.get(n.id);
    if (c === undefined) return null;
    try { n.iface = readIface(c, (await meta(c)) as never); } catch { return null; }
    n.code = n.good = c;
  }

  const wires: Wire[] = [];
  const source = (term: string, loops: string[]): Port | null => {
    const fb = /^fb(\d+)$/.exec(term);
    if (fb) return loops[Number(fb[1])] ? source(loops[Number(fb[1])], []) : null;
    const m = /^(?:(b\d+)|\((b\d+) : ba\.selector\((\d+), \d+\)\))$/.exec(term), from = m && nodes.get(m[1] ?? m[2]);
    const port = from && outsOf(from)[Number(m![3] ?? 0)];
    return port ? { node: from!.id, port } : null;
  };
  const wire = (expr: string, node: string, port: string, loops: string[]) => {
    if (expr === '0') return true;
    return cut(expr, ' + ').every((term) => {
      const from = source(term, loops);
      if (from) wires.push({ id: `${from.node}.${from.port}>${node}.${port}`, from, to: { node, port } });
      return !!from;
    });
  };
  for (const n of nodes.values()) {
    const { body, loops } = bodies.get(n.id)!, b = BLOCKS[n.type], ins = insOf(n);
    let got: Record<string, string> | null = {};
    if (n.type === 'code') {
      const m = /^(?:(.*) : )?vgroup\("[^"]*", code_b\d+\.process\)$/.exec(body), args = m?.[1] ? cut(m[1], ', ') : [];
      if (!m || args.length !== ins.length) return null;
      got = Object.fromEntries(ins.map((p, i) => [p, args[i].slice(1, -1)]));
    } else if (n.type === 'output' || n.type === 'voicemix') {
      const [L, R, ...more] = cut(body, ', ');
      if (!R || more.length) return null;
      got = { L, R };
    } else if (n.type !== 'note' && n.type !== 'audioin') {
      const marks = Object.fromEntries([...ins, ...(b.knobs ?? []).map((k) => k.id)].map((id) => [id, `\u27e6${id}\u27e7`]));
      for (const choice of b.choice?.options ?? ['']) {
        got = fit(body, b.faust!(marks, choice, Number(n.id.slice(1))));
        if (!got) continue;
        if (choice) n.choice = choice;
        break;
      }
      if (!got) return null;
    }
    for (const p of ins) {
      const twin = b.normals?.[p];
      if (twin && got[p] === got[twin]) continue; // follows the other input by itself
      if (!wire(got[p], n.id, p, loops)) return null;
    }
    for (const k of b.knobs ?? []) {
      const set = KNOB.exec(got[k.id]);
      if (set) n.values = { ...n.values, [k.id]: Number(set[1]) };
      else if (!wire(got[k.id], n.id, k.id, loops)) return null;
    }
  }

  // Block numbers count blocks that were never wired too. Stand-ins keep the numbers the same for the comparison.
  const last = Math.max(...[...nodes.keys()].map((id) => Number(id.slice(1))));
  if (last > 5000) return null;
  const all = Array.from({ length: last + 1 }, (_, i): Placed => ({ ...(nodes.get(`b${i}`) ?? { id: `b${i}`, type: 'value' }), x: 0, y: 0 }));
  const again = program({ name: '', nodes: all, wires });
  if (!again.ok || nameless(again.source) !== nameless(text)) return null;
  return { name: '', nodes: arrange(all.filter((n) => nodes.has(n.id)), wires), wires };
}

/** Places blocks left to right the way the sound flows, without overlaps. */
function arrange(nodes: Placed[], wires: Wire[]): Placed[] {
  const to = (id: string) => wires.filter((w) => w.from.node === id).map((w) => w.to.node);
  const state = new Map<string, 'open' | 'done'>(), order: string[] = [], back = new Set<string>();
  const visit = (id: string) => {
    state.set(id, 'open');
    for (const next of to(id)) { if (state.get(next) === 'open') back.add(`${id}>${next}`); else if (!state.has(next)) visit(next); }
    state.set(id, 'done'); order.unshift(id);
  };
  // Start from blocks nothing feeds, so a loop is cut where it returns.
  for (const n of [...nodes].sort((a, b) => Number(wires.some((w) => w.to.node === a.id)) - Number(wires.some((w) => w.to.node === b.id)))) if (!state.has(n.id)) visit(n.id);
  const feeds = (id: string) => wires.filter((w) => w.to.node === id && !back.has(`${w.from.node}>${id}`)).map((w) => w.from.node);
  const column = new Map<string, number>();
  for (const id of order) column.set(id, Math.max(-1, ...feeds(id).map((f) => column.get(f)!)) + 1);
  // Blocks that nothing feeds sit right before the first block they feed.
  for (const id of order) if (!feeds(id).length && to(id).length) column.set(id, Math.max(0, Math.min(...to(id).map((t) => column.get(t)!)) - 1));

  const high = (n: Placed) => {
    const rows = n.type === 'code' ? Math.min(16, Math.max(6, n.code!.split('\n').length)) : 0;
    return 50 + 20 * Math.max(insOf(n).length, outsOf(n).length) + 36 * (n.type === 'code' ? n.iface!.knobs : BLOCKS[n.type].knobs ?? []).length + (BLOCKS[n.type].choice ? 28 : 0) + (rows ? rows * 18 + 55 : 0);
  };
  const at = new Map<string, { x: number; y: number }>();
  let x = 0;
  for (let c = 0; c <= Math.max(...column.values()); c++) {
    const here = nodes.filter((n) => column.get(n.id) === c);
    const want = new Map(here.map((n) => { const ys = feeds(n.id).map((f) => at.get(f)!.y); return [n.id, ys.length ? ys.reduce((a, b) => a + b, 0) / ys.length : 0]; }));
    let y = -Infinity;
    for (const n of here.sort((a, b) => want.get(a.id)! - want.get(b.id)!)) {
      y = Math.max(y, Math.round(want.get(n.id)!));
      at.set(n.id, { x, y });
      y += high(n) + 30;
    }
    x += here.some((n) => n.type === 'code') ? 390 : 230;
  }
  return nodes.map((n) => ({ ...n, ...at.get(n.id)! }));
}
