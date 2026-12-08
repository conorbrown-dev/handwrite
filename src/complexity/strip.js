'use strict';
// Blank out comments and string-literal contents while preserving length and newlines,
// so offsets in the stripped text map 1:1 to offsets in the original source.

const LINE_COMMENT = { python: '#', sql: '--' };
const C_LIKE = new Set(['js', 'csharp', 'java', 'go', 'rust', 'c', 'php']);

function strip(src, lang, opts = {}) {
  const keepStrings = !!opts.keepStrings; // SQL patterns such as LIKE '%x' need the literal text
  const out = src.split('');
  const n = src.length;
  const lineTok = LINE_COMMENT[lang] || '//';
  const hasBlock = lang !== 'python';
  const backtick = lang === 'js' || lang === 'go';

  const blank = (a, b) => {
    for (let k = a; k < b && k < n; k++) if (out[k] !== '\n') out[k] = ' ';
  };

  let i = 0;
  while (i < n) {
    const c = src[i];

    if (src.startsWith(lineTok, i)) {
      let j = src.indexOf('\n', i);
      if (j < 0) j = n;
      blank(i, j);
      i = j;
      continue;
    }
    if (hasBlock && src.startsWith('/*', i)) {
      let j = src.indexOf('*/', i + 2);
      j = j < 0 ? n : j + 2;
      blank(i, j);
      i = j;
      continue;
    }
    if (lang === 'python' && (src.startsWith('"""', i) || src.startsWith("'''", i))) {
      const q = src.substr(i, 3);
      let j = src.indexOf(q, i + 3);
      j = j < 0 ? n : j + 3;
      blank(i + 3, Math.max(i + 3, j - 3));
      i = j;
      continue;
    }
    if (c === '"' || c === "'" || (c === '`' && backtick)) {
      const verbatim = lang === 'csharp' && c === '"' && src[i - 1] === '@';
      let j = i + 1;
      while (j < n) {
        const d = src[j];
        if (d === '\\' && !verbatim) { j += 2; continue; }
        if (d === c) {
          if (verbatim && src[j + 1] === c) { j += 2; continue; }
          break;
        }
        if (d === '\n' && c !== '`' && !verbatim) break; // unterminated: stop at end of line
        j++;
      }
      if (!keepStrings) blank(i + 1, j);
      i = j + 1;
      continue;
    }
    i++;
  }
  return out.join('');
}

// Offsets of the start of each line, for offset -> line mapping.
function lineStarts(src) {
  const starts = [0];
  for (let i = 0; i < src.length; i++) if (src[i] === '\n') starts.push(i + 1);
  return starts;
}

// 1-based line number containing offset.
function lineOf(starts, off) {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= off) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

// Offset of the bracket matching the opener at openIdx, or -1.
function matchClose(text, openIdx) {
  const open = text[openIdx];
  const close = { '(': ')', '{': '}', '[': ']' }[open];
  if (!close) return -1;
  let depth = 0;
  for (let i = openIdx; i < text.length; i++) {
    if (text[i] === open) depth++;
    else if (text[i] === close && --depth === 0) return i;
  }
  return -1;
}

// Map a VS Code languageId (or file extension) to an analyzer language.
function languageFor(id) {
  const k = String(id || '').toLowerCase();
  if (['python', 'py'].includes(k)) return 'python';
  if (['csharp', 'cs'].includes(k)) return 'csharp';
  if (['java'].includes(k)) return 'java';
  if (['sql', 'tsql', 'pgsql', 'mysql', 'plsql'].includes(k)) return 'sql';
  if (['go'].includes(k)) return 'go';
  if (['rust', 'rs'].includes(k)) return 'rust';
  if (['c', 'cpp', 'c++'].includes(k)) return 'c';
  if (['php'].includes(k)) return 'php';
  return 'js'; // javascript, typescript, jsx, tsx and anything C-like by default
}

module.exports = { strip, lineStarts, lineOf, matchClose, languageFor, C_LIKE };
