import { spawn } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { HeapObj, Prim, Step, Trace, Val } from '../../src/types.ts';
import { Activations, LIMITS, cleanEnv, killTree, run } from '../util.ts';

const MAX_ITEMS = 120, MAX_OBJS = 500, CHUNK = 64;

/* ---------- GDB/MI ---------- */

type Mi = { [k: string]: any };

/** Parses the result list of a GDB/MI record: name=value,name=value… */
export function parseMi(s: string): Mi {
  let i = 0;
  const str = () => {
    let o = ''; i++;
    while (i < s.length && s[i] !== '"') {
      if (s[i] === '\\') {
        const c = s[++i];
        if (/[0-7]/.test(c)) { const m = /^[0-7]{1,3}/.exec(s.slice(i))![0]; o += String.fromCharCode(parseInt(m, 8)); i += m.length; continue; }
        o += c === 'n' ? '\n' : c === 't' ? '\t' : c === 'r' ? '\r' : c;
      } else o += s[i];
      i++;
    }
    i++;
    return o;
  };
  const val = (): any => {
    if (s[i] === '"') return str();
    if (s[i] === '{') { i++; const r = list('}'); i++; return r; }
    if (s[i] === '[') {
      i++;
      const a: any[] = [];
      while (i < s.length && s[i] !== ']') {
        if (s[i] === ',') { i++; continue; }
        if (s[i] !== '"' && s[i] !== '{' && s[i] !== '[') { i = s.indexOf('=', i) + 1; }
        a.push(val());
      }
      i++;
      return a;
    }
    i++;
  };
  const list = (end: string): Mi => {
    const o: Mi = {};
    while (i < s.length && s[i] !== end) {
      if (s[i] === ',') { i++; continue; }
      const e = s.indexOf('=', i);
      if (e < 0) break;
      const k = s.slice(i, e);
      i = e + 1;
      o[k] = val();
    }
    return o;
  };
  return list('');
}

class Gdb {
  private p;
  private buf = '';
  private seq = 0;
  private waiting = new Map<number, (r: { ok: boolean; data: Mi; console: string }) => void>();
  private console = '';
  private stopWaiter?: (m: Mi | null) => void;
  private stopped: Mi[] = [];
  closed = false;
  constructor(dir: string, exe: string) {
    this.p = spawn('gdb', ['--interpreter=mi2', '--nx', '--quiet', exe], { cwd: dir, env: cleanEnv(), windowsHide: true });
    this.p.stdin.on('error', () => {});
    this.p.stdout.setEncoding('latin1').on('data', (d: string) => {
      this.buf += d;
      let n;
      while ((n = this.buf.indexOf('\n')) >= 0) { this.line(this.buf.slice(0, n).replace(/\r$/, '')); this.buf = this.buf.slice(n + 1); }
    });
    this.p.stderr.resume();
    this.p.on('error', () => this.end());
    this.p.on('close', () => this.end());
  }
  private end() {
    this.closed = true;
    for (const w of this.waiting.values()) w({ ok: false, data: {}, console: '' });
    this.waiting.clear();
    this.stopWaiter?.(null);
  }
  private line(l: string) {
    if (l[0] === '~') { this.console += parseMi('x=' + l.slice(1)).x; return; }
    const r = /^(\d+)\^(\w+),?(.*)$/.exec(l);
    if (r) {
      const w = this.waiting.get(+r[1]);
      this.waiting.delete(+r[1]);
      w?.({ ok: r[2] !== 'error', data: r[3] ? parseMi(r[3]) : {}, console: this.console });
      this.console = '';
      return;
    }
    const s = /\*stopped,?(.*)$/.exec(l);
    if (s) {
      const m = parseMi(s[1]);
      if (this.stopWaiter) { const w = this.stopWaiter; this.stopWaiter = undefined; w(m); } else this.stopped.push(m);
    }
  }
  cmd(c: string): Promise<{ ok: boolean; data: Mi; console: string }> {
    if (this.closed) return Promise.resolve({ ok: false, data: {}, console: '' });
    return new Promise(res => { this.waiting.set(++this.seq, res); this.p.stdin.write(`${this.seq}${c}\n`); });
  }
  async go(c: string): Promise<Mi | null> {
    const r = await this.cmd(c);
    if (!r.ok) return null;
    if (this.stopped.length) return this.stopped.shift()!;
    if (this.closed) return null;
    return new Promise(res => { this.stopWaiter = res; });
  }
  async eval(e: string): Promise<string | null> {
    const r = await this.cmd(`-data-evaluate-expression "${e.replace(/["\\]/g, '\\$&')}"`);
    return r.ok ? r.data.value ?? null : null;
  }
  async console_(c: string): Promise<string | null> {
    const r = await this.cmd(`-interpreter-exec console "${c.replace(/["\\]/g, '\\$&')}"`);
    return r.ok ? r.console : null;
  }
  kill() { killTree(this.p); }
}

/* ---------- Types ---------- */

type T =
  | { t: 'int' | 'uint' | 'float' | 'char' | 'bool' | 'enum'; size: number; align: number; name: string }
  | { t: 'ptr'; to: string; size: number; align: number; name: string }
  | { t: 'arr'; of: T; n: number; size: number; align: number; name: string }
  | { t: 'struct'; fields: { name: string; type: T; off: number }[]; size: number; align: number; name: string }
  | { t: 'std'; std: string; args: T[]; size: number; align: number; name: string }
  | { t: 'opaque'; size: number; align: number; name: string };

const PRIMS: Record<string, ['int' | 'uint' | 'float' | 'char' | 'bool', number]> = {
  int: ['int', 4], 'unsigned int': ['uint', 4], unsigned: ['uint', 4], short: ['int', 2], 'unsigned short': ['uint', 2],
  'long long': ['int', 8], 'unsigned long long': ['uint', 8], float: ['float', 4], double: ['float', 8],
  char: ['char', 1], 'signed char': ['int', 1], 'unsigned char': ['uint', 1], bool: ['bool', 1], _Bool: ['bool', 1],
};

/** Splits template arguments at the top level. */
function templateArgs(s: string): string[] {
  const out: string[] = [];
  let d = 0, cur = '';
  for (const c of s) {
    if (c === '<' || c === '(') d++;
    if (c === '>' || c === ')') d--;
    if (c === ',' && d === 0) { out.push(cur.trim()); cur = ''; } else cur += c;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

const clean = (n: string) => n.replace(/\b(const|volatile|struct|class|enum|union)\b/g, '').replace(/\bstd::__(cxx11|debug|1)::/g, 'std::').replace(/\s+/g, ' ').replace(/ ?([*&]) ?/g, '$1').trim();
const up = (n: number, a: number) => Math.ceil(n / a) * a;

class Types {
  private cache = new Map<string, Promise<T>>();
  private gdb: Gdb;
  P: number;
  longSize: number;
  constructor(gdb: Gdb, P: number, longSize: number) { this.gdb = gdb; this.P = P; this.longSize = longSize; }

  get(raw: string): Promise<T> {
    const n = clean(raw).replace(/&+$/, '');
    let p = this.cache.get(n);
    if (!p) this.cache.set(n, p = this.make(n));
    return p;
  }

  private async make(n: string): Promise<T> {
    const P = this.P;
    const opaque = (size = 0): T => ({ t: 'opaque', size, align: Math.min(size || 1, 4), name: n });
    const prim = PRIMS[n];
    if (prim) return { t: prim[0], size: prim[1], align: prim[1], name: n };
    if (n === 'long' || n === 'unsigned long') return { t: n === 'long' ? 'int' : 'uint', size: this.longSize, align: this.longSize, name: n };
    if (/\(/.test(n) && !n.startsWith('std::')) return { t: 'ptr', to: 'void', size: P, align: P, name: n };
    const arr = /^(.*?)((?:\[\d*\])+)$/.exec(n);
    if (arr) {
      const dims = [...arr[2].matchAll(/\[(\d*)\]/g)].map(m => +m[1] || 0);
      let t = await this.get(arr[1]);
      for (const d of dims.reverse()) t = { t: 'arr', of: t, n: d, size: t.size * d, align: t.align, name: t.name + '[]' };
      return t;
    }
    if (n.endsWith('*')) return { t: 'ptr', to: n.slice(0, -1), size: P, align: P, name: n };
    if (n === 'std::string' || /^std::basic_string<char\b/.test(n)) return { t: 'std', std: 'string', args: [], size: P === 4 ? 24 : 32, align: P, name: 'string' };
    const std = /^std::(\w+)<(.*)>$/.exec(n);
    if (std) {
      const kind = std[1], raw = templateArgs(std[2]);
      const mk = async (args: string[], size: (a: T[]) => number, align?: (a: T[]) => number): Promise<T> => {
        const a = await Promise.all(args.map(x => this.get(x)));
        return { t: 'std', std: kind, args: a, size: size(a), align: align?.(a) ?? P, name: kind };
      };
      switch (kind) {
        case 'vector': return raw[0] === 'bool' ? opaque(P * 5) : mk([raw[0]], () => 3 * P);
        case 'deque': return mk([raw[0]], () => 10 * P);
        case 'stack': case 'queue': case 'priority_queue': {
          const inner = await this.get(raw[1] ?? `std::${kind === 'priority_queue' ? 'vector' : 'deque'}<${raw[0]}>`);
          return { ...inner, size: inner.size + (kind === 'priority_queue' ? P : 0), name: kind } as T;
        }
        case 'list': return mk([raw[0]], () => 3 * P);
        case 'map': case 'multimap': return mk(raw.slice(0, 2), () => 6 * P);
        case 'set': case 'multiset': return mk([raw[0]], () => 6 * P);
        case 'unordered_map': case 'unordered_multimap': return mk(raw.slice(0, 2), () => 7 * P);
        case 'unordered_set': case 'unordered_multiset': return mk([raw[0]], () => 7 * P);
        case 'pair': return mk(raw.slice(0, 2), a => { const al = Math.max(a[0].align, a[1].align); return up(up(a[0].size, a[1].align) + a[1].size, al); }, a => Math.max(a[0].align, a[1].align));
        case 'array': { const of = await this.get(raw[0]); const c = parseInt(raw[1]); return { t: 'arr', of, n: c, size: of.size * c, align: of.align, name: 'array' }; }
        case 'unique_ptr': return { t: 'ptr', to: raw[0], size: P, align: P, name: n };
        case 'shared_ptr': return { t: 'ptr', to: raw[0], size: 2 * P, align: P, name: n };
        case 'initializer_list': case 'function': return opaque(P * 4);
      }
    }
    // user type or typedef
    // A bare class name can resolve to its constructor while stopped inside it, so ask for the tag first.
    let q = n, pt: string | null = null;
    for (const tag of ['struct ', 'enum ', '']) { pt = await this.gdb.console_('ptype ' + tag + n); if (pt) { q = tag + n; break; } }
    const sz = parseInt((await this.gdb.eval(`sizeof(${q})`)) ?? '0');
    if (!pt || /^type = [^{]*\(/.test(pt)) { this.cache.delete(n); return opaque(sz); }
    const head = /^type = (.*)/.exec(pt)?.[1] ?? '';
    if (/^enum\b/.test(head)) return { t: 'enum', size: sz || 4, align: sz || 4, name: n };
    if (!head.includes('{')) { const u = clean(head); return u === n || !u ? opaque(sz) : this.get(u); }
    if (/^union\b/.test(head) || n.startsWith('std::')) {
      // typedefs of std containers print as a full class body; find the real name
      const w = clean((await this.gdb.console_('whatis ' + q))?.replace(/^type = /, '').trim() ?? '');
      if (w && w !== n) return this.get(w);
      return opaque(sz);
    }
    const real = clean(head.replace(/\s*\{.*$/, '').replace(/ : (public|private|protected|virtual)\b.*$/, ''));
    if (real && real !== n && !real.startsWith('{')) return this.get(real);
    const fields: { name: string; type: T; off: number }[] = [];
    const layout = { t: 'struct', fields, size: sz, align: this.P, name: n.replace(/^.*::/, '') } as T & { t: 'struct' };
    const bases = [...(/ : (.*?)\s*\{/.exec(head)?.[1] ?? '').matchAll(/(?:public|private|protected)\s+(?:virtual\s+)?([^,{]+)/g)].map(m => m[1].trim());
    for (const b of bases) { const bt = await this.get(b); if (bt.t === 'struct') fields.push(...bt.fields); }
    let depth = 0;
    for (const line of pt.split('\n').slice(1)) {
      if (line.includes('{')) depth++;
      if (depth === 0) {
        const m = /^\s+(.*?[\s*&>])(\w+)((?:\[\d+\])*);\s*$/.exec(line);
        if (m && !/^\s*(static|typedef|using)\b/.test(line) && !/^_vptr/.test(m[2]) && !/\)\s*(const)?;/.test(line)) {
          const off = await this.gdb.eval(`(unsigned long)&((${q}*)0)->${m[2]}`);
          if (off !== null) fields.push({ name: m[2], type: await this.get(m[1].trim() + m[3]), off: parseInt(off) });
        }
      }
      if (line.includes('}')) depth--;
    }
    if (fields.length) layout.align = Math.max(...fields.map(f => f.type.align));
    return layout;
  }
}

/* ---------- Reading memory ---------- */

type Region = { id: string; count: number; type: T };

class Reader {
  heap: Record<string, HeapObj> = {};
  private regions = new Map<number, Region>();
  private count = 0;
  private gdb: Gdb;
  private types: Types;
  private blocks: Map<number, number>;
  constructor(gdb: Gdb, types: Types, blocks: Map<number, number>) { this.gdb = gdb; this.types = types; this.blocks = blocks; }

  /**
   * Memory is read in small cached chunks. Round trips dominate, so each step first requests
   * every chunk the previous step used, in one batch with the stack query.
   */
  used = new Set<number>();
  prefetch(addrs: Iterable<number>) { for (const a of addrs) this.chunks.set(a, this.raw(a, CHUNK)); }
  private chunks = new Map<number, Promise<Buffer | null>>();
  async mem(addr: number, len: number): Promise<Buffer | null> {
    if (!addr || len <= 0) return null;
    const from = Math.floor(addr / CHUNK) * CHUNK, parts: Promise<Buffer | null>[] = [];
    for (let a = from; a < addr + len; a += CHUNK) {
      this.used.add(a);
      let p = this.chunks.get(a);
      if (!p) this.chunks.set(a, p = this.raw(a, CHUNK));
      parts.push(p);
    }
    const bufs = await Promise.all(parts);
    if (bufs.every(b => b)) return Buffer.concat(bufs as Buffer[]).subarray(addr - from, addr - from + len);
    return this.raw(addr, len);
  }
  private async raw(addr: number, len: number): Promise<Buffer | null> {
    const r = await this.gdb.cmd(`-data-read-memory-bytes ${addr} ${len}`);
    const h = r.ok ? r.data.memory?.[0]?.contents : null;
    const b = h ? Buffer.from(h, 'hex') : null;
    return b && b.length >= len ? b : null;
  }
  ptr(b: Buffer, o: number) { return this.types.P === 4 ? b.readUInt32LE(o) : Number(b.readBigUInt64LE(o)); }

  private add(id: string, o: HeapObj) { this.heap[id] = o; this.count++; }
  private full() { return this.count >= MAX_OBJS; }

  /** Stack arrays are registered first so that pointers to them resolve to the array. */
  register(addr: number, t: T) { if (t.t === 'arr') this.regions.set(addr, { id: `${t.of.name}[]@${addr}`, count: t.n, type: t.of }); }

  async at(addr: number, t: T, depth = 0): Promise<Val> {
    const b = await this.mem(addr, t.size);
    return b ? this.decode(b, 0, addr, t, depth) : { k: 'f', v: '?' };
  }

  async decode(b: Buffer, o: number, addr: number, t: T, depth: number): Promise<Val> {
    const n = (v: string | number | bigint): Prim => ({ k: 'n', v: String(v) });
    switch (t.t) {
      case 'int': return n(t.size === 8 ? b.readBigInt64LE(o) : b.readIntLE(o, t.size));
      case 'uint': return n(t.size === 8 ? b.readBigUInt64LE(o) : b.readUIntLE(o, t.size));
      case 'enum': {
        const v = b.readIntLE(o, Math.min(t.size, 4));
        return { k: 'f', v: (await this.gdb.eval(`(${t.name})${v}`)) ?? String(v) };
      }
      case 'float': return n(t.size === 4 ? +b.readFloatLE(o).toPrecision(7) : +b.readDoubleLE(o).toPrecision(12));
      case 'char': { const c = b[o]; return { k: 's', v: c === 0 ? '\\0' : c < 32 ? '\\x' + c.toString(16) : String.fromCharCode(c) }; }
      case 'bool': return { k: 'b', v: b[o] ? 'true' : 'false' };
      case 'opaque': return { k: 'f', v: `<${t.name.replace(/<.*/, '').replace(/^.*::/, '') || 'value'}>` };
      case 'ptr': return this.follow(this.ptr(b, o), t.to, depth);
      case 'arr': return this.list(`${t.of.name}[]@${addr}`, t.name === 'array' ? 'array' : t.of.name + '[]', addr, t.of, t.n, depth, b, o);
      case 'struct': return this.struct(b, o, addr, t, depth);
      case 'std': return this.std(b, o, addr, t, depth);
    }
  }

  private async struct(b: Buffer, o: number, addr: number, t: T & { t: 'struct' }, depth: number): Promise<Val> {
    const id = `${t.name}@${addr}`;
    if (this.heap[id]) return { r: id };
    if (this.full() || depth > 200) return { k: 'f', v: '…' };
    const obj: HeapObj = { kind: 'obj', type: t.name, items: [] };
    this.add(id, obj);
    obj.items = await Promise.all(t.fields.filter(f => o + f.off + f.type.size <= b.length).map(async f => [f.name, await this.decode(b, o + f.off, addr + f.off, f.type, depth + 1)] as [string, Val]));
    return { r: id };
  }

  private async list(id: string, type: string, addr: number, of: T, n: number, depth: number, b?: Buffer | null, o = 0): Promise<Val> {
    if (this.heap[id]) return { r: id };
    if (this.full() || depth > 200) return { k: 'f', v: '…' };
    const obj: HeapObj = { kind: 'list', type, items: [], size: n };
    this.add(id, obj);
    const m = Math.min(n, MAX_ITEMS);
    if (!b) { b = await this.mem(addr, m * of.size); o = 0; }
    if (b) { const bytes = b; obj.items = await Promise.all(Array.from({ length: m }, (_, i) => this.decode(bytes, o + i * of.size, addr + i * of.size, of, depth + 1))); }
    return { r: id };
  }

  /** Follows a pointer, using the heap log for block sizes and to spot freed memory. */
  async follow(p: number, to: string, depth: number): Promise<Val> {
    if (!p) return { k: '0', v: 'nullptr' };
    const name = clean(to);
    if (name === 'char') {
      const block = this.blocks.get(p);
      if (block === -1) return { k: 'f', v: 'freed' };
      const reg = this.regions.get(p);
      if (reg && this.heap[reg.id]) return { r: reg.id };
      let s = '';
      for (let q = p; s.length < 200; q += 32) {
        const b = await this.mem(q, 32) ?? await this.mem(q, 1);
        if (!b) return { k: 'f', v: 'invalid' };
        const z = b.indexOf(0);
        s += b.toString('utf8', 0, z < 0 ? b.length : z);
        if (z >= 0 || b.length === 1) break;
      }
      return { k: 's', v: s };
    }
    if (name === 'void' || name === 'FILE' || name === '_iobuf') return { k: 'f', v: 'pointer' };
    const block = this.blocks.get(p);
    if (block === -1) return { k: 'f', v: 'freed' };
    const t = await this.types.get(to);
    if (!t.size || t.t === 'opaque') return { k: 'f', v: 'pointer' };
    const reg = this.regions.get(p);
    if (reg && reg.type.name === t.name) return this.list(reg.id, t.name + '[]', p, t, reg.count, depth);
    const n = block ? Math.floor(block / t.size) : 1;
    if (n > 1 || block && t.t !== 'struct' && t.t !== 'std') return this.list(`${t.name}[]@${p}`, t.name + '[]', p, t, Math.max(n, 1), depth);
    const b = await this.mem(p, t.size);
    if (!b) return { k: 'f', v: 'invalid' };
    const v = await this.decode(b, 0, p, t, depth + 1);
    return 'r' in v || t.t === 'ptr' ? v : { k: 'f', v: '→ ' + v.v };
  }

  private async std(b: Buffer, o: number, addr: number, t: T & { t: 'std' }, depth: number): Promise<Val> {
    const P = this.types.P, [A, B] = t.args;
    if (t.std === 'string') {
      const p = this.ptr(b, o), len = this.ptr(b, o + P);
      if (len === 0) return { k: 's', v: '' };
      if (len > 1e6) return { k: 'f', v: '?' };
      const m = await this.mem(p, Math.min(len, 200));
      return m ? { k: 's', v: m.toString('utf8') + (len > 200 ? '…' : '') } : { k: 'f', v: '?' };
    }
    const id = `${t.name}@${addr}`;
    if (this.heap[id]) return { r: id };
    if (this.full() || depth > 200) return { k: 'f', v: '…' };
    const pair = async (m: Buffer, off: number, a: number): Promise<[Val, Val]> => {
      const bo = up(A.size, B.align);
      return [await this.decode(m, off, a, A, depth + 1), await this.decode(m, off + bo, a + bo, B, depth + 1)];
    };
    const pairSize = B ? up(up(A.size, B.align) + B.size, Math.max(A.align, B.align)) : A.size;
    const pairAlign = B ? Math.max(A.align, B.align) : A.align;
    if (t.std === 'pair') {
      const obj: HeapObj = { kind: 'obj', type: 'pair', items: [], plain: true };
      this.add(id, obj);
      const [x, y] = await pair(b, o, addr);
      obj.items.push(['first', x], ['second', y]);
      return { r: id };
    }
    const bad: Val = { k: 'f', v: '?' };
    if (t.std === 'vector') {
      const s = this.ptr(b, o), e = this.ptr(b, o + P), n = (e - s) / A.size;
      if (n < 0 || n > 1e6 || !Number.isInteger(n)) return bad;
      this.regions.set(s, { id, count: n, type: A });
      return this.list(id, t.name, s, A, n, depth);
    }
    const items: Val[] = [], pairs: [Val, Val][] = [];
    const keep = async (m: Buffer, off: number, a: number) => { if (B) pairs.push(await pair(m, off, a)); else items.push(await this.decode(m, off, a, A, depth + 1)); };
    const isMap = !!B, isSet = /set$/.test(t.std);
    const obj = { kind: isMap ? 'map' : isSet ? 'set' : 'list', type: t.name, items: isMap ? pairs : items, size: 0 } as HeapObj;
    this.add(id, obj);
    if (t.std === 'deque') {
      const per = A.size < 512 ? Math.floor(512 / A.size) : 1;
      let cur = this.ptr(b, o + 2 * P), last = this.ptr(b, o + 4 * P), node = this.ptr(b, o + 5 * P);
      const end = this.ptr(b, o + 6 * P);
      while (cur !== end && items.length < MAX_ITEMS && cur) {
        const m = await this.mem(cur, A.size);
        if (!m) break;
        items.push(await this.decode(m, 0, cur, A, depth + 1));
        cur += A.size;
        if (cur === last) {
          node += P;
          const nb = await this.mem(node, P);
          if (!nb) break;
          cur = this.ptr(nb, 0); last = cur + per * A.size;
        }
      }
    } else if (t.std === 'list') {
      let p = this.ptr(b, o);
      const off = up(2 * P, A.align);
      while (p && p !== addr && items.length < MAX_ITEMS) {
        const m = await this.mem(p, off + A.size);
        if (!m) break;
        await keep(m, off, p + off);
        p = this.ptr(m, 0);
      }
    } else if (/^unordered/.test(t.std)) {
      let p = this.ptr(b, o + 2 * P);
      const off = up(P, pairAlign);
      while (p && items.length + pairs.length < MAX_ITEMS) {
        const m = await this.mem(p, off + pairSize);
        if (!m) break;
        await keep(m, off, p + off);
        p = this.ptr(m, 0);
      }
    } else { // red-black tree: map and set
      const off = up(4 * P, pairAlign);
      const walk = async (p: number, d: number): Promise<void> => {
        if (!p || d > 40 || items.length + pairs.length >= MAX_ITEMS) return;
        const m = await this.mem(p, off + pairSize);
        if (!m) return;
        await walk(this.ptr(m, 2 * P), d + 1);
        await keep(m, off, p + off);
        await walk(this.ptr(m, 3 * P), d + 1);
      };
      await walk(this.ptr(b, o + 2 * P), 0);
    }
    obj.size = isMap ? pairs.length : items.length;
    return { r: id };
  }
}

/* ---------- Tracing ---------- */

/** First line on which each identifier appears after `from`; used to hide locals that are not initialised yet. */
function declLine(src: string[], from: number, name: string): number {
  const re = new RegExp(`(^|[^\\w.>])${name}\\b`);
  for (let i = Math.max(0, from - 1); i < src.length; i++) if (re.test(src[i].replace(/\/\/.*/, ''))) return i + 1;
  return 0;
}

export async function traceCpp(lang: 'c' | 'cpp', code: string, stdin: string, dir: string, signal: AbortSignal): Promise<Trace> {
  const file = lang === 'c' ? 'main.c' : 'main.cpp';
  const fail = (kind: 'compile' | 'setup' | 'runtime', message: string, line: number | null = null): Trace => ({ steps: [], error: { kind, message, line }, truncated: null, tail: '' });
  await Promise.all([writeFile(path.join(dir, file), code), writeFile(path.join(dir, 'stdin.txt'), stdin), writeFile(path.join(dir, 'stdout.txt'), '')]);
  const t0 = performance.now();
  const wrap = ['malloc', 'calloc', 'realloc', 'free'].map(f => `-Wl,--wrap=${f}`);
  const cc = lang === 'c' ? 'gcc' : 'g++', std = lang === 'c' ? '-std=gnu11' : '-std=gnu++1z';
  const [a, b] = await Promise.all([
    run(cc, [std, '-g', '-O0', '-fno-inline', '-c', file, '-o', 'main.o'], { cwd: dir, seconds: 60, signal }),
    run('gcc', ['-O1', '-g0', '-w', '-c', path.join(import.meta.dirname, 'support.c'), '-o', 'support.o'], { cwd: dir, seconds: 60, signal }),
  ]);
  if (a.missing || b.missing) return fail('setup', `${cc} was not found on this computer. Install GCC (MinGW-w64 on Windows) and make sure it is on your PATH.`);
  if (a.code !== 0) {
    const m = /main\.c(?:pp)?:(\d+):\d+: (?:fatal )?error: (.*)/.exec(a.err);
    return fail('compile', m ? m[2] : a.err.trim().slice(0, 600) || 'Compilation failed.', m ? +m[1] : null);
  }
  const l = await run(cc, ['main.o', 'support.o', '-static', ...wrap, '-o', 'prog.exe'], { cwd: dir, seconds: 60, signal });
  if (l.code !== 0) return fail('compile', /undefined reference to .*/.exec(l.err)?.[0] ?? (l.err.trim().slice(0, 600) || 'Linking failed.'));

  if (process.env.CTV_TIMING) console.error('build', Math.round(performance.now() - t0));
  const gdb = new Gdb(dir, 'prog.exe');
  const abort = () => gdb.kill();
  signal.addEventListener('abort', abort);
  const deadline = Date.now() + LIMITS.nativeSeconds * 1000;
  let truncated: Trace['truncated'] = null, error: Trace['error'] = null;
  const hard = setTimeout(() => { truncated = 'time'; gdb.kill(); }, LIMITS.nativeSeconds * 1000 + 1500);
  const steps: Step[] = [];
  const src = code.split('\n');
  let outSeen = 0;
  const output = async () => {
    const buf = await readFile(path.join(dir, 'stdout.txt')).catch(() => Buffer.alloc(0));
    const s = buf.subarray(outSeen, outSeen + LIMITS.output).toString('utf8').replace(/\r\n/g, '\n');
    outSeen = buf.length;
    return s;
  };
  try {
    await gdb.cmd('-gdb-set confirm off');
    await gdb.cmd('-gdb-set width 0');
    await gdb.cmd('-gdb-set height 0');
    await gdb.cmd('-gdb-set print elements 200');
    const lines = await gdb.cmd(`-symbol-list-lines ${file}`);
    if (gdb.closed) return fail('setup', 'gdb was not found on this computer. Install it with your GCC toolchain to trace C and C++.');
    const nums = new Set<number>(((lines.data.lines ?? []) as Mi[]).map(x => +x.line).filter(n => n > 0 && n <= src.length));
    await Promise.all([...nums].map(n => gdb.cmd(`-break-insert ${file}:${n}`)));
    const P = parseInt((await gdb.eval('sizeof(void*)')) ?? '4'), L = parseInt((await gdb.eval('sizeof(long)')) ?? '4');
    const types = new Types(gdb, P, L);
    const blocks = new Map<number, number>();
    let logged = 0, logAddr = 0;
    const act = new Activations();
    const shown = new Map<string, Set<string>>();
    const starts = new Map<string, number>();
    const addrs = new Map<string, number>();
    const done = new Set<string>();
    let lastUsed = new Set<number>();
    const scopes = new Map<string, { pc: string; vars: Promise<{ name: string; arg: boolean; decl: number; addr: number; type: T }[]> }>();
    // Globals defined in the user's file
    const globals: { name: string; type: T; addr: number }[] = [];

    let stop = await gdb.go('-exec-run');
    logAddr = parseInt((await gdb.eval('(unsigned long)&ctv_log'))?.split(' ')[0] ?? '0');
    // Resolve the program's own types now: inside a constructor, GDB reads the class name as the constructor.
    for (const m of code.matchAll(/\b(?:struct|class|enum(?:\s+class)?)\s+(\w+)/g)) await types.get(m[1]);
    const gtxt = (await gdb.console_('info variables')) ?? '';
    const block = new RegExp(`File [^\\n]*${file.replace('.', '\\.')}:\\n((?:.+\\n)*)`).exec(gtxt)?.[1] ?? '';
    for (const line of block.split('\n')) {
      const m = /^(?:static )?(.*?[\s*&>])(\w+)((?:\[\d+\])*);$/.exec(line);
      if (!m || /^(__|_)/.test(m[2])) continue;
      const adr = parseInt((await gdb.eval(`(unsigned long)&${m[2]}`)) ?? '0');
      if (adr) globals.push({ name: m[2], type: await types.get(m[1].trim() + m[3]), addr: adr });
    }

    while (stop) {
      const reason: string = stop.reason ?? '';
      if (reason.startsWith('exited')) {
        const c = parseInt(stop['exit-code'] ?? '0', 8);
        if (reason === 'exited-signalled' || c === 3 && !error) error = { kind: 'runtime', message: 'The program aborted' + (reason === 'exited-signalled' ? ` (${stop['signal-name']}).` : '. An exception may not have been caught.'), line: steps.at(-1)?.line };
        break;
      }
      const crash = reason === 'signal-received' && !/SIGINT|SIGTRAP/.test(stop['signal-name'] ?? '');
      const reader = new Reader(gdb, types, blocks);
      const topVars = gdb.cmd('-stack-list-variables --thread 1 --frame 0 --simple-values');
      reader.prefetch(lastUsed);
      const [st, cnt] = await Promise.all([gdb.cmd('-stack-list-frames 0 80'), logAddr ? gdb.eval('ctv_count') : null]);
      const inUser = (f: Mi) => path.basename((f?.file ?? '').replace(/\\/g, '/')) === file && !/^(_GLOBAL__|__static_init)/.test(f.func ?? '');
      const all = ((st.data.stack ?? []) as Mi[]).filter(f => inUser(f) && f.line);
      const here = inUser(stop.frame);
      if (!all.length || !here && !crash) {
        if (crash) { error = { kind: 'runtime', message: `${stop['signal-meaning']}`, line: steps.at(-1)?.line }; break; }
        stop = await gdb.go('-exec-continue');
        continue;
      }
      // After "return", locals are destroyed before the closing brace is reached: keep the last valid state.
      const prev = steps.at(-1), f0 = all[0], text = (n: number) => (src[n - 1] ?? '').trimEnd();
      if (prev && !crash && prev.frames.length === all.length) {
        const me = prev.frames.at(-1)!, now = +f0.line;
        if (now !== prev.line && (/^\s*return\b/.test(text(prev.line)) || text(prev.line) === '}')) done.add(me.id);
        if (done.has(me.id)) {
          const out = await output();
          if (out || text(now) === '}' && prev.line !== now)
            steps.push({ ...prev, line: now, frames: [...prev.frames.slice(0, -1), { ...me, line: now }], out });
          stop = await gdb.go('-exec-next');
          continue;
        }
      }
      // new entries in the allocation log
      if (logAddr) {
        const n = parseInt(cnt ?? '0');
        const rd = new Reader(gdb, types, blocks);
        for (; logged < n;) {
          const k = Math.min(n - logged, 512), m = await rd.mem(logAddr + logged * 2 * P, k * 2 * P);
          if (!m) break;
          for (let i = 0; i < k; i++) blocks.set(rd.ptr(m, i * 2 * P), m.readInt32LE(i * 2 * P + P));
          logged += k;
        }
      }
      const user = all.reverse();
      const names = user.map(f => String(f.func ?? '?').replace(/\(.*$/, '').replace(/^.*::(?=[\w~]+$)/, ''));
      const ids = act.assign(names, 'line');
      const frames: Step['frames'] = [];
      const pending: { vars: [string, Val][]; at: number; addr: number; type: T }[] = [];
      const first: [string, Val][] = [];
      for (const g of globals) {
        first.push([g.name, { k: 'f', v: '?' }]);
        pending.push({ vars: first, at: first.length - 1, addr: g.addr, type: g.type });
      }
      const listed = await Promise.all(user.map((f, i) => {
        // Outer frames cannot change scope while a callee runs, so their variable list is reused.
        const c = scopes.get(ids[i]);
        if (c && c.pc === f.addr) return c.vars;
        const vars = (async () => {
          const r = await (f.level === '0' ? topVars : gdb.cmd(`-stack-list-variables --thread 1 --frame ${f.level} --simple-values`));
          const seen = new Set<string>();
          const list = ((r.data.variables ?? []) as Mi[]).filter(v => {
            if (seen.has(v.name) || /^(__|\.)/.test(v.name) || names[i] === 'main' && /^arg[cv]$/.test(v.name)) return false;
            seen.add(v.name);
            return true;
          });
          const from = starts.get(ids[i]) ?? +f.line;
          const out = await Promise.all(list.map(async v => {
            const ref = /^@(0x[0-9a-f]+)/.exec(v.value ?? '');
            const key = `${ids[i]}:${v.name}:${v.type}`;
            let addr = ref ? parseInt(ref[1], 16) : addrs.get(key);
            if (addr === undefined) {
              const a = await gdb.cmd(`-data-evaluate-expression --thread 1 --frame ${f.level} "(unsigned long)&${v.name}"`);
              addr = a.ok ? parseInt(a.data.value) : 0;
            }
            // Same name and type in nested blocks can live at different addresses, so only single-block names are cached.
            if (!ref && !r.data.variables.some((x: Mi) => x !== v && x.name === v.name)) addrs.set(key, addr);
            const decl = v.arg === '1' ? 0 : declLine(src, from, v.name);
            return { name: String(v.name), arg: v.arg === '1', decl, addr, type: await types.get(/^auto\b/.test(v.type) ? 'int' : String(v.type)) };
          }));
          return out.sort((x, y) => +y.arg - +x.arg || x.decl - y.decl);
        })();
        scopes.set(ids[i], { pc: f.addr, vars });
        return vars;
      }));
      for (let i = 0; i < user.length; i++) {
        const line = +user[i].line, key = ids[i];
        if (!shown.has(key)) { shown.set(key, new Set()); starts.set(key, line); }
        const vis = shown.get(key)!;
        const vars: [string, Val][] = i === 0 ? first : [];
        for (const v of listed[i]) {
          if (!v.arg && !vis.has(v.name) && v.decl && line <= v.decl) continue;
          vis.add(v.name);
          vars.push([v.name, { k: 'f', v: '?' }]);
          if (v.addr) pending.push({ vars, at: vars.length - 1, addr: v.addr, type: v.type });
        }
        frames.push({ name: names[i], line, vars, id: key });
      }
      for (const p of pending) reader.register(p.addr, p.type);
      // containers first so pointers into them resolve
      for (const ptrs of [false, true])
        await Promise.all(pending.filter(p => (p.type.t === 'ptr') === ptrs).map(async p => { p.vars[p.at][1] = await reader.at(p.addr, p.type); }));
      lastUsed = reader.used;
      const step: Step = { line: +user[user.length - 1].line, event: crash ? 'exception' : 'line', frames, heap: reader.heap, out: await output() };
      const last = steps.at(-1);
      if (crash || !(last && !step.out && JSON.stringify([last.line, last.frames, last.heap]) === JSON.stringify([step.line, step.frames, step.heap]))) steps.push(step);
      if (crash) { error = { kind: 'runtime', message: `${stop['signal-meaning']} (${stop['signal-name']})`, line: step.line }; break; }
      if (steps.length >= LIMITS.steps) { truncated = 'steps'; break; }
      if (Date.now() > deadline) { truncated = 'time'; break; }
      stop = await gdb.go('-exec-next');
    }
    if (process.env.CTV_TIMING) console.error('traced', Math.round(performance.now() - t0), 'steps', steps.length);
    const tail = await output();
    return { steps, error, truncated, tail };
  } finally {
    clearTimeout(hard);
    signal.removeEventListener('abort', abort);
    gdb.kill();
  }
}
