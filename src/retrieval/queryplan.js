'use strict';
// Turns a free-form question plus editor context into (a) an intent and (b) search keywords.
// Deterministic. An optional LLM may later rewrite keywords, but it is never needed.

const { extractTarget } = require('../complexity');

const STOP = new Set((
  'a an the and or of to in on at for with without from by is are was were be been being do does did how what which who ' +
  'when where why can could should would i me my we you your it its this that these those there here please show give ' +
  'need want like using use write writing syntax example examples snippet code remember forgot dont don\'t quick reference ' +
  'about into some any if then else so as but not no yes get make'
).split(/\s+/));

const LANG_LABEL = {
  python: 'Python',
  csharp: 'C#',
  java: 'Java',
  javascript: 'JavaScript',
  javascriptreact: 'JavaScript',
  typescript: 'TypeScript',
  typescriptreact: 'TypeScript',
  go: 'Go',
  rust: 'Rust',
  php: 'PHP',
  c: 'C',
  cpp: 'C++',
  shellscript: 'bash',
  powershell: 'PowerShell',
};
const SQL_LABEL = { tsql: 'Transact-SQL T-SQL', postgres: 'PostgreSQL', mysql: 'MySQL', generic: 'SQL' };

// Which fenced-code language names count as "the same language" as the editor's.
const CODE_LANGS = {
  sql: ['sql', 'tsql', 't-sql', 'transact-sql', 'pgsql', 'plpgsql', 'mysql', 'postgresql', 'sqlite'],
  csharp: ['csharp', 'cs', 'c#', 'dotnet'],
  python: ['python', 'py', 'python3', 'pycon'],
  javascript: ['js', 'javascript', 'jsx', 'node', 'nodejs', 'mjs'],
  typescript: ['ts', 'typescript', 'tsx', 'js', 'javascript'],
  java: ['java'],
  go: ['go', 'golang'],
  rust: ['rust', 'rs'],
  php: ['php'],
  c: ['c'],
  cpp: ['cpp', 'c++', 'cc'],
  shellscript: ['bash', 'sh', 'shell', 'console'],
  powershell: ['powershell', 'ps1', 'pwsh'],
};

const COMPLEXITY_INTENT =
  /\b(?:big[\s-]?o|time complexity|space complexity|complexity|violates?|violation|quadratic|linearithmic|logarithmic|exponential)\b|\bo\s*\([^)]*\)|\bnested loops?\b|\bhow (?:slow|fast)\b|\bis (?:this|it) (?:linear|constant|quadratic)\b/i;

function normLang(id) {
  const k = String(id || '').toLowerCase();
  if (['tsql', 'pgsql', 'mysql', 'plsql', 'sql'].includes(k)) return 'sql';
  if (k === 'javascriptreact') return 'javascript';
  if (k === 'typescriptreact') return 'typescript';
  return k;
}

function plan(question, ctx = {}) {
  const q = String(question || '').trim();
  const lang = normLang(ctx.languageId);
  const target = extractTarget(q);
  const wantsComplexity = COMPLEXITY_INTENT.test(q);

  const tokens = q
    .replace(/[`"']/g, ' ')
    .split(/[^A-Za-z0-9#+_.\-]+/)
    .map((t) => t.replace(/^[.\-]+|[.\-]+$/g, ''))
    .filter((t) => t.length > 1 && !STOP.has(t.toLowerCase()));

  const label = lang === 'sql' ? SQL_LABEL[ctx.sqlDialect || 'generic'] || 'SQL' : LANG_LABEL[ctx.languageId] || '';
  const mentionsLang = label && tokens.some((t) => label.toLowerCase().split(/\s+/).includes(t.toLowerCase()));
  const keywords = [...new Set(tokens.map((t) => t.toLowerCase()))].slice(0, 8);
  const searchTerms = [...keywords, ...(label && !mentionsLang ? [label] : [])].join(' ').trim();

  return {
    kind: wantsComplexity ? 'complexity' : 'reference',
    target,
    lang,
    keywords,
    searchTerms,
    codeLangs: CODE_LANGS[lang] || [],
  };
}

module.exports = { plan, LANG_LABEL, CODE_LANGS, normLang };
