import { spawn, type ChildProcess } from 'node:child_process';
import type { Frame, Step } from '../src/types.ts';

export const LIMITS = { steps: 1200, seconds: 12, /** GDB is slower per step. */ nativeSeconds: 30, output: 200_000 };

/** Environment for user programs: no credentials from the server's own environment. */
export function cleanEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env))
    if (!/ANTHROPIC|TOKEN|SECRET|API_?KEY|PASSWORD|CREDENTIAL|NODE_OPTIONS|FORCE_COLOR/i.test(k)) env[k] = v;
  env.NO_COLOR = '1';
  env.PYTHONIOENCODING = 'utf-8';
  return env;
}

export function killTree(p: ChildProcess) {
  if (p.exitCode !== null || !p.pid) return;
  if (process.platform === 'win32') spawn('taskkill', ['/pid', String(p.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => p.kill());
  else p.kill('SIGKILL');
}

export type RunResult = { code: number | null; out: string; err: string; timedOut: boolean; missing: boolean };

export function run(cmd: string, args: string[], opts: { cwd: string; input?: string; seconds: number; signal?: AbortSignal }): Promise<RunResult> {
  return new Promise(resolve => {
    const p = spawn(cmd, args, { cwd: opts.cwd, env: cleanEnv(), windowsHide: true });
    let out = '', err = '', timedOut = false, missing = false;
    const timer = setTimeout(() => { timedOut = true; killTree(p); }, opts.seconds * 1000);
    const abort = () => killTree(p);
    opts.signal?.addEventListener('abort', abort);
    p.stdout.setEncoding('utf8').on('data', d => { if (out.length < LIMITS.output) out += d; });
    p.stderr.setEncoding('utf8').on('data', d => { if (err.length < LIMITS.output) err += d; });
    p.stdin.on('error', () => {});
    p.stdin.end(opts.input ?? '');
    const end = (code: number | null) => {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', abort);
      resolve({ code, out, err, timedOut, missing });
    };
    p.on('error', e => { missing = (e as NodeJS.ErrnoException).code === 'ENOENT'; end(null); });
    p.on('close', end);
  });
}

/** Gives each function activation a stable id, for tracers that cannot provide one. */
export class Activations {
  private prev: { name: string; id: string }[] = [];
  private popped = false;
  private n = 0;
  assign(names: string[], event: Step['event']): string[] {
    const prev = this.popped ? this.prev.slice(0, -1) : this.prev;
    const now: typeof prev = [];
    for (let i = 0; i < names.length; i++) {
      const same = i < prev.length && prev[i].name === names[i] && now.length === i && (i === 0 || now[i - 1].id === prev[i - 1].id);
      now.push(same ? prev[i] : { name: names[i], id: 'a' + ++this.n });
    }
    this.prev = now;
    this.popped = event === 'return';
    return now.map(x => x.id);
  }
}

export function assignIds(steps: Step[]) {
  const act = new Activations();
  for (const s of steps) {
    const ids = act.assign(s.frames.map(f => f.name), s.event);
    s.frames.forEach((f: Frame, i) => { f.id = ids[i]; });
  }
}
