// Builds a native Max external with the desktop Faust compiler and Apple's clang.
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Patch } from '../src/compile.ts';
import { program, slug } from '../src/export.ts';
import { withDesign } from '../src/origin.ts';
import { maxpat } from '../src/maxpat.ts';
import { UNIVERSAL, effectOf, faustTools, replaceBundle, sh } from './native.ts';

/** Max's own MSP objects, so "Delay" does not become a second delay~. */
const isMaxObject = (name: string) => ['Max.app', 'Max 2.app'].some((a) => existsSync(`/Applications/${a}/Contents/Resources/C74/docs/refpages/msp-ref/${name}~.maxref.xml`));

export async function buildMax(patch: Patch, root: string) {
  const { lib, include, toCpp } = faustTools(root), sdk = join(root, 'tools/max-sdk-base/c74support');
  if (!existsSync(sdk)) throw new Error('The Max SDK is missing from the tools folder.');
  const p = program(patch);
  if (!p.ok) throw new Error(p.problems.map((x) => x.message).join(' '));
  let name = slug(patch.name || 'patch', '-') || 'patch';
  if (/^\d/.test(name)) name = `patch-${name}`;
  if (isMaxObject(name)) name += '-fb';

  const work = await mkdtemp(join(tmpdir(), 'faust-blocks-'));
  try {
    await writeFile(join(work, `${name}.dsp`), p.source);
    await toCpp(work, 'mydsp', 'max-msp/max-msp64.cpp', `${name}.dsp`, 'main.cpp');
    const defs = [`-DFAUST_FILE_NAME="${name}.dsp"`, '-DFAUSTFLOAT=double'];
    if (p.poly) {
      await writeFile(join(work, 'effect.dsp'), effectOf(p.source));
      await toCpp(work, 'effect', 'minimal-effect.cpp', 'effect.dsp', 'effect.h');
      defs.push('-DPOLY2', '-DMIDICTRL', '-DNVOICES=8');
    }
    const bundle = `${name}~.mxo`, bin = join(bundle, 'Contents/MacOS', `${name}~`);
    await mkdir(join(work, bundle, 'Contents/MacOS'), { recursive: true });
    await sh('clang++', [...UNIVERSAL, ...defs,
      '-I', work, '-I', include, '-I', lib, '-I', join(sdk, 'max-includes'), '-I', join(sdk, 'msp-includes'), '-F', join(sdk, 'max-includes'), '-F', join(sdk, 'msp-includes'),
      '-framework', 'Carbon', '-framework', 'MaxAudioAPI', '-undefined', 'dynamic_lookup', '-bundle', 'main.cpp', '-o', bin], work);
    const id = `org.faustblocks.${name}`;
    await writeFile(join(work, bundle, 'Contents/Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>${name}~</string>
<key>CFBundleIdentifier</key><string>${id}</string>
<key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
<key>CFBundleName</key><string>${name}~</string>
<key>CFBundlePackageType</key><string>iLaX</string>
<key>CFBundleSignature</key><string>max2</string>
<key>CFBundleVersion</key><string>1.0.0</string>
<key>CFBundleShortVersionString</key><string>1.0.0</string>
</dict></plist>
`);
    await writeFile(join(work, bundle, 'Contents/PkgInfo'), 'iLaXmax2');
    await sh('codesign', ['--force', '--sign', '-', bundle], work);

    const dir = join(root, 'exports/max', name);
    await mkdir(dir, { recursive: true });
    await replaceBundle(join(work, bundle), join(dir, bundle));
    await writeFile(join(dir, `${name}.dsp`), withDesign(p.source, patch));
    await writeFile(join(dir, `${name}-demo.maxpat`), maxpat(name, p));
    return { name, dir, knobs: p.knobs, warnings: p.warnings, poly: p.poly, usesInput: p.usesInput };
  } finally { await rm(work, { recursive: true, force: true }); }
}
