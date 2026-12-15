'use strict';
// Handwrite: a hotkey docs lookup and a deterministic complexity checker. Never inserts code into the editor.

const vscode = require('vscode');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const { lookup, PageCache } = require('./retrieval/search');
const { DEFAULT_ALLOWED, normalizeList, isAllowed } = require('./retrieval/allowlist');
const { makeLlm } = require('./retrieval/llm');
const { plan: makePlan, LANG_LABEL } = require('./retrieval/queryplan');
const { analyze, compareToTarget, functionRangeAt, parseComplexity, formatCost } = require('./complexity');
const view = require('./view');

// Reference links produced by the complexity analyzer may point at these in addition to the allowlist.
const REF_DOMAINS = ['www.bigocheatsheet.com', 'wiki.python.org'];
const ANNOTATION = /@complexity\s*[:=]?\s*(O\s*\([^)]*\)|constant|linear|linearithmic|quadratic|logarithmic|cubic|exponential)/i;

let panel = null; // the complexity panel; reused for every check
const searchPanels = new Map(); // one tab per search, keyed by the normalized question
let cache = null;
let last = null; // { kind: 'complexity', analysis, scope, uri, targetText }
let decoration = null;
let decoratedUri = null;

function getConfig() {
  const c = vscode.workspace.getConfiguration('handwrite');
  const allowed = normalizeList(c.get('allowedDomains'));
  return {
    allowedDomains: allowed.length ? allowed : DEFAULT_ALLOWED,
    sqlDialect: c.get('sqlDialect') || 'tsql',
    maxAnswers: c.get('maxAnswers') || 3,
    maxPages: c.get('maxPages') || 4,
    revealMode: !!c.get('revealMode'),
    allowCopy: !!c.get('allowCopy'),
    librarian: {
      provider: c.get('librarian.provider') || 'none',
      model: c.get('librarian.model') || 'claude-haiku-5-5',
      rewriteQuery: !!c.get('librarian.rewriteQuery'),
    },
  };
}

function makePanel(context, title, viewColumn, onDispose) {
  const p = vscode.window.createWebviewPanel(
    'handwrite', title,
    { viewColumn, preserveFocus: true }, // keep the cursor in your editor
    { enableScripts: true, retainContextWhenHidden: true }
  );
  p.onDidDispose(onDispose, null, context.subscriptions);
  p.webview.onDidReceiveMessage((m) => onMessage(context, m), null, context.subscriptions);
  return p;
}

function paint(p, title, body) {
  const cfg = getConfig();
  const nonce = crypto.randomBytes(16).toString('base64');
  p.title = title;
  p.webview.html = view.page(body, { nonce, noCopy: !cfg.allowCopy });
}

// New Handwrite tabs join the editor group that already holds Handwrite tabs, so searches stack up
// side by side instead of opening a new split each time. With none open, go beside the editor.
function handwriteColumn() {
  const open = [...searchPanels.values()].map((e) => e.panel);
  if (panel) open.push(panel);
  const col = open.map((p) => p.viewColumn).find((c) => c !== undefined);
  return col !== undefined ? col : vscode.ViewColumn.Beside;
}

// Complexity results reuse one panel.
function render(context, title, body) {
  if (!panel) {
    panel = makePanel(context, title, handwriteColumn(), () => { panel = null; });
  } else {
    panel.reveal(panel.viewColumn, true);
  }
  paint(panel, title, body);
}

// Each search gets its own tab, named after the question. Asking the same question again
// brings its tab back to the front and refreshes it instead of opening a duplicate.
function searchTab(context, question) {
  const key = view.searchKey(question);
  let entry = searchPanels.get(key);
  if (entry) {
    entry.panel.reveal(entry.panel.viewColumn, true);
  } else {
    entry = { panel: null, disposed: false };
    entry.panel = makePanel(context, view.tabTitle(question), handwriteColumn(), () => {
      entry.disposed = true;
      if (searchPanels.get(key) === entry) searchPanels.delete(key);
    });
    searchPanels.set(key, entry);
  }
  const title = view.tabTitle(question);
  // The user may close the tab while the search is still running; then there is nothing to update.
  return (body) => { if (!entry.disposed) paint(entry.panel, title, body); };
}

async function onMessage(context, msg) {
  if (!msg || typeof msg !== 'object') return;
  const cfg = getConfig();
  if (msg.type === 'open' && typeof msg.url === 'string') {
    if (isAllowed(msg.url, [...cfg.allowedDomains, ...REF_DOMAINS])) {
      await vscode.env.openExternal(vscode.Uri.parse(msg.url));
    } else {
      vscode.window.showWarningMessage('Handwrite only opens links on your allowlisted domains.');
    }
  } else if (msg.type === 'goto' && last && Number.isInteger(msg.line)) {
    const pos = new vscode.Position(Math.max(0, msg.line - 1), 0);
    await vscode.window.showTextDocument(last.uri, { selection: new vscode.Range(pos, pos), preserveFocus: false });
  } else if (msg.type === 'target' && last && last.kind === 'complexity') {
    const target = parseComplexity(String(msg.value || ''));
    if (!target && String(msg.value || '').trim()) {
      vscode.window.showWarningMessage('Could not read that target. Try O(1), O(log n), O(n), O(n log n), O(n^2) or O(2^n).');
    }
    last.targetText = String(msg.value || '').trim();
    showComplexity(context, target);
  }
}

// ---- complexity ------------------------------------------------------------------------------
function clearDecorations() {
  if (!decoration) return;
  for (const ed of vscode.window.visibleTextEditors) ed.setDecorations(decoration, []);
  decoratedUri = null;
}

function decorate(editor, analysis, cmp) {
  if (!decoration) {
    decoration = vscode.window.createTextEditorDecorationType({
      isWholeLine: true,
      backgroundColor: new vscode.ThemeColor('editor.findMatchHighlightBackground'),
    });
  }
  const picks = cmp && cmp.verdict === 'exceeds' ? cmp.offenders : analysis.hotspot ? [analysis.hotspot] : [];
  const opts = picks.map((f) => {
    const line = Math.max(0, f.line - 1);
    return {
      range: new vscode.Range(line, 0, line, 0),
      renderOptions: { after: { contentText: '   ← ' + f.cost, color: new vscode.ThemeColor('editorCodeLens.foreground') } },
    };
  });
  editor.setDecorations(decoration, opts);
  decoratedUri = editor.document.uri.toString();
}

function showComplexity(context, target) {
  const editor = vscode.window.visibleTextEditors.find((e) => e.document.uri.toString() === last.uri.toString());
  const cmp = target ? compareToTarget(last.analysis, target) : null;
  if (editor) decorate(editor, last.analysis, cmp);
  render(context, 'Handwrite: complexity', view.renderComplexity(last.analysis, { cmp, scope: last.scope, targetText: last.targetText }));
}

function runComplexity(context, editor, { target }) {
  const doc = editor.document;
  const src = doc.getText();
  const sel = editor.selection;
  let range;
  let scope;
  if (!sel.isEmpty) {
    range = [doc.offsetAt(sel.start), doc.offsetAt(sel.end)];
    scope = `Selection, lines ${sel.start.line + 1}-${sel.end.line + 1}`;
  } else {
    const fn = functionRangeAt(src, doc.languageId, doc.offsetAt(sel.active));
    if (fn) { range = [fn.start, fn.end]; scope = `Function ${fn.name}()`; }
    else { range = [0, src.length]; scope = 'Whole file'; }
  }

  let targetText = '';
  let resolved = target || null;
  if (!resolved) {
    const startLine = doc.positionAt(range[0]).line;
    const above = doc.getText(new vscode.Range(Math.max(0, startLine - 3), 0, startLine, 0));
    const m = ANNOTATION.exec(above + '\n' + src.slice(range[0], range[1]));
    if (m) { targetText = m[1]; resolved = parseComplexity(m[1]); }
  }

  clearDecorations();
  const analysis = analyze(src, doc.languageId, { range });
  last = { kind: 'complexity', analysis, scope, uri: doc.uri, targetText: targetText || (resolved ? formatCost(resolved) : '') };
  showComplexity(context, resolved);
}

// ---- docs lookup -----------------------------------------------------------------------------
async function buildLlm(context, cfg) {
  const p = cfg.librarian.provider;
  if (p === 'vscode-lm') {
    return makeLlm({ provider: p }, vscode, new vscode.CancellationTokenSource().token);
  }
  if (p === 'anthropic') {
    const key = await context.secrets.get('handwrite.anthropicKey');
    if (!key) {
      vscode.window.showWarningMessage('Librarian is set to Anthropic but no key is stored. Run "Handwrite: Set Anthropic API Key".');
      return null;
    }
    return makeLlm({ provider: p, model: cfg.librarian.model, anthropicKey: key });
  }
  return null;
}

async function runReference(context, question, editor) {
  const cfg = getConfig();
  const languageId = editor ? editor.document.languageId : '';
  const ctx = { languageId, sqlDialect: cfg.sqlDialect, languageLabel: LANG_LABEL[languageId] || '' };
  const show = searchTab(context, question);
  show(view.renderMessage('Searching…', 'Looking in: ' + cfg.allowedDomains.slice(0, 6).join(', ') + '…'));
  try {
    const llm = await buildLlm(context, cfg);
    const braveKey = await context.secrets.get('handwrite.braveKey');
    const result = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Window, title: 'Handwrite: searching docs…' },
      () => lookup(question, ctx, { ...cfg, braveKey, rewriteQuery: cfg.librarian.rewriteQuery }, { llm, cache })
    );
    show(view.renderReference(result, { question, revealMode: cfg.revealMode }));
  } catch (e) {
    show(view.renderMessage('Lookup failed', String(e && e.message ? e.message : e)));
  }
}

async function ask(context) {
  const editor = vscode.window.activeTextEditor;
  const question = await vscode.window.showInputBox({
    title: 'Handwrite: ask the docs',
    prompt: 'What do you need to remember? e.g. "transaction with rollback" or "does this violate O(n)?"',
    placeHolder: 'transaction with rollback',
  });
  if (!question || !question.trim()) return;
  const p = makePlan(question, { languageId: editor ? editor.document.languageId : '' });
  if (p.kind === 'complexity' && editor) return runComplexity(context, editor, { target: p.target });
  return runReference(context, question.trim(), editor);
}

// ---- lifecycle -------------------------------------------------------------------------------
function activate(context) {
  cache = new PageCache(path.join(context.globalStorageUri.fsPath, 'pages'));

  context.subscriptions.push(
    vscode.commands.registerCommand('handwrite.ask', () => ask(context)),
    vscode.commands.registerCommand('handwrite.checkComplexity', () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) { vscode.window.showInformationMessage('Open a file first.'); return undefined; }
      return runComplexity(context, editor, {});
    }),
    vscode.commands.registerCommand('handwrite.clearCache', async () => {
      await fs.rm(path.join(context.globalStorageUri.fsPath, 'pages'), { recursive: true, force: true });
      cache = new PageCache(path.join(context.globalStorageUri.fsPath, 'pages'));
      vscode.window.showInformationMessage('Handwrite: page cache cleared.');
    }),
    vscode.commands.registerCommand('handwrite.setBraveKey', async () => {
      const v = await vscode.window.showInputBox({ prompt: 'Brave Search API key (optional, widens coverage to blogs)', password: true });
      if (v !== undefined) await context.secrets.store('handwrite.braveKey', v.trim());
    }),
    vscode.commands.registerCommand('handwrite.setAnthropicKey', async () => {
      const v = await vscode.window.showInputBox({ prompt: 'Anthropic API key for the optional librarian', password: true });
      if (v !== undefined) await context.secrets.store('handwrite.anthropicKey', v.trim());
    }),
    vscode.workspace.onDidChangeTextDocument((e) => {
      if (decoration && decoratedUri === e.document.uri.toString()) clearDecorations();
    })
  );
}

function deactivate() {
  if (decoration) decoration.dispose();
}

module.exports = { activate, deactivate };
