// What every plugin format starts from: the patch as C++, and config.h, which describes its knobs and panel.
import { createHash } from 'node:crypto';
import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Patch } from '../src/compile.ts';
import { BLOCKS } from '../src/blocks.ts';
import { program, slug, type Card, type OutKnob, type Program } from '../src/export.ts';
import { iconOf, lines } from '../src/icons.ts';
import { UNIVERSAL, effectOf, faustTools } from './native.ts';

const UNITS: Record<string, string> = { Hz: 'Hertz', s: 'Seconds', ms: 'Milliseconds' };
// Names shown on the panel keep their accents.
const utf8 = (s: string) => JSON.stringify(Buffer.from(s.replace(/[\x00-\x1f\x7f]/g, ' ')).toString('utf8'));
const c = (s: string) => JSON.stringify(s.replace(/[^\x20-\x7e]/g, ''));
export const xml = (s: string) => s.replace(/[&<>]/g, (x) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[x]!);
const num = (v: number) => { const s = String(Number(v.toPrecision(9))); return `${/[.e]/.test(s) ? s : `${s}.0`}f`; };
// The block colours from style.css.
const COLORS = { Source: '0xe3b04b', Shape: '0x7cc0a4', Math: '0xa9b4c0', Effect: '0x86aee0', Patch: '0xdd8f7a', MusicKit: '0xb9a0e8' };
const icon = (b: Card) => iconOf(b.type, b.choice).map((s) => (s.look?.[0] ?? 's') + lines(s.d).map((l) => l.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(2)} ${y.toFixed(2)}`).join('')).join('')).join(';');
const title = (k: OutKnob) => { const s = k.name.replace(/_/g, ' '); return s[0].toUpperCase() + s.slice(1); };

export type Wrapped = { program: Program; name: string; shown: string; id: string; work: string; flags: string[] };

/**
 * Writes the patch's C++ into a temporary folder and hands it to `build`.
 * format: part of the panel's class names, which everything loaded in one music app shares.
 */
export async function wrap<T>(patch: Patch, root: string, format: string, files: string[], defines: (w: Wrapped) => string, build: (w: Wrapped) => Promise<T>) {
  const { lib, include, toCpp } = faustTools(root);
  const p = program(patch);
  if (!p.ok) throw new Error(p.problems.map((x) => x.message).join(' '));
  const name = slug(patch.name || 'patch', '-') || 'patch', shown = (patch.name || 'Patch').replace(/[:\x00-\x1f]/g, ' ').trim() || 'Patch';
  const work = await mkdtemp(join(tmpdir(), 'faust-blocks-'));
  try {
    const w: Wrapped = {
      program: p, name, shown, id: format + name.replaceAll('-', '_'), work,
      // Everything but the entry point stays hidden: two of these plugins can share one process.
      flags: [...UNIVERSAL, '-fno-finite-math-only', '-fvisibility=hidden', '-fvisibility-inlines-hidden', '-fobjc-arc', '-DFAUSTFLOAT=float', '-I', work, '-I', include, '-I', lib],
    };
    await writeFile(join(work, 'voice.dsp'), p.source);
    await toCpp(work, 'mydsp', 'minimal-effect.cpp', 'voice.dsp', 'voice.h');
    if (p.poly) {
      await writeFile(join(work, 'effect.dsp'), effectOf(p.source));
      await toCpp(work, 'effect', 'minimal-effect.cpp', 'effect.dsp', 'effect.h');
    }
    await writeFile(join(work, 'config.h'), `#pragma once
#define POLY ${+p.poly}
#define USES_INPUT ${+p.usesInput}
#define PANEL_ID ${w.id}
#define PANEL_TITLE ${utf8(shown)}
${defines(w)}
#include "panel.h"
static const Knob PARAMS[] = {
${p.knobs.map((k) => `  { ${c(k.name)}, ${c(title(k))}, ${utf8(k.label)}, ${num(k.min)}, ${num(k.max)}, ${num(k.value)}, kAudioUnitParameterUnit_${k.unit ? UNITS[k.unit] ?? 'CustomUnit' : 'Generic'}, ${c(k.unit ?? '')}, ${!!k.log} },\n`).join('')}  { "", "", "", 0, 0, 0, kAudioUnitParameterUnit_Generic, "", false } };
${p.cards.map((b, i) => `static const int CARD${i}[] = { ${[...b.knobs, -1].join(', ')} };\n`).join('')}static const Card CARDS[] = {
${p.cards.map((b, i) => `  { ${utf8(b.title)}, ${COLORS[BLOCKS[b.type].group]}, ${c(icon(b))}, CARD${i}, ${b.type === 'adsr' && b.knobs.length === 4} },\n`).join('')}  { "", 0, "", nullptr, false } };
`);
    for (const f of ['synth.h', 'panel.h', 'panel.mm', ...files]) await cp(join(root, 'server/cpp', f), join(work, f));
    return await build(w);
  } finally { await rm(work, { recursive: true, force: true }); }
}

/** 128 bits that follow from a name and never change for it. */
export const hash128 = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 32);
