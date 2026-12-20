import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { IncomingMessage } from 'node:http';
import type { Plugin } from 'vite';
import { buildMax } from './max.ts';
import { buildAU, installAU } from './au.ts';
import { buildVST3, installVST3 } from './vst3.ts';

/** These endpoints run a compiler, so only this app's own page may call them, never another website. */
const ours = (req: IncomingMessage) => {
  const host = req.headers.host ?? '';
  return /^(localhost|127\.0\.0\.1|\[::1\]):\d+$/.test(host) && req.headers.origin === `http://${host}` && req.headers['content-type'] === 'application/json' && req.method === 'POST';
};
const body = async (req: IncomingMessage) => {
  const parts: Buffer[] = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > 5e6) throw new Error('Patch is too large.'); parts.push(c); }
  return JSON.parse(Buffer.concat(parts).toString('utf8'));
};

export const exporter = (root: string): Plugin => ({
  name: 'faust-blocks-export',
  configureServer(server) {
    server.middlewares.use('/api', async (req, res) => {
      const send = (status: number, data: unknown) => { res.statusCode = status; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(data)); };
      if (!ours(req)) return send(403, { error: 'Not allowed.' });
      try {
        const data = await body(req);
        if (req.url === '/max') { const { dir: _d, ...r } = await buildMax(data, root); return send(200, r); }
        if (req.url === '/au') { const { dir: _d, ...r } = await buildAU(data, root); return send(200, r); }
        if (req.url === '/vst3') { const { dir: _d, ...r } = await buildVST3(data, root); return send(200, r); }
        if (req.url === '/au/install') { await installAU(String(data.name), root); return send(200, {}); }
        if (req.url === '/vst3/install') { await installVST3(String(data.name), root); return send(200, {}); }
        if (req.url === '/reveal') {
          const dir = join(root, 'exports', ['au', 'vst3'].find((k) => k === data.kind) ?? 'max', String(data.name));
          if (!/^[a-z0-9-]+$/.test(String(data.name)) || !existsSync(dir)) return send(404, { error: 'That export is no longer there.' });
          execFile('open', [dir]);
          return send(200, {});
        }
        send(404, { error: 'Unknown request.' });
      } catch (e) { send(500, { error: (e as Error).message }); }
    });
  },
});
