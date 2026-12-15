'use strict';
// HTML for the side panel. Pure string functions; every dynamic value goes through esc().
// There is deliberately no "insert into editor" or "copy" button: the point is to type it yourself.

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ESC[c]);

const STYLE = `
:root { color-scheme: light dark; }
body { font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); color: var(--vscode-foreground);
       background: var(--vscode-editor-background); padding: 12px 16px 32px; line-height: 1.5; }
h1 { font-size: 1.15em; margin: 0 0 4px; } h2 { font-size: 1em; margin: 20px 0 6px; opacity: .85; }
.muted { opacity: .7; } .small { font-size: .85em; }
.card { border: 1px solid var(--vscode-panel-border, #8884); border-radius: 6px; padding: 10px 12px; margin: 10px 0; }
.card h3 { font-size: 1em; margin: 0 0 2px; }
.site { font-size: .8em; padding: 1px 6px; border-radius: 10px; background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); }
a, .link { color: var(--vscode-textLink-foreground); cursor: pointer; text-decoration: none; } a:hover, .link:hover { text-decoration: underline; }
pre { margin: 8px 0 4px; padding: 10px; overflow-x: auto; border-radius: 4px; background: var(--vscode-textCodeBlock-background, #8882);
      font-family: var(--vscode-editor-font-family, monospace); font-size: var(--vscode-editor-font-size, 13px); line-height: 1.45; tab-size: 4; }
.code-wrap { position: relative; }
.nocopy .code-wrap { -webkit-user-select: none; user-select: none; }
.blurred pre { filter: blur(7px); pointer-events: none; }
.reveal { position: absolute; inset: 0; margin: auto; width: 180px; height: 30px; cursor: pointer; border-radius: 4px;
          border: 1px solid var(--vscode-button-border, transparent); background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
.badge { display: inline-block; font-weight: 600; font-size: 1.6em; padding: 2px 12px; border-radius: 6px; background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); }
.banner { padding: 8px 12px; border-radius: 6px; margin: 10px 0; border-left: 4px solid; }
.exceeds { border-color: var(--vscode-editorError-foreground, #e55); background: #e5555518; }
.matches { border-color: var(--vscode-editorWarning-foreground, #ca3); background: #cca33318; }
.within { border-color: var(--vscode-testing-iconPassed, #3a3); background: #33aa3318; }
.tag { font-size: .75em; padding: 0 6px; border: 1px solid #8886; border-radius: 8px; margin-left: 6px; opacity: .8; }
.note { border-left: 3px solid #8886; padding-left: 8px; margin: 6px 0; }
.ai { font-size: .75em; padding: 0 6px; border-radius: 8px; background: #8883; margin-right: 6px; }
code.inline { font-family: var(--vscode-editor-font-family, monospace); }
input[type=text] { background: var(--vscode-input-background); color: var(--vscode-input-foreground); border: 1px solid var(--vscode-input-border, #8886); padding: 3px 6px; border-radius: 3px; }
button { cursor: pointer; }
ul { padding-left: 20px; margin: 4px 0; }
`;

const SCRIPT = `
const vscode = acquireVsCodeApi();
document.addEventListener('click', (e) => {
  const t = e.target.closest('[data-url],[data-line],[data-reveal]');
  if (!t) return;
  e.preventDefault();
  if (t.dataset.url) vscode.postMessage({ type: 'open', url: t.dataset.url });
  else if (t.dataset.line) vscode.postMessage({ type: 'goto', line: Number(t.dataset.line) });
  else if (t.dataset.reveal !== undefined) { t.closest('.code-wrap').classList.remove('blurred'); t.remove(); }
});
document.addEventListener('submit', (e) => {
  if (e.target.id !== 'target-form') return;
  e.preventDefault();
  vscode.postMessage({ type: 'target', value: e.target.elements.t.value });
});
if (document.body.classList.contains('nocopy')) {
  const inCode = () => { const s = getSelection(); const n = s && s.anchorNode && (s.anchorNode.parentElement || s.anchorNode); return !!(n && n.closest && n.closest('.code-wrap')); };
  document.addEventListener('copy', (e) => { if (inCode()) e.preventDefault(); });
  document.addEventListener('cut', (e) => { if (inCode()) e.preventDefault(); });
  document.addEventListener('contextmenu', (e) => { if (e.target.closest && e.target.closest('.code-wrap')) e.preventDefault(); });
}
`;

function page(body, { nonce, noCopy }) {
  return `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${esc(nonce)}';">
<meta name="viewport" content="width=device-width, initial-scale=1"><style>${STYLE}</style></head>
<body class="${noCopy ? 'nocopy' : ''}">${body}<script nonce="${esc(nonce)}">${SCRIPT}</script></body></html>`;
}

const link = (url, text) => `<a href="#" data-url="${esc(url)}">${esc(text)}</a>`;

function codeBlock(code, lang, { reveal }) {
  const pre = `<pre><code data-lang="${esc(lang)}">${esc(code)}</code></pre>`;
  if (!reveal) return `<div class="code-wrap">${pre}</div>`;
  return `<div class="code-wrap blurred">${pre}<button class="reveal" data-reveal>Try from memory, then reveal</button></div>`;
}

function renderReference(result, { question, revealMode }) {
  const parts = [`<h1>${esc(question)}</h1>`];
  const terms = result.plan && result.plan.searchTerms;
  parts.push(`<div class="muted small">Searched allowlisted sources for: <code class="inline">${esc(terms || '')}</code>. Code below is quoted verbatim from the source, never generated.</div>`);

  if (!result.answers.length) parts.push('<p>No matching passage found.</p>');
  for (const a of result.answers) {
    parts.push('<div class="card">');
    parts.push(`<h3>${esc(a.heading || a.pageTitle)} <span class="site">${esc(a.site)}</span></h3>`);
    parts.push(`<div class="small muted">${esc(a.pageTitle)} · ${link(a.anchorUrl || a.pageUrl, 'open the full reference ↗')}</div>`);
    if (a.context) parts.push(`<p>${esc(a.context)}</p>`);
    if (a.code) {
      parts.push(codeBlock(a.code, a.lang, { reveal: revealMode }));
      if (a.truncated) parts.push(`<div class="small muted">Showing the first lines only; the rest is in the full reference.</div>`);
    }
    if (a.note) parts.push(`<div class="note small"><span class="ai">AI librarian</span>${esc(a.note)}</div>`);
    parts.push('</div>');
  }

  if (result.pages.length) {
    parts.push('<h2>All sources found</h2><ul>');
    for (const p of result.pages) {
      parts.push(`<li>${link(p.url, p.title)} <span class="muted small">${esc(p.site)}${p.read ? ' · read' : ''}</span></li>`);
    }
    parts.push('</ul>');
  }
  if (result.notes.length) {
    parts.push('<h2>Notes</h2><ul>' + result.notes.map((n) => `<li class="small muted">${esc(n)}</li>`).join('') + '</ul>');
  }
  return parts.join('\n');
}

function renderComplexity(analysis, { cmp, scope, targetText }) {
  const parts = [`<h1>Complexity check</h1><div class="muted small">${esc(scope)} · ${esc(analysis.language)} · deterministic static analysis, no AI</div>`];
  parts.push(`<p>Estimated time: <span class="badge">${esc(analysis.overall.label)}</span></p>`);

  if (cmp) {
    const text = cmp.verdict === 'exceeds'
      ? `Violates ${cmp.target}: this block is ${cmp.estimate}.`
      : cmp.verdict === 'matches'
        ? `Meets ${cmp.target} (estimate ${cmp.estimate}), with no headroom.`
        : `Within ${cmp.target} (estimate ${cmp.estimate}).`;
    parts.push(`<div class="banner ${esc(cmp.verdict)}"><strong>${esc(text)}</strong>`);
    if (cmp.offenders.length) {
      parts.push('<div class="small">Lines pushing it over: ' +
        cmp.offenders.map((o) => `<a href="#" data-line="${esc(o.line)}">line ${esc(o.line)} (${esc(o.cost)})</a>`).join(', ') + '</div>');
    }
    parts.push('</div>');
  }
  parts.push(`<form id="target-form" class="small">Compare with a target: <input type="text" name="t" value="${esc(targetText || '')}" placeholder="O(n)" size="10"> <button type="submit">Check</button>
    <span class="muted">or put <code class="inline">@complexity O(n)</code> in a comment</span></form>`);

  if (analysis.hotspot) {
    parts.push(`<p class="small">Hotspot: <a href="#" data-line="${esc(analysis.hotspot.line)}">line ${esc(analysis.hotspot.line)}</a> <code class="inline">${esc(analysis.hotspot.snippet)}</code></p>`);
  }

  if (analysis.findings.length) parts.push('<h2>Findings, most expensive first</h2>');
  for (const f of analysis.findings) {
    parts.push('<div class="card">');
    parts.push(`<div><a href="#" data-line="${esc(f.line)}">line ${esc(f.line)}</a> <strong>${esc(f.cost)}</strong><span class="tag">${esc(f.kind)}</span><span class="tag">${esc(f.confidence)}</span></div>`);
    parts.push(`<pre><code>${esc(f.snippet)}</code></pre>`);
    parts.push(`<div>${esc(f.message)}</div>`);
    if (f.hint) parts.push(`<div class="small muted">${esc(f.hint)}</div>`);
    if (f.refs.length) {
      parts.push('<div class="small">Reference: ' + f.refs.map((r) => link(r.url, r.title)).join(' · ') + '</div>');
    }
    parts.push('</div>');
  }
  parts.push('<h2>Notes</h2><ul>' + analysis.notes.map((n) => `<li class="small muted">${esc(n)}</li>`).join('') + '</ul>');
  return parts.join('\n');
}

// Tab label for a search: the question itself, shortened so a row of tabs stays readable.
// The full question is still the heading inside the tab.
const TAB_MAX = 40;
function tabTitle(question) {
  const q = String(question == null ? '' : question).replace(/\s+/g, ' ').trim();
  if (!q) return 'Handwrite';
  return q.length <= TAB_MAX ? q : q.slice(0, TAB_MAX - 1).trimEnd() + '…';
}

// Two searches share a tab only when they are the same question, ignoring case and spacing.
function searchKey(question) {
  return String(question == null ? '' : question).replace(/\s+/g, ' ').trim().toLowerCase();
}

function renderMessage(title, text) {
  return `<h1>${esc(title)}</h1><p>${esc(text)}</p>`;
}

module.exports = { esc, page, renderReference, renderComplexity, renderMessage, tabTitle, searchKey };
