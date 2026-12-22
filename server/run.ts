import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Lang, Trace, TraceError } from '../src/types.ts';
import { traceCpp } from './tracers/cpp.ts';
import { traceJs } from './tracers/js.ts';
import { LIMITS, assignIds, run } from './util.ts';

const HERE = path.join(import.meta.dirname, 'tracers');
const CACHE = path.join(import.meta.dirname, '..', '.cache');
const fail = (error: TraceError): Trace => ({ steps: [], error, truncated: null, tail: '' });
const missing = (what: string, hint: string) => fail({ kind: 'setup', message: `${what} was not found on this computer. ${hint}` });

export async function trace(lang: Lang, code: string, stdin: string, signal: AbortSignal): Promise<Trace> {
  const t0 = performance.now();
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ctv-'));
  try {
    const t = await dispatch(lang, code, stdin, dir, signal);
    t.ms = Math.round(performance.now() - t0);
    return t;
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 120 }).catch(() => {});
  }
}

function dispatch(lang: Lang, code: string, stdin: string, dir: string, signal: AbortSignal): Promise<Trace> {
  switch (lang) {
    case 'python': return python(code, stdin, dir, signal);
    case 'java': return java(code, stdin, dir, signal);
    case 'cpp': case 'c': return traceCpp(lang, code, stdin, dir, signal);
    case 'javascript': case 'typescript': {
      const file = lang === 'javascript' ? 'main.js' : 'main.ts';
      return Promise.all([writeFile(path.join(dir, file), code), writeFile(path.join(dir, 'package.json'), '{}')]).then(() => traceJs(dir, file, stdin, signal));
    }
  }
}

async function readTrace(file: string, r: { err: string; timedOut: boolean }): Promise<Trace> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as Trace;
  } catch {
    if (r.timedOut) return { ...fail({ kind: 'runtime', message: `Stopped after ${LIMITS.seconds} seconds.` }), truncated: 'time' };
    return fail({ kind: 'runtime', message: r.err.trim().split('\n').slice(-3).join('\n') || 'The program ended before it could be traced.' });
  }
}

async function python(code: string, stdin: string, dir: string, signal: AbortSignal): Promise<Trace> {
  const src = path.join(dir, 'main.py'), out = path.join(dir, 'trace.json');
  await writeFile(src, code);
  const args = ['-X', 'utf8', path.join(HERE, 'tracer.py'), src, out, String(LIMITS.steps), String(LIMITS.seconds)];
  for (const cmd of process.platform === 'win32' ? ['python', 'py'] : ['python3', 'python']) {
    const r = await run(cmd, args, { cwd: dir, input: stdin, seconds: LIMITS.seconds + 3, signal });
    if (!r.missing) return readTrace(out, r);
  }
  return missing('Python', 'Install it from python.org and make sure "python" is on your PATH.');
}

let javaTracer: Promise<string> | undefined;
/** Compiles the JDI tracer once and reuses it until its source changes. */
function buildJavaTracer(): Promise<string> {
  return javaTracer ??= (async () => {
    const src = path.join(HERE, 'Tracer.java'), dest = path.join(CACHE, 'java');
    const [a, b] = await Promise.all([stat(src), stat(path.join(dest, 'Tracer.class')).catch(() => null)]);
    if (!b || b.mtimeMs < a.mtimeMs) {
      await mkdir(dest, { recursive: true });
      const r = await run('javac', ['-encoding', 'UTF-8', '--add-modules', 'jdk.jdi', '-d', dest, src], { cwd: dest, seconds: 60 });
      if (r.code !== 0) { javaTracer = undefined; throw new Error(r.missing ? 'missing' : r.err); }
    }
    return dest;
  })();
}

async function java(code: string, stdin: string, dir: string, signal: AbortSignal): Promise<Trace> {
  const name = /public\s+(?:(?:final|abstract)\s+)*(?:class|record|interface|enum)\s+(\w+)/.exec(code)?.[1] ?? 'Main';
  await writeFile(path.join(dir, name + '.java'), code);
  const classes = path.join(dir, 'out');
  await mkdir(classes);
  let tracer: string, c;
  try {
    [tracer, c] = await Promise.all([
      buildJavaTracer(),
      run('javac', ['-g', '-encoding', 'UTF-8', '-Xlint:none', '-d', classes, name + '.java'], { cwd: dir, seconds: 60, signal }),
    ]);
  } catch (e) {
    if ((e as Error).message === 'missing') return missing('The Java compiler (javac)', 'Install a JDK, version 17 or newer.');
    return fail({ kind: 'setup', message: 'The Java tracer could not be built: ' + (e as Error).message });
  }
  if (c.code !== 0) {
    const m = /\.java:(\d+): (?:error: )?(.*)/.exec(c.err);
    return fail({ kind: 'compile', message: m ? m[2] : c.err.trim() || 'Compilation failed.', line: m ? +m[1] : null });
  }
  // The class that declares main
  let main = name;
  const at = code.search(/static\s+(?:final\s+)?void\s+main\s*\(/);
  if (at < 0) return fail({ kind: 'compile', message: 'No "public static void main(String[] args)" method was found.' });
  for (const m of code.slice(0, at).matchAll(/^(?:public\s+|final\s+|abstract\s+)*(?:class|record|enum|interface)\s+(\w+)/gm)) main = m[1];
  const pkg = /^\s*package\s+([\w.]+)\s*;/m.exec(code)?.[1];
  const out = path.join(dir, 'trace.json');
  const r = await run('java', ['-XX:TieredStopAtLevel=1', '--add-modules', 'jdk.jdi', '-cp', tracer, 'Tracer', classes, pkg ? `${pkg}.${main}` : main, out, String(LIMITS.steps), String(LIMITS.seconds)],
    { cwd: dir, input: stdin, seconds: LIMITS.seconds + 6, signal });
  const t = await readTrace(out, r);
  assignIds(t.steps);
  return t;
}
