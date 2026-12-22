import { useEffect, useMemo, useRef } from 'react';
import { buildCalls } from '../lib/calls.ts';
import type { Trace } from '../types.ts';

export function Calls({ trace, step, onJump }: { trace: Trace; step: number; onJump: (i: number) => void }) {
  const { calls, w, h } = useMemo(() => buildCalls(trace), [trace]);
  const by = useMemo(() => new Map(calls.map(c => [c.id, c])), [calls]);
  const frames = trace.steps[step]?.frames ?? [];
  const active = new Set(frames.map(f => f.id)), top = frames[frames.length - 1]?.id;
  const box = useRef<HTMLDivElement>(null);
  const cur = top ? by.get(top) : undefined;
  useEffect(() => {
    const el = box.current;
    if (el && cur) el.scrollTo({ left: cur.x + 24 - el.clientWidth / 2, top: cur.y - el.clientHeight / 2, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }, [cur]);
  const shown = calls.filter(c => c.start <= step);
  return (
    <div className="calls" ref={box}>
      <svg width={w + 48} height={h + 40} role="img" aria-label="Function call tree">
        <g transform="translate(24 20)">
          {shown.map(c => { const p = c.parent && by.get(c.parent); return p ? <path key={c.id} className={active.has(c.id) ? 'link on' : 'link'} d={`M${p.x} ${p.y + 16}C${p.x} ${p.y + 42} ${c.x} ${c.y - 42} ${c.x} ${c.y - 16}`} /> : null; })}
          {shown.map(c => {
            const done = c.end < step || c.end === step && c.id !== top && !active.has(c.id);
            const text = c.parent ? `${c.name}(${c.args})` : c.name;
            return (
              <g key={c.id} className={`call${c.id === top ? ' top' : active.has(c.id) ? ' active' : ''}`} transform={`translate(${c.x} ${c.y})`} tabIndex={0} role="button"
                aria-label={`${text}${done && c.ret ? ` returned ${c.ret}` : ''}. Go to this call`} onClick={() => onJump(c.start)} onKeyDown={e => { if (e.key === 'Enter') onJump(c.start); }}>
                <rect x={-c.w / 2} y={-16} width={c.w} height={32} rx={4} /><text>{text}</text>
                {done && c.ret !== undefined && <text className="ret" y={29}>{c.ret.length > 14 ? c.ret.slice(0, 13) + '…' : c.ret}</text>}
              </g>
            );
          })}
        </g>
      </svg>
    </div>
  );
}
