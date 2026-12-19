import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Plugin } from 'vite';

/** Writes licenses.txt into the built site: hosting it hands these packages on to every visitor. */
export const licenses = (root: string): Plugin => ({
  name: 'faust-blocks-licenses',
  apply: 'build',
  generateBundle() {
    const dirs = [...new Set(execFileSync('npm', ['ls', '--omit=dev', '--all', '--parseable'], { cwd: root, encoding: 'utf8' }).trim().split('\n').filter((l) => l.includes('node_modules'))
      // npm masks anything that looks like an ID in the paths it prints, so keep only the part inside the project.
      .map((l) => join(root, l.slice(l.indexOf('node_modules')))))].filter((d) => !d.includes('@types')).sort();
    const parts = dirs.map((dir) => {
      const { name, version, license } = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
      // Published from React's repository, but without a copy of its license.
      if (name === 'react-compiler-runtime') dir = join(root, 'node_modules/react');
      const file = readdirSync(dir).find((f) => /^(licen[sc]e|copying)/i.test(f));
      return `${name} ${version} (${license})\n\n${file ? readFileSync(join(dir, file), 'utf8').trim() : 'No license text is included in this package.'}`;
    });
    const faust = JSON.parse(readFileSync(join(root, 'node_modules/@grame/faustwasm/package.json'), 'utf8')).version;
    const intro = `Faust Blocks
Source: https://github.com/ascardoso/VisualDSP

${readFileSync(join(root, 'LICENSE'), 'utf8').trim()}

This site includes the packages below, unmodified.

The Faust compiler and libraries run in your browser through @grame/faustwasm ${faust}, under the LGPL 2.1.
Source of that package: https://github.com/grame-cncm/faustwasm
Source of the Faust compiler: https://github.com/grame-cncm/faust
Source of the Faust libraries, where each file states its own license: https://github.com/grame-cncm/faustlibraries
To use a different version, change it in package.json and build the project again.`;
    this.emitFile({ type: 'asset', fileName: 'licenses.txt', source: [intro, ...parts].join(`\n\n${'-'.repeat(72)}\n\n`) + '\n' });
  },
});
