import { isRef, type HeapObj, type Step, type Trace, type Val } from '../types.ts';
import { short, type Diff } from './scene.ts';

/** Plain-language account of one step. Text in `backticks` is code. */
export type Story = { ran: number | null; did: string[]; next: string | null };

const q = (s: string) => '`' + s.replace(/`/g, "'") + '`';

function nameOf(id: string, s: Step): string {
  for (const f of [...s.frames].reverse()) for (const [n, v] of f.vars) if (isRef(v) && v.r === id) return n;
  for (const o of Object.values(s.heap)) if (o.kind === 'obj') for (const [f, v] of o.items) if (isRef(v) && v.r === id) {
    const owner = Object.entries(s.heap).find(e => e[1] === o)?.[0];
    const via = owner && s.frames.flatMap(x => x.vars).find(([, x]) => isRef(x) && x.r === owner)?.[0];
    if (via) return `${via}.${f}`;
    if (!o.plain) return `${short({ r: owner! }, s.heap)}.${f}`;
  }
  return short({ r: id }, s.heap);
}

function heapChanges(prev: Step, now: Step, diff: Diff): string[] {
  const out: string[] = [];
  for (const [id, o] of Object.entries(now.heap)) {
    const p = prev.heap[id] as HeapObj | undefined;
    if (!p || p.kind !== o.kind) continue;
    const idx = o.items.map((_, i) => i).filter(i => diff.slots.has(`${id}/${i}`));
    const n = nameOf(id, now);
    if (o.kind === 'list') {
      const a = p.items as Val[], b = o.items;
      const eq = (x: Val, y: Val) => JSON.stringify(x) === JSON.stringify(y);
      if (b.length === a.length + 1 && idx.length === 1) out.push(`${q(short(b[b.length - 1], now.heap, true))} was added to ${q(n)}`);
      else if (b.length === a.length - 1) out.push(`${q(short(b.every((v, i) => eq(v, a[i])) ? a[a.length - 1] : a[0], prev.heap, true))} was removed from ${q(n)}`);
      else if (b.length !== a.length) out.push(`${q(n)} now has ${b.length} items`);
      else if (idx.length === 2 && eq(a[idx[0]], b[idx[1]]) && eq(a[idx[1]], b[idx[0]])) out.push(`${q(`${n}[${idx[0]}]`)} and ${q(`${n}[${idx[1]}]`)} swapped, now ${q(short(b[idx[0]], now.heap, true))} and ${q(short(b[idx[1]], now.heap, true))}`);
      else for (const i of idx.slice(0, 3)) out.push(`${q(`${n}[${i}]`)} changed from ${q(short(a[i], prev.heap, true))} to ${q(short(b[i], now.heap, true))}`);
    } else if (o.kind === 'map') {
      const old = new Map((p.items as [Val, Val][]).map(([k, v]) => [JSON.stringify(k), v]));
      for (const i of idx.slice(0, 3)) {
        const [k, v] = o.items[i];
        out.push(old.has(JSON.stringify(k)) ? `${q(`${n}[${short(k, now.heap, true)}]`)} changed to ${q(short(v, now.heap, true))}` : `${q(n)} gained the key ${q(short(k, now.heap, true))} with ${q(short(v, now.heap, true))}`);
      }
      if (o.items.length < p.items.length) out.push(`A key was removed from ${q(n)}`);
    } else if (o.kind === 'set') {
      for (const i of idx.slice(0, 3)) out.push(`${q(short(o.items[i], now.heap, true))} was added to ${q(n)}`);
      if (o.items.length < p.items.length) out.push(`An item was removed from ${q(n)}`);
    } else for (const i of idx.slice(0, 4)) {
      const [f, v] = o.items[i] as [string, Val];
      out.push(isRef(v) ? `${q(`${n}.${f}`)} now points to ${q(short(v, now.heap, true))}` : `${q(`${n}.${f}`)} became ${q(short(v, now.heap, true))}`);
    }
  }
  return out;
}

/** Replaces simple names and field chains in a condition with their current values. */
export function substitute(expr: string, s: Step): string {
  const top = s.frames[s.frames.length - 1];
  const vars = new Map([...s.frames[0].vars, ...(top?.vars ?? [])]);
  return expr.replace(/"[^"]*"|'[^']*'|\b[A-Za-z_]\w*(?:(?:\.|->)[A-Za-z_]\w*)*\b(\s*[([])?/g, (m, call) => {
    if (call || /^["']/.test(m)) return m;
    const [head, ...rest] = m.split(/\.|->/);
    let v = vars.get(head);
    for (const f of rest) {
      const o = v && isRef(v) ? s.heap[v.r] : undefined;
      if (f === 'length' && o?.kind === 'list') { v = { k: 'n', v: String(o.size ?? o.items.length) }; continue; }
      v = o?.kind === 'obj' ? o.items.find(x => x[0] === f)?.[1] : undefined;
    }
    return v && !(isRef(v) && s.heap[v.r]?.kind !== 'obj') ? short(v, s.heap, true) : m;
  });
}

function preview(line: string, s: Step): string {
  const t = line.trim().replace(/\{$/, '').trim();
  const cond = /^(?:\}?\s*else\s+)?(if|elif|else if|while)\b\s*(.*?):?$/.exec(t);
  if (cond) {
    let e = cond[2].trim();
    // keep only the balanced condition when a statement follows on the same line
    if (e.startsWith('(')) { let d = 0, i = 0; for (; i < e.length; i++) { if (e[i] === '(') d++; if (e[i] === ')' && --d === 0) break; } e = e.slice(1, i); }
    const sub = substitute(e, s);
    return `checks ${q(e)}${sub !== e ? `, which is ${q(sub)}` : ''}`;
  }
  if (/^for\b/.test(t)) return `moves the loop ${q(t.replace(/:$/, ''))} along`;
  if (/^return\b/.test(t)) return t.replace(/;$/, '') === 'return' ? 'leaves the function' : `returns ${q(t.replace(/^return\s*/, '').replace(/;$/, ''))}`;
  if (/^[})\];]*$/.test(t)) return 'ends the block';
  const plain = t.replace(/[;,]$/, '');
  return `runs ${q(plain.length > 70 ? plain.slice(0, 69) + '…' : plain)}`;
}

export function narrate(t: Trace, i: number, lines: string[], diff: Diff): Story {
  const s = t.steps[i], prev = t.steps[i - 1];
  const did: string[] = [];
  const top = s.frames[s.frames.length - 1];
  const src = lines[s.line - 1] ?? '';
  const isLast = i === t.steps.length - 1;
  if (!prev) did.push('The program is about to start.');
  else {
    const old = new Set(prev.frames.map(f => f.id)), entered = s.frames.filter(f => !old.has(f.id));
    const left = prev.frames.filter(f => !s.frames.some(x => x.id === f.id));
    if (s.event === 'return' && s.ret) did.push(`${q(top.name)} is returning ${q(short(s.ret, s.heap, true))}.`);
    if (left.length) {
      const f = left[0];
      did.push(prev.event === 'return' && prev.ret && !/^(None|undefined|void)$/.test(short(prev.ret, prev.heap)) ? `${q(f.name)} gave back ${q(short(prev.ret, prev.heap, true))}, and ${q(top?.name ?? 'main')} carries on.` : `${q(f.name)} finished, and ${q(top?.name ?? 'main')} carries on.`);
    }
    for (const f of entered) {
      const a = f.vars.map(([n, v]) => `${n} = ${short(v, s.heap, true)}`).join(', ');
      did.push(`Entered ${q(f.name)}${a ? ` with ${q(a)}` : ''}.`);
    }
    for (const [n, v] of top && !entered.includes(top) ? top.vars : []) {
      if (!diff.vars.has(`${top.id}/${n}`)) continue;
      const was = prev.frames.find(f => f.id === top.id)?.vars.find(x => x[0] === n)?.[1];
      const ptr = isRef(v) && s.heap[v.r]?.kind === 'obj' && !(s.heap[v.r] as { plain?: boolean }).plain;
      const val = q(short(v, s.heap, true));
      did.push(was === undefined ? `${q(n)} ${ptr ? 'points to' : 'starts as'} ${val}.` : ptr ? `${q(n)} moved to ${val}.` : `${q(n)} went from ${q(short(was, prev.heap, true))} to ${val}.`);
    }
    for (const c of heapChanges(prev, s, diff)) did.push(c + '.');
    if (s.out) did.push(`Printed ${q(s.out.trimEnd().split('\n').pop()!.slice(0, 60) || '(blank line)')}.`);
    if (!did.length) did.push('Nothing in memory changed.');
  }
  let next: string | null = null;
  if (s.event === 'exception') next = `Line ${s.line} failed: ${t.error?.message ?? 'an error was raised'}`;
  else if (isLast) next = t.truncated ? 'The recording stops here.' : 'The program has finished.';
  else if (s.event === 'return') next = null;
  else if (s.event === 'call') next = `Next, the body of ${q(top.name)} runs.`;
  else next = `Next, line ${s.line} ${preview(src, s)}.`;
  return { ran: prev ? prev.line : null, did, next };
}

/** State handed to the AI tutor along with each question. */
export function contextFor(lang: string, code: string, t: Trace | null, i: number, lines: string[], diff: Diff | null, stale: boolean): string {
  const parts = [`Language: ${lang}`, 'Source:', ...lines.map((l, n) => `${String(n + 1).padStart(3)} | ${l}`)];
  if (stale) parts.push('', 'The code was edited after the last run, so there is no recorded state for this version.');
  else if (!t) parts.push('', 'The program has not been run yet.');
  if (t && !stale) {
    if (t.error) parts.push('', `Error (${t.error.kind})${t.error.line ? ` at line ${t.error.line}` : ''}: ${t.error.message}`);
    if (t.truncated) parts.push(`Recording was cut off by the ${t.truncated === 'steps' ? 'step' : 'time'} limit after ${t.steps.length} steps.`);
    const s = t.steps[i];
    if (s) {
      const st = narrate(t, i, lines, diff!);
      parts.push('', `Step ${i + 1} of ${t.steps.length}. ${st.ran ? `Line ${st.ran} just ran. ` : ''}${st.did.join(' ')} ${st.next ?? ''}`, 'Call stack (outermost first):');
      for (const f of s.frames) parts.push(`  ${f.name} at line ${f.line}: ${f.vars.map(([n, v]) => `${n} = ${isRef(v) ? `#${v.r} ` : ''}${short(v, s.heap, true)}`).join('; ') || '(no variables)'}`);
      const objs = Object.entries(s.heap).slice(0, 60);
      if (objs.length) parts.push('Objects:');
      for (const [id, o] of objs) parts.push(`  #${id} ${o.type}: ${o.kind === 'obj' ? o.items.map(([n, v]) => `${n} = ${isRef(v) ? `#${v.r} ` : ''}${short(v, s.heap, true)}`).join('; ') : short({ r: id }, s.heap, true)}`);
      const out = t.steps.slice(0, i + 1).map(x => x.out).join('');
      parts.push(`Output so far: ${out ? JSON.stringify(out.slice(-2000)) : '(none)'}`);
    }
  }
  return parts.join('\n');
}
