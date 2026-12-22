import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Assistant } from './components/Assistant.tsx';
import { Calls } from './components/Calls.tsx';
import { Canvas } from './components/Canvas.tsx';
import { Editor } from './components/Editor.tsx';
import { Inline } from './components/Rich.tsx';
import { contextFor, narrate } from './lib/narrate.ts';
import { LANGS, SAMPLES } from './lib/samples.ts';
import { SceneBuilder, short } from './lib/scene.ts';
import { isRef, type Lang, type Trace, type Val } from './types.ts';

const store = {
  get: (k: string) => { try { return localStorage.getItem('ctv.' + k); } catch { return null; } },
  set: (k: string, v: string) => { try { localStorage.setItem('ctv.' + k, v); } catch { /* private mode */ } },
};
const SPEEDS = [{ name: 'Slow', ms: 1500 }, { name: 'Normal', ms: 800 }, { name: 'Fast', ms: 260 }];
type Run = { id: number; trace: Trace; code: string; lines: string[]; builder: SceneBuilder };

const firstLang = (): Lang => { const l = store.get('lang') as Lang; return LANGS.some(x => x.id === l) ? l : 'python'; };

export function App() {
  const [lang, setLang] = useState<Lang>(firstLang);
  const [code, setCode] = useState(() => store.get('code.' + firstLang()) ?? SAMPLES[firstLang()][0].code);
  const [stdin, setStdin] = useState('');
  const [run, setRun] = useState<Run | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [secs, setSecs] = useState(0);
  const [step, setStep] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [view, setView] = useState<'data' | 'calls'>('data');
  const [panel, setPanel] = useState<'assistant' | 'output' | 'input'>('assistant');
  const [selected, setSelected] = useState<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [split, setSplit] = useState(() => Math.min(75, Math.max(30, Number(store.get('split')) || 58)));
  const ctl = useRef<AbortController>(null);
  const runs = useRef(0);

  const steps = run?.trace.steps ?? [];
  const last = steps.length - 1;
  const stale = !!run && run.code !== code;
  const s = steps[step];

  const go = useCallback(async (l: Lang, c: string, input: string) => {
    ctl.current?.abort();
    const ac = ctl.current = new AbortController();
    setBusy(true); setPlaying(false); setFailure(null);
    try {
      const r = await fetch('/api/run', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lang: l, code: c, stdin: input }), signal: ac.signal });
      const t = await r.json();
      if (ctl.current !== ac || ac.signal.aborted) return;
      if (!r.ok) throw new Error(t.error);
      setRun({ id: ++runs.current, trace: t, code: c, lines: c.split('\n'), builder: new SceneBuilder(t, c) });
      setStep(0); setSelected(null); setHover(null);
    } catch (e) {
      if (ac.signal.aborted) return;
      setRun(null);
      setFailure(e instanceof TypeError ? 'The local server is not responding. Check that it is still running.' : (e as Error).message);
    }
    if (ctl.current === ac) setBusy(false);
  }, []);

  // Built-in examples run on their own; a visitor's saved code waits for the Run button.
  useEffect(() => { if (SAMPLES[lang].some(x => x.code === code)) void go(lang, code, ''); }, []);
  useEffect(() => { store.set('code.' + lang, code); }, [code]);
  useEffect(() => {
    if (!busy) return;
    const t0 = Date.now();
    setSecs(0);
    const t = setInterval(() => setSecs(Math.round((Date.now() - t0) / 1000)), 500);
    return () => clearInterval(t);
  }, [busy, run?.id]);

  const jump = useCallback((i: number) => { setPlaying(false); setStep(Math.max(0, Math.min(last, i))); }, [last]);
  useEffect(() => {
    if (!playing) return;
    if (step >= last) { setPlaying(false); return; }
    const t = setTimeout(() => setStep(step + 1), SPEEDS[speed].ms);
    return () => clearTimeout(t);
  }, [playing, step, last, speed]);

  /** Next step that is not inside a deeper call. */
  const over = useCallback(() => {
    const d = steps[step]?.frames.length ?? 0;
    let i = step + 1;
    while (i < last && steps[i].frames.length > d) i++;
    jump(i);
  }, [steps, step, last, jump]);
  const play = useCallback(() => { if (last < 1) return; if (step >= last) setStep(0); setPlaying(p => !p); }, [step, last]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (e.ctrlKey || e.metaKey || e.altKey || el.closest('.cm-editor, input, textarea, select')) return;
      if (e.key === 'ArrowRight') jump(step + 1);
      else if (e.key === 'ArrowLeft') jump(step - 1);
      else if (e.key === 'ArrowDown') over();
      else if (e.key === 'Home') jump(0);
      else if (e.key === 'End') jump(last);
      else if (e.key === ' ' && !el.closest('button, [role=button]')) play();
      else return;
      e.preventDefault();
    };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  }, [jump, over, play, step, last]);

  // On a narrow screen the drawing sits below the editor: bring it into view when stepping.
  const stage = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if ((step || playing) && matchMedia('(max-width: 860px)').matches) stage.current?.scrollIntoView({ block: 'nearest' });
  }, [step, playing]);

  const scene = useMemo(() => run?.builder.scene(step), [run, step]);
  const diff = run?.builder.diffs[step] ?? null;
  const story = useMemo(() => run && s ? narrate(run.trace, step, run.lines, run.builder.diffs[step]) : null, [run, step]);
  const output = useMemo(() => steps.slice(0, step + 1).map(x => x.out).join('') + (step === last ? run?.trace.tail ?? '' : ''), [run, step]);
  const err = run?.trace.error ?? null;
  const showErr = err && (step === last || !steps.length);

  const marks = useMemo(() => {
    if (!run || stale) return { next: null, ran: null, error: null };
    if (!steps.length) return { next: null, ran: null, error: err?.line ?? null };
    return { next: s?.line ?? null, ran: steps[step - 1]?.line ?? null, error: s?.event === 'exception' ? s.line : null };
  }, [run, step, stale]);

  const onLine = (n: number) => {
    if (!run || stale) return;
    let i = steps.findIndex((x, k) => k > step && x.line === n);
    if (i < 0) i = steps.findIndex(x => x.line === n);
    if (i >= 0) jump(i);
  };
  const load = (l: Lang, c: string) => { setLang(l); setCode(c); store.set('lang', l); setStdin(''); void go(l, c, ''); };
  const switchLang = (l: Lang) => {
    ctl.current?.abort(); setBusy(false);
    // keep the same example when the new language has it
    const cur = SAMPLES[lang].find(x => x.code === code), twin = cur && SAMPLES[l].find(x => x.id === cur.id);
    const saved = store.get('code.' + l);
    if (twin) return load(l, twin.code);
    if (saved && !SAMPLES[l].some(x => x.code === saved)) { setLang(l); store.set('lang', l); setCode(saved); setRun(null); setFailure(null); return; }
    load(l, SAMPLES[l][0].code);
  };
  const theme = () => {
    const r = document.documentElement, dark = r.dataset.theme ? r.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
    r.dataset.theme = dark ? 'light' : 'dark';
    store.set('theme', r.dataset.theme);
  };
  const resize = (e: React.PointerEvent) => {
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const mv = (m: PointerEvent) => setSplit(Math.min(75, Math.max(30, m.clientX / innerWidth * 100)));
    el.addEventListener('pointermove', mv);
    el.addEventListener('pointerup', () => el.removeEventListener('pointermove', mv), { once: true });
  };
  useEffect(() => { store.set('split', String(split)); }, [split]);

  const sample = SAMPLES[lang].find(x => x.code === code);
  const obj = selected && s?.heap[selected];
  const history = useMemo(() => {
    if (!run || !selected) return [];
    return run.builder.diffs.flatMap((d, i) => d.fresh.has(selected) || [...d.slots].some(x => x.startsWith(selected + '/')) ? [i] : []);
  }, [run, selected]);

  return (
    <div className="app" style={{ '--split': split + '%' } as React.CSSProperties}>
      <section className="left" aria-label="Visualization">
        <header className="bar">
          <h1>Code to Visual</h1>
          <div className="tabs" role="tablist">
            <button role="tab" aria-selected={view === 'data'} onClick={() => setView('data')}>Data</button>
            <button role="tab" aria-selected={view === 'calls'} onClick={() => setView('calls')}>Calls</button>
          </div>
          <button className="theme" onClick={theme} aria-label="Switch between light and dark"><svg width="16" height="16" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" strokeWidth="1.5" /><path d="M8 1.75a6.25 6.25 0 0 1 0 12.5z" fill="currentColor" /></svg></button>
        </header>

        <div className="stage" ref={stage}>
          {run && s && scene ? (view === 'data'
            ? <Canvas scene={scene} runId={run.id} selected={selected} hover={hover} onSelect={setSelected} onHover={setHover} fast={playing && speed === 2} />
            : <Calls trace={run.trace} step={step} onJump={jump} />) : null}
          {run && s && view === 'data' && !scene?.blocks.length && <p className="blank">{step === 0 && last > 0 && !playing
            ? `Your code ran in ${steps.length} steps. This is the first one. Press Play or the right arrow key to watch it.`
            : 'No arrays, objects or nodes exist yet. Simple values are listed under Variables.'}</p>}
          {!busy && !run && !failure && <p className="blank">Run the code to see it here.</p>}
          {!busy && (failure || err && !steps.length) && (
            <div className="blank fail"><strong>{failure ? 'The code could not run' : err!.kind === 'compile' ? `Error${err!.line ? ` on line ${err!.line}` : ''}` : err!.kind === 'setup' ? 'Setup needed' : 'The program stopped'}</strong><p>{failure ?? err!.message}</p></div>
          )}
          {!busy && run && !steps.length && !err && <p className="blank">This program has no lines to step through.</p>}
          {busy && <p className="working" role="status">Running {LANGS.find(l => l.id === lang)!.name}{secs > 1 ? `, ${secs}s` : ''}…</p>}
          {stale && !busy && s && <p className="working">You edited the code. Run it again to update the visuals.</p>}
          {obj && view === 'data' && (
            <aside className="inspect" aria-label="Selected object">
              <header><strong>{short({ r: selected! }, s.heap, true)}</strong><button onClick={() => setSelected(null)} aria-label="Close">×</button></header>
              <dl>{(obj.kind === 'obj' ? obj.items : obj.kind === 'map' ? obj.items.map(([k, v]) => [short(k, s.heap, true), v] as [string, Val]) : obj.items.map((v, i) => [String(i), v] as [string, Val])).slice(0, 12).map(([n, v], i) => (
                <div key={n + i} className={diff?.slots.has(`${selected}/${i}`) ? 'now' : ''}><dt>{n}</dt><dd><Value v={v} heap={s.heap} onHover={setHover} onSelect={setSelected} /></dd></div>
              ))}</dl>
              {history.length > 0 && <p className="hist">Changed at step {history.slice(0, 14).map(i => <button key={i} aria-current={i === step} onClick={() => jump(i)}>{i + 1}</button>)}{history.length > 14 ? '…' : ''}</p>}
            </aside>
          )}
        </div>

        <div className="transport">
          <button onClick={() => jump(0)} disabled={step <= 0} aria-label="First step"><Icon d="M4 3v10M13 3 6 8l7 5z" /></button>
          <button onClick={() => jump(step - 1)} disabled={step <= 0} aria-label="Previous step"><Icon d="M11 3 4 8l7 5z" /></button>
          <button className="primary" onClick={play} disabled={last < 1}>{playing ? 'Pause' : 'Play'}</button>
          <button onClick={() => jump(step + 1)} disabled={step >= last} aria-label="Next step"><Icon d="m5 3 7 5-7 5z" /></button>
          <button onClick={over} disabled={step >= last} title="Run the whole call without stepping inside it (Down arrow)">Step over</button>
          <input type="range" min={0} max={Math.max(0, last)} value={step} disabled={last < 1} onChange={e => jump(+e.target.value)} aria-label="Step" style={{ '--p': last > 0 ? step / last * 100 + '%' : '0%' } as React.CSSProperties} />
          <output>{steps.length ? `${step + 1} / ${steps.length}` : '0 / 0'}</output>
          <select value={speed} onChange={e => setSpeed(+e.target.value)} aria-label="Playback speed">{SPEEDS.map((x, i) => <option key={x.name} value={i}>{x.name}</option>)}</select>
        </div>

        <div className="below">
          <div className="story">
            <h2>{story?.ran ? <>Line {story.ran} just ran</> : 'This step'}</h2>
            {story ? <><ul>{story.did.slice(0, 7).map((d, i) => <li key={i}><Inline s={d} /></li>)}</ul>{story.next && <p className={s.event === 'exception' ? 'err' : 'next'}><Inline s={story.next} /></p>}</> : <p className="next">Nothing recorded.</p>}
            {run?.trace.truncated && step === last && <p className="next">Recording ended after {steps.length} steps ({run.trace.truncated === 'steps' ? 'step limit' : 'time limit'}). Try a smaller input, or look for a loop that never ends.</p>}
          </div>
          <div className="vars">
            <h2>Variables</h2>
            {s ? [...s.frames].reverse().map((f, i) => (
              <details key={f.id} open={i < 2 || undefined} className={i === 0 ? 'top' : ''}>
                <summary>{f.name}<small>line {f.line}</small></summary>
                <dl>{f.vars.map(([n, v]) => <div key={n} className={diff?.vars.has(`${f.id}/${n}`) ? 'now' : ''}><dt>{n}</dt><dd><Value v={v} heap={s.heap} onHover={setHover} onSelect={setSelected} /></dd></div>)}
                  {i === 0 && s.ret && <div className="now"><dt>returns</dt><dd><Value v={s.ret} heap={s.heap} onHover={setHover} onSelect={setSelected} /></dd></div>}
                  {!f.vars.length && !(i === 0 && s.ret) && <div className="none">No variables yet</div>}</dl>
              </details>
            )) : <p className="next">Nothing recorded.</p>}
          </div>
        </div>
      </section>

      <div className="splitter" role="separator" aria-orientation="vertical" aria-label="Resize panels" tabIndex={0} onPointerDown={resize}
        onKeyDown={e => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.stopPropagation(); e.preventDefault(); setSplit(x => Math.min(75, Math.max(30, x + (e.key === 'ArrowLeft' ? -2 : 2)))); } }} />

      <section className="right" aria-label="Code">
        <header className="bar">
          <select value={lang} onChange={e => switchLang(e.target.value as Lang)} aria-label="Language">{LANGS.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}</select>
          <select className="grow" value={sample?.id ?? ''} onChange={e => { const x = SAMPLES[lang].find(x => x.id === e.target.value); if (x) load(lang, x.code); }} aria-label="Example">
            {!sample && <option value="">My code</option>}
            {SAMPLES[lang].map(x => <option key={x.id} value={x.id}>{x.title}</option>)}
          </select>
          {busy ? <button onClick={() => { ctl.current?.abort(); setBusy(false); }}>Cancel</button> : <button className="primary" onClick={() => go(lang, code, stdin)} title="Ctrl+Enter">Run</button>}
        </header>
        <Editor lang={lang} code={code} marks={marks} onChange={setCode} onRun={() => go(lang, code, stdin)} onLine={onLine} />
        <div className="dock">
          <div className="tabs" role="tablist">
            <button role="tab" aria-selected={panel === 'assistant'} onClick={() => setPanel('assistant')}>Assistant</button>
            <button role="tab" aria-selected={panel === 'output'} onClick={() => setPanel('output')}>Output{showErr ? ' (error)' : ''}</button>
            <button role="tab" aria-selected={panel === 'input'} onClick={() => setPanel('input')}>Input</button>
          </div>
          <div className="pane" hidden={panel !== 'assistant'}>
            <Assistant failed={!!err} hasRun={!!s && !stale} onUse={c => { setCode(c); void go(lang, c, stdin); }}
              getContext={() => ({ text: contextFor(LANGS.find(l => l.id === lang)!.name, code, run?.trace ?? null, step, code.split('\n'), diff, stale), at: s && !stale ? `Step ${step + 1}` : '' })} />
          </div>
          <div className="pane" hidden={panel !== 'output'}><pre className="out">{output || (showErr ? '' : <span className="next">Nothing printed yet.</span>)}{showErr && <span className="err">{output && !output.endsWith('\n') ? '\n' : ''}{err.message}</span>}</pre></div>
          <div className="pane input" hidden={panel !== 'input'}><textarea value={stdin} onChange={e => setStdin(e.target.value)} placeholder="Text your program reads, one value per line. Used the next time you run it." aria-label="Program input" spellCheck={false} /></div>
        </div>
      </section>
    </div>
  );
}

const Icon = ({ d }: { d: string }) => <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d={d} fill="currentColor" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" /></svg>;

function Value({ v, heap, onHover, onSelect }: { v: Val; heap: Record<string, import('./types.ts').HeapObj>; onHover: (id: string | null) => void; onSelect: (id: string | null) => void }) {
  const text = short(v, heap, true);
  if (!isRef(v)) return <span className={`v-${v.k === '0' ? 'null' : v.k}`}>{text}</span>;
  return <button className="v-ref" onPointerEnter={() => onHover(v.r)} onPointerLeave={() => onHover(null)} onClick={() => onSelect(v.r)}>{text}</button>;
}
