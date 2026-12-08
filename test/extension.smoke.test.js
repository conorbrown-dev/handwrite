'use strict';
// Loads the real extension.js against a stub of the `vscode` API and a stub `fetch`.
// This is wiring coverage, not a replacement for trying the extension in VS Code.
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');

const registered = {};
const panels = [];
const shown = [];
const opened = [];
const warnings = [];
const decorations = [];
const cfg = {};
let inputAnswer = '';

class Position { constructor(line, character) { this.line = line; this.character = character; } }
class Range { constructor(a, b, c, d) { this.args = [a, b, c, d]; this.start = a; this.end = b; } }
class ThemeColor { constructor(id) { this.id = id; } }

const vscodeStub = {
  Position, Range, ThemeColor,
  ViewColumn: { Beside: 2 },
  ProgressLocation: { Window: 10 },
  CancellationTokenSource: class { constructor() { this.token = {}; } },
  Uri: { parse: (s) => ({ toString: () => s }) },
  commands: { registerCommand: (id, fn) => { registered[id] = fn; return { dispose() {} }; } },
  env: { openExternal: async (u) => { opened.push(u.toString()); } },
  workspace: {
    getConfiguration: () => ({ get: (k) => cfg[k] }),
    onDidChangeTextDocument: () => ({ dispose() {} }),
  },
  window: {
    activeTextEditor: null,
    visibleTextEditors: [],
    showInputBox: async () => inputAnswer,
    showInformationMessage: async () => {},
    showWarningMessage: async (m) => { warnings.push(m); },
    showErrorMessage: async () => {},
    withProgress: async (_o, fn) => fn(),
    createTextEditorDecorationType: () => ({ dispose() {} }),
    showTextDocument: async (uri, opts) => { shown.push({ uri, opts }); },
    createWebviewPanel: (_id, title) => {
      const p = {
        title, viewColumn: 2, reveal() {},
        webview: { html: '', onDidReceiveMessage: (fn) => { p.send = fn; return { dispose() {} }; } },
        onDidDispose: () => ({ dispose() {} }),
      };
      panels.push(p);
      return p;
    },
  },
};

const origLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'vscode') return vscodeStub;
  return origLoad.call(this, request, ...rest);
};
const ext = require('../src/extension');

function makeEditor(text, languageId, cursorOffset, selection) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1);
  const offsetAt = (p) => starts[p.line] + p.character;
  const positionAt = (o) => {
    let line = 0;
    while (line + 1 < starts.length && starts[line + 1] <= o) line++;
    return new Position(line, o - starts[line]);
  };
  const uri = { toString: () => 'file:///test.' + languageId };
  const document = {
    languageId, uri, offsetAt, positionAt,
    getText: (r) => (r ? text.slice(offsetAt(new Position(r.args[0], r.args[1])), offsetAt(new Position(r.args[2], r.args[3]))) : text),
  };
  const cur = positionAt(cursorOffset);
  const sel = selection
    ? { isEmpty: false, start: positionAt(selection[0]), end: positionAt(selection[1]), active: positionAt(selection[1]) }
    : { isEmpty: true, start: cur, end: cur, active: cur };
  const editor = { document, selection: sel, viewColumn: 1, setDecorations: (d, o) => decorations.push(o) };
  vscodeStub.window.activeTextEditor = editor;
  vscodeStub.window.visibleTextEditors = [editor];
  return editor;
}

const context = {
  subscriptions: [],
  globalStorageUri: { fsPath: path.join(os.tmpdir(), 'handwrite-smoke-' + process.pid) },
  secrets: { get: async () => undefined, store: async () => {} },
};
ext.activate(context);
const lastHtml = () => panels[panels.length - 1].webview.html;

const JS = 'function pairs(xs, ys) {\n  for (const a of xs) {\n    for (const b of ys) {\n      use(a, b);\n    }\n  }\n}\n';

test('registers all commands', () => {
  for (const id of ['handwrite.ask', 'handwrite.checkComplexity', 'handwrite.clearCache', 'handwrite.setBraveKey', 'handwrite.setAnthropicKey']) {
    assert.equal(typeof registered[id], 'function', id);
  }
});

test('checkComplexity analyses the enclosing function and decorates the hotspot', async () => {
  makeEditor(JS, 'javascript', JS.indexOf('use('));
  await registered['handwrite.checkComplexity']();
  const html = lastHtml();
  assert.match(html, /O\(n\^2\)/);
  assert.match(html, /Function pairs\(\)/);
  assert.match(html, /Content-Security-Policy/);
  assert.match(html, /class="nocopy"/);          // copy-protection nudge is on by default
  assert.ok(decorations.some((d) => d && d.length === 1));
});

test('@complexity annotation sets the target and reports a violation with offending lines', async () => {
  const src = '// @complexity O(n)\n' + JS;
  makeEditor(src, 'javascript', src.indexOf('use('));
  await registered['handwrite.checkComplexity']();
  assert.match(lastHtml(), /Violates O\(n\)/);
  assert.match(lastHtml(), /data-line="4"/);
});

test('target form message re-runs the comparison; goto message reveals the line', async () => {
  makeEditor(JS, 'javascript', JS.indexOf('use('));
  await registered['handwrite.checkComplexity']();
  const p = panels[panels.length - 1];
  await p.send({ type: 'target', value: 'O(n^2)' });
  assert.match(p.webview.html, /Meets O\(n\^2\)/);
  await p.send({ type: 'target', value: 'O(n^3)' });
  assert.match(p.webview.html, /Within O\(n\^3\)/);
  await p.send({ type: 'target', value: 'banana' });
  assert.ok(warnings.some((w) => w.includes('Could not read that target')));
  await p.send({ type: 'goto', line: 3 });
  assert.equal(shown.length, 1);
});

test('links: allowlisted domains open, others are refused', async () => {
  const p = panels[panels.length - 1];
  opened.length = 0;
  await p.send({ type: 'open', url: 'https://learn.microsoft.com/en-us/sql/x' });
  await p.send({ type: 'open', url: 'https://www.bigocheatsheet.com/' });
  await p.send({ type: 'open', url: 'https://evil.example/phish' });
  await p.send({ type: 'open', url: 'javascript:alert(1)' });
  assert.deepEqual(opened, ['https://learn.microsoft.com/en-us/sql/x', 'https://www.bigocheatsheet.com/']);
  assert.equal(warnings.filter((w) => w.includes('allowlisted')).length, 2);
});

test('ask routes complexity questions to the analyzer without any network use', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = () => { throw new Error('network must not be used'); };
  try {
    makeEditor(JS, 'javascript', JS.indexOf('use('));
    inputAnswer = 'does this violate O(n)?';
    await registered['handwrite.ask']();
    assert.match(lastHtml(), /Violates O\(n\)/);
  } finally {
    globalThis.fetch = realFetch;
  }
});

const SQL = "BEGIN TRY\n    BEGIN TRANSACTION;\n    COMMIT TRANSACTION;\nEND TRY\nBEGIN CATCH\n    IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;\nEND CATCH;";
const PAGE = `<html><head><title>ROLLBACK TRANSACTION</title></head><body><main><h1 id="r">ROLLBACK TRANSACTION</h1>
<p>Rolls back an explicit or implicit transaction to the start of the transaction.</p>
<h2 id="ex">Examples</h2><p>Use TRY and CATCH to roll back when a statement fails.</p>
<pre><code class="lang-sql">${SQL.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</code></pre></main></body></html>`;

test('ask runs a docs lookup end to end and renders verbatim code with a deep link', async () => {
  const realFetch = globalThis.fetch;
  const urls = [];
  globalThis.fetch = async (url) => {
    urls.push(String(url));
    if (String(url).startsWith('https://learn.microsoft.com/api/search')) {
      return new Response(JSON.stringify({ results: [
        { title: 'ROLLBACK TRANSACTION', url: 'https://learn.microsoft.com/en-us/sql/rollback', description: 'd' },
        { title: 'Evil', url: 'https://evil.example/x', description: '' },
      ] }), { status: 200 });
    }
    if (String(url) === 'https://learn.microsoft.com/en-us/sql/rollback') return new Response(PAGE, { status: 200 });
    throw new Error('unexpected fetch ' + url);
  };
  try {
    makeEditor('SELECT 1;\n', 'sql', 0);
    inputAnswer = 'transaction with rollback';
    await registered['handwrite.ask']();
    const html = lastHtml();
    assert.match(html, /BEGIN CATCH/);
    assert.match(html, /@@TRANCOUNT &gt; 0 ROLLBACK/);                  // verbatim, HTML-escaped
    assert.match(html, /data-url="https:\/\/learn\.microsoft\.com\/en-us\/sql\/rollback#ex"/);
    assert.ok(!html.includes('evil.example'));
    assert.ok(urls.every((u) => !u.includes('evil.example')));
    assert.ok(urls.some((u) => u.includes('Transact-SQL')));           // dialect added to the search
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('view escapes hostile content', () => {
  const view = require('../src/view');
  const html = view.renderReference({
    plan: { searchTerms: '<img src=x onerror=alert(1)>' },
    answers: [{ heading: '<script>alert(1)</script>', pageTitle: 't', site: 's', pageUrl: 'https://a.b/"onmouseover="x', anchorUrl: 'https://a.b/"onmouseover="x', context: '<b>x</b>', code: '</pre><script>alert(2)</script>', lang: '"><svg onload=1>' }],
    pages: [{ title: '<i>t</i>', url: 'https://a.b/', site: 's', read: true }], notes: ['<u>n</u>'],
  }, { question: '<h1>q</h1>', revealMode: true });
  assert.ok(!/<script>alert/.test(html));
  assert.ok(!/<img src=x/.test(html));
  assert.ok(!/"onmouseover="x/.test(html));
  assert.ok(!/<svg onload/.test(html));
  assert.match(html, /data-reveal/);
});

test.after(() => { Module._load = origLoad; });
