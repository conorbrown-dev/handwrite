'use strict';
// Search providers. Each returns [{ title, url, description, provider }] and nothing else:
// the pages themselves are fetched and parsed separately, so every snippet stays verbatim.
//
//  - learn : Microsoft Learn's public search API (no key)
//  - mdn   : MDN's public search API (no key)
//  - brave : optional, broader coverage (docs + blogs) restricted to the allowlist; needs an API key

const { getJson } = require('./http');
const { isAllowed } = require('./allowlist');

async function searchLearn(query, { top = 6, allowed } = {}) {
  const params = new URLSearchParams({
    search: query,
    locale: 'en-us',
    $top: String(top),
    expandScope: 'true',
    partnerId: 'LearnSite',
  });
  const data = await getJson('https://learn.microsoft.com/api/search?' + params, { allowed });
  return (data.results || [])
    .filter((r) => r && r.url && r.title)
    .map((r) => ({ title: r.title, url: r.url, description: r.description || '', provider: 'learn' }));
}

async function searchMdn(query, { top = 6, allowed } = {}) {
  const params = new URLSearchParams({ q: query, locale: 'en-US', size: String(top) });
  const data = await getJson('https://developer.mozilla.org/api/v1/search?' + params, { allowed });
  return (data.documents || [])
    .filter((d) => d && d.mdn_url && d.title)
    .map((d) => ({
      title: d.title,
      url: d.mdn_url.startsWith('http') ? d.mdn_url : 'https://developer.mozilla.org' + d.mdn_url,
      description: d.summary || '',
      provider: 'mdn',
    }));
}

async function searchBrave(query, { top = 8, allowed, apiKey } = {}) {
  if (!apiKey) return [];
  const sites = (allowed || []).slice(0, 12).map((d) => 'site:' + d).join(' OR ');
  const params = new URLSearchParams({ q: `(${sites}) ${query}`, count: String(top) });
  const data = await getJson('https://api.search.brave.com/res/v1/web/search?' + params, {
    headers: { 'X-Subscription-Token': apiKey },
  });
  return ((data.web && data.web.results) || [])
    .filter((r) => r && r.url && r.title)
    .map((r) => ({ title: r.title, url: r.url, description: r.description || '', provider: 'brave' }));
}

// Which providers to use for a language: MDN only makes sense for web languages.
function providersFor(lang, { braveKey } = {}) {
  const list = ['learn'];
  if (['javascript', 'typescript'].includes(lang) || !lang) list.push('mdn');
  if (braveKey) list.push('brave');
  return list;
}

const IMPL = { learn: searchLearn, mdn: searchMdn, brave: searchBrave };

// Run providers in parallel; one failing provider never sinks the others. Allowlist is enforced here too.
async function searchAll(query, { providers, allowed, braveKey, top }) {
  const notes = [];
  const settled = await Promise.allSettled(
    providers.map((p) => IMPL[p](query, { allowed, top, apiKey: braveKey }))
  );
  const results = [];
  settled.forEach((s, i) => {
    if (s.status === 'fulfilled') results.push(...s.value.map((r, rank) => ({ ...r, rank })));
    else notes.push(`${providers[i]} search failed: ${s.reason && s.reason.message ? s.reason.message : s.reason}`);
  });
  const seen = new Set();
  const kept = results.filter((r) => {
    if (!isAllowed(r.url, allowed) || seen.has(r.url)) return false;
    seen.add(r.url);
    return true;
  });
  return { results: kept, notes };
}

module.exports = { searchAll, providersFor, searchLearn, searchMdn, searchBrave };
