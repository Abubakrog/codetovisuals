import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Step, Trace } from '../../src/types.ts';
import { LIMITS, assignIds, cleanEnv, killTree } from '../util.ts';

type Remote = { type: string; subtype?: string; objectId?: string; value?: unknown; unserializableValue?: string; description?: string };
type CallFrame = {
  functionName: string;
  functionLocation?: { lineNumber: number; columnNumber: number };
  location: { scriptId: string; lineNumber: number };
  scopeChain: { type: string; object: Remote }[];
  this: Remote;
  returnValue?: Remote;
};

/** Steps a program running in a separate Node process through the V8 inspector. */
export async function traceJs(dir: string, file: string, stdin: string, signal: AbortSignal): Promise<Trace> {
  const preload = path.join(import.meta.dirname, 'preload.cjs');
  const p = spawn(process.execPath, ['--no-warnings', '--stack-size=400', '--max-old-space-size=256', '--inspect-brk=127.0.0.1:0', '--require', preload, file], {
    cwd: dir, env: cleanEnv(), windowsHide: true,
  });
  const steps: Step[] = [];
  let error: Trace['error'] = null, truncated: Trace['truncated'] = null, tail = '', stderr = '';
  p.stdin.on('error', () => {});
  p.stdin.end(stdin);
  let rest = '';
  p.stdout.setEncoding('utf8').on('data', d => { if (rest.length < LIMITS.output) rest += d; });
  const closed = new Promise<void>(r => p.on('close', () => r()));

  let ws: WebSocket | undefined;
  let finish!: () => void;
  const done = new Promise<void>(r => { finish = r; });
  const timer = setTimeout(() => { truncated = 'time'; finish(); }, LIMITS.seconds * 1000);
  signal.addEventListener('abort', () => finish());
  p.on('close', () => finish());

  const url = await new Promise<string | null>(resolve => {
    p.stderr.setEncoding('utf8').on('data', d => {
      stderr += d;
      const m = /ws:\/\/\S+/.exec(stderr);
      if (m) resolve(m[0]);
    });
    p.on('close', () => resolve(null));
    p.on('error', () => resolve(null));
  });

  if (url) {
    const sock = ws = new WebSocket(url);
    let seq = 0;
    const waiting = new Map<number, (r: any) => void>();
    const send = (method: string, params: object = {}): Promise<any> => new Promise(res => {
      if (sock.readyState !== WebSocket.OPEN) return res({});
      waiting.set(++seq, res);
      sock.send(JSON.stringify({ id: seq, method, params }));
    });
    let userScript = '';
    let started = false;
    sock.onclose = () => { for (const r of waiting.values()) r({}); finish(); };
    sock.onerror = () => finish();

    const onPaused = async (ev: { callFrames: CallFrame[]; reason: string; data?: Remote & { description?: string } }) => {
      const user = ev.callFrames.filter(f => f.location.scriptId === userScript);
      // Inside Node's own code: go straight back out to the user's, or run on to the next breakpoint.
      if (!user.length) { await send('Debugger.resume'); return; }
      if (ev.callFrames[0] !== user[0] && !ev.reason.includes('xception')) { await send('Debugger.stepOut'); return; }
      if (!started) {
        started = true;
        helper = (await send('Runtime.evaluate', { expression: 'globalThis.__ctv' })).result?.objectId ?? '';
        const { locations = [] } = await send('Debugger.getPossibleBreakpoints', { start: { scriptId: userScript, lineNumber: 0, columnNumber: 0 } });
        const seen = new Set<number>();
        for (const l of locations as { lineNumber: number }[]) if (!seen.has(l.lineNumber)) {
          seen.add(l.lineNumber);
          await send('Debugger.setBreakpoint', { location: { ...l, type: undefined } });
        }
      }
      const spec: [number, string][] = [], args: object[] = [];
      const add = (i: number, role: string, o: Remote) => {
        spec.push([i, role]);
        args.push(o.objectId ? { objectId: o.objectId } : o.unserializableValue ? { unserializableValue: o.unserializableValue } : { value: o.value });
      };
      const isMain = (f: CallFrame) => !f.functionName && (f.functionLocation?.lineNumber ?? 0) === 0 && (f.functionLocation?.columnNumber ?? 0) === 0;
      const frames = user.slice(0, 80).reverse().map(f => ({ f, name: isMain(f) ? 'main' : f.functionName || 'callback' }));
      if (frames[0].name !== 'main') frames.unshift({ f: user[user.length - 1], name: 'main' }); // async callback: still show module state
      frames.forEach(({ f, name }, i) => {
        const main = name === 'main', borrowed = main && !isMain(f);
        for (const s of [...f.scopeChain].reverse()) {
          if (borrowed ? ['closure', 'module', 'script'].includes(s.type) : ['local', 'block', 'catch', 'with', 'eval'].includes(s.type) || main && ['module', 'script'].includes(s.type)) add(i, 'scope', s.object);
        }
        if (!main && f.this?.type === 'object' && f.this.subtype !== 'null' && f.this.objectId) add(i, 'this', f.this);
      });
      const top = user[0];
      const isRet = !!top.returnValue && !isMain(top);
      if (isRet) add(frames.length - 1, 'ret', top.returnValue!);
      const r = await send('Runtime.callFunctionOn', {
        functionDeclaration: 'function(spec,...a){return this.snap(JSON.parse(spec),...a)}',
        objectId: helper, arguments: [{ value: JSON.stringify(spec) }, ...args], returnByValue: true,
      });
      const json = r.result?.value;
      if (typeof json === 'string') {
        const d = JSON.parse(json);
        const step: Step = {
          line: top.location.lineNumber + 1,
          event: isRet ? 'return' : 'line',
          frames: frames.map(({ f, name }, i) => ({ name, line: f.location.lineNumber + 1, vars: d.frames[i] ?? [], id: '' })),
          heap: d.heap, out: d.out,
        };
        if (isRet) step.ret = d.ret;
        if (ev.reason === 'exception' || ev.reason === 'promiseRejection') {
          step.event = 'exception';
          error = { kind: 'runtime', message: (ev.data?.description ?? String(ev.data?.value ?? 'Uncaught exception')).split('\n')[0], line: step.line };
        }
        const last = steps[steps.length - 1];
        const key = (s: Step) => JSON.stringify([s.line, s.event, s.frames, s.heap]);
        if (last && !step.out && key(last) === key(step)) { /* several stops on one line with no change */ }
        else steps.push(step);
        if (steps.length >= LIMITS.steps) { truncated = 'steps'; finish(); return; }
      }
      await send(error ? 'Debugger.resume' : 'Debugger.stepInto');
    };

    let helper = '';
    sock.onmessage = m => {
      const d = JSON.parse(String(m.data));
      if (d.id) { waiting.get(d.id)?.(d.result ?? {}); waiting.delete(d.id); return; }
      if (d.method === 'Debugger.scriptParsed' && path.basename(decodeURIComponent(d.params.url)) === file) userScript = d.params.scriptId;
      else if (d.method === 'Debugger.paused') void onPaused(d.params);
      else if (d.method === 'Runtime.exceptionThrown' && !error) {
        const x = d.params.exceptionDetails;
        error = { kind: steps.length ? 'runtime' : 'compile', message: (x.exception?.description ?? x.text).split('\n')[0], line: x.url?.includes(file) || x.scriptId === userScript ? x.lineNumber + 1 : null };
      } else if (d.method === 'Runtime.executionContextDestroyed') finish();
    };
    await new Promise(r => { sock.onopen = r; setTimeout(r, 3000); });
    await send('Runtime.enable');
    await send('Debugger.enable');
    await send('Debugger.setPauseOnExceptions', { state: 'uncaught' });
    await send('Runtime.runIfWaitingForDebugger');
    await done;
  }
  clearTimeout(timer);
  // Once the inspector disconnects the process exits and preload.cjs writes any remaining output.
  ws?.close();
  if (!truncated && !signal.aborted) await Promise.race([closed, new Promise(r => setTimeout(r, 800))]);
  killTree(p);
  if (!truncated) tail = rest;
  const known = error as Trace['error']; // assigned in callbacks, which the compiler cannot follow
  if (!steps.length && (!known || known.line === null)) {
    const m = new RegExp(file.replace('.', '\\.') + ':(\\d+)').exec(stderr);
    const msg = /^\s*((?:\w*Error|\w*Exception)\b.*)$/m.exec(stderr)?.[1];
    if (known) error = { ...known, line: m ? +m[1] : null };
    else if (msg) error = { kind: 'compile', message: msg, line: m ? +m[1] : null };
  }
  // Stripping TypeScript types appends lines; the final stop would otherwise point past the end of the file.
  const end = (await readFile(path.join(dir, file), 'utf8')).trimEnd().split('\n').length;
  for (const s of steps) { s.line = Math.min(s.line, end); for (const f of s.frames) f.line = Math.min(f.line, end); }
  assignIds(steps);
  return { steps, error, truncated, tail };
}
