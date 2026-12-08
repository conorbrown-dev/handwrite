'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { analyze, compareToTarget, extractTarget, parseComplexity, functionRangeAt } = require('../src/complexity');

const est = (src, lang) => analyze(src, lang).overall.label;

test('cost parsing and target extraction', () => {
  assert.equal(parseComplexity('O(n²)').n, 2);
  assert.equal(parseComplexity('n log n').log, 1);
  assert.equal(parseComplexity('O(1)').n, 0);
  assert.equal(parseComplexity('exponential').exp, true);
  assert.equal(extractTarget('does this violate O(n)?').n, 1);
  assert.equal(extractTarget('is it linear?').n, 1);
  assert.equal(extractTarget('make this O(1) please').n, 0);
  assert.equal(extractTarget('no target here'), null);
});

test('js: single, nested, triple loops', () => {
  assert.equal(est('for (let i = 0; i < n; i++) { sum += a[i]; }', 'javascript'), 'O(n)');
  assert.equal(est('for (let i = 0; i < n; i++) { for (let j = 0; j < n; j++) { x++; } }', 'typescript'), 'O(n^2)');
  assert.equal(
    est('for (const a of xs) { for (const b of xs) { for (const c of xs) { k++; } } }', 'javascript'),
    'O(n^3)'
  );
});

test('js: constant-bound inner loop does not multiply', () => {
  assert.equal(est('for (let i = 0; i < n; i++) { for (let k = 0; k < 10; k++) { z++; } }', 'javascript'), 'O(n)');
  assert.equal(est('for (let k = 0; k < 10; k++) { z++; }', 'javascript'), 'O(1)');
});

test('js: while / do-while / braceless', () => {
  assert.equal(est('while (i < n) { i++; }', 'javascript'), 'O(n)');
  assert.equal(est('do { i++; } while (i < n);', 'javascript'), 'O(n)');
  assert.equal(est('for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) c++;', 'javascript'), 'O(n^2)');
});

test('js: halving loop and binary search are logarithmic', () => {
  assert.equal(est('for (let i = 1; i < n; i *= 2) { work(); }', 'javascript'), 'O(log n)');
  assert.equal(est('while (n > 1) { n = n / 2; }', 'javascript'), 'O(log n)');
  const bs = `
    let lo = 0, hi = a.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (a[mid] === t) return mid;
      if (a[mid] < t) lo = mid + 1; else hi = mid - 1;
    }`;
  assert.equal(est(bs, 'javascript'), 'O(log n)');
});

test('js: callbacks nest into n^2, chains stay linear', () => {
  assert.equal(est('xs.map(a => ys.filter(b => a === b));', 'javascript'), 'O(n^2)');
  assert.equal(est('xs.filter(a => a > 1).map(a => a * 2);', 'javascript'), 'O(n)');
});

test('js: costly operations', () => {
  assert.equal(est('arr.sort((a, b) => a - b);', 'javascript'), 'O(n log n)');
  assert.equal(est('for (const x of xs) { if (ys.includes(x)) c++; }', 'javascript'), 'O(n^2)');
  assert.equal(est('const seen = new Set(); for (const x of xs) { if (seen.has(x)) c++; }', 'javascript'), 'O(n)');
  assert.equal(est('const s = new Set(ys); for (const x of xs) { if (s.includes(x)) c++; }', 'javascript'), 'O(n)'); // hash receiver skipped
  assert.equal(est('for (const x of xs) { out = [...out, x]; }', 'javascript'), 'O(n^2)');
});

test('js: comments and strings are ignored', () => {
  const src = `
    // for (let i = 0; i < n; i++) { for (let j = 0; j < n; j++) {} }
    const s = "while (true) { for (;;) {} }";
    /* for (const a of b) { for (const c of d) {} } */
    const t = 1;`;
  assert.equal(est(src, 'javascript'), 'O(1)');
});

test('js: recursion classification', () => {
  assert.equal(est('function fib(n) { if (n < 2) return n; return fib(n - 1) + fib(n - 2); }', 'javascript'), 'O(2^n)');
  assert.equal(est('function fact(n) { if (n <= 1) return 1; return n * fact(n - 1); }', 'javascript'), 'O(n)');
  assert.equal(
    est('function f(n, memo = {}) { if (n < 2) return n; if (memo[n]) return memo[n]; memo[n] = f(n-1, memo) + f(n-2, memo); return memo[n]; }', 'javascript'),
    'O(n)'
  );
  assert.equal(est('const pow = (b, e) => e === 0 ? 1 : pow(b, Math.floor(e / 2)) * 1;', 'javascript'), 'O(log n)');
  const tree = 'function walk(node) { if (!node) return; walk(node.left); walk(node.right); }';
  assert.equal(est(tree, 'javascript'), 'O(n)');
});

test('js: expensive helper called in a loop multiplies', () => {
  const src = `
    function countOf(arr, x) { let c = 0; for (const y of arr) if (y === x) c++; return c; }
    function f(xs) { for (const x of xs) { total += countOf(xs, x); } }`;
  const a = analyze(src, 'javascript');
  assert.equal(a.overall.label, 'O(n^2)');
  assert.ok(a.findings.some((f) => f.kind === 'call'));
});

test('python: loops, comprehensions, membership', () => {
  assert.equal(est('for i in range(n):\n    for j in range(n):\n        x += 1\n', 'python'), 'O(n^2)');
  assert.equal(est('for i in range(3):\n    x += 1\n', 'python'), 'O(1)');
  assert.equal(est('r = [a * b for a in xs for b in ys]\n', 'python'), 'O(n^2)');
  assert.equal(est('r = [\n    f(x)\n    for x in xs\n    if x\n]\n', 'python'), 'O(n)');
  assert.equal(est('for x in xs:\n    if x in ys:\n        c += 1\n', 'python'), 'O(n^2)');
  assert.equal(est('seen = set()\nfor x in xs:\n    if x in seen:\n        c += 1\n', 'python'), 'O(n)');
  assert.equal(est('d = {}\nfor x in xs:\n    if x in d:\n        c += 1\n', 'python'), 'O(n)');
  assert.equal(est('xs.sort()\n', 'python'), 'O(n log n)');
  assert.equal(est('for x in sorted(xs):\n    p(x)\n', 'python'), 'O(n log n)');
});

test('python: while, binary search and recursion', () => {
  assert.equal(est('while n > 1:\n    n //= 2\n', 'python'), 'O(log n)');
  const bs = 'def bs(a, t):\n    lo, hi = 0, len(a) - 1\n    while lo <= hi:\n        mid = (lo + hi) // 2\n        if a[mid] == t:\n            return mid\n        elif a[mid] < t:\n            lo = mid + 1\n        else:\n            hi = mid - 1\n    return -1\n';
  assert.equal(est(bs, 'python'), 'O(log n)');
  assert.equal(est('def fib(n):\n    if n < 2:\n        return n\n    return fib(n - 1) + fib(n - 2)\n', 'python'), 'O(2^n)');
  const ms = 'def msort(a):\n    if len(a) < 2:\n        return a\n    mid = len(a) // 2\n    left = msort(a[:mid])\n    right = msort(a[mid:])\n    return merge(left, right)\n';
  assert.equal(est(ms, 'python'), 'O(n log n)');
  assert.equal(est('from functools import lru_cache\n@lru_cache(None)\ndef f(n):\n    return n if n < 2 else f(n - 1) + f(n - 2)\n', 'python'), 'O(n)');
});

test('csharp', () => {
  assert.equal(est('foreach (var a in xs) { foreach (var b in ys) { c++; } }', 'csharp'), 'O(n^2)');
  assert.equal(est('foreach (var a in xs) { if (list.Contains(a)) c++; }', 'csharp'), 'O(n^2)');
  assert.equal(est('HashSet<int> set = new HashSet<int>(); foreach (var a in xs) { if (set.Contains(a)) c++; }', 'csharp'), 'O(n)');
  assert.equal(est('var r = xs.Where(a => ys.Any(b => b == a)).ToList();', 'csharp'), 'O(n^2)');
  assert.equal(est('var r = xs.OrderBy(a => a).ToList();', 'csharp'), 'O(n log n)');
  assert.equal(est('string s = ""; for (int i = 0; i < n; i++) { s += "x"; }', 'csharp'), 'O(n^2)');
});

test('java', () => {
  assert.equal(est('for (int i = 0; i < n; i++) { for (int j = 0; j < n; j++) { c++; } }', 'java'), 'O(n^2)');
  assert.equal(est('for (String s : xs) { if (list.contains(s)) c++; }', 'java'), 'O(n^2)');
  assert.equal(est('Set<String> seen = new HashSet<>(); for (String s : xs) { if (seen.contains(s)) c++; }', 'java'), 'O(n)');
  assert.equal(est('Collections.sort(xs);', 'java'), 'O(n log n)');
});

test('sql', () => {
  assert.equal(est("SELECT * FROM t WHERE name LIKE '%abc';", 'sql'), 'O(n)');
  assert.equal(est('DECLARE @i INT = 0; WHILE @i < 10 BEGIN SET @i = @i + 1; END', 'sql'), 'O(n)');
  assert.equal(est('SELECT 1;', 'sql'), 'O(1)');
});

test('target comparison names the offending lines', () => {
  const src = 'for (const a of xs) {\n  for (const b of ys) {\n    c++;\n  }\n}\n';
  const a = analyze(src, 'javascript');
  const cmp = compareToTarget(a, parseComplexity('O(n)'));
  assert.equal(cmp.verdict, 'exceeds');
  assert.equal(cmp.estimate, 'O(n^2)');
  assert.ok(cmp.offenders.some((o) => o.line === 2));
  assert.equal(compareToTarget(a, parseComplexity('O(n^2)')).verdict, 'matches');
  assert.equal(compareToTarget(a, parseComplexity('O(n^3)')).verdict, 'within');
});

test('range scoping judges only the selected block, line offsets map to the document', () => {
  const src = 'for (const a of xs) {\n  for (const b of ys) {\n    c++;\n  }\n}\n';
  const innerStart = src.indexOf('for (const b');
  const a = analyze(src, 'javascript', { range: [innerStart, src.indexOf('\n  }\n}') + 4] });
  assert.equal(a.overall.label, 'O(n)');
  const b = analyze('x = 1;\nfor (const a of xs) { c++; }\n', 'javascript', { lineOffset: 9 });
  assert.equal(b.findings[0].line, 11);
});

test('functionRangeAt finds the enclosing function', () => {
  const src = 'function a() {\n  return 1;\n}\nfunction b(xs) {\n  for (const x of xs) { y(x); }\n}\n';
  const r = functionRangeAt(src, 'javascript', src.indexOf('for (const x'));
  assert.equal(r.name, 'b');
  assert.ok(src.slice(r.start, r.end).includes('for (const x'));
  assert.equal(functionRangeAt('const q = 1;', 'javascript', 3), null);
});
