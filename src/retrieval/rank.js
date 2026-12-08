'use strict';
// Deterministic ranking of extracted passages against the question. No model involved.

const { siteName } = require('./allowlist');

function stem(t) {
  return t.length > 4 ? t.replace(/(?:ing|ed|es|s)$/, '') : t;
}

function tokenize(s) {
  return ((s || '').toLowerCase().match(/[a-z0-9#+_]+/g) || []).map(stem);
}

// Build rankable candidates from one parsed page.
function candidatesFromPage(page, doc) {
  const out = [];
  let path = '';
  try { path = new URL(page.url).pathname.replace(/[\/-]+/g, ' '); } catch { /* keep empty */ }
  for (const b of doc.blocks) {
    out.push({
      kind: 'code', code: b.code, lang: b.lang, heading: b.heading, anchorUrl: b.url || page.url,
      context: b.context, pageTitle: page.title || doc.title, pageUrl: page.url, site: siteName(page.url),
      path, providerRank: page.rank || 0,
    });
  }
  // One prose candidate per page for conceptual questions that have no code block.
  const intro = doc.paragraphs.slice(0, 3).map((p) => p.text).join(' ').slice(0, 600);
  if (intro) {
    out.push({
      kind: 'text', code: '', lang: '', heading: doc.title || page.title, anchorUrl: page.url,
      context: intro, pageTitle: page.title || doc.title, pageUrl: page.url, site: siteName(page.url),
      path, providerRank: page.rank || 0,
    });
  }
  return out;
}

function scoreOne(c, plan) {
  const qt = [...new Set((plan.keywords || []).map(stem))];
  if (!qt.length) return 0;
  const H = new Set(tokenize(c.heading));
  const K = new Set(tokenize(c.code));
  const X = new Set(tokenize(c.context));
  const T = new Set(tokenize(c.pageTitle));
  const U = new Set(tokenize(c.path));
  let sum = 0;
  let matched = 0;
  for (const t of qt) {
    let s = 0;
    if (H.has(t)) s += 3;
    if (K.has(t)) s += 2.5;
    if (X.has(t)) s += 1.5;
    if (T.has(t)) s += 1;
    if (U.has(t)) s += 0.5;
    if (s > 0) matched++;
    sum += s;
  }
  const coverage = matched / qt.length;
  let score = (sum / (qt.length * 8.5)) * (0.3 + 0.7 * coverage * coverage);
  score /= 1 + 0.2 * (c.providerRank || 0);

  if (c.kind === 'text') score *= 0.6;
  if (c.kind === 'code') {
    const want = plan.codeLangs || [];
    if (c.lang && want.length) score *= want.includes(c.lang) ? 1.25 : 0.35;
    const lines = c.code.split('\n').length;
    if (lines > 40) score *= 0.8;
    if (lines < 2) score *= 0.85;
  }
  return score;
}

function rank(candidates, plan, { topK = 8 } = {}) {
  const seen = new Set();
  return candidates
    .map((c) => ({ ...c, score: scoreOne(c, plan) }))
    .filter((c) => c.score > 0)
    .sort((a, b) => b.score - a.score)
    .filter((c) => {
      if (c.kind !== 'code') return true;
      const key = c.code.replace(/\s+/g, ' ').toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, topK);
}

module.exports = { rank, candidatesFromPage, tokenize };
