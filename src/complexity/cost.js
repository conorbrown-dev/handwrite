'use strict';
// Cost algebra for Big-O estimates. A cost is n^a * (log n)^b, or exponential (2^n).
// Pure functions, no I/O, no AI.

const ONE = Object.freeze({ n: 0, log: 0, exp: false });
const N = Object.freeze({ n: 1, log: 0, exp: false });
const LOGN = Object.freeze({ n: 0, log: 1, exp: false });
const NLOGN = Object.freeze({ n: 1, log: 1, exp: false });
const EXP = Object.freeze({ n: 0, log: 0, exp: true });

function mul(a, b) {
  return { n: a.n + b.n, log: a.log + b.log, exp: a.exp || b.exp };
}

// Positive if a grows faster than b.
function cmp(a, b) {
  if (a.exp !== b.exp) return a.exp ? 1 : -1;
  if (a.n !== b.n) return a.n - b.n;
  return a.log - b.log;
}

function max(a, b) {
  return cmp(a, b) >= 0 ? a : b;
}

function fmt(c) {
  if (c.exp) return 'O(2^n)';
  const parts = [];
  if (c.n === 1) parts.push('n');
  else if (c.n > 1) parts.push('n^' + c.n);
  if (c.log === 1) parts.push('log n');
  else if (c.log > 1) parts.push('(log n)^' + c.log);
  return parts.length ? 'O(' + parts.join(' ') + ')' : 'O(1)';
}

// Parse "O(n^2)", "n²", "n log n", "linear", ... into a cost, or null if unrecognised.
function parse(text) {
  if (!text) return null;
  const lower = String(text).toLowerCase();
  const m = lower.match(/o\s*\(([^)]*)\)/);
  let body = (m ? m[1] : lower)
    .replace(/\s+/g, '')
    .replace(/²/g, '^2')
    .replace(/³/g, '^3')
    .replace(/\*\*/g, '^');

  if (/^1$|^constant$/.test(body)) return { ...ONE };
  if (/^2\^n$|^exponential$/.test(body)) return { ...EXP };
  if (/^(log\(?n\)?|logn|logarithmic)$/.test(body)) return { ...LOGN };
  if (/^n\*?log\(?n\)?$|^linearithmic$/.test(body)) return { ...NLOGN };
  if (/^n$|^linear$/.test(body)) return { ...N };
  if (/^n\*n$|^quadratic$/.test(body)) return { n: 2, log: 0, exp: false };
  if (/^cubic$/.test(body)) return { n: 3, log: 0, exp: false };
  const p = body.match(/^n\^?(\d)$/);
  if (p) return { n: Number(p[1]), log: 0, exp: false };
  return null;
}

// Pull a target such as "O(n)" or "linear" out of a free-form question.
function extractTarget(question) {
  if (!question) return null;
  const m = String(question).match(/o\s*\(([^)]*)\)/i);
  if (m) return parse('O(' + m[1] + ')');
  const w = String(question).toLowerCase().match(/\b(constant|logarithmic|linear|linearithmic|quadratic|cubic|exponential)\b/);
  return w ? parse(w[1]) : null;
}

module.exports = { ONE, N, LOGN, NLOGN, EXP, mul, cmp, max, fmt, parse, extractTarget };
