import { isRef, type Frame, type HeapObj, type Prim, type Step, type Trace, type Val } from '../types.ts';

/* ---------- Scene model ---------- */

export type Tag = { text: string; live: boolean };
export type SNode = {
  id: string; obj?: string; x: number; y: number; w: number; h: number;
  shape: 'circle' | 'box'; label: string; tags: Tag[];
  fresh?: boolean; changed?: boolean; path?: boolean; visited?: boolean; waiting?: boolean; mark?: boolean; ends?: boolean;
};
export type SEdge = { id: string; from: string; to: string; label?: string; back?: boolean; changed?: boolean; directed: boolean; row?: boolean };
export type Cell = { text: string; ref?: string; changed?: boolean; on?: boolean };
export type Body =
  | { k: 'nodes'; nodes: SNode[]; edges: SEdge[] }
  | { k: 'array'; cells: Cell[]; cw: number; pointers: { at: number; names: string[] }[]; more: number }
  | { k: 'grid'; rows: Cell[][]; cw: number; row?: number; col?: number }
  | { k: 'map'; rows: { key: string; val: Cell }[]; kw: number; vw: number; more: number }
  | { k: 'set'; cells: Cell[]; cw: number; more: number };
export type Block = { id: string; obj?: string; title: string; type: string; x: number; y: number; w: number; h: number; body: Body };
export type Scene = { blocks: Block[]; w: number; h: number };

export const HEAD = 30, CELL_H = 40, ROW_H = 30, R = 22;
const PER_SET_ROW = 8;

/* ---------- Text ---------- */

const LABEL = /^(val|value|data|key|name|id|label|char|ch|word|item|title|num|info)$/i;
const clip = (s: string, n: number) => s.length > n ? s.slice(0, n - 1) + '…' : s;

export function primText(p: Prim, quote = false): string {
  if (p.k === 's' && quote) return `"${p.v}"`;
  return p.v;
}

export function nodeLabel(o: HeapObj): string | null {
  if (o.kind !== 'obj') return null;
  const prims = o.items.filter((f): f is [string, Prim] => !isRef(f[1]) && f[1].k !== '0' && f[1].k !== 'f');
  const best = prims.find(f => LABEL.test(f[0])) ?? prims.find(f => f[1].k !== 'b');
  return best ? primText(best[1]) : null;
}

/** One-line description of any value. */
export function short(v: Val | undefined, heap: Step['heap'], quote = false, depth = 0): string {
  if (!v) return '';
  if (!isRef(v)) return clip(primText(v, quote), 28);
  const o = heap[v.r];
  if (!o) return '…';
  if (o.kind === 'obj' && !o.plain) { const l = nodeLabel(o); return l === null ? o.type : `${o.type}(${clip(l, 12)})`; }
  if (depth > 1) return o.kind === 'list' ? '[…]' : '{…}';
  const parts = o.kind === 'map' || o.kind === 'obj'
    ? (o.items as [Val | string, Val][]).slice(0, 4).map(([k, x]) => `${typeof k === 'string' ? k : short(k, heap, quote, depth + 1)}: ${short(x, heap, quote, depth + 1)}`)
    : o.items.slice(0, 8).map(x => short(x, heap, quote, depth + 1));
  const more = o.items.length > parts.length ? ', …' : '';
  return clip(o.kind === 'list' ? `[${parts.join(', ')}${more}]` : `{${parts.join(', ')}${more}}`, 44);
}

/* ---------- Diff between steps ---------- */

export type Diff = { fresh: Set<string>; slots: Set<string>; vars: Set<string> };
const same = (a: Val | undefined, b: Val | undefined) => JSON.stringify(a) === JSON.stringify(b);

/** What changed between two steps. Slots are "objId/index", vars are "frameId/name". */
export function diffSteps(prev: Step | undefined, now: Step): Diff {
  const d: Diff = { fresh: new Set(), slots: new Set(), vars: new Set() };
  if (!prev) return d;
  for (const [id, o] of Object.entries(now.heap)) {
    const p = prev.heap[id];
    if (!p || p.kind !== o.kind) { d.fresh.add(id); continue; }
    if (o.kind === 'map') {
      const old = new Map((p.items as [Val, Val][]).map(([k, v]) => [JSON.stringify(k), v]));
      o.items.forEach(([k, v], i) => { if (!old.has(JSON.stringify(k)) || !same(old.get(JSON.stringify(k)), v)) d.slots.add(`${id}/${i}`); });
    } else if (o.kind === 'set') {
      const old = new Set((p.items as Val[]).map(v => JSON.stringify(v)));
      o.items.forEach((v, i) => { if (!old.has(JSON.stringify(v))) d.slots.add(`${id}/${i}`); });
    } else if (o.kind === 'obj') {
      const old = new Map(p.items as [string, Val][]);
      o.items.forEach(([k, v], i) => { if (!same(old.get(k), v)) d.slots.add(`${id}/${i}`); });
    } else {
      // a queue losing its first element shifts everything; that is a removal, not a change to every cell
      const a = p.items as Val[], b = o.items;
      const shifted = b.length < a.length && b.every((v, i) => same(v, a[i + a.length - b.length]));
      if (!shifted) b.forEach((v, i) => { if (!same(a[i], v)) d.slots.add(`${id}/${i}`); });
    }
  }
  const olds = new Map(prev.frames.map(f => [f.id, new Map(f.vars)]));
  for (const f of now.frames) {
    const old = olds.get(f.id);
    for (const [n, v] of f.vars) if (!old || !old.has(n) || !same(old.get(n), v)) d.vars.add(`${f.id}/${n}`);
  }
  return d;
}

/* ---------- Which types are nodes ---------- */

type Shape = 'tree' | 'list' | 'graph';
type TypeInfo = { shape: Shape; name: string; links: string[]; back: string[]; binary: [string, string] | null };
const BACK = /^(_*)(prev|previous|parent|back|up|pre|par)$/i;
const LEFT = /^_*(left|l|lft|lchild|left_?child)$/i, RIGHT = /^_*(right|r|rgt|rchild|right_?child)$/i, NEXT = /^_*(next|nxt|link)$/i;
const GRAPHY = /neigh|adj|edge|friend|connect|links/i;

const typeKey = (o: HeapObj) => o.kind === 'obj' && o.plain ? `{${o.items.map(i => i[0]).sort().join()}}` : o.type;

/** Same-type objects that a field leads to, directly or through a container. */
function targets(v: Val, heap: Step['heap'], key: string): { id: string; label?: string }[] {
  if (!isRef(v)) return [];
  const o = heap[v.r];
  if (!o) return [];
  if (o.kind === 'obj' && typeKey(o) === key) return [{ id: v.r }];
  const pick = (x: Val, label?: string) => isRef(x) && heap[x.r]?.kind === 'obj' && typeKey(heap[x.r]) === key ? [{ id: x.r, label }] : [];
  if (o.kind === 'list' || o.kind === 'set') return o.items.flatMap(x => pick(x));
  if (o.kind === 'map') return o.items.flatMap(([k, x]) => pick(x, short(k, heap)));
  return o.kind === 'obj' && o.plain ? o.items.flatMap(([k, x]) => pick(x, k)) : [];
}

function inferTypes(steps: Step[]): Map<string, TypeInfo> {
  const direct = new Map<string, Set<string>>(), viaBox = new Map<string, Set<string>>(), fields = new Map<string, Set<string>>(), names = new Map<string, string>();
  const shared = new Set<string>();
  const add = (m: Map<string, Set<string>>, k: string, v: string) => { let s = m.get(k); if (!s) m.set(k, s = new Set()); s.add(v); };
  for (const s of steps) {
    const parents = new Map<string, string>();
    for (const [id, o] of Object.entries(s.heap)) {
      if (o.kind !== 'obj') continue;
      const key = typeKey(o);
      names.set(key, o.plain ? 'object' : o.type);
      for (const [f, v] of o.items) {
        add(fields, key, f);
        if (!isRef(v)) continue;
        const t = targets(v, s.heap, key);
        if (!t.length) continue;
        add(s.heap[v.r].kind === 'obj' && typeKey(s.heap[v.r]) === key ? direct : viaBox, key, f);
        if (!BACK.test(f)) for (const x of t) { if (parents.has(x.id) && parents.get(x.id) !== id || x.id === id) shared.add(key); parents.set(x.id, id); }
      }
    }
  }
  const out = new Map<string, TypeInfo>();
  for (const [key, fs] of fields) {
    const all = [...fs];
    const l = all.find(f => LEFT.test(f)), r = all.find(f => RIGHT.test(f)), next = all.find(f => NEXT.test(f));
    const d = [...(direct.get(key) ?? [])], box = [...(viaBox.get(key) ?? [])];
    const back = all.filter(f => BACK.test(f));
    const name = names.get(key)!;
    if (l && r && (d.length || !key.startsWith('{') || all.length <= 4)) out.set(key, { shape: 'tree', name, links: [l, r], back, binary: [l, r] });
    else if (next && !box.length) out.set(key, { shape: 'list', name, links: [next, ...d.filter(f => f !== next && !BACK.test(f))], back, binary: null });
    else if (d.length || box.length) {
      const links = [...d, ...box].filter(f => !BACK.test(f));
      if (!links.length) { if (back.length) out.set(key, { shape: 'tree', name, links: [], back, binary: null }); continue; }
      const shape: Shape = d.length === 1 && !box.length ? 'list' : links.some(f => GRAPHY.test(f)) || shared.has(key) ? 'graph' : 'tree';
      out.set(key, { shape, name, links, back, binary: null });
    }
  }
  return out;
}

/* ---------- Building scenes ---------- */

const textW = (s: string) => Math.max(1, s.length) * 8.6;
const clampW = (cells: { text: string }[], min = 40, max = 150) => Math.min(max, Math.max(min, ...cells.map(c => textW(c.text) + 18)));

export class SceneBuilder {
  readonly types: Map<string, TypeInfo>;
  readonly diffs: Diff[];
  private raw: Block[][];
  private maxSize = new Map<string, { w: number; h: number }>();
  private order = new Map<string, number>();
  private listOrder: Map<string, string[]>[] = [];
  private seen = new Map<string, number>();
  private src: string;
  private trace: Trace;

  constructor(trace: Trace, code: string) {
    this.trace = trace;
    this.src = code;
    this.types = inferTypes(trace.steps);
    this.diffs = trace.steps.map((s, i) => diffSteps(trace.steps[i - 1], s));
    for (const s of trace.steps) for (const id of Object.keys(s.heap)) if (!this.seen.has(id)) this.seen.set(id, this.seen.size);
    this.orderLists();
    this.raw = trace.steps.map((_, i) => this.build(i));
    for (const blocks of this.raw) for (const b of blocks) {
      const m = this.maxSize.get(b.id);
      this.maxSize.set(b.id, { w: Math.max(m?.w ?? 0, b.w), h: Math.max(m?.h ?? 0, b.h) });
      if (!this.order.has(b.id)) this.order.set(b.id, this.order.size);
    }
  }

  /**
   * Keeps linked-list nodes in a stable row. A node takes its place when it is first linked and then stays,
   * so reversing a list flips the arrows instead of shuffling the boxes.
   */
  private orderLists() {
    const rows = new Map<string, string[]>(), settled = new Set<string>();
    for (const s of this.trace.steps) {
      for (const [id, o] of Object.entries(s.heap)) {
        const key = o.kind === 'obj' ? typeKey(o) : '', t = this.types.get(key);
        if (t?.shape !== 'list') continue;
        let row = rows.get(key);
        if (!row) rows.set(key, row = []);
        if (!row.includes(id)) row.push(id);
      }
      for (const [key, row] of rows) {
        const f = this.types.get(key)!.links[0];
        for (const id of [...row]) {
          const o = s.heap[id];
          if (!o || o.kind !== 'obj') continue;
          const v = o.items.find(x => x[0] === f)?.[1];
          if (!v || !isRef(v) || !row.includes(v.r) || v.r === id) continue;
          const a = settled.has(id), b = settled.has(v.r);
          if (!a) { row.splice(row.indexOf(id), 1); row.splice(row.indexOf(v.r), 0, id); }
          else if (!b) { row.splice(row.indexOf(v.r), 1); row.splice(row.indexOf(id) + 1, 0, v.r); }
          settled.add(id).add(v.r);
        }
      }
      this.listOrder.push(new Map([...rows].map(([k, r]) => [k, r.filter(id => s.heap[id])])));
    }
  }

  /** Lays blocks out in rows. Each block reserves the largest size it ever reaches, so neighbours stay put as it grows. */
  scene(i: number): Scene {
    const GAP = 36, MAX_W = 860;
    const rank = (b: Block) => (b.body.k === 'nodes' ? 0 : 1000) + this.order.get(b.id)!;
    const blocks = [...(this.raw[i] ?? [])].sort((a, b) => rank(a) - rank(b));
    let x = 0, y = 0, rowH = 0, w = 0;
    const placed = blocks.map(b => {
      const m = this.maxSize.get(b.id)!;
      if (x > 0 && x + m.w > MAX_W) { x = 0; y += rowH + GAP; rowH = 0; }
      const p = { ...b, x, y };
      x += m.w + GAP;
      rowH = Math.max(rowH, m.h);
      w = Math.max(w, x - GAP);
      return p;
    });
    return { blocks: placed, w, h: y + rowH };
  }

  private build(i: number): Block[] {
    const s = this.trace.steps[i], heap = s.heap, diff = this.diffs[i];
    const top = s.frames[s.frames.length - 1];
    const blocks: Block[] = [];

    // names for every object that a variable refers to
    const names = new Map<string, { name: string; live: boolean; fn: string }[]>();
    for (const f of [...s.frames].reverse()) for (const [n, v] of f.vars) if (isRef(v)) {
      const l = names.get(v.r) ?? [];
      if (!l.some(x => x.name === n)) l.push({ name: n, live: f === top, fn: f.name });
      names.set(v.r, l);
    }
    const infoOf = (id: string) => { const o = heap[id]; return o?.kind === 'obj' ? this.types.get(typeKey(o)) : undefined; };
    const inner = new Set<string>(); // containers owned by nodes, or already drawn as part of something else

    // fields of plain objects act as names too: tree.root, heap.heap
    for (const [id, o] of Object.entries(heap)) {
      if (o.kind !== 'obj') continue;
      if (infoOf(id)) { for (const [, v] of o.items) if (isRef(v) && heap[v.r]?.kind !== undefined && !infoOf(v.r)) inner.add(v.r); continue; }
      if (o.plain && !names.has(id)) continue;
      const owner = names.get(id)?.[0];
      for (const [f, v] of o.items) if (isRef(v)) {
        const l = names.get(v.r) ?? [];
        const n = `${owner ? owner.name : o.type}.${f}`;
        if (!l.some(x => x.name === n)) l.push({ name: n, live: false, fn: '' });
        names.set(v.r, l);
        if (!infoOf(v.r)) inner.delete(v.r);
      }
    }

    /* --- node structures --- */
    const groups = new Map<string, string[]>();
    for (const [id, o] of Object.entries(heap)) if (infoOf(id)) { const k = typeKey(o); groups.set(k, [...(groups.get(k) ?? []), id]); }
    const onPath = new Set<string>();
    for (const f of s.frames.slice(0, -1)) if (f.name === top?.name) for (const [, v] of f.vars) if (isRef(v)) onPath.add(v.r);

    for (const [key, ids] of groups) {
      const t = this.types.get(key)!;
      ids.sort((a, b) => this.seen.get(a)! - this.seen.get(b)!);
      const nodes = new Map<string, SNode>();
      const edges: SEdge[] = [];
      const incoming = new Map<string, string>();
      const kids = new Map<string, string[]>();
      for (const id of ids) {
        const o = heap[id] as HeapObj & { kind: 'obj' };
        const mine: string[] = [];
        o.items.forEach(([f, v], fi) => {
          const back = t.back.includes(f);
          if (!back && !t.links.includes(f)) return;
          const boxed = isRef(v) && !(heap[v.r]?.kind === 'obj' && typeKey(heap[v.r]) === key);
          for (const x of targets(v, heap, key)) {
            const changed = diff.slots.has(`${id}/${fi}`) || boxed && [...diff.slots].some(q => q.startsWith((v as { r: string }).r + '/')) && diff.fresh.has(x.id);
            edges.push({ id: `${id}.${f}>${x.id}`, from: id, to: x.id, label: x.label ?? (t.shape === 'list' && f !== t.links[0] && !back ? f : undefined), back, changed, directed: true, row: t.shape === 'list' });
            if (!back) { mine.push(x.id); if (x.label) incoming.set(x.id, x.label); }
          }
        });
        kids.set(id, mine);
        const label = nodeLabel(o);
        nodes.set(id, {
          id, obj: id, x: 0, y: 0, w: R * 2, h: R * 2, shape: t.shape === 'list' ? 'box' : 'circle', label: label === null ? '' : clip(label, 9),
          tags: (names.get(id) ?? []).slice(0, 5).map(n => ({ text: n.name, live: n.live })),
          fresh: diff.fresh.has(id), changed: o.items.some((_, fi) => diff.slots.has(`${id}/${fi}`)), path: onPath.has(id),
          mark: t.shape === 'tree' && !t.binary && o.items.some(([, v]) => !isRef(v) && v.k === 'b' && /^true$/i.test(v.v)),
        });
      }
      for (const n of nodes.values()) {
        if (!n.label) n.label = incoming.get(n.id) ?? '•';
        const w = textW(n.label) + 18;
        if (n.shape === 'box') { n.w = Math.max(44, w) + 24; n.h = 40; n.ends = !isRefField(heap[n.id], t.links[0]); } else if (w > n.w) n.w = w;
      }
      if (t.shape === 'list') {
        let x = 0;
        for (const id of this.listOrder[i].get(key) ?? ids) { const n = nodes.get(id)!; n.x = x + n.w / 2; n.y = 74; x += n.w + 46; }
      } else if (t.shape === 'tree') layoutTree(ids, nodes, kids, t.binary ? id => { const o = heap[id] as HeapObj & { kind: 'obj' }; return t.binary!.map(f => targets(o.items.find(x => x[0] === f)?.[1] ?? { k: '0', v: '' }, heap, key)[0]?.id ?? null); } : null);
      else layoutLayers(ids, nodes, kids);
      blocks.push(nodeBlock(`t:${key}`, t.name, t.shape === 'tree' ? 'tree' : t.shape === 'list' ? 'linked list' : 'graph', [...nodes.values()], edges));
    }

    /* --- containers --- */
    const taken = new Set<string>();
    const uid = (base: string) => { let k = base, n = 2; while (taken.has(k)) k = `${base}#${n++}`; taken.add(k); return k; };
    const cell = (v: Val, slot: string): Cell => ({ text: clip(short(v, heap), 18), ref: isRef(v) && infoOf(v.r) ? v.r : undefined, changed: diff.slots.has(slot) });

    for (const [id, ns] of [...names].sort((a, b) => this.seen.get(a[0])! - this.seen.get(b[0])!)) {
      const o = heap[id];
      if (!o || infoOf(id) || inner.has(id) && !ns.some(n => n.fn)) continue;
      const bases = ns.map(n => n.name.replace(/^.*\./, ''));
      const title = [...new Set(ns.map(n => n.name))].slice(0, 3).join(', ');
      const key = uid(`v:${ns[ns.length - 1].fn}.${ns[ns.length - 1].name}`);
      const base = { id: key, obj: id, title, x: 0, y: 0 };
      const size = (w: number, h: number) => ({ w: Math.max(w, title.length * 8 + o.type.length * 7 + 24), h: HEAD + h });

      const g = adjacency(o, heap, bases);
      if (g) { blocks.push(this.graphBlock(base, g, s, top, diff, id)); continue; }

      if (o.kind === 'list') {
        const total = o.size ?? o.items.length;
        const rows = o.items.map(v => isRef(v) && heap[v.r]?.kind === 'list' ? heap[v.r] : null);
        if (o.items.length && rows.every(r => r) && rows.some(r => r!.items.length) && !rows.some(r => (r!.items as Val[]).some(v => isRef(v) && heap[v.r]?.kind === 'list'))) {
          const grid = rows.map((r, ri) => (r!.items as Val[]).slice(0, 40).map((v, ci) => cell(v, `${(o.items[ri] as { r: string }).r}/${ci}`)));
          const cw = clampW(grid.flat(), 38, 110);
          const at = this.gridCursor(bases, top);
          const cols = Math.max(1, ...grid.map(r => r.length));
          blocks.push({ ...base, type: `${rows.length} × ${cols}`, ...size(cols * cw + 28, grid.length * 36 + 22), body: { k: 'grid', rows: grid, cw, ...at } });
          continue;
        }
        const cells = o.items.slice(0, 60).map((v, k) => cell(v, `${id}/${k}`));
        const cw = clampW(cells);
        if (bases.some(b => /heap|^pq$|priority/i.test(b)) || /priority/i.test(o.type)) {
          if (cells.length && cells.length <= 31) {
            const nodes = new Map<string, SNode>(), kids = new Map<string, string[]>(), ids = cells.map((_, k) => `${id}:${k}`);
            const edges: SEdge[] = [];
            cells.forEach((c, k) => {
              nodes.set(ids[k], { id: ids[k], obj: id, x: 0, y: 0, w: Math.max(R * 2, textW(c.text) + 18), h: R * 2, shape: 'circle', label: c.text, tags: [], changed: c.changed });
              if (k) edges.push({ id: ids[k] + '^', from: ids[(k - 1) >> 1], to: ids[k], directed: false });
            });
            layoutTree(ids, nodes, kids, nid => { const k = +nid.slice(nid.lastIndexOf(':') + 1); return [2 * k + 1, 2 * k + 2].map(c => c < cells.length ? ids[c] : null); });
            blocks.push(nodeBlock(key + ':tree', title, 'heap as a tree', [...nodes.values()], edges));
          }
        }
        blocks.push({ ...base, type: `${o.type}, length ${total}`, ...size(Math.max(1, cells.length) * cw, CELL_H + 40), body: { k: 'array', cells, cw, pointers: this.pointers(bases, top, cells.length, s), more: total - cells.length } });
      } else if (o.kind === 'set') {
        const cells = o.items.slice(0, 48).map((v, k) => cell(v, `${id}/${k}`));
        const cw = clampW(cells);
        blocks.push({ ...base, type: `${o.type}, size ${o.size ?? cells.length}`, ...size(Math.min(PER_SET_ROW, Math.max(1, cells.length)) * (cw + 6), Math.max(1, Math.ceil(cells.length / PER_SET_ROW)) * 38), body: { k: 'set', cells, cw, more: (o.size ?? cells.length) - cells.length } });
      } else {
        const entries = (o.items as [Val | string, Val][]).slice(0, 24).map(([k, v], n) => ({ key: typeof k === 'string' ? k : clip(short(k, heap), 16), val: cell(v, `${id}/${n}`) }));
        const kw = clampW(entries.map(e => ({ text: e.key })), 44, 150), vw = clampW(entries.map(e => e.val), 56, 170);
        const total = o.size || o.items.length;
        blocks.push({ ...base, type: o.kind === 'obj' ? o.plain ? 'object' : o.type : `${o.type}, size ${total}`, ...size(kw + vw, Math.max(1, entries.length) * ROW_H), body: { k: 'map', rows: entries, kw, vw, more: total - entries.length } });
      }
    }
    return blocks;
  }

  /** Integer variables the program uses to index this array become pointers under it. */
  private pointers(bases: string[], top: Frame | undefined, len: number, s: Step): { at: number; names: string[] }[] {
    const by = new Map<number, string[]>();
    const lists = top ? new Set(top.vars.flatMap(([, v]) => isRef(v) && s.heap[v.r]?.kind === 'list' ? [v.r] : [])).size : 0;
    for (const [n, v] of top?.vars ?? []) {
      if (isRef(v) || v.k !== 'n' || !/^-?\d+$/.test(v.v)) continue;
      const at = +v.v;
      if (at < 0 || at >= len) continue;
      const used = bases.some(b => new RegExp(`\\b${b}\\s*\\[\\s*${n}\\s*([+-]\\s*\\d+\\s*)?\\]`).test(this.src));
      if (used || lists === 1 && /^(lo|low|hi|high|mid|left|right|start|end)$/i.test(n)) by.set(at, [...(by.get(at) ?? []), n]);
    }
    return [...by].map(([at, names]) => ({ at, names }));
  }

  private gridCursor(bases: string[], top: Frame | undefined): { row?: number; col?: number } {
    const ints = new Map((top?.vars ?? []).flatMap(([n, v]) => !isRef(v) && v.k === 'n' && /^\d+$/.test(v.v) ? [[n, +v.v] as const] : []));
    for (const b of bases) for (const m of this.src.matchAll(new RegExp(`\\b${b}\\s*\\[\\s*(\\w+)\\s*\\]\\s*\\[\\s*(\\w+)\\s*\\]`, 'g')))
      if (ints.has(m[1]) && ints.has(m[2])) return { row: ints.get(m[1]), col: ints.get(m[2]) };
    return {};
  }

  /** Draws an adjacency list or map as a graph, marking what the algorithm has visited or queued. */
  private graphBlock(base: { id: string; obj: string; title: string }, g: Adj, s: Step, top: Frame | undefined, diff: Diff, id: string): Block {
    const visited = new Set<string>(), waiting = new Set<string>(), tags = new Map<string, Tag[]>();
    for (const f of s.frames) for (const [n, v] of f.vars) {
      if (!isRef(v)) {
        if (f === top && g.keys.includes(v.v) && v.k !== 'b' && !(g.numeric && !this.usesAsNode(n, base.title))) tags.set(v.v, [...(tags.get(v.v) ?? []), { text: n, live: true }]);
        continue;
      }
      const o = s.heap[v.r];
      if (!o || v.r === id) continue;
      const into = /visit|seen|done|explored|closed/i.test(n) ? visited : /queue|stack|frontier|heap|open|^q$|^st$|^pq$/i.test(n) ? waiting : null;
      if (!into) continue;
      if (o.kind === 'list' && o.items.length === g.keys.length && o.items.every(x => !isRef(x) && x.k === 'b')) o.items.forEach((x, k) => { if (/true/i.test((x as Prim).v)) into.add(g.keys[k]); });
      else if (o.kind === 'map') o.items.forEach(([k, x]) => { if (!isRef(k) && (isRef(x) || !/^(false|0)$/i.test(x.v))) into.add(k.v); });
      else if (o.kind !== 'obj') for (const x of o.items) {
        if (!isRef(x)) into.add(x.v);
        else for (const y of (s.heap[x.r]?.items ?? []) as unknown[]) { const p = Array.isArray(y) ? y[1] : y; if (p && !isRef(p) && g.keys.includes(p.v)) { into.add(p.v); break; } }
      }
    }
    const nid = (k: string) => `${id}:${k}`;
    const nodes = new Map(g.keys.map(k => [nid(k), {
      id: nid(k), obj: id, x: 0, y: 0, w: Math.max(R * 2, textW(k) + 18), h: R * 2, shape: 'circle' as const, label: clip(k, 12),
      tags: tags.get(k) ?? [], visited: visited.has(k), waiting: waiting.has(k), fresh: diff.fresh.has(id),
    } satisfies SNode]));
    const kids = new Map(g.keys.map(k => [nid(k), g.edges.filter(e => e.from === k).map(e => nid(e.to))]));
    const both = new Set(g.edges.map(e => `${e.from}>${e.to}`));
    const mutual = g.edges.length > 0 && g.edges.every(e => both.has(`${e.to}>${e.from}`));
    const edges = g.edges.filter(e => !mutual || e.from <= e.to).map(e => ({ id: `${nid(e.from)}>${nid(e.to)}`, from: nid(e.from), to: nid(e.to), label: e.weight, directed: !mutual }));
    layoutLayers([...nodes.keys()], nodes, kids);
    return nodeBlock(base.id, base.title, 'graph', [...nodes.values()], edges);
  }

  /** For graphs numbered 0..n, only tag variables that are used to look nodes up. */
  private usesAsNode(n: string, title: string): boolean {
    return title.split(', ').some(b => new RegExp(`\\b${b.replace(/^.*\./, '')}\\s*\\[\\s*${n}\\s*\\]`).test(this.src)) || /^(node|cur|curr|u|v|nb|neighbor|next|nxt|start|src)$/i.test(n);
  }
}

const isRefField = (o: HeapObj | undefined, f: string) => o?.kind === 'obj' && o.items.some(([n, v]) => n === f && isRef(v));

type Adj = { keys: string[]; edges: { from: string; to: string; weight?: string }[]; numeric: boolean };

/** Recognises {node: [neighbours]}, {node: {neighbour: weight}} and [[neighbours], …]. */
function adjacency(o: HeapObj, heap: Step['heap'], bases: string[]): Adj | null {
  const named = bases.some(b => /graph|adj|neighbo|^g$/i.test(b));
  let rows: [string, Val][];
  if (o.kind === 'map') rows = o.items.filter(([k]) => !isRef(k)).map(([k, v]) => [(k as Prim).v, v]);
  else if (o.kind === 'obj' && o.plain) rows = o.items;
  else if (o.kind === 'list' && named) rows = o.items.map((v, i) => [String(i), v]);
  else return null;
  if (rows.length < 2 || rows.length > 40) return null;
  const keys = rows.map(r => r[0]), known = new Set(keys);
  const edges: Adj['edges'] = [];
  for (const [from, v] of rows) {
    const c = isRef(v) ? heap[v.r] : undefined;
    if (!c || c.kind === 'obj' && !c.plain) return null;
    const put = (to: string, weight?: string) => {
      if (!known.has(to)) { if (!named || o.kind === 'list') return false; known.add(to); keys.push(to); }
      edges.push({ from, to, weight });
      return true;
    };
    if (c.kind === 'map' || c.kind === 'obj') { for (const [k, w] of c.items as [Val | string, Val][]) if (!put(typeof k === 'string' ? k : short(k, heap), short(w, heap))) return null; }
    else for (const x of c.items) {
      if (!isRef(x)) { if (!put(x.v)) return null; continue; }
      const p = heap[x.r];
      const parts = p?.kind === 'list' ? p.items : p?.kind === 'obj' ? p.items.map(i => i[1]) : [];
      if (parts.length < 1 || parts.length > 3 || parts.some(isRef)) return null;
      const at = parts.findIndex(q => known.has((q as Prim).v));
      if (at < 0 || !put((parts[at] as Prim).v, parts.length > 1 ? (parts[at === 0 ? 1 : 0] as Prim).v : undefined)) return null;
    }
  }
  return edges.length || named ? { keys, edges, numeric: o.kind === 'list' } : null;
}

/* ---------- Layout ---------- */

const TAG_H = 18;

function nodeBlock(id: string, title: string, type: string, nodes: SNode[], edges: SEdge[]): Block {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const n of nodes) {
    minX = Math.min(minX, n.x - n.w / 2); maxX = Math.max(maxX, n.x + n.w / 2);
    minY = Math.min(minY, n.y - n.h / 2 - TAG_H * 2); maxY = Math.max(maxY, n.y + n.h / 2);
  }
  const listy = nodes.some(n => n.shape === 'box');
  for (const n of nodes) { n.x -= minX - 6; n.y -= minY - HEAD; }
  return { id, title, type, x: 0, y: 0, w: Math.max(maxX - minX + 12, 120), h: maxY - minY + HEAD + (listy ? 56 : 14), body: { k: 'nodes', nodes, edges } };
}

function layoutTree(ids: string[], nodes: Map<string, SNode>, kids: Map<string, string[]>, binary: ((id: string) => (string | null)[]) | null) {
  const children = new Set<string>();
  const slots = (id: string) => binary ? binary(id) : kids.get(id) ?? [];
  for (const id of ids) for (const k of slots(id)) if (k) children.add(k);
  const seen = new Set<string>();
  let x = 0;
  const wide = Math.max(...[...nodes.values()].map(n => n.w));
  const stepX = binary ? Math.max(38, wide * 0.72) : wide + 18, stepY = 76;
  const walk = (id: string, depth: number) => {
    if (seen.has(id)) return;
    seen.add(id);
    const n = nodes.get(id)!;
    n.y = depth * stepY;
    if (binary) {
      const [l, r] = binary(id);
      if (l) walk(l, depth + 1);
      n.x = x; x += stepX;
      if (r) walk(r, depth + 1);
    } else {
      const own = (kids.get(id) ?? []).filter(k => !seen.has(k));
      for (const k of own) walk(k, depth + 1);
      const xs = own.map(k => nodes.get(k)!.x);
      if (xs.length) n.x = (Math.min(...xs) + Math.max(...xs)) / 2;
      else { n.x = x; x += stepX; }
    }
  };
  for (const id of ids) if (!children.has(id) && !seen.has(id)) { walk(id, 0); x += 34; }
  for (const id of ids) if (!seen.has(id)) { walk(id, 0); x += 34; } // cycles
}

function layoutLayers(ids: string[], nodes: Map<string, SNode>, kids: Map<string, string[]>) {
  const near = new Map<string, Set<string>>(ids.map(id => [id, new Set()]));
  const incoming = new Map<string, number>();
  for (const [a, ks] of kids) for (const b of ks) if (near.has(b)) { near.get(a)!.add(b); near.get(b)!.add(a); incoming.set(b, (incoming.get(b) ?? 0) + 1); }
  const level = new Map<string, number>();
  let y0 = 0;
  for (const start of [...ids.filter(id => !incoming.get(id)), ...ids]) {
    if (level.has(start)) continue;
    const layers: string[][] = [];
    const queue = [start];
    level.set(start, 0);
    while (queue.length) {
      const id = queue.shift()!, l = level.get(id)!;
      (layers[l] ??= []).push(id);
      for (const k of near.get(id)!) if (!level.has(k)) { level.set(k, l + 1); queue.push(k); }
    }
    const tall = Math.max(...layers.map(l => l.length));
    layers.forEach((layer, l) => layer.forEach((id, k) => {
      const n = nodes.get(id)!;
      n.x = l * 104 + (k % 2 && layer.length > 2 ? 22 : 0);
      n.y = y0 + (k + (tall - layer.length) / 2) * 84;
    }));
    y0 += tall * 84;
  }
}
