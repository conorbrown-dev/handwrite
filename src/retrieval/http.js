'use strict';
// Small fetch wrapper: timeout, size cap, allowlist enforced on the final (post-redirect) URL.
// Uses the global fetch available in VS Code's extension host (Node 18+).

const { isAllowed } = require('./allowlist');

const USER_AGENT = 'handwrite-vscode/0.1 (local reference lookup; no telemetry)';

async function request(url, { timeoutMs = 10000, maxBytes = 2_500_000, headers = {}, allowed, accept } = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: ctl.signal,
      redirect: 'follow',
      headers: { 'User-Agent': USER_AGENT, Accept: accept || '*/*', ...headers },
    });
    if (allowed && !isAllowed(res.url || url, allowed)) {
      throw new Error('Blocked: redirected outside the allowlist (' + (res.url || url) + ')');
    }
    if (!res.ok) throw new Error('HTTP ' + res.status + ' for ' + url);

    // Read at most maxBytes so a huge page can't stall the editor.
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > maxBytes) {
        await reader.cancel();
        break;
      }
      chunks.push(value);
    }
    return { text: Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8'), finalUrl: res.url || url };
  } finally {
    clearTimeout(timer);
  }
}

async function getJson(url, opts = {}) {
  const { text } = await request(url, { ...opts, accept: 'application/json' });
  return JSON.parse(text);
}

async function getText(url, opts = {}) {
  return request(url, { ...opts, accept: 'text/html,application/xhtml+xml' });
}

module.exports = { getJson, getText, USER_AGENT };
