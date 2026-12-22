import type { ReactNode } from 'react';

/** Inline Markdown: `code`, **bold**, *italic*. */
export function Inline({ s }: { s: string }) {
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of s.matchAll(/`([^`]+)`|\*\*([^*]+)\*\*|(?<![\w*])\*([^*\s][^*]*)\*(?!\w)/g)) {
    out.push(s.slice(last, m.index));
    out.push(m[1] !== undefined ? <code key={m.index}>{m[1]}</code> : m[2] !== undefined ? <strong key={m.index}><Inline s={m[2]} /></strong> : <em key={m.index}>{m[3]}</em>);
    last = m.index + m[0].length;
  }
  out.push(s.slice(last));
  return <>{out}</>;
}

/** The small Markdown subset the tutor is asked to use. */
export function Markdown({ text, onUse, live }: { text: string; onUse: (code: string) => void; live: boolean }) {
  const out: ReactNode[] = [];
  const parts = text.split(/^```/m);
  parts.forEach((part, i) => {
    if (i % 2) {
      const nl = part.indexOf('\n'), code = nl < 0 ? '' : part.slice(nl + 1).replace(/\n$/, ''), closed = i < parts.length - 1;
      out.push(
        <div className="snippet" key={i}><pre><code>{code}</code></pre>
          {closed && !live && code.split('\n').length > 4 && <button onClick={() => onUse(code + '\n')}>Put in editor</button>}
        </div>);
      return;
    }
    let items: { n: boolean; t: string }[] = [], para: string[] = [];
    const flush = (k: string) => {
      if (para.length) out.push(<p key={k + 'p'}><Inline s={para.join(' ')} /></p>);
      if (items.length) { const L = items[0].n ? 'ol' : 'ul'; out.push(<L key={k + 'l'}>{items.map((x, j) => <li key={j}><Inline s={x.t} /></li>)}</L>); }
      para = []; items = [];
    };
    (i ? part.replace(/^\n/, '') : part).split('\n').forEach((l, j) => {
      const li = /^\s*(?:[-*•]|(\d+)[.)])\s+(.*)$/.exec(l);
      if (li) { if (para.length) flush(`${i}.${j}`); items.push({ n: !!li[1], t: li[2] }); }
      else if (!l.trim()) flush(`${i}.${j}`);
      else if (items.length && /^\s+/.test(l)) items[items.length - 1].t += ' ' + l.trim();
      else { if (items.length) flush(`${i}.${j}`); para.push(l.replace(/^#+\s*/, '')); }
    });
    flush(`${i}.end`);
  });
  return <>{out}</>;
}
