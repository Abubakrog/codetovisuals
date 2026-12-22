import type { Lang } from '../types.ts';

const files = import.meta.glob('/samples/*/*', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;

export type Sample = { id: string; title: string; code: string };
const ORDER = ['bst', 'linked-list', 'bubble-sort', 'quick-sort', 'binary-search', 'fibonacci', 'factorial', 'graph-bfs', 'min-heap', 'trie', 'grid-paths', 'two-sum', 'word-count', 'containers', 'heap-array'];
const TITLES: Record<string, string> = {
  bst: 'Binary search tree', 'linked-list': 'Linked list', 'bubble-sort': 'Bubble sort', 'quick-sort': 'Quick sort', 'binary-search': 'Binary search',
  fibonacci: 'Recursion: Fibonacci', factorial: 'Recursion: factorial', 'graph-bfs': 'Graph: breadth-first search', 'min-heap': 'Min heap', trie: 'Trie',
  'grid-paths': 'Grid: counting paths', 'two-sum': 'Hash map: two sum', 'word-count': 'Hash map: word count', containers: 'Standard containers', 'heap-array': 'Dynamic array',
};

export const LANGS: { id: Lang; name: string }[] = [
  { id: 'python', name: 'Python' }, { id: 'javascript', name: 'JavaScript' }, { id: 'typescript', name: 'TypeScript' },
  { id: 'java', name: 'Java' }, { id: 'cpp', name: 'C++' }, { id: 'c', name: 'C' },
];

export const SAMPLES = Object.fromEntries(LANGS.map(l => [l.id, Object.entries(files)
  .filter(([p]) => p.startsWith(`/samples/${l.id}/`))
  .map(([p, code]) => { const id = p.split('/').pop()!.replace(/\.\w+$/, ''); return { id, title: TITLES[id] ?? id, code: code.replace(/\r\n/g, '\n') }; })
  .sort((a, b) => ORDER.indexOf(a.id) - ORDER.indexOf(b.id))])) as Record<Lang, Sample[]>;
