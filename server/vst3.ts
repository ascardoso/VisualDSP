// Builds a VST3 plugin with the desktop Faust compiler, Steinberg's VST3 SDK and Apple's clang.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { cp, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { availableParallelism, homedir } from 'node:os';
import { join } from 'node:path';
import type { Patch } from '../src/compile.ts';
import { withDesign } from '../src/origin.ts';
import { replaceBundle, sh } from './native.ts';
import { hash128, wrap, xml } from './wrap.ts';

const PLUGINS = join(homedir(), 'Library/Audio/Plug-Ins/VST3'), VERSION = '1.0.0';
const SDK_FLAGS = ['-std=c++17', '-O2', '-w', '-DRELEASE=1', '-DNDEBUG=1', '-fvisibility=hidden', '-fvisibility-inlines-hidden', '-arch', 'arm64', '-arch', 'x86_64', '-mmacosx-version-min=11.0'];
const FRAMEWORKS = ['Cocoa', 'AudioToolbox', 'CoreAudio'].flatMap((f) => ['-framework', f]);

/** Hosts know a plugin by these numbers, so they follow from the patch's name and never change for it. */
const uid = (what: string, name: string) => hash128(`faust-blocks vst3 ${what} ${name}`).match(/.{8}/g)!.map((x) => `0x${x}`).join(', ');

// The SDK's list of plugins holds plain letters only. The panel still shows every accent.
const plain = (s: string) => s.normalize('NFKD').replace(/[^\x20-\x7e]/g, '').trim().slice(0, 60);

let building: Promise<string> | undefined;
/** The SDK's own code and its validator, compiled the first time they are needed and kept in the tools folder. */
export const vst3Kit = (root: string) => (building ??= buildKit(root).catch((e) => { building = undefined; throw e; }));
async function buildKit(root: string) {
  const sdk = join(root, 'tools/vst3sdk'), kit = join(root, 'tools/vst3-kit');
  if (!existsSync(join(sdk, 'public.sdk/source/main/macmain.cpp'))) throw new Error('The VST3 SDK is missing from the tools folder. The README says where to put it.');
  if (existsSync(kit)) return kit;
  const within = (dir: string, want: (f: string) => boolean) => readdirSync(join(sdk, dir)).filter((f) => f.endsWith('.cpp') && want(f)).map((f) => `${dir}/${f}`), S = 'public.sdk/source/';
  const library = [
    ...['base/source', 'base/thread/source', 'pluginterfaces/base'].flatMap((d) => within(d, () => true)),
    ...['commoniids.cpp', 'commonstringconvert.cpp', 'memorystream.cpp', 'openurl.cpp', 'pluginview.cpp', 'readfile.cpp', 'threadchecker_mac.mm'].map((f) => `${S}common/${f}`),
    ...within(`${S}vst`, (f) => f.startsWith('vst') && !/vstgui|singlecomponent/.test(f)), ...within(`${S}vst/utility`, (f) => f !== 'testing.cpp'),
    `${S}main/pluginfactory.cpp`, `${S}main/moduleinit.cpp`,
  ];
  const hosting = [...within(`${S}vst/hosting`, (f) => !/win32|linux/.test(f)), `${S}vst/hosting/module_mac.mm`];
  const validator = 'public.sdk/samples/vst-hosting/validator';
  // The SDK lists the validator's files in its CMake recipe.
  const checks = [...readFileSync(join(sdk, validator, 'CMakeLists.txt'), 'utf8').split('if(SMTG_MAC)')[0].matchAll(/(\S+\.cpp)/g)]
    .map((m) => (m[1].startsWith('$') ? m[1].replace('${SDK_ROOT}/', '') : `${validator}/${m[1]}`)).filter((f) => !library.includes(f) && !hosting.includes(f));

  const tmp = await mkdtemp(`${kit}-`);
  try {
    const object = (f: string) => join(tmp, `${f.replace(/\W/g, '_')}.o`), main = `${S}main/macmain.cpp`, todo = [main, ...library, ...hosting, ...checks];
    await Promise.all(Array.from({ length: availableParallelism() }, async () => {
      for (let f; (f = todo.pop());) await sh('clang++', [...SDK_FLAGS, ...(f.endsWith('.mm') ? ['-fobjc-arc'] : []), '-I', sdk, '-c', join(sdk, f), '-o', object(f)]);
    }));
    await mkdir(join(tmp, 'kit'));
    await sh('libtool', ['-static', '-no_warning_for_no_symbols', '-o', join(tmp, 'kit/sdk.a'), ...library.map(object)]);
    await sh('libtool', ['-static', '-no_warning_for_no_symbols', '-o', join(tmp, 'kit/hosting.a'), ...hosting.map(object)]);
    await cp(object(main), join(tmp, 'kit/main.o'));
    await sh('clang++', ['-arch', 'arm64', '-arch', 'x86_64', '-mmacosx-version-min=11.0', ...checks.map(object), join(tmp, 'kit/hosting.a'), join(tmp, 'kit/sdk.a'), ...FRAMEWORKS, '-o', join(tmp, 'kit/validator')]);
    await rename(join(tmp, 'kit'), kit);
    return kit;
  } finally { await rm(tmp, { recursive: true, force: true }); }
}

export async function buildVST3(patch: Patch, root: string, outDir = join(root, 'exports/vst3')) {
  const kit = await vst3Kit(root), sdk = join(root, 'tools/vst3sdk');
  return wrap(patch, root, 'vst3_', ['vst3.mm'], ({ name, shown }) => `#define VST3_PROCESSOR ${uid('processor', name)}
#define VST3_CONTROLLER ${uid('controller', name)}
#define VST3_NAME ${JSON.stringify(plain(shown) || name)}
#define VST3_VERSION "${VERSION}"`, async ({ program: p, name, shown, work, flags }) => {
    const bundle = `${name}.vst3`, contents = join(work, bundle, 'Contents');
    await mkdir(join(contents, 'MacOS'), { recursive: true }); await mkdir(join(contents, 'Resources'));
    await sh('clang++', [...flags, '-DRELEASE=1', '-DNDEBUG=1', '-I', sdk, ...FRAMEWORKS, '-bundle', '-Wl,-exported_symbols_list', `-Wl,${join(sdk, 'public.sdk/source/main/macexport.exp')}`,
      'vst3.mm', 'panel.mm', join(kit, 'main.o'), join(kit, 'sdk.a'), '-o', join(contents, 'MacOS', name)], work);
    await writeFile(join(contents, 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>${name}</string>
<key>CFBundleIdentifier</key><string>org.faustblocks.vst3.${name}</string>
<key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
<key>CFBundleName</key><string>${xml(shown)}</string>
<key>CFBundlePackageType</key><string>BNDL</string>
<key>CFBundleSignature</key><string>????</string>
<key>CFBundleVersion</key><string>${VERSION}</string>
<key>CFBundleShortVersionString</key><string>${VERSION}</string>
</dict></plist>
`);
    await writeFile(join(contents, 'PkgInfo'), 'BNDL????');
    // The plugin contains the SDK's code, and its license asks to travel along.
    await cp(join(sdk, 'LICENSE.txt'), join(contents, 'Resources/VST3 SDK license.txt'));
    await sh('codesign', ['--force', '--sign', '-', bundle], work);
    const checks = Number(/Result: (\d+) tests passed, 0 tests failed/.exec(await sh(join(kit, 'validator'), [join(work, bundle)]))?.[1]);
    if (!checks) throw new Error("The plugin did not pass Steinberg's validator.");
    const dir = join(outDir, name);
    await mkdir(dir, { recursive: true });
    await replaceBundle(join(work, bundle), join(dir, bundle));
    await writeFile(join(dir, `${name}.dsp`), withDesign(p.source, patch));
    return { name, shown, dir, type: p.poly || !p.usesInput ? 'instrument' : 'effect', checks, knobs: p.knobs, warnings: p.warnings, poly: p.poly, usesInput: p.usesInput };
  });
}

/** Puts a built plugin where music apps look for it: this user's own plug-in folder. */
export async function installVST3(name: string, root: string) {
  const from = join(root, 'exports/vst3', name, `${name}.vst3`);
  if (!/^[a-z0-9-]+$/.test(name) || !existsSync(from)) throw new Error('That export is no longer there.');
  await mkdir(PLUGINS, { recursive: true });
  await replaceBundle(from, join(PLUGINS, `${name}.vst3`));
}
