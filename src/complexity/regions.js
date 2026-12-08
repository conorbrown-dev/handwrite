'use strict';
// Finds "loop regions": spans of source that execute once per iteration of something.
// Nesting of regions (by offset containment) is what multiplies into O(n^k).
// Operates on text already passed through strip() so comments/strings can't confuse it.

const { matchClose } = require('./strip');
const C = require('./cost');

// A loop bound that is a bare numeric literal: `i < 10;`, `range(3)`, `0..8`.
const CONST_BOUND = /<=?\s*\d+\s*(?:[;)]|$)|\brange\s*\(\s*\d+\s*(?:,\s*\d+\s*)?\)|\b\d+\.\.=?\d+\b/;

const HALVING = [
  /\b(\w+)\s*(?:\*=|\/=|\/\/=|>>=|<<=)\s*(?:[2-9]|\d{2,})\b/,
  /\b(\w+)\s*=\s*\1\s*(?:\*|\/|\/\/)\s*(?:[2-9]|\d{2,})\b/,
  /\b(\w+)\s*=\s*\1\s*(?:>>|<<)\s*\d+\b/,
];

function isLogarithmic(text) {
  if (HALVING.some((re) => re.test(text))) return true;
  // Binary-search signature: a midpoint plus bounds that move to mid +/- 1 (or to mid).
  const hasMid = /\bmid(?:dle)?\b/.test(text);
  const movesToMid = /=\s*mid(?:dle)?\s*[+-]\s*1\b|=\s*mid(?:dle)?\s*(?:;|$|\n)/.test(text);
  const hasBounds = /\b(?:lo|low|left|l|start|begin)\b/.test(text) && /\b(?:hi|high|right|r|end)\b/.test(text);
  return hasMid && movesToMid && hasBounds;
}

function classify(header, body) {
  const h = header.replace(/:\s*$/, '').trim();
  const log = isLogarithmic(h + '\n' + body);
  if (!log && CONST_BOUND.test(h)) {
    return { cost: C.ONE, confidence: 'certain', label: 'constant-bound loop' };
  }
  if (log) {
    return { cost: C.LOGN, confidence: 'likely', label: 'halving/doubling or binary-search pattern' };
  }
  if (/^(?:true|1|;;)?$/i.test(h)) {
    return { cost: C.N, confidence: 'guess', label: 'unbounded loop, assumed to run O(n) times' };
  }
  return { cost: C.N, confidence: 'certain', label: 'loop over n items' };
}

function skipWs(text, i) {
  while (i < text.length && /\s/.test(text[i])) i++;
  return i;
}

// End offset (exclusive) of the single, brace-less statement starting at i.
function statementEnd(text, i) {
  let depth = 0;
  for (let k = i; k < text.length; k++) {
    const ch = text[k];
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth--;
    else if (ch === '{') {
      if (depth === 0) {
        const c = matchClose(text, k);
        return c < 0 ? text.length : c + 1;
      }
      depth++;
    } else if (ch === '}') depth--;
    else if (ch === ';' && depth === 0) return k + 1;
  }
  return text.length;
}

function pushLoop(out, at, start, end, keyword, header, body) {
  const c = classify(header, body);
  out.push({ kind: 'loop', at, start, end, cost: c.cost, confidence: c.confidence, label: c.label, keyword });
}

function cLoops(text, lang, out) {
  const noParens = lang === 'go' || lang === 'rust';
  const re = /\b(for|foreach|while|loop|do)\b/g;
  const skip = new Set();
  let m;
  while ((m = re.exec(text))) {
    const word = m[1];
    const at = m.index;
    const prev = text[at - 1];
    if (skip.has(at) || prev === '.' || prev === '@' || prev === '$') continue;
    if (word === 'loop' && lang !== 'rust') continue;
    if (word === 'do' && noParens) continue;
    if (word === 'foreach' && !(lang === 'csharp' || lang === 'php')) continue;

    let p = skipWs(text, at + word.length);
    if (word === 'for' && text.startsWith('await', p)) p = skipWs(text, p + 5);

    if (word === 'do') {
      if (text[p] !== '{') continue;
      const close = matchClose(text, p);
      if (close < 0) continue;
      const w = skipWs(text, close + 1);
      if (!text.startsWith('while', w)) continue;
      const po = skipWs(text, w + 5);
      if (text[po] !== '(') continue;
      const pc = matchClose(text, po);
      if (pc < 0) continue;
      skip.add(w);
      pushLoop(out, at, at, pc + 1, 'do', text.slice(po + 1, pc), text.slice(p, close));
      continue;
    }

    if (word === 'loop') {
      if (text[p] !== '{') continue;
      const close = matchClose(text, p);
      if (close < 0) continue;
      pushLoop(out, at, at, close + 1, 'loop', '', text.slice(p, close));
      continue;
    }

    let header;
    let bodyStart;
    let end;
    if (text[p] === '(') {
      const pc = matchClose(text, p);
      if (pc < 0) continue;
      header = text.slice(p + 1, pc);
      const q = skipWs(text, pc + 1);
      bodyStart = q;
      if (text[q] === ';') end = q + 1;
      else if (text[q] === '{') {
        const c = matchClose(text, q);
        if (c < 0) continue;
        end = c + 1;
      } else end = statementEnd(text, q);
    } else if (noParens && (word === 'for' || word === 'while')) {
      const q = text.indexOf('{', p);
      if (q < 0) continue;
      const c = matchClose(text, q);
      if (c < 0) continue;
      header = text.slice(p, q);
      bodyStart = q;
      end = c + 1;
    } else {
      continue;
    }
    // For-each style headers (`x of xs`, `x : xs`, `x in xs`, `range xs`) evaluate the iterable once,
    // so only the body repeats. Classic `for(;;)` and `while` headers are re-evaluated every pass.
    const eachStyle = word === 'foreach' || (word === 'for' && !header.includes(';') && /\b(?:of|in|range)\b|:/.test(header));
    pushLoop(out, at, eachStyle ? bodyStart : at, end, word, header, text.slice(bodyStart, end));
  }
}

// Method-style iteration: the callback argument is the loop body.
const CALLBACKS = {
  js: /\.(forEach|map|filter|reduce|reduceRight|some|every|find|findIndex|findLast|findLastIndex|flatMap)\s*\(/g,
  csharp: /\.(Select|SelectMany|Where|Any|All|First|FirstOrDefault|Single|SingleOrDefault|Last|LastOrDefault|Sum|Min|Max|Average|Count|TakeWhile|SkipWhile|ForEach|Aggregate|GroupBy|ToDictionary|ToLookup)\s*\(/g,
  java: /\.(forEach|map|filter|reduce|anyMatch|allMatch|noneMatch|flatMap|mapToInt|mapToObj|removeIf)\s*\(/g,
  rust: /\.(map|filter|for_each|fold|any|all|find|position|filter_map|flat_map|take_while|skip_while)\s*\(/g,
};
// With no argument these are normally O(1) (a property-like lookup), so they are not loops.
const EMPTY_ARG_NOT_LOOP = new Set(['Count', 'First', 'FirstOrDefault', 'Last', 'LastOrDefault', 'Single', 'SingleOrDefault', 'Any']);

function callbackLoops(text, lang, out) {
  const proto = CALLBACKS[lang];
  if (!proto) return;
  const re = new RegExp(proto.source, 'g');
  let m;
  while ((m = re.exec(text))) {
    const open = m.index + m[0].length - 1;
    const close = matchClose(text, open);
    if (close < 0) continue;
    const args = text.slice(open + 1, close).trim();
    if (!args && EMPTY_ARG_NOT_LOOP.has(m[1])) continue;
    out.push({
      kind: 'loop',
      at: m.index,
      start: open,
      end: close + 1,
      cost: C.N,
      confidence: 'likely',
      label: '.' + m[1] + '() iterates the collection',
      keyword: m[1],
    });
  }
}

function pyLoops(text, out) {
  const lines = text.split('\n');
  const offs = [];
  let o = 0;
  for (const l of lines) {
    offs.push(o);
    o += l.length + 1;
  }

  // One pass: bracket depth at the start of every line, plus comprehension `for` clauses.
  const depthAt = new Array(lines.length).fill(0);
  const stack = [];
  let li = 0;
  for (let i = 0; i < text.length; i++) {
    while (li + 1 < lines.length && offs[li + 1] <= i) {
      li++;
      depthAt[li] = stack.length;
    }
    const ch = text[i];
    if (ch === '(' || ch === '[' || ch === '{') stack.push(i);
    else if (ch === ')' || ch === ']' || ch === '}') stack.pop();
    else if (
      ch === 'f' && stack.length && text.startsWith('for', i) &&
      !/\w/.test(text[i - 1] || ' ') && !/\w/.test(text[i + 3] || ' ')
    ) {
      const open = stack[stack.length - 1];
      const close = matchClose(text, open);
      if (close > 0) {
        out.push({
          kind: 'loop', at: i, start: open, end: close + 1, cost: C.N, confidence: 'certain',
          label: 'comprehension/generator clause', keyword: 'for',
        });
      }
    }
  }

  const colonAt = (s) => {
    let depth = 0;
    for (let k = 0; k < s.length; k++) {
      const c = s[k];
      if ('([{'.includes(c)) depth++;
      else if (')]}'.includes(c)) depth--;
      else if (c === ':' && depth === 0 && s[k + 1] !== '=') return k;
    }
    return -1;
  };

  for (let i = 0; i < lines.length; i++) {
    if (depthAt[i] !== 0) continue;
    const m = /^(\s*)(?:async\s+)?(for|while)\b(.*)$/.exec(lines[i]);
    if (!m) continue;
    const indent = m[1].length;
    let header = m[3];
    let endLine = i;
    let colon = colonAt(header);
    while (colon < 0 && endLine + 1 < lines.length) {
      endLine++;
      header += '\n' + lines[endLine];
      colon = colonAt(header);
    }
    if (colon < 0) continue;
    const head = header.slice(0, colon);
    const rest = header.slice(colon + 1).trim();
    let end;
    let body;
    if (rest) {
      end = offs[endLine] + lines[endLine].length;
      body = rest;
    } else {
      let last = endLine;
      for (let j = endLine + 1; j < lines.length; j++) {
        if (lines[j].trim() === '') continue;
        if (/^\s*/.exec(lines[j])[0].length > indent) last = j;
        else break;
      }
      end = offs[last] + lines[last].length;
      body = last > endLine ? text.slice(offs[endLine + 1], end) : '';
    }
    const at = offs[i] + indent;
    // `for x in <iterable>:` evaluates the iterable once; only what follows the colon repeats.
    const colonAbs = offs[i] + lines[i].length - m[3].length + colon;
    pushLoop(out, at, m[2] === 'for' ? colonAbs + 1 : at, end, m[2], head, body);
  }
}

function findLoopRegions(text, lang) {
  const out = [];
  if (lang === 'python') pyLoops(text, out);
  else if (lang !== 'sql') {
    cLoops(text, lang, out);
    callbackLoops(text, lang, out);
  }
  return out;
}

module.exports = { findLoopRegions, isLogarithmic, classify };
