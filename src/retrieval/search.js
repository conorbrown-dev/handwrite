'use strict';
// Orchestrates one lookup: plan -> search (allowlisted providers) -> fetch pages -> extract verbatim
// code -> rank -> (optional) librarian reorder. Dependencies are injectable so it can be tested offline.

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const { plan: makePlan } = require('./queryplan');
const { searchAll, providersFor } = require('./providers');
const { getText } = require('./http');
const { extract } = require('./html');
const { rank, candidatesFromPage } = require('./rank');
const { rerank, rewriteQuery } = require('./librarian');
const { isAllowed, siteName } = require('./allowlist');

const TTL_MS = 7 * 24 * 3600 * 1000;

// Memory cache with optional on-disk persistence so repeat lookups are instant and polite to the sites.
class PageCache {
  constructor(dir) {
    this.dir = dir || null;
    this.mem = new Map();
  }
  file(url) {
    return path.join(this.dir, crypto.createHash('sha1').update(url).digest('hex') + '.json');
  }
  async get(url) {
    const hit = this.mem.get(url);
    if (hit && Date.now() - hit.ts < TTL_MS) return hit.html;
    if (!this.dir) return null;
    try {
      const rec = JSON.parse(await fs.readFile(this.file(url), 'utf8'));
      if (Date.now() - rec.ts < TTL_MS) {
        this.mem.set(url, rec);
        return rec.html;
      }
    } catch { /* miss */ }
    return null;
  }
  async set(url, html) {
    const rec = { ts: Date.now(), html };
    this.mem.set(url, rec);
    if (!this.dir) return;
    try {
      await fs.mkdir(this.dir, { recursive: true });
      await fs.writeFile(this.file(url), JSON.stringify(rec));
    } catch { /* cache is best effort */ }
  }
}

// Interleave results across providers so one provider can't crowd out the others.
function pickPages(results, maxPages) {
  const byProvider = new Map();
  for (const r of results) {
    if (!byProvider.has(r.provider)) byProvider.set(r.provider, []);
    byProvider.get(r.provider).push(r);
  }
  const lists = [...byProvider.values()];
  const picked = [];
  for (let i = 0; picked.length < maxPages; i++) {
    let added = false;
    for (const l of lists) {
      if (l[i] && picked.length < maxPages) { picked.push(l[i]); added = true; }
    }
    if (!added) break;
  }
  return picked;
}

const MAX_CODE_LINES = 60;

async function lookup(question, ctx, config, deps = {}) {
  const search = deps.searchAll || searchAll;
  const fetchHtml = deps.fetchHtml || (async (url) => (await getText(url, { allowed: config.allowedDomains })).text);
  const cache = deps.cache || new PageCache(null);
  const notes = [];

  const plan = makePlan(question, ctx);
  let terms = plan.searchTerms;
  if (deps.llm && config.rewriteQuery) {
    const rewritten = await rewriteQuery(deps.llm, question, ctx.languageLabel);
    if (rewritten) { terms = rewritten; plan.keywords = rewritten.toLowerCase().split(/\s+/); }
  }
  if (!terms) return { plan, answers: [], pages: [], notes: ['Type a few words describing what you need.'] };

  const providers = providersFor(plan.lang, { braveKey: config.braveKey });
  const found = await search(terms, { providers, allowed: config.allowedDomains, braveKey: config.braveKey, top: 6 });
  notes.push(...found.notes);
  // Defence in depth: whatever a provider returns, only allowlisted pages are listed, fetched or shown.
  found.results = found.results.filter((r) => isAllowed(r.url, config.allowedDomains));

  const chosen = pickPages(found.results, config.maxPages || 4);
  const pageDocs = await Promise.all(chosen.map(async (r) => {
    if (!isAllowed(r.url, config.allowedDomains)) return null;
    try {
      let html = await cache.get(r.url);
      if (!html) { html = await fetchHtml(r.url); await cache.set(r.url, html); }
      return { page: r, doc: extract(html, r.url) };
    } catch (e) {
      notes.push(`Could not read ${siteName(r.url)}: ${e.message}`);
      return null;
    }
  }));

  const candidates = pageDocs.filter(Boolean).flatMap(({ page, doc }) => candidatesFromPage(page, doc));
  let ranked = rank(candidates, plan, { topK: 8 });

  let libNotes = {};
  if (deps.llm) {
    const r = await rerank(deps.llm, question, ranked);
    if (r) {
      libNotes = r.notes;
      const picked = r.order.map((i) => ranked[i]);
      const rest = ranked.filter((_, i) => !r.order.includes(i));
      ranked = [...picked.map((c, k) => ({ ...c, note: r.notes[r.order[k]] || '' })), ...rest];
    } else {
      notes.push('Librarian was unavailable or returned nothing usable; showing the plain ranking.');
    }
  }

  const answers = ranked.slice(0, config.maxAnswers || 3).map((c, i) => {
    const lines = c.code ? c.code.split('\n') : [];
    const truncated = lines.length > MAX_CODE_LINES;
    return {
      id: i,
      kind: c.kind,
      code: truncated ? lines.slice(0, MAX_CODE_LINES).join('\n') : c.code,
      truncated,
      lang: c.lang,
      heading: c.heading,
      pageTitle: c.pageTitle,
      pageUrl: c.pageUrl,
      anchorUrl: c.anchorUrl,
      site: c.site,
      context: c.context,
      score: Number(c.score.toFixed(3)),
      note: c.note || '',
    };
  });

  const pages = found.results.map((r) => ({
    title: r.title, url: r.url, site: siteName(r.url), description: r.description, read: chosen.includes(r),
  }));
  if (!answers.length) notes.push('No matching passage found. Try different words, or open one of the pages below.');
  return { plan, answers, pages, notes, usedLibrarian: !!deps.llm && Object.keys(libNotes).length > 0 };
}

module.exports = { lookup, PageCache, pickPages };
