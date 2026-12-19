// What every native export shares: running tools, calling the desktop Faust compiler, replacing a finished bundle.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
export const sh = async (cmd: string, args: string[], cwd?: string) => {
  try { return (await run(cmd, args, { cwd, maxBuffer: 1 << 26 })).stdout; }
  catch (e) { throw new Error(((e as { stderr?: string }).stderr || String(e)).trim().slice(0, 2000)); }
};

export const UNIVERSAL = ['-std=c++17', '-O3', '-ffast-math', '-w', '-fbracket-depth=1024', '-arch', 'arm64', '-arch', 'x86_64', '-mmacosx-version-min=11.0'];

export function faustTools(root: string) {
  const faust = join(root, 'tools/faust'), lib = join(faust, 'share/faust');
  if (!existsSync(join(faust, 'bin/faust'))) throw new Error('The desktop Faust compiler is missing from the tools folder.');
  return {
    lib, include: join(faust, 'include'),
    toCpp: (work: string, cls: string, arch: string, dsp: string, out: string) => sh(join(faust, 'bin/faust'), ['-I', lib, '-A', lib, '-lang', 'cpp', '-double', '-i', '-cn', cls, '-a', join(lib, arch), dsp, '-o', out], work),
  };
}
/** Voices and the shared part after Voice Mix are two programs in one source. */
export const effectOf = (source: string) => source.replace('\nprocess = voice;', '\nprocess = effect;');

/** Copies first and swaps last, so a failure never leaves a half-written bundle. */
export async function replaceBundle(from: string, to: string) {
  await rm(`${to}.new`, { recursive: true, force: true });
  await cp(from, `${to}.new`, { recursive: true });
  await rm(to, { recursive: true, force: true });
  await rename(`${to}.new`, to);
}
