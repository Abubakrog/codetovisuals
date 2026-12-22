import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import type { Lang } from '../src/types.ts';
import { chat, validChat } from './ai.ts';
import { trace } from './run.ts';

const ROOT = path.join(import.meta.dirname, '..');
const DIST = path.join(ROOT, 'dist');
const dev = process.argv.includes('--dev');
const PORT = Number(process.env.PORT ?? 5173);
const LANGS: Lang[] = ['python', 'javascript', 'typescript', 'java', 'cpp', 'c'];
const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.json': 'application/json' };

const json = (res: http.ServerResponse, code: number, body: unknown) => {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
};

async function body(req: http.IncomingMessage): Promise<any> {
  const parts: Buffer[] = [];
  let n = 0;
  for await (const c of req) {
    n += c.length;
    if (n > 4_000_000) throw new Error('too large');
    parts.push(c);
  }
  return JSON.parse(Buffer.concat(parts).toString('utf8'));
}

/**
 * This server runs code on the user's machine, so only pages it served itself may call it:
 * the Host check stops DNS rebinding and the Origin check stops other websites.
 */
function trusted(req: http.IncomingMessage): boolean {
  const host = req.headers.host ?? '';
  if (!/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host)) return false;
  const origin = req.headers.origin;
  return (!origin || origin === `http://${host}`) && /^application\/json\b/.test(req.headers['content-type'] ?? '');
}

const vite = dev ? await (await import('vite')).createServer({ root: ROOT, server: { middlewareMode: true, ws: { port: PORT + 1 } }, appType: 'spa' }) : null;

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (url.pathname.startsWith('/api/')) {
    if (req.method !== 'POST' || !trusted(req)) return json(res, 403, { error: 'Forbidden' });
    let b;
    try { b = await body(req); } catch { return json(res, 400, { error: 'Bad request' }); }
    if (url.pathname === '/api/run') {
      if (!LANGS.includes(b.lang) || typeof b.code !== 'string' || typeof (b.stdin ?? '') !== 'string') return json(res, 400, { error: 'Bad request' });
      const ctl = new AbortController();
      res.on('close', () => ctl.abort());
      try { return json(res, 200, await trace(b.lang, b.code, b.stdin ?? '', ctl.signal)); }
      catch (e) { console.error(e); return json(res, 500, { error: 'The tracer failed: ' + (e as Error).message }); }
    }
    if (url.pathname === '/api/chat') return validChat(b.messages) ? chat(b.messages, res) : json(res, 400, { error: 'Bad request' });
    return json(res, 404, { error: 'Not found' });
  }
  if (vite) return vite.middlewares(req, res);
  let file = DIST;
  try { file = path.normalize(path.join(DIST, decodeURIComponent(url.pathname))); } catch { /* malformed escape: serve the app */ }
  if (!file.startsWith(DIST + path.sep) || !(await stat(file).catch(() => null))?.isFile()) file = path.join(DIST, 'index.html');
  if (!await stat(file).catch(() => null)) { res.writeHead(503); return res.end('Run "npm run build" first.'); }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream' });
  createReadStream(file).pipe(res);
});

server.on('error', (e: NodeJS.ErrnoException) => {
  console.error(e.code === 'EADDRINUSE' ? `Port ${PORT} is in use. Start with another one, for example PORT=5200.` : e);
  process.exit(1);
});
// Loopback only: this must never be reachable from the network.
server.listen(PORT, '127.0.0.1', () => console.log(`Code to Visual is running at http://localhost:${PORT}`));
