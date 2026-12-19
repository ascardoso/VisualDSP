// Builds an Audio Unit plugin with the desktop Faust compiler and Apple's clang.
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Patch } from '../src/compile.ts';
import { program, slug, type OutKnob } from '../src/export.ts';
import { UNIVERSAL, effectOf, faustTools, replaceBundle, sh } from './native.ts';

const MAKER = 'FstB', BRAND = 'Faust Blocks';
const PLUGINS = join(homedir(), 'Library/Audio/Plug-Ins/Components');
const UNITS: Record<string, string> = { Hz: 'Hertz', s: 'Seconds', ms: 'Milliseconds' };

/** Hosts identify a plugin by four letters, so they follow from the patch's name and never change for it. */
export function fourLetters(name: string) {
  let h = 2166136261;
  for (const c of name) h = Math.imul(h ^ c.codePointAt(0)!, 16777619) >>> 0;
  const abc = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let s = abc[h % 26].toUpperCase(); h = Math.floor(h / 26); // Apple keeps all-lowercase codes for itself
  for (let i = 0; i < 3; i++) { s += abc[h % 36]; h = Math.floor(h / 36); }
  return s;
}
const c = (s: string) => JSON.stringify(s.replace(/[^\x20-\x7e]/g, '')), xml = (s: string) => s.replace(/[&<>]/g, (x) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[x]!);
const num = (v: number) => { const s = String(Number(v.toPrecision(9))); return `${/[.e]/.test(s) ? s : `${s}.0`}f`; };
const title = (k: OutKnob) => { const s = k.name.replace(/_/g, ' '); return s[0].toUpperCase() + s.slice(1); };

export async function buildAU(patch: Patch, root: string, outDir = join(root, 'exports/au')) {
  const { lib, include, toCpp } = faustTools(root);
  const p = program(patch);
  if (!p.ok) throw new Error(p.problems.map((x) => x.message).join(' '));
  const name = slug(patch.name || 'patch', '-') || 'patch', shown = (patch.name || 'Patch').replace(/[:\x00-\x1f]/g, ' ').trim() || 'Patch';
  const type = p.poly ? (p.usesInput ? 'aumf' : 'aumu') : p.usesInput ? 'aufx' : 'aumu', subtype = fourLetters(name);

  const work = await mkdtemp(join(tmpdir(), 'faust-blocks-'));
  try {
    await writeFile(join(work, 'voice.dsp'), p.source);
    await toCpp(work, 'mydsp', 'minimal-effect.cpp', 'voice.dsp', 'voice.h');
    if (p.poly) {
      await writeFile(join(work, 'effect.dsp'), effectOf(p.source));
      await toCpp(work, 'effect', 'minimal-effect.cpp', 'effect.dsp', 'effect.h');
    }
    await writeFile(join(work, 'config.h'), `#pragma once
#define POLY ${+p.poly}
#define USES_INPUT ${+p.usesInput}
#define AU_TYPE '${type}'
#define AU_SUBTYPE '${subtype}'
#define AU_MANUFACTURER '${MAKER}'
struct Knob { const char* name; const char* label; float min, max, value; AudioUnitParameterUnit unit; const char* unitName; bool log; };
static const Knob PARAMS[] = {
${p.knobs.map((k) => `  { ${c(k.name)}, ${c(title(k))}, ${num(k.min)}, ${num(k.max)}, ${num(k.value)}, kAudioUnitParameterUnit_${k.unit ? UNITS[k.unit] ?? 'CustomUnit' : 'Generic'}, ${c(k.unit ?? '')}, ${!!k.log} },\n`).join('')}  { "", "", 0, 0, 0, kAudioUnitParameterUnit_Generic, "", false } };
`);
    await cp(join(root, 'server/au/au.cpp'), join(work, 'au.cpp'));
    const bundle = `${name}.component`;
    await mkdir(join(work, bundle, 'Contents/MacOS'), { recursive: true });
    // Everything but the entry point stays hidden: two of these plugins can share one process.
    await sh('clang++', [...UNIVERSAL, '-fno-finite-math-only', '-fvisibility=hidden', '-fvisibility-inlines-hidden', '-DFAUSTFLOAT=float', '-I', work, '-I', include, '-I', lib,
      '-framework', 'AudioToolbox', '-framework', 'CoreFoundation', '-bundle', 'au.cpp', '-o', join(bundle, 'Contents/MacOS', name)], work);
    await writeFile(join(work, bundle, 'Contents/Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>${name}</string>
<key>CFBundleIdentifier</key><string>org.faustblocks.au.${name}</string>
<key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
<key>CFBundleName</key><string>${xml(shown)}</string>
<key>CFBundlePackageType</key><string>BNDL</string>
<key>CFBundleVersion</key><string>1.0.0</string>
<key>CFBundleShortVersionString</key><string>1.0.0</string>
<key>AudioComponents</key><array><dict>
<key>type</key><string>${type}</string>
<key>subtype</key><string>${subtype}</string>
<key>manufacturer</key><string>${MAKER}</string>
<key>name</key><string>${BRAND}: ${xml(shown)}</string>
<key>description</key><string>${xml(shown)}, made with ${BRAND}</string>
<key>version</key><integer>65536</integer>
<key>factoryFunction</key><string>FaustBlocksFactory</string>
<key>sandboxSafe</key><true/>
</dict></array>
</dict></plist>
`);
    await sh('codesign', ['--force', '--sign', '-', bundle], work);
    const dir = join(outDir, name);
    await mkdir(dir, { recursive: true });
    await replaceBundle(join(work, bundle), join(dir, bundle));
    await writeFile(join(dir, `${name}.dsp`), p.source);
    return { name, shown, dir, type, subtype, maker: MAKER, knobs: p.knobs, warnings: p.warnings, poly: p.poly, usesInput: p.usesInput };
  } finally { await rm(work, { recursive: true, force: true }); }
}

/** Puts a built plugin where music apps look for it: this user's own plug-in folder. */
export async function installAU(name: string, root: string) {
  const from = join(root, 'exports/au', name, `${name}.component`);
  if (!/^[a-z0-9-]+$/.test(name) || !existsSync(from)) throw new Error('That export is no longer there.');
  await mkdir(PLUGINS, { recursive: true });
  await replaceBundle(from, join(PLUGINS, `${name}.component`));
}
