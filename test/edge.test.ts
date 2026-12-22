import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { Lang } from '../src/types.ts';
import { trace } from '../server/run.ts';

const go = (l: Lang, c: string, input = '') => trace(l, c, input, new AbortController().signal);
const out = (t: Awaited<ReturnType<typeof go>>) => t.steps.map(s => s.out).join('') + t.tail;

describe('errors, limits and input', { concurrency: 4 }, () => {
  const compile: [Lang, string, number][] = [
    ['python', 'x = 1\ny = (', 2], ['javascript', 'let a = 1;\nlet b = ;', 2], ['typescript', 'let a: number = 1;\nlet b: = 2;', 2],
    ['java', 'public class Main {\n  public static void main(String[] a) {\n    int x = "s";\n  }\n}', 3], ['cpp', 'int main() {\n  int x = y;\n}', 2], ['c', 'int main(void) {\n  return z;\n}', 2],
  ];
  for (const [l, c, line] of compile) test(`${l} compile error`, async () => {
    const t = await go(l, c);
    assert.equal(t.error?.kind, 'compile'); assert.equal(t.error?.line, line); assert.equal(t.steps.length, 0);
  });
  const crash: [Lang, string, number, RegExp][] = [
    ['python', 'a = [1]\nprint("hi")\nprint(a[5])', 3, /IndexError/], ['javascript', 'const a = null;\nconsole.log("hi");\na.b;', 3, /TypeError/],
    ['java', 'public class Main {\n  public static void main(String[] a) {\n    int[] x = new int[1];\n    x[3] = 1;\n  }\n}', 4, /ArrayIndexOutOfBounds/],
    ['cpp', 'struct N { int v; };\nint main() {\n  N* p = nullptr;\n  p->v = 1;\n}', 4, /SIGSEGV/],
  ];
  for (const [l, c, line, re] of crash) test(`${l} runtime error`, async () => {
    const t = await go(l, c);
    assert.equal(t.error?.kind, 'runtime'); assert.match(t.error!.message, re); assert.equal(t.error?.line, line); assert.equal(t.steps.at(-1)?.event, 'exception');
  });
  const loops: [Lang, string][] = [
    ['python', 'i = 0\nwhile True:\n    i += 1'], ['javascript', 'let i = 0;\nwhile (true) {\n  i++;\n}'],
    ['java', 'public class Main {\n  public static void main(String[] a) {\n    int i = 0;\n    while (true) {\n      i++;\n      i--;\n    }\n  }\n}'], ['c', 'int main(void) {\n  int i = 0;\n  while (1) {\n    i++;\n  }\n}'],
  ];
  for (const [l, c] of loops) test(`${l} infinite loop is cut off`, async () => {
    const t = await go(l, c);
    assert.ok(t.truncated); assert.ok(t.steps.length > 100, `only ${t.steps.length} steps`);
  });
  const input: [Lang, string][] = [
    ['python', 'n = int(input())\nprint(n * 2)'], ['javascript', 'const s = require("fs").readFileSync(0, "utf8");\nconsole.log(Number(s) * 2);'],
    ['java', 'import java.util.*;\npublic class Main {\n  public static void main(String[] a) {\n    int n = new Scanner(System.in).nextInt();\n    System.out.println(n * 2);\n  }\n}'],
    ['cpp', '#include <iostream>\nint main() {\n  int n;\n  std::cin >> n;\n  std::cout << n * 2 << "\\n";\n}'],
  ];
  for (const [l, c] of input) test(`${l} reads input`, async () => assert.equal(out(await go(l, c, '21\n')), '42\n'));

  test('javascript async callbacks are traced', async () => {
    const t = await go('javascript', 'let n = 1;\nsetTimeout(() => {\n  n = 5;\n  console.log(n);\n}, 5);');
    assert.equal(out(t), '5\n'); assert.ok(t.steps.some(s => s.line === 4));
  });
  test('programs do not see the API key', async () => {
    process.env.ANTHROPIC_API_KEY = 'test-value';
    assert.equal(out(await go('python', 'import os\nprint(os.environ.get("ANTHROPIC_API_KEY"))')), 'None\n');
  });
  test('cancelling stops the run', async () => {
    const c = new AbortController(), t0 = Date.now();
    setTimeout(() => c.abort(), 300);
    await trace('python', 'import time\ntime.sleep(9)', '', c.signal);
    assert.ok(Date.now() - t0 < 4000);
  });
});
