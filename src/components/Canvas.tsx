import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as PE } from 'react';
import { CELL_H, HEAD, R, ROW_H, type Block, type Cell, type SEdge, type SNode, type Scene } from '../lib/scene.ts';

type Pt = { x: number; y: number };
const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Eases every id towards its target; ids seen for the first time start in place. */
function useTween(targets: Map<string, Pt>, instant: boolean): Map<string, Pt> {
  const cur = useRef(new Map<string, Pt>());
  const raf = useRef(0);
  const [, tick] = useState(0);
  useLayoutEffect(() => {
    const from = new Map([...targets].map(([k, t]) => [k, cur.current.get(k) ?? t]));
    if (instant || still()) { cur.current = new Map(targets); tick(n => n + 1); return; }
    const t0 = performance.now(), D = 280;
    const step = (now: number) => {
      const p = Math.min(1, (now - t0) / D), e = 1 - (1 - p) ** 3;
      cur.current = new Map([...targets].map(([k, t]) => { const f = from.get(k)!; return [k, { x: f.x + (t.x - f.x) * e, y: f.y + (t.y - f.y) * e }]; }));
      tick(n => n + 1);
      if (p < 1) raf.current = requestAnimationFrame(step);
    };
    cur.current = from;
    raf.current = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf.current);
  }, [targets, instant]);
  return new Map([...targets].map(([k, t]) => [k, cur.current.get(k) ?? t]));
}

type Props = { scene: Scene; runId: number; selected: string | null; hover: string | null; onSelect: (id: string | null) => void; onHover: (id: string | null) => void; fast: boolean };

export function Canvas({ scene, runId, selected, hover, onSelect, onHover, fast }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 800, h: 500 });
  const [view, setView] = useState({ x: 24, y: 24, k: 1 });
  const [free, setFree] = useState(false); // the user has panned or zoomed
  const [moved, setMoved] = useState<Map<string, Pt>>(new Map());
  const drag = useRef<{ id: string | null; x: number; y: number; ox: number; oy: number; far: boolean } | null>(null);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    const ro = new ResizeObserver(([e]) => setSize({ w: e.contentRect.width, h: e.contentRect.height }));
    ro.observe(box.current!);
    return () => ro.disconnect();
  }, []);
  useEffect(() => { setMoved(new Map()); setFree(false); }, [runId]);

  const fit = useMemo(() => {
    const k = Math.min(1.25, Math.max(0.35, Math.min((size.w - 56) / Math.max(scene.w, 1), (size.h - 48) / Math.max(scene.h, 1))));
    return { x: Math.max(28, (size.w - scene.w * k) / 2), y: Math.max(20, Math.min(56, (size.h - scene.h * k) / 2)), k };
  }, [size.w, size.h, scene.w, scene.h]);
  const v = free ? view : fit;

  const targets = useMemo(() => {
    const m = new Map<string, Pt>();
    for (const b of scene.blocks) {
      const o = moved.get(b.id) ?? { x: 0, y: 0 };
      m.set(b.id, { x: b.x + o.x, y: b.y + o.y });
      if (b.body.k === 'nodes') for (const n of b.body.nodes) { const d = moved.get(n.id) ?? { x: 0, y: 0 }; m.set(n.id, { x: b.x + o.x + n.x + d.x, y: b.y + o.y + n.y + d.y }); }
    }
    m.set('$view', { x: v.x, y: v.y });
    m.set('$zoom', { x: v.k, y: 0 });
    return m;
  }, [scene, moved, v.x, v.y, v.k]);
  const pos = useTween(targets, dragging || fast);
  const at = pos.get('$view')!, k = pos.get('$zoom')!.x;

  useEffect(() => {
    const el = box.current!;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect(), px = e.clientX - r.left, py = e.clientY - r.top;
      const nk = Math.min(3, Math.max(0.2, v.k * Math.exp(-e.deltaY * 0.0014)));
      setView({ k: nk, x: px - (px - v.x) * nk / v.k, y: py - (py - v.y) * nk / v.k });
      setFree(true);
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [v]);

  const down = (id: string | null) => (e: PE) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const o = id ? moved.get(id) ?? { x: 0, y: 0 } : v;
    drag.current = { id, x: e.clientX, y: e.clientY, ox: o.x, oy: o.y, far: false };
    box.current!.setPointerCapture(e.pointerId);
  };
  const move = (e: PE) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    if (!d.far && Math.hypot(dx, dy) < 4) return;
    d.far = true;
    setDragging(true);
    if (d.id) setMoved(m => new Map(m).set(d.id!, { x: d.ox + dx / v.k, y: d.oy + dy / v.k }));
    else { setView({ k: v.k, x: d.ox + dx, y: d.oy + dy }); setFree(true); }
  };
  const up = () => {
    const d = drag.current;
    drag.current = null;
    setDragging(false);
    if (d && !d.far) onSelect(d.id ? objOf(scene, d.id) : null);
  };
  const zoom = (f: number) => { setView({ k: Math.min(3, Math.max(0.2, v.k * f)), x: size.w / 2 - (size.w / 2 - v.x) * f, y: size.h / 2 - (size.h / 2 - v.y) * f }); setFree(true); };

  const p = { pos, selected, hover, down, onHover, onSelect };
  return (
    <div className={`canvas${dragging ? ' dragging' : ''}`} ref={box} onPointerDown={down(null)} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
      <svg width="100%" height="100%" role="img" aria-label={describe(scene)}>
        <defs>
          {['', '-now', '-back'].map(s => (
            <marker key={s} id={`arrow${s}`} className={`arrow${s}`} viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 1 9 5 0 9z" /></marker>
          ))}
        </defs>
        <g transform={`translate(${at.x} ${at.y}) scale(${k})`}>
          {scene.blocks.map(b => <BlockView key={b.id} b={b} {...p} />)}
        </g>
      </svg>
      <div className="zoom" onPointerDown={e => e.stopPropagation()}>
        <button onClick={() => zoom(1 / 1.25)} aria-label="Zoom out">−</button>
        <button onClick={() => { setFree(false); setMoved(new Map()); }}>Fit</button>
        <button onClick={() => zoom(1.25)} aria-label="Zoom in">+</button>
      </div>
    </div>
  );
}

const objOf = (s: Scene, id: string) => {
  for (const b of s.blocks) {
    if (b.id === id) return b.obj ?? null;
    if (b.body.k === 'nodes') { const n = b.body.nodes.find(n => n.id === id); if (n) return n.obj ?? null; }
  }
  return null;
};
const describe = (s: Scene) => s.blocks.length ? 'Data structures: ' + s.blocks.map(b => `${b.title} (${b.type})`).join(', ') : 'No data structures at this step';

type Shared = { pos: Map<string, Pt>; selected: string | null; hover: string | null; down: (id: string | null) => (e: PE) => void; onHover: (id: string | null) => void; onSelect: (id: string | null) => void };

function BlockView({ b, ...s }: { b: Block } & Shared) {
  const o = s.pos.get(b.id)!;
  const lit = !!b.obj && (s.hover === b.obj || s.selected === b.obj);
  return (
    <g className={`block${lit ? ' lit' : ''}`}>
      <g transform={`translate(${o.x} ${o.y})`} onPointerDown={s.down(b.id)} onPointerEnter={() => b.obj && s.onHover(b.obj)} onPointerLeave={() => s.onHover(null)}>
        <rect className="grab" x={-6} y={-4} width={b.w + 12} height={b.body.k === 'nodes' ? HEAD - 6 : b.h + 8} />
        <text className="b-title" y={12}>{b.title}<tspan className="b-type" dx={8}>{b.type}</tspan></text>
        {b.body.k !== 'nodes' && <g transform={`translate(0 ${HEAD})`}><BodyView b={b} {...s} /></g>}
      </g>
      {b.body.k === 'nodes' && <Nodes nodes={b.body.nodes} edges={b.body.edges} {...s} />}
    </g>
  );
}

function CellBox({ c, x, y, w, h, s, round }: { c: Cell; x: number; y: number; w: number; h: number; s: Shared; round?: number }) {
  const max = Math.max(2, Math.floor((w - 8) / 8.4));
  return (
    <g className={`cell${c.changed ? ' now' : ''}${c.on ? ' on' : ''}${c.ref ? ' ref' : ''}`} onPointerEnter={c.ref ? () => s.onHover(c.ref!) : undefined} onPointerLeave={c.ref ? () => s.onHover(null) : undefined}>
      <rect x={x} y={y} width={w} height={h} rx={round ?? 0} />
      <text x={x + w / 2} y={y + h / 2} key={c.changed ? c.text : ''}>{c.text.length > max ? c.text.slice(0, max - 1) + '…' : c.text}</text>
    </g>
  );
}

function BodyView({ b, ...s }: { b: Block } & Shared) {
  const d = b.body;
  if (d.k === 'array') return (
    <>
      {d.cells.length === 0 && <><rect className="empty" width={60} height={CELL_H} /><text className="hint" x={30} y={CELL_H / 2}>empty</text></>}
      {d.cells.map((c, i) => <g key={i}><CellBox c={{ ...c, on: d.pointers.some(p => p.at === i) }} x={i * d.cw} y={0} w={d.cw} h={CELL_H} s={s} /><text className="idx" x={i * d.cw + d.cw / 2} y={CELL_H + 11}>{i}</text></g>)}
      {d.pointers.map(p => (
        <g key={p.names.join()} className="ptr" style={{ transform: `translateX(${p.at * d.cw + d.cw / 2}px)` }}>
          <path d={`M0 ${CELL_H + 19}l4.5 7h-9z`} /><text y={CELL_H + 36}>{p.names.join(', ')}</text>
        </g>
      ))}
      {d.more > 0 && <text className="hint" x={d.cells.length * d.cw + 30} y={CELL_H / 2}>+{d.more}</text>}
    </>
  );
  if (d.k === 'grid') return (
    <g transform="translate(22 0)">
      {d.rows.map((r, y) => (
        <g key={y}>
          <text className={`idx${d.row === y ? ' live' : ''}`} x={-12} y={y * 36 + 18}>{y}</text>
          {r.map((c, x) => <CellBox key={x} c={{ ...c, on: d.row === y && d.col === x }} x={x * d.cw} y={y * 36} w={d.cw} h={36} s={s} />)}
        </g>
      ))}
      {d.rows[0]?.map((_, x) => <text key={x} className={`idx${d.col === x ? ' live' : ''}`} x={x * d.cw + d.cw / 2} y={d.rows.length * 36 + 12}>{x}</text>)}
    </g>
  );
  if (d.k === 'set') return (
    <>
      {d.cells.length === 0 && <><rect className="empty" width={60} height={32} rx={16} /><text className="hint" x={30} y={16}>empty</text></>}
      {d.cells.map((c, i) => <CellBox key={i} c={c} x={(i % 8) * (d.cw + 6)} y={Math.floor(i / 8) * 38} w={d.cw} h={32} s={s} round={16} />)}
    </>
  );
  if (d.k === 'map') return (
    <>
      {d.rows.length === 0 && <><rect className="empty" width={60} height={ROW_H} /><text className="hint" x={30} y={ROW_H / 2}>empty</text></>}
      {d.rows.map((r, i) => (
        <g key={r.key + i}>
          <rect className="key" x={0} y={i * ROW_H} width={d.kw} height={ROW_H} /><text className="key-t" x={d.kw / 2} y={i * ROW_H + ROW_H / 2}>{r.key}</text>
          <CellBox c={r.val} x={d.kw} y={i * ROW_H} w={d.vw} h={ROW_H} s={s} />
        </g>
      ))}
    </>
  );
  return null;
}

function Nodes({ nodes, edges, ...s }: { nodes: SNode[]; edges: SEdge[] } & Shared) {
  const by = new Map(nodes.map(n => [n.id, n]));
  const has = new Set(edges.map(e => `${e.from}>${e.to}`));
  return (
    <>
      {edges.map(e => {
        const a = by.get(e.from), b = by.get(e.to);
        if (!a || !b) return null;
        const g = path(e, a, b, s.pos.get(a.id)!, s.pos.get(b.id)!, has.has(`${e.to}>${e.from}`));
        return (
          <g key={e.id} className={`edge${e.changed ? ' now' : ''}${e.back ? ' back' : ''}`}>
            <path d={g.d} markerEnd={e.directed ? `url(#arrow${e.changed ? '-now' : e.back ? '-back' : ''})` : undefined} />
            {e.label && <><rect x={g.mx - e.label.length * 3.8 - 4} y={g.my - 8} width={e.label.length * 7.6 + 8} height={16} rx={3} /><text x={g.mx} y={g.my}>{e.label}</text></>}
          </g>
        );
      })}
      {nodes.map(n => {
        const p = s.pos.get(n.id)!;
        const cls = ['node', n.fresh && 'fresh', (n.changed || n.fresh) && 'now', n.path && 'path', n.visited && 'visited', n.waiting && 'waiting', n.obj && s.selected === n.obj && by.size > 0 && n.id === n.obj && 'sel', s.hover === n.id && 'lit', n.tags.some(t => t.live) && 'held'].filter(Boolean).join(' ');
        return (
          <g key={n.id} className={cls} transform={`translate(${p.x} ${p.y})`} onPointerDown={s.down(n.id)} onPointerEnter={() => s.onHover(n.id)} onPointerLeave={() => s.onHover(null)}
            tabIndex={0} role="button" aria-label={`Node ${n.label}${n.tags.length ? ', ' + n.tags.map(t => t.text).join(', ') : ''}`} onKeyDown={e => { if (e.key === 'Enter') s.onSelect(n.obj ?? null); }}>
            <g className="body">
              {n.shape === 'box'
                ? <><rect className="shell" x={-n.w / 2} y={-n.h / 2} width={n.w} height={n.h} /><path className="split" d={`M${n.w / 2 - 24} ${-n.h / 2}v${n.h}`} />
                  {n.ends ? <path className="split" d={`M${n.w / 2 - 24} ${n.h / 2}l24 ${-n.h}`} /> : <circle className="dot" cx={n.w / 2 - 12} r={3.5} />}
                  <text x={-12}>{n.label}</text></>
                : <><rect className="shell" x={-n.w / 2} y={-R} width={n.w} height={R * 2} rx={R} />{n.mark && <rect className="inner" x={-n.w / 2 + 4} y={-R + 4} width={n.w - 8} height={R * 2 - 8} rx={R - 4} />}<text>{n.label}</text></>}
            </g>
            <Tags n={n} />
          </g>
        );
      })}
    </>
  );
}

/** Variable names pointing at a node, stacked above it in rows of two. */
function Tags({ n }: { n: SNode }) {
  const rows: SNode['tags'][] = [];
  for (const t of n.tags) { const last = rows[rows.length - 1]; if (last && last.length < 2 && last.reduce((a, x) => a + x.text.length, t.text.length) < 12) last.push(t); else rows.push([t]); }
  return <>{rows.slice(0, 2).map((r, y) => {
    const ws = r.map(t => t.text.length * 6.7 + 10), total = ws.reduce((a, b) => a + b + 3, -3);
    let x = -total / 2;
    return r.map((t, i) => {
      const at = x; x += ws[i] + 3;
      return <g key={`${y}${i}`} className={`tag${t.live ? ' live' : ''}`} transform={`translate(${at} ${-n.h / 2 - 19 - y * 17})`}><rect width={ws[i]} height={15} rx={3} /><text x={ws[i] / 2} y={8}>{t.text}</text></g>;
    });
  })}</>;
}

/** Point where the line towards (tx, ty) leaves the node's outline. */
function rim(n: SNode, p: Pt, tx: number, ty: number, gap = 2): Pt {
  const dx = tx - p.x, dy = ty - p.y, d = Math.hypot(dx, dy) || 1;
  const flat = Math.max(0, n.w / 2 - R); // pill shape: circle swept along a segment
  const cx = p.x + Math.max(-flat, Math.min(flat, dx * R / d));
  return { x: cx + dx / d * (R + gap), y: p.y + dy / d * (R + gap) };
}

function path(e: SEdge, a: SNode, b: SNode, p: Pt, q: Pt, twoWay: boolean): { d: string; mx: number; my: number } {
  if (e.row) {
    const from = { x: p.x + a.w / 2 - 12, y: p.y }, right = q.x > p.x;
    const gapX = q.x - b.w / 2 - (p.x + a.w / 2);
    if (!e.back && !e.label && right && gapX < 80 && Math.abs(p.y - q.y) < 30) return { d: `M${from.x} ${from.y}L${q.x - b.w / 2 - 2} ${q.y}`, mx: (from.x + q.x) / 2, my: from.y - 10 };
    // everything else arcs below the row, or above it for "prev" links
    const s = e.back ? -1 : 1, y0 = p.y + s * a.h / 2, y1 = q.y + s * (b.h / 2 + 2), depth = Math.min(46, 22 + Math.abs(q.x - p.x) * 0.06);
    const x0 = e.back ? p.x - a.w / 2 + 10 : from.x, x1 = e.back ? q.x + 6 : q.x - 10;
    return { d: `M${x0} ${e.back ? y0 : from.y}C${x0} ${y0 + s * depth} ${x1} ${y1 + s * depth} ${x1} ${y1}`, mx: (x0 + x1) / 2, my: (y0 + y1) / 2 + s * depth * 0.75 };
  }
  if (a === b) return { d: `M${p.x + 10} ${p.y - R}C${p.x + 46} ${p.y - 66} ${p.x + 70} ${p.y - 10} ${p.x + a.w / 2 + 2} ${p.y}`, mx: p.x + 50, my: p.y - 40 };
  if (twoWay || e.back) {
    const mx = (p.x + q.x) / 2, my = (p.y + q.y) / 2, dx = q.x - p.x, dy = q.y - p.y, d = Math.hypot(dx, dy) || 1, off = 18;
    const c = { x: mx - dy / d * off, y: my + dx / d * off }, s = rim(a, p, c.x, c.y, 0), t = rim(b, q, c.x, c.y);
    return { d: `M${s.x} ${s.y}Q${c.x} ${c.y} ${t.x} ${t.y}`, mx: (mx + c.x) / 2, my: (my + c.y) / 2 };
  }
  const s = rim(a, p, q.x, q.y, 0), t = rim(b, q, p.x, p.y);
  return { d: `M${s.x} ${s.y}L${t.x} ${t.y}`, mx: (s.x + t.x) / 2, my: (s.y + t.y) / 2 };
}
