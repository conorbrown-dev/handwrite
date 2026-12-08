'use strict';
// Public entry point of the deterministic complexity analyzer. No network, no AI.

const C = require('./cost');
const { strip, lineStarts, lineOf, languageFor } = require('./strip');
const { findLoopRegions } = require('./regions');
const { findOps, REF } = require('./ops');
const { analyzeFunctions, findFunctions } = require('./recursion');
const { factorAt, enclosingLoops } = require('./fold');
const sql = require('./sql');

const CAVEAT = 'Static heuristic: it cannot see data sizes, runtime types or library internals, so treat it as a prompt to think, not a proof.';

function analyze(source, languageId, options = {}) {
  const lang = languageFor(languageId);
  const text = strip(source, lang, { keepStrings: lang === 'sql' });
  const starts = lineStarts(source);
  const lineOffset = options.lineOffset || 0;
  const [from, to] = options.range || [0, source.length];
  const inRange = (o) => o >= from && o < to;
  const lineNo = (off) => lineOf(starts, off) + lineOffset;

  let loops;
  let ops;
  let recursion = [];
  let callItems = [];
  if (lang === 'sql') {
    loops = sql.findSqlLoops(text);
    ops = sql.findSqlOps(text);
  } else {
    loops = findLoopRegions(text, lang);
    ops = findOps(text, lang);
    ({ recursion, callItems } = analyzeFunctions(text, lang, loops, ops));
  }

  // Only loops wholly inside the requested range count, so a selected inner block is judged on its own.
  const L = loops.filter((l) => l.start >= from && l.end <= to);
  const findings = [];
  let overall = C.ONE;
  const consider = (c) => { overall = C.max(overall, c); };

  const snippetAt = (off) => {
    const i = lineOf(starts, off) - 1;
    const end = i + 1 < starts.length ? starts[i + 1] : source.length;
    return source.slice(starts[i], end).trim().slice(0, 140);
  };
  const lines = (arr) => arr.map((x) => lineNo(x.at)).join(', ');

  for (const l of L) {
    const enc = enclosingLoops(l.start, L).filter((x) => x !== l);
    const cost = factorAt(l.start, L);
    consider(cost);
    findings.push({
      kind: 'loop', at: l.at, cost, confidence: l.confidence, hint: l.hint || '', refs: l.refs || [REF.bigO],
      message: enc.length
        ? `${l.label}; nested inside loop(s) at line ${lines(enc)}, so costs multiply to ${C.fmt(cost)}.`
        : `${l.label} → ${C.fmt(l.cost)}.`,
    });
  }

  for (const o of ops.filter((x) => inRange(x.start))) {
    const enc = enclosingLoops(o.start, L);
    if (o.loopOnly && !enc.length) continue;
    const cost = C.mul(factorAt(o.start, L), o.cost);
    consider(cost);
    findings.push({
      kind: 'op', at: o.at, cost, confidence: o.confidence, hint: o.hint, refs: o.refs,
      message: enc.length
        ? `${o.label} (${C.fmt(o.cost)}) runs inside loop(s) at line ${lines(enc)} → ${C.fmt(cost)} total.`
        : `${o.label} → ${C.fmt(o.cost)}.`,
    });
  }

  for (const c of callItems.filter((x) => inRange(x.start))) {
    const enc = enclosingLoops(c.start, L);
    const cost = C.mul(factorAt(c.start, L), c.cost);
    consider(cost);
    if (!enc.length || C.cmp(c.cost, C.ONE) <= 0) continue;
    findings.push({
      kind: 'call', at: c.at, cost, confidence: 'likely', refs: [REF.bigO],
      hint: 'A helper that does O(n) work, called once per iteration, makes the loop O(n) times costlier. Hoist the call out of the loop or precompute its result.',
      message: `Calls ${c.name}() (${C.fmt(c.cost)}) inside loop(s) at line ${lines(enc)} → ${C.fmt(cost)} total.`,
    });
  }

  for (const r of recursion.filter((x) => inRange(x.at))) {
    consider(r.cost);
    findings.push({
      kind: 'recursion', at: r.at, cost: r.cost, confidence: r.confidence, refs: [REF.bigO],
      hint: C.cmp(r.cost, C.EXP) === 0
        ? 'Exponential recursion usually repeats work. Memoization (cache results by argument) or a bottom-up table often brings it to polynomial time.'
        : '',
      message: `${r.name}(): ${r.label} → ${C.fmt(r.cost)}. Recursive call(s) at line ${r.callAts.map(lineNo.bind(null)).join(', ')}.`,
    });
  }

  const out = findings
    .map((f) => ({
      kind: f.kind,
      line: lineNo(f.at),
      snippet: snippetAt(f.at),
      cost: C.fmt(f.cost),
      costValue: f.cost,
      confidence: f.confidence,
      message: f.message,
      hint: f.hint || '',
      refs: f.refs || [],
    }))
    .sort((a, b) => C.cmp(b.costValue, a.costValue) || a.line - b.line);

  const hotspot = out.find((f) => C.cmp(f.costValue, overall) === 0) || null;
  return {
    language: lang,
    overall: { cost: overall, label: C.fmt(overall) },
    hotspot,
    findings: out,
    notes: [
      ...(out.length ? [] : ['No loops, recursion or known costly operations found: O(1) as far as this analyzer can tell.']),
      ...(lang === 'sql' ? [sql.NOTE] : []),
      CAVEAT,
    ],
  };
}

// Compare an analysis with a target such as O(n). Offenders are the findings that push past it.
function compareToTarget(analysis, target) {
  const diff = C.cmp(analysis.overall.cost, target);
  return {
    target: C.fmt(target),
    estimate: analysis.overall.label,
    verdict: diff > 0 ? 'exceeds' : diff === 0 ? 'matches' : 'within',
    offenders: diff > 0 ? analysis.findings.filter((f) => C.cmp(f.costValue, target) > 0).slice(0, 5) : [],
  };
}

// Innermost function containing `offset`: { start, end, name } (source offsets), or null.
function functionRangeAt(source, languageId, offset) {
  const lang = languageFor(languageId);
  if (lang === 'sql') return null;
  const text = strip(source, lang);
  let best = null;
  for (const f of findFunctions(text, lang)) {
    const lineStart = source.lastIndexOf('\n', f.nameAt) + 1;
    const end = lang === 'python' ? f.bodyEnd : Math.min(source.length, f.bodyEnd + 1);
    if (offset >= lineStart && offset <= end && (!best || lineStart > best.start)) {
      best = { start: lineStart, end, name: f.name };
    }
  }
  return best;
}

module.exports = {
  analyze,
  compareToTarget,
  functionRangeAt,
  extractTarget: C.extractTarget,
  parseComplexity: C.parse,
  formatCost: C.fmt,
  languageFor,
};
