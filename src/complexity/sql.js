'use strict';
// Lightweight, deterministic SQL smell detection. SQL cost depends on indexes and the optimizer,
// so these are "worst case with no helpful index" estimates and are labelled as such.

const C = require('./cost');

const REFS = {
  sargable: { title: 'Query processing architecture guide (Microsoft Learn)', url: 'https://learn.microsoft.com/en-us/sql/relational-databases/query-processing-architecture-guide' },
  pgIndexes: { title: 'PostgreSQL: Indexes', url: 'https://www.postgresql.org/docs/current/indexes.html' },
  bigO: { title: 'Big-O Cheat Sheet', url: 'https://www.bigocheatsheet.com/' },
};

const NOTE = 'SQL cost depends on indexes and the optimizer; check the execution plan to confirm.';

// Matching END for a block opened at `from` (T-SQL BEGIN...END, CASE...END). Returns end offset or -1.
function matchEnd(text, from) {
  const re = /\bBEGIN\b(?!\s+(?:TRAN|TRANSACTION|DISTRIBUTED)\b)|\bCASE\b|\bEND\b/gi;
  re.lastIndex = from;
  let depth = 0;
  let m;
  while ((m = re.exec(text))) {
    if (/^end$/i.test(m[0])) {
      if (--depth === 0) return m.index + 3;
    } else depth++;
  }
  return -1;
}

function findSqlLoops(text) {
  const out = [];
  const re = /\bWHILE\b/gi;
  let m;
  while ((m = re.exec(text))) {
    const b = /\bBEGIN\b/i.exec(text.slice(m.index));
    if (!b) continue;
    const start = m.index + b.index;
    const end = matchEnd(text, start);
    if (end < 0) continue;
    out.push({
      kind: 'loop', at: m.index, start: m.index, end, cost: C.N, confidence: 'likely',
      label: 'WHILE loop: row-by-row processing (one pass per row/iteration)', keyword: 'while',
      hint: 'Row-by-row loops run one statement per row. A single set-based statement lets the engine do the work in bulk.',
      refs: [REFS.bigO],
    });
  }
  const loopRe = /\bLOOP\b(?![\s]*;)/gi; // PL/pgSQL: LOOP ... END LOOP
  while ((m = loopRe.exec(text))) {
    if (/\bEND\s+$/i.test(text.slice(Math.max(0, m.index - 6), m.index))) continue;
    const e = /\bEND\s+LOOP\b/i.exec(text.slice(m.index));
    if (!e) continue;
    out.push({
      kind: 'loop', at: m.index, start: m.index, end: m.index + e.index + e[0].length, cost: C.N,
      confidence: 'likely', label: 'LOOP: row-by-row processing', keyword: 'loop',
      hint: 'Prefer a set-based statement over per-row loops.', refs: [REFS.bigO],
    });
  }
  return out;
}

function find(text, re, cost, label, hint, refs) {
  const out = [];
  const g = new RegExp(re.source, 'gi');
  let m;
  while ((m = g.exec(text))) {
    out.push({
      kind: 'op', at: m.index, start: m.index, end: m.index + m[0].length, cost, confidence: 'likely',
      label, hint: hint + ' ' + NOTE, refs, loopOnly: false,
    });
  }
  return out;
}

function findSqlOps(text) {
  return [
    ...find(text, /\bLIKE\s+'%/, C.N, 'LIKE with a leading wildcard cannot use an ordinary index (full scan)',
      'A leading % defeats a normal B-tree index; consider full-text search or a trigram/reverse index.', [REFS.sargable, REFS.pgIndexes]),
    ...find(text, /\bWHERE\b[^;]*?\b(?:UPPER|LOWER|YEAR|MONTH|DAY|DATE|CONVERT|CAST|ISNULL|COALESCE|LEFT|SUBSTRING|LEN|TRIM)\s*\(\s*[A-Za-z_][\w.]*\s*[,)]/, C.N,
      'function applied to a column in WHERE is not sargable (full scan)',
      'Wrapping an indexed column in a function usually prevents index seeks; compare the bare column to a transformed value instead.', [REFS.sargable]),
    ...find(text, /\bCROSS\s+JOIN\b/, C.mul(C.N, C.N), 'CROSS JOIN produces rows(A) x rows(B)',
      'A cartesian product grows multiplicatively; make sure that is intended.', [REFS.bigO]),
    ...find(text, /\bORDER\s+BY\b/, C.NLOGN, 'ORDER BY sorts unless an index already provides the order',
      'Sorting is O(n log n); an index on the sort keys can avoid it.', [REFS.pgIndexes]),
    ...find(text, /\bSELECT\s+DISTINCT\b|\bGROUP\s+BY\b/, C.NLOGN, 'DISTINCT/GROUP BY sorts or hashes all rows',
      'Grouping needs a sort or hash over the input rows.', [REFS.pgIndexes]),
  ];
}

module.exports = { findSqlLoops, findSqlOps, NOTE };
