import type { Trace, Val } from '../types.ts';
import { short } from './scene.ts';

export type Call = { id: string; name: string; args: string; parent: string | null; kids: string[]; start: number; end: number; ret?: string; x: number; y: number; w: number };

/** Rebuilds the tree of function calls from the call stack at each step. */
export function buildCalls(t: Trace): { calls: Call[]; w: number; h: number } {
  const by = new Map<string, Call>();
  t.steps.forEach((s, i) => {
    s.frames.forEach((f, d) => {
      let c = by.get(f.id);
      if (!c) {
        const parent = d ? s.frames[d - 1].id : null;
        const args = d ? f.vars.filter(v => !['this', 'self'].includes(v[0])).slice(0, 3).map(([, v]) => short(v, s.heap, true)).join(', ') : '';
        c = { id: f.id, name: f.name, args: args.length > 22 ? args.slice(0, 21) + '…' : args, parent, kids: [], start: i, end: i, x: 0, y: 0, w: 0 };
        by.set(f.id, c);
        if (parent) by.get(parent)?.kids.push(f.id);
      }
      c.end = i;
    });
    const top = s.frames[s.frames.length - 1];
    if (s.event === 'return' && s.ret && top) by.get(top.id)!.ret = short(s.ret as Val, s.heap, true);
  });
  const calls = [...by.values()];
  let x = 0, maxY = 0;
  const walk = (c: Call, d: number) => {
    c.w = Math.max(54, `${c.name}(${c.args})`.length * 7.4 + 20);
    c.y = d * 78 + 20;
    maxY = Math.max(maxY, c.y);
    const ks = c.kids.map(k => by.get(k)!);
    const left = x;
    for (const k of ks) walk(k, d + 1);
    if (ks.length) {
      c.x = (ks[0].x + ks[ks.length - 1].x) / 2;
      const over = left + c.w / 2 - c.x;
      if (over > 0) { shift(c, over); x = Math.max(x, c.x + c.w / 2 + 14); }
      x = Math.max(x, c.x + c.w / 2 + 14);
    } else { c.x = x + c.w / 2; x += c.w + 14; }
  };
  const shift = (c: Call, dx: number) => { c.x += dx; for (const k of c.kids) shift(by.get(k)!, dx); };
  for (const c of calls) if (!c.parent) walk(c, 0);
  return { calls, w: x, h: maxY + 40 };
}
