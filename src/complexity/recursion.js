'use strict';
// Function discovery, recursion classification and "calls a costly helper inside a loop" analysis.
// Heuristic and deterministic: the same input always gives the same answer.

const { matchClose } = require('./strip');
const C = require('./cost');
const { maxCost } = require('./fold');

const CONTROL = new Set([
  'if', 'for', 'while', 'switch', 'catch', 'foreach', 'using', 'lock', 'return', 'else', 'do', 'try',
  'function', 'constructor', 'sizeof', 'typeof', 'nameof', 'fixed', 'unchecked', 'checked', 'when',
]);

function skipWs(text, i) {
  while (i < text.length && /\s/.test(text[i])) i++;
  return i;
}

// End of a brace-less expression body: next `;` at depth 0, or end of line at depth 0.
function exprEnd(text, i) {
  let depth = 0;
  for (let k = i; k < text.length; k++) {
    const ch = text[k];
    if ('([{'.includes(ch)) depth++;
    else if (')]}'.includes(ch)) {
      if (depth === 0) return k;
      depth--;
    } else if (depth === 0 && (ch === ';' || ch === '\n')) return k;
  }
  return text.length;
}

function braceBody(text, from) {
  const q = text.indexOf('{', from);
  if (q < 0 || text.slice(from, q).includes(';')) return null;
  const c = matchClose(text, q);
  return c < 0 ? null : [q + 1, c];
}

function findFunctions(text, lang) {
  const fns = [];
  const seen = new Set();
  const add = (name, nameAt, bodyStart, bodyEnd, extra = '') => {
    if (CONTROL.has(name) || bodyEnd < bodyStart) return;
    const key = name + ':' + bodyStart;
    if (seen.has(key)) return;
    seen.add(key);
    fns.push({ name, nameAt, bodyStart, bodyEnd, extra });
  };
  const each = (src, flags, fn) => {
    const re = new RegExp(src, flags + 'gd');
    let m;
    while ((m = re.exec(text))) fn(m);
  };

  if (lang === 'python') {
    const lines = text.split('\n');
    const offs = [];
    let o = 0;
    for (const l of lines) { offs.push(o); o += l.length + 1; }
    for (let i = 0; i < lines.length; i++) {
      const m = /^([ \t]*)(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/.exec(lines[i]);
      if (!m) continue;
      const indent = m[1].length;
      // header may span lines; find the colon that closes it
      let depth = 0;
      let endLine = i;
      let colonOff = -1;
      outer: for (let li = i; li < lines.length; li++) {
        const s = lines[li];
        for (let k = li === i ? m[0].length - 1 : 0; k < s.length; k++) {
          const c = s[k];
          if ('([{'.includes(c)) depth++;
          else if (')]}'.includes(c)) depth--;
          else if (c === ':' && depth === 0) { colonOff = offs[li] + k; endLine = li; break outer; }
        }
      }
      if (colonOff < 0) continue;
      let last = endLine;
      const inlineBody = lines[endLine].slice(colonOff - offs[endLine] + 1).trim() !== '';
      if (!inlineBody) {
        for (let j = endLine + 1; j < lines.length; j++) {
          if (lines[j].trim() === '') continue;
          if (/^\s*/.exec(lines[j])[0].length > indent) last = j;
          else break;
        }
      }
      // decorators directly above the def
      let deco = '';
      for (let d = i - 1; d >= 0 && /^\s*@/.test(lines[d]); d--) deco += lines[d] + '\n';
      add(m[2], offs[i] + m[0].lastIndexOf(m[2]), colonOff + 1, offs[last] + lines[last].length, deco);
    }
    return fns;
  }

  if (lang === 'go' || lang === 'rust') {
    const src = lang === 'go'
      ? '\\bfunc\\s+(?:\\([^)]*\\)\\s*)?([A-Za-z_]\\w*)\\s*\\('
      : '\\bfn\\s+([A-Za-z_]\\w*)\\s*(?:<[^>]*>)?\\s*\\(';
    each(src, '', (m) => {
      const open = m.index + m[0].length - 1;
      const pc = matchClose(text, open);
      if (pc < 0) return;
      const b = braceBody(text, pc + 1);
      if (b) add(m[1], m.indices[1][0], b[0], b[1]);
    });
    return fns;
  }

  if (lang === 'csharp' || lang === 'java') {
    const mods = '(?:(?:public|private|protected|internal|static|final|abstract|override|virtual|async|synchronized|sealed|unsafe|extern|new|default)\\s+)*';
    each(`^[ \\t]*${mods}(?:<[^>]+>\\s+)?[\\w<>\\[\\],.?]+\\s+([A-Za-z_]\\w*)\\s*\\([^)]*\\)\\s*(?:throws\\s+[\\w\\s,.]+)?\\s*(?:where\\s+[^{=]+)?(\\{|=>)`, 'm', (m) => {
      const endIdx = m.index + m[0].length;
      if (m[2] === '{') {
        const c = matchClose(text, endIdx - 1);
        if (c > 0) add(m[1], m.indices[1][0], endIdx, c);
      } else {
        const q = skipWs(text, endIdx);
        add(m[1], m.indices[1][0], q, exprEnd(text, q));
      }
    });
    return fns;
  }

  // JavaScript / TypeScript and other C-like languages
  each('\\bfunction\\s*\\*?\\s*([A-Za-z_$][\\w$]*)\\s*\\(', '', (m) => {
    const pc = matchClose(text, m.index + m[0].length - 1);
    if (pc < 0) return;
    const b = braceBody(text, pc + 1);
    if (b) add(m[1], m.indices[1][0], b[0], b[1]);
  });
  each('(?:const|let|var)\\s+([A-Za-z_$][\\w$]*)\\s*(?::[^=]+)?=\\s*(?:async\\s*)?function\\b[^(]*\\(', '', (m) => {
    const pc = matchClose(text, m.index + m[0].length - 1);
    if (pc < 0) return;
    const b = braceBody(text, pc + 1);
    if (b) add(m[1], m.indices[1][0], b[0], b[1]);
  });
  each('(?:const|let|var)\\s+([A-Za-z_$][\\w$]*)\\s*(?::[^=]+)?=\\s*(?:async\\s*)?(?:\\([^)]*\\)|[A-Za-z_$][\\w$]*)\\s*(?::[^=>]+)?=>', '', (m) => {
    const q = skipWs(text, m.index + m[0].length);
    if (text[q] === '{') {
      const c = matchClose(text, q);
      if (c > 0) add(m[1], m.indices[1][0], q + 1, c);
    } else {
      add(m[1], m.indices[1][0], q, exprEnd(text, q));
    }
  });
  each('^[ \\t]*(?:(?:public|private|protected|static|async|override|get|set|readonly)\\s+)*([A-Za-z_$][\\w$]*)\\s*\\([^)]*\\)\\s*(?::\\s*[^{;=]+)?\\{', 'm', (m) => {
    const endIdx = m.index + m[0].length;
    const c = matchClose(text, endIdx - 1);
    if (c > 0) add(m[1], m.indices[1][0], endIdx, c);
  });
  return fns;
}

const PREFIX_TREE = '(?:left|right|next|prev|child|children|lchild|rchild|parent)';

// Call sites of `name` in [from, to). Bare calls, this./self. calls, and calls on tree links.
function callsOf(text, name, from, to) {
  const esc = name.replace(/\$/g, '\\$');
  const re = new RegExp(
    `(?<![\\w$.])${esc}\\s*\\(|\\b(?:this|self|cls|super|base)\\.${esc}\\s*\\(|\\.${PREFIX_TREE}\\.${esc}\\s*\\(`,
    'g'
  );
  re.lastIndex = from;
  const out = [];
  let m;
  while ((m = re.exec(text)) && m.index < to) {
    const at = m.index + m[0].lastIndexOf(name);
    const open = m.index + m[0].length - 1;
    const close = matchClose(text, open);
    out.push({
      at,
      args: close > 0 ? text.slice(open + 1, close) : '',
      treePrefix: new RegExp(`\\.${PREFIX_TREE}\\.`).test(m[0]),
    });
  }
  return out;
}

const MEMO = /\b(?:memo|memoize|memoized|cache|cached|dp|visited|seen|computed|lru_cache)\b|@cache\b|@functools\.cache\b/i;
const BODY_HALVES = /\bmid(?:dle)?\b|\/\/?\s*2\b|>>\s*1\b|\bhalf\b|\bpivot\b/;

function classifyRecursion(fn, text, calls, w, callInLoop) {
  const body = text.slice(fn.bodyStart, fn.bodyEnd) + '\n' + fn.extra;
  const argsHalve = (a) => /\/\/?\s*2\b|>>\s*1\b|\bmid(?:dle)?\b|\bhalf\b/.test(a);
  const argsShrink = (a) => /-\s*\d+\b|\+\s*1\b|\[\s*1\s*:|\.slice\s*\(\s*1\s*\)|\.Skip\s*\(\s*1/.test(a);
  const treeLike = calls.some((c) =>
    c.treePrefix || /\.(?:left|right|next|prev|children|child|lchild|rchild)\b|\b(?:child|children|neighbou?rs?|nxt)\b/.test(c.args));

  if (MEMO.test(body)) {
    return {
      cost: C.mul(C.N, w), confidence: 'likely',
      label: 'recursion with a memo/visited structure: each state is handled once (states assumed ~n)',
    };
  }
  if (treeLike) {
    if (calls.length === 1 && !callInLoop) {
      return {
        cost: C.mul(C.N, w), confidence: 'likely',
        label: 'single-branch descent through links: O(h) where h is the height (O(log n) balanced, O(n) skewed); worst case shown',
      };
    }
    return { cost: C.mul(C.N, w), confidence: 'likely', label: 'traversal visits each node once' };
  }
  const halves = calls.every((c) => argsHalve(c.args)) || (BODY_HALVES.test(body) && !callInLoop);
  if (halves) {
    const workHint = /\b(?:merge|partition|combine)\w*\s*\(/i.test(body);
    const per = workHint && w.n < 1 ? C.N : w;
    if (calls.length === 1) {
      return { cost: C.mul(C.LOGN, per), confidence: 'likely', label: 'problem size halves each call' };
    }
    let cost;
    if (per.n === 0) cost = C.N;
    else if (per.n === 1 && per.log === 0) cost = C.NLOGN;
    else cost = per;
    const worst = /\bpivot\b/.test(body) ? ' (average case; a bad pivot makes the worst case O(n^2))' : '';
    return { cost, confidence: 'likely', label: 'divide and conquer: halves the input into recursive calls' + worst };
  }
  if (callInLoop) {
    return {
      cost: C.EXP, confidence: 'likely',
      label: 'recursive call inside a loop (backtracking/permutations): exponential or factorial in the worst case',
    };
  }
  const shrinks = calls.some((c) => argsShrink(c.args));
  if (calls.length >= 2) {
    return shrinks
      ? { cost: C.EXP, confidence: 'likely', label: 'two or more recursive calls on a barely smaller input: exponential unless memoized' }
      : { cost: C.mul(C.N, w), confidence: 'guess', label: 'several recursive calls; shrinking pattern unclear (assumed linear in total calls)' };
  }
  return shrinks
    ? { cost: C.mul(C.N, w), confidence: 'likely', label: 'linear recursion: input shrinks by a constant each call (also O(n) stack depth)' }
    : { cost: C.mul(C.N, w), confidence: 'guess', label: 'recursion depth unclear (assumed n)' };
}

// Returns { functions, recursion, callItems } for the whole text.
function analyzeFunctions(text, lang, loops, ops) {
  const fns = findFunctions(text, lang);
  const byName = new Map();
  for (const f of fns) {
    if (!byName.has(f.name)) byName.set(f.name, []);
    byName.get(f.name).push(f);
  }

  const memo = new Map();
  const visiting = new Set();
  const recursion = [];

  function localItems(fn) {
    const items = ops.filter((o) => o.start >= fn.bodyStart && o.start < fn.bodyEnd);
    for (const g of fns) {
      if (g === fn || g.name === fn.name) continue;
      for (const c of callsOf(text, g.name, fn.bodyStart, fn.bodyEnd)) {
        if (c.at === g.nameAt) continue;
        items.push({ start: c.at, cost: costOf(g), loopOnly: false, isCall: true });
      }
    }
    return items;
  }

  function costOf(fn) {
    if (memo.has(fn)) return memo.get(fn);
    if (visiting.has(fn)) return C.ONE; // cycle: mutual recursion is not analysed
    visiting.add(fn);
    const calls = callsOf(text, fn.name, fn.bodyStart, fn.bodyEnd);
    const items = localItems(fn);
    let cost;
    if (calls.length) {
      const callAts = calls.map((c) => c.at);
      const inBodyLoops = loops.filter((l) => l.start >= fn.bodyStart && l.end <= fn.bodyEnd);
      const callLoops = inBodyLoops.filter((l) => callAts.some((a) => l.start <= a && a < l.end));
      const w = maxCost(items, loops, fn.bodyStart, fn.bodyEnd, (l) => callLoops.includes(l));
      const r = classifyRecursion(fn, text, calls, w, callLoops.length > 0);
      cost = r.cost;
      recursion.push({ kind: 'recursion', name: fn.name, at: fn.nameAt, start: fn.nameAt, end: fn.bodyEnd, callAts, ...r });
    } else {
      cost = maxCost(items, loops, fn.bodyStart, fn.bodyEnd);
    }
    visiting.delete(fn);
    memo.set(fn, cost);
    return cost;
  }

  for (const f of fns) costOf(f);

  // Call sites of local functions made from outside their own body.
  const callItems = [];
  for (const g of fns) {
    for (const c of callsOf(text, g.name, 0, text.length)) {
      if (c.at === g.nameAt) continue;
      if (c.at >= g.bodyStart && c.at < g.bodyEnd) continue; // self call: covered by recursion
      callItems.push({ kind: 'call', name: g.name, at: c.at, start: c.at, cost: costOf(g), loopOnly: false });
    }
  }
  return { functions: fns, recursion, callItems };
}

module.exports = { analyzeFunctions, findFunctions, callsOf };
