// Builds an Audio Unit plugin with the desktop Faust compiler and Apple's clang.
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Patch } from '../src/compile.ts';
import { withDesign } from '../src/origin.ts';
import { replaceBundle, sh } from './native.ts';
import { wrap, xml, type Wrapped } from './wrap.ts';

const MAKER = 'FstB', BRAND = 'Faust Blocks';
const PLUGINS = join(homedir(), 'Library/Audio/Plug-Ins/Components');

/** Hosts identify a plugin by four letters, so they follow from the patch's name and never change for it. */
export function fourLetters(name: string) {
  let h = 2166136261;
  for (const c of name) h = Math.imul(h ^ c.codePointAt(0)!, 16777619) >>> 0;
  const abc = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let s = abc[h % 26].toUpperCase(); h = Math.floor(h / 26); // Apple keeps all-lowercase codes for itself
  for (let i = 0; i < 3; i++) { s += abc[h % 36]; h = Math.floor(h / 36); }
  return s;
}
const typeOf = ({ program: p }: Wrapped) => (p.poly ? (p.usesInput ? 'aumf' : 'aumu') : p.usesInput ? 'aufx' : 'aumu');

export async function buildAU(patch: Patch, root: string, outDir = join(root, 'exports/au')) {
  return wrap(patch, root, '', ['au.cpp', 'auview.mm'], (w) => `#define AU_TYPE '${typeOf(w)}'
#define AU_SUBTYPE '${fourLetters(w.name)}'
#define AU_MANUFACTURER '${MAKER}'
#define PANEL_CLASS "FaustBlocksFactory_${w.id}"`, async (w) => {
    const { program: p, name, shown, work, flags } = w, type = typeOf(w), subtype = fourLetters(name);
    const bundle = `${name}.component`;
    await mkdir(join(work, bundle, 'Contents/MacOS'), { recursive: true });
    await sh('clang++', [...flags, '-framework', 'AudioToolbox', '-framework', 'CoreFoundation', '-framework', 'Cocoa', '-bundle', 'au.cpp', 'auview.mm', 'panel.mm', '-o', join(bundle, 'Contents/MacOS', name)], work);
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
    await writeFile(join(dir, `${name}.dsp`), withDesign(p.source, patch));
    return { name, shown, dir, type, subtype, maker: MAKER, knobs: p.knobs, warnings: p.warnings, poly: p.poly, usesInput: p.usesInput };
  });
}

/** Puts a built plugin where music apps look for it: this user's own plug-in folder. */
export async function installAU(name: string, root: string) {
  const from = join(root, 'exports/au', name, `${name}.component`);
  if (!/^[a-z0-9-]+$/.test(name) || !existsSync(from)) throw new Error('That export is no longer there.');
  await mkdir(PLUGINS, { recursive: true });
  await replaceBundle(from, join(PLUGINS, `${name}.component`));
}
