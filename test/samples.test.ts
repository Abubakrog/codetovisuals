import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { buildCalls } from '../src/lib/calls.ts';
import { contextFor, narrate } from '../src/lib/narrate.ts';
import { SceneBuilder } from '../src/lib/scene.ts';
import type { Lang } from '../src/types.ts';
import { trace } from '../server/run.ts';

/** Full expected output of every bundled example. */
const OUT: Record<string, string> = {
  'python/bst': 'In order: [1, 3, 6, 8, 10, 14]\n', 'python/linked-list': '4 3 2 1 ', 'python/bubble-sort': '[1, 2, 3, 4, 5, 8]\n', 'python/fibonacci': 'fib(5) = 5\n',
  'python/graph-bfs': 'A -> B -> C -> D -> E -> F\n', 'python/grid-paths': 'Paths: 35\n',
  'javascript/bst': 'In order: 1, 3, 6, 8, 10, 14\n', 'javascript/linked-list': '4 -> 3 -> 2 -> 1\n', 'javascript/bubble-sort': '1 2 3 4 5 8\n', 'javascript/fibonacci': 'fib(5) = 5\n',
  'javascript/graph-bfs': 'A -> B -> C -> D -> E -> F\n', 'javascript/trie': 'Stored 3 words\n',
  'typescript/bst': 'Height: 3\n', 'typescript/two-sum': '[ 2, 4 ]\n', 'typescript/min-heap': 'Smallest: 1\n',
  'java/bst': 'Height: 3\n', 'java/linked-list': '4 3 2 1 ', 'java/binary-search': 'Found at index 5\n', 'java/word-count': 'red: 3\nblue: 2\ngreen: 1\n', 'java/fibonacci': 'fib(5) = 5\n',
  'cpp/bst': '1 3 6 8 10 14 \n', 'cpp/linked-list': '4 3 2 1 ', 'cpp/containers': '2 2.5\n', 'cpp/graph-bfs': 'Distance to 5: 3\n', 'cpp/quick-sort': '1 2 4 5 7 9 ',
  'c/linked-list': '40 30 20 10 ', 'c/heap-array': 'Total: 55\n', 'c/factorial': '5! = 120\n',
};
/** Structures the drawing must contain at some step. */
const DRAWS: Record<string, string[]> = {
  bst: ['tree'], 'linked-list': ['linked list'], 'graph-bfs': ['graph'], trie: ['tree'], 'min-heap': ['heap as a tree'], 'grid-paths': ['4 × 5'],
};

describe('bundled examples', { concurrency: 4 }, () => {
  for (const lang of readdirSync('samples')) for (const f of readdirSync(`samples/${lang}`)) {
    const id = f.replace(/\.\w+$/, ''), key = `${lang}/${id}`;
    test(key, async () => {
      const code = readFileSync(`samples/${lang}/${f}`, 'utf8').replace(/\r\n/g, '\n');
      const t = await trace(lang as Lang, code, '', new AbortController().signal);
      assert.equal(t.error, null);
      assert.equal(t.truncated, null);
      assert.equal(t.steps.map(s => s.out).join('') + t.tail, OUT[key]);
      const b = new SceneBuilder(t, code), lines = code.split('\n'), types = new Set<string>();
      t.steps.forEach((s, i) => {
        assert.ok(s.line >= 1 && s.line <= lines.length);
        const sc = b.scene(i);
        for (const bl of sc.blocks) {
          types.add(bl.type);
          assert.ok([bl.x, bl.y, bl.w, bl.h].every(Number.isFinite), 'finite layout');
          if (bl.body.k === 'nodes') {
            const ids = new Set(bl.body.nodes.map(n => n.id));
            assert.equal(ids.size, bl.body.nodes.length);
            for (const e of bl.body.edges) assert.ok(ids.has(e.from) && ids.has(e.to));
            for (const p of bl.body.nodes) for (const q of bl.body.nodes) if (p.id < q.id) assert.ok(Math.abs(p.x - q.x) >= (p.w + q.w) / 2 - 8 || Math.abs(p.y - q.y) >= 40, `nodes overlap at step ${i}`);
          }
        }
        assert.ok(narrate(t, i, lines, b.diffs[i]).did.length);
      });
      for (const d of DRAWS[id] ?? []) assert.ok(types.has(d), `expected a ${d}, saw ${[...types]}`);
      assert.ok(contextFor(lang, code, t, t.steps.length - 1, lines, b.diffs.at(-1)!, false).includes('Call stack'));
      if (id === 'fibonacci') assert.equal(buildCalls(t).calls.filter(c => c.name === 'fib').length, 15);
      if (id === 'factorial') assert.equal(buildCalls(t).calls.filter(c => c.name === 'factorial').length, 5);
    });
  }
});
