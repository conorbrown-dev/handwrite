'use strict';
// The allowlist is what makes "reputable sources only" enforceable: nothing outside it is fetched,
// searched for, or shown, even if a search provider returns it or a page redirects there.

const DEFAULT_ALLOWED = [
  // Official documentation
  'learn.microsoft.com',
  'developer.mozilla.org',
  'docs.python.org',
  'www.postgresql.org',
  'dev.mysql.com',
  'docs.oracle.com',
  'go.dev',
  'doc.rust-lang.org',
  'www.typescriptlang.org',
  'nodejs.org',
  'git-scm.com',
  'docs.docker.com',
  // Well-known engineering blogs
  'devblogs.microsoft.com',
  'martinfowler.com',
  'www.brentozar.com',
  'sqlperformance.com',
  'realpython.com',
  'www.baeldung.com',
  'jvns.ca',
];

function normalizeList(list) {
  return (list || [])
    .map((d) => String(d).trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, ''))
    .filter(Boolean);
}

// https only; hostname must equal an allowed domain or be a subdomain of one.
function isAllowed(urlString, allowed) {
  let u;
  try {
    u = new URL(urlString);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:') return false;
  const host = u.hostname.toLowerCase();
  return normalizeList(allowed).some((d) => host === d || host.endsWith('.' + d));
}

function siteName(urlString) {
  try {
    return new URL(urlString).hostname.replace(/^www\./, '');
  } catch {
    return urlString;
  }
}

module.exports = { DEFAULT_ALLOWED, isAllowed, normalizeList, siteName };
