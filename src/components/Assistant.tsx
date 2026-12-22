import { useEffect, useRef, useState } from 'react';
import { Markdown } from './Rich.tsx';

type Turn = { shown: string; sent: string; at: string; reply: string; state: 'busy' | 'done' | 'stopped' | 'error'; error?: { code: string; message: string } };
type Props = { getContext: () => { text: string; at: string }; failed: boolean; hasRun: boolean; onUse: (code: string) => void };

export function Assistant({ getContext, failed, hasRun, onUse }: Props) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState('');
  const ctl = useRef<AbortController>(null);
  const log = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const busy = turns.at(-1)?.state === 'busy';

  useEffect(() => { if (stick.current && log.current) log.current.scrollTop = log.current.scrollHeight; }, [turns]);
  useEffect(() => () => ctl.current?.abort(), []);

  const ask = async (question: string, base = turns) => {
    const text = question.trim();
    if (!text || base.at(-1)?.state === 'busy') return;
    const c = getContext();
    const turn: Turn = { shown: text, sent: `<context>\n${c.text}\n</context>\n\n${text}`, at: c.at, reply: '', state: 'busy' };
    // Only finished exchanges go back to the model, so roles always alternate.
    const history = base.filter(t => t.state === 'done' && t.reply).slice(-12);
    const messages = [...history.flatMap(t => [{ role: 'user', content: t.sent }, { role: 'assistant', content: t.reply }]), { role: 'user', content: turn.sent }];
    stick.current = true;
    setTurns([...base, turn]);
    setDraft('');
    const patch = (f: (t: Turn) => Turn) => setTurns(ts => ts.length ? [...ts.slice(0, -1), f(ts[ts.length - 1])] : ts);
    const ac = ctl.current = new AbortController();
    try {
      const r = await fetch('/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ messages }), signal: ac.signal });
      if (!r.ok || !r.body) throw new Error('bad');
      const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
      let buf = '', ended = false;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += value;
        const lines = buf.split('\n');
        buf = lines.pop()!;
        for (const l of lines) {
          const m = JSON.parse(l);
          if (m.text) patch(t => ({ ...t, reply: t.reply + m.text }));
          else { ended = true; patch(t => m.done ? { ...t, state: 'done' } : { ...t, state: 'error', error: { code: m.error, message: m.message } }); }
        }
      }
      if (!ended) throw new Error('cut');
    } catch {
      patch(t => ac.signal.aborted ? { ...t, state: 'stopped' } : { ...t, state: 'error', error: { code: 'network', message: 'The connection to the local server was lost.' } });
    }
  };

  const prompts = [failed ? 'Why did it fail?' : hasRun ? 'Explain this step' : 'What does this code do?', 'Is there a bug?', 'What is the time complexity?', 'Quiz me on this'];
  return (
    <div className="assistant">
      <div className="log" ref={log} onScroll={e => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 30; }} aria-live="polite">
        {!turns.length && <p className="intro">Ask about the step on screen. The assistant sees your code, every variable and the output so far.</p>}
        {turns.map((t, i) => (
          <div className="turn" key={i}>
            <div className="ask"><span>{t.shown}</span><small>{t.at}</small></div>
            <div className="reply">
              <Markdown text={t.reply} onUse={onUse} live={t.state === 'busy'} />
              {t.state === 'busy' && !t.reply && <p className="wait">Thinking…</p>}
              {t.state === 'stopped' && <p className="wait">Stopped.</p>}
              {t.error && (t.error.code === 'auth' ? <Setup message={t.error.message} /> : <p className="err">{t.error.message}</p>)}
              {t.state === 'error' && i === turns.length - 1 && <button onClick={() => ask(t.shown, turns.slice(0, -1))}>Try again</button>}
            </div>
          </div>
        ))}
      </div>
      <div className="prompts">{prompts.map(p => <button key={p} disabled={busy} onClick={() => ask(p)}>{p}</button>)}</div>
      <form onSubmit={e => { e.preventDefault(); void ask(draft); }}>
        <textarea value={draft} rows={1} placeholder="Ask about this code" aria-label="Ask the assistant" onChange={e => setDraft(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void ask(draft); } }} />
        {busy ? <button type="button" onClick={() => ctl.current?.abort()}>Stop</button> : <button className="primary" disabled={!draft.trim()}>Ask</button>}
      </form>
    </div>
  );
}

function Setup({ message }: { message: string }) {
  return (
    <div className="setup">
      <strong>{message}</strong>
      <p>Stepping and visuals work without it. To turn the assistant on, do one of these:</p>
      <ul>
        <li>Sign in with the Anthropic CLI: <code>ant auth login</code></li>
        <li>Copy <code>.env.example</code> to <code>.env</code>, add your key as <code>ANTHROPIC_API_KEY</code>, and restart the server.</li>
      </ul>
    </div>
  );
}
