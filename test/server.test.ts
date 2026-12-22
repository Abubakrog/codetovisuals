import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { after, before, test } from 'node:test';

// A stand-in for the Claude API that records the request and streams a fixed reply.
let seen: any, seenHeaders: http.IncomingHttpHeaders, mode = 'ok';
const api = http.createServer(async (req, res) => {
  let b = ''; for await (const c of req) b += c;
  seen = JSON.parse(b); seenHeaders = req.headers;
  if (mode === 'auth') { res.writeHead(401, { 'Content-Type': 'application/json' }); return res.end('{"type":"error","error":{"type":"authentication_error","message":"bad"}}'); }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const ev = (type: string, d: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`);
  ev('message_start', { message: { id: 'm', type: 'message', role: 'assistant', model: seen.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } });
  ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
  for (const text of ['Hello ', 'there']) ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text } });
  ev('content_block_stop', { index: 0 });
  ev('message_delta', { delta: { stop_reason: mode === 'refuse' ? 'refusal' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 3 } });
  ev('message_stop', {}); res.end();
});
const PORT = 5391, URL_ = `http://localhost:${PORT}`;
let app: ReturnType<typeof spawn>;
before(async () => {
  await new Promise<void>(r => api.listen(5392, '127.0.0.1', r));
  app = spawn(process.execPath, ['server/index.ts'], { env: { ...process.env, PORT: String(PORT), ANTHROPIC_API_KEY: 'test', ANTHROPIC_BASE_URL: 'http://127.0.0.1:5392' }, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise(r => app.stdout!.once('data', r));
});
after(() => { app.kill(); api.close(); api.closeAllConnections(); });

const post = (path: string, body: unknown, headers: Record<string, string> = {}) => fetch(URL_ + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
const ask = async () => (await (await post('/api/chat', { messages: [{ role: 'user', content: 'hi' }] })).text()).trim().split('\n').map(l => JSON.parse(l));

test('runs code over HTTP', async () => {
  const t = await (await post('/api/run', { lang: 'python', code: 'print(1)' })).json();
  assert.equal(t.steps.at(-1).out, '1\n');
});
test('other websites cannot run code', async () => {
  const run = { lang: 'python', code: 'print(1)' };
  assert.equal((await post('/api/run', run, { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await post('/api/run', run, { 'Content-Type': 'text/plain' })).status, 403);
  const status = await new Promise((r, no) => http.request({ agent: false, port: PORT, host: '127.0.0.1', path: '/api/run', method: 'POST', headers: { Host: 'evil.example', 'Content-Type': 'application/json' } }, x => { x.resume(); r(x.statusCode); }).on('error', no).end('{}'));
  assert.equal(status, 403);
});
test('bad requests are rejected', async () => {
  assert.equal((await post('/api/run', { lang: 'cobol', code: '' })).status, 400);
  assert.equal((await post('/api/chat', { messages: [{ role: 'system', content: 'x' }] })).status, 400);
});
test('assistant streams a reply', async () => {
  assert.deepEqual(await ask(), [{ text: 'Hello ' }, { text: 'there' }, { done: true }]);
  assert.equal(seen.model, 'claude-opus-5-6'); assert.equal(seen.fallbacks, 'default');
  assert.match(String(seenHeaders['anthropic-beta']), /server-side-fallback/);
});
test('assistant reports refusals and bad keys', async () => {
  mode = 'refuse'; assert.equal((await ask()).at(-1).error, 'refusal');
  mode = 'auth'; assert.equal((await ask()).at(-1).error, 'auth');
});
