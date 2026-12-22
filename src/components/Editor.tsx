import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { cpp } from '@codemirror/lang-cpp';
import { java } from '@codemirror/lang-java';
import { javascript } from '@codemirror/lang-javascript';
import { python } from '@codemirror/lang-python';
import { HighlightStyle, bracketMatching, indentOnInput, indentUnit, syntaxHighlighting } from '@codemirror/language';
import { highlightSelectionMatches, searchKeymap } from '@codemirror/search';
import { Compartment, EditorState, RangeSet, StateEffect, StateField } from '@codemirror/state';
import { Decoration, EditorView, GutterMarker, drawSelection, gutterLineClass, keymap, lineNumbers, type DecorationSet } from '@codemirror/view';
import { tags as t } from '@lezer/highlight';
import { useEffect, useRef } from 'react';
import type { Lang } from '../types.ts';

const support = { python, javascript, typescript: () => javascript({ typescript: true }), java, cpp, c: cpp } satisfies Record<Lang, () => unknown>;

type Marks = { next: number | null; ran: number | null; error: number | null };
const setMarks = StateEffect.define<Marks>();
class LineClass extends GutterMarker { elementClass: string; constructor(c: string) { super(); this.elementClass = c; } }
const gutterMark = { next: new LineClass('g-next'), ran: new LineClass('g-ran'), error: new LineClass('g-error') };

const each = (m: Marks, state: EditorState, f: (kind: keyof Marks, from: number) => void) => {
  const at = (['error', 'next', 'ran'] as const).filter(k => m[k] && m[k]! <= state.doc.lines && !(k === 'ran' && (m.ran === m.next || m.ran === m.error)) && !(k === 'next' && m.next === m.error));
  at.sort((a, b) => m[a]! - m[b]!);
  for (const k of at) f(k, state.doc.line(m[k]!).from);
};
const markField = StateField.define<{ lines: DecorationSet; gutter: RangeSet<GutterMarker> }>({
  create: () => ({ lines: Decoration.none, gutter: RangeSet.empty }),
  update(v, tr) {
    for (const e of tr.effects) if (e.is(setMarks)) {
      const lines: ReturnType<Decoration['range']>[] = [], g: ReturnType<GutterMarker['range']>[] = [];
      each(e.value, tr.state, (k, from) => { lines.push(Decoration.line({ class: `l-${k}` }).range(from)); g.push(gutterMark[k].range(from)); });
      return { lines: Decoration.set(lines), gutter: RangeSet.of(g) };
    }
    return tr.docChanged ? { lines: v.lines.map(tr.changes), gutter: v.gutter.map(tr.changes) } : v;
  },
  provide: f => [EditorView.decorations.from(f, v => v.lines), gutterLineClass.from(f, v => v.gutter)],
});

const colors = HighlightStyle.define([
  { tag: [t.keyword, t.modifier, t.controlKeyword, t.operatorKeyword, t.definitionKeyword, t.moduleKeyword], color: 'var(--c-key)' },
  { tag: [t.string, t.character, t.special(t.string)], color: 'var(--c-str)' },
  { tag: [t.number, t.bool, t.null, t.self], color: 'var(--c-num)' },
  { tag: [t.comment, t.meta, t.processingInstruction], color: 'var(--c-com)' },
  { tag: [t.typeName, t.className, t.standard(t.typeName)], color: 'var(--c-type)' },
  { tag: [t.function(t.variableName), t.function(t.definition(t.variableName)), t.function(t.propertyName)], color: 'var(--c-fn)' },
]);

type Props = { lang: Lang; code: string; marks: Marks; onChange: (s: string) => void; onRun: () => void; onLine: (n: number) => void };

export function Editor({ lang, code, marks, onChange, onRun, onLine }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView>(null);
  const language = useRef(new Compartment());
  const cb = useRef({ onChange, onRun, onLine });
  cb.current = { onChange, onRun, onLine };

  useEffect(() => {
    const v = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: code,
        extensions: [
          keymap.of([{ key: 'Mod-Enter', run: () => { cb.current.onRun(); return true; } }]),
          lineNumbers({ domEventHandlers: { mousedown: (vw, block) => { cb.current.onLine(vw.state.doc.lineAt(block.from).number); return true; } } }),
          history(), drawSelection(), indentOnInput(), bracketMatching(), closeBrackets(), highlightSelectionMatches(),
          keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, indentWithTab]), indentUnit.of('    '), markField, syntaxHighlighting(colors),
          language.current.of(support[lang]()),
          EditorView.contentAttributes.of({ 'aria-label': 'Code editor' }),
          EditorView.updateListener.of(u => { if (u.docChanged) cb.current.onChange(u.state.doc.toString()); }),
        ],
      }),
    });
    view.current = v;
    return () => v.destroy();
  }, []);

  useEffect(() => { view.current?.dispatch({ effects: language.current.reconfigure(support[lang]()) }); }, [lang]);
  useEffect(() => {
    const v = view.current!;
    if (v.state.doc.toString() !== code) v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: code } });
  }, [code]);
  useEffect(() => {
    const v = view.current!, at = marks.error ?? marks.next;
    v.dispatch({ effects: setMarks.of(marks) });
    if (at && at <= v.state.doc.lines) {
      // scroll inside the editor only when the line is out of view
      const b = v.lineBlockAt(v.state.doc.line(at).from), s = v.scrollDOM;
      if (b.top < s.scrollTop + 20 || b.bottom > s.scrollTop + s.clientHeight - 20) s.scrollTo({ top: b.top - s.clientHeight / 2 });
    }
  }, [marks.next, marks.ran, marks.error, code]);

  return <div className="editor" ref={host} />;
}
