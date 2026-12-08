'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const { isAllowed, DEFAULT_ALLOWED } = require('../src/retrieval/allowlist');
const { extract } = require('../src/retrieval/html');
const { rank, candidatesFromPage } = require('../src/retrieval/rank');
const { plan } = require('../src/retrieval/queryplan');
const { rerank, rewriteQuery, firstJsonObject } = require('../src/retrieval/librarian');
const { lookup, pickPages, PageCache } = require('../src/retrieval/search');

// Original fixture mimicking the structure of a documentation page (not copied from any site).
const TX_CODE = "BEGIN TRY\n    BEGIN TRANSACTION;\n    UPDATE Accounts SET Balance = Balance - 10 WHERE Id = 1;\n    COMMIT TRANSACTION;\nEND TRY\nBEGIN CATCH\n    IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;\n    THROW;\nEND CATCH;";
const FIXTURE = `<!doctype html><html><head><title>ROLLBACK TRANSACTION (Transact-SQL) | Docs</title>
<script>var x = "<pre>not code</pre>";</script></head><body><nav>menu</nav>
<main>
<h1 id="rollback">ROLLBACK TRANSACTION</h1>
<p>Rolls back an explicit or implicit transaction to the beginning of the transaction.</p>
<h2 id="examples">Examples &amp; patterns</h2>
<p>Use TRY and CATCH so a failure triggers a rollback of the open transaction.</p>
<pre><code class="lang-sql">${TX_CODE.replace(/&/g, '&amp;').replace(/</g, '&lt;')}<button>Copy</button></code></pre>
<h2 id="py">Unrelated python</h2>
<p>This section is about something else entirely, in another language.</p>
<pre class="language-python"><code>for i in range(3):
    print(i &lt; 2)</code></pre>
</main></body></html>`;

const ALLOWED = ['learn.microsoft.com', 'developer.mozilla.org'];

test('allowlist: https only, exact host or subdomain, no lookalikes', () => {
  assert.equal(isAllowed('https://learn.microsoft.com/en-us/x', ALLOWED), true);
  assert.equal(isAllowed('https://sub.learn.microsoft.com/x', ALLOWED), true);
  assert.equal(isAllowed('http://learn.microsoft.com/x', ALLOWED), false);
  assert.equal(isAllowed('https://learn.microsoft.com.evil.com/x', ALLOWED), false);
  assert.equal(isAllowed('https://evil.com/learn.microsoft.com', ALLOWED), false);
  assert.equal(isAllowed('not a url', ALLOWED), false);
  assert.ok(DEFAULT_ALLOWED.includes('learn.microsoft.com'));
});

test('html: verbatim code, language, deep links, context; scripts/buttons ignored', () => {
  const doc = extract(FIXTURE, 'https://learn.microsoft.com/en-us/sql/rollback');
  assert.equal(doc.title, 'ROLLBACK TRANSACTION (Transact-SQL) | Docs');
  assert.equal(doc.blocks.length, 2);
  const [sql, py] = doc.blocks;
  assert.equal(sql.code, TX_CODE);                      // byte-for-byte, entities decoded, Copy button gone
  assert.equal(sql.lang, 'sql');
  assert.equal(sql.heading, 'Examples & patterns');
  assert.equal(sql.url, 'https://learn.microsoft.com/en-us/sql/rollback#examples');
  assert.match(sql.context, /TRY and CATCH/);
  assert.equal(py.lang, 'python');
  assert.ok(py.code.includes('print(i < 2)'));
});

test('queryplan: language label, dialect, stopwords, complexity intent', () => {
  const p = plan('how do I write a transaction with rollback', { languageId: 'sql', sqlDialect: 'tsql' });
  assert.deepEqual(p.keywords, ['transaction', 'rollback']);
  assert.match(p.searchTerms, /Transact-SQL/);
  assert.equal(p.kind, 'reference');
  assert.ok(p.codeLangs.includes('tsql'));
  const c = plan('does this block violate O(n)?', { languageId: 'python' });
  assert.equal(c.kind, 'complexity');
  assert.equal(c.target.n, 1);
});

test('rank: topical, same-language passages win; wrong-language passage is demoted', () => {
  const doc = extract(FIXTURE, 'https://learn.microsoft.com/en-us/sql/rollback');
  const cands = candidatesFromPage({ url: 'https://learn.microsoft.com/en-us/sql/rollback', title: doc.title, rank: 0 }, doc);
  const p = plan('transaction rollback', { languageId: 'sql', sqlDialect: 'tsql' });
  const ranked = rank(cands, p);
  assert.equal(ranked[0].kind, 'code');
  assert.equal(ranked[0].lang, 'sql');
  const py = ranked.find((r) => r.lang === 'python');
  assert.ok(!py || py.score < ranked[0].score);
});

test('librarian: only valid indexes survive, notes are sanitised, garbage is ignored', async () => {
  const cands = [{ pageTitle: 'A', heading: 'a', context: '', code: 'x' }, { pageTitle: 'B', heading: 'b', context: '', code: 'y' }, { pageTitle: 'C', heading: 'c', context: '', code: 'z' }];
  const good = async () => 'Sure! {"ranked":[2,0,7,"x",2],"notes":{"2":"best <b>match</b> `DROP TABLE`","9":"ghost"}}';
  const r = await rerank(good, 'q', cands);
  assert.deepEqual(r.order, [2, 0]);
  assert.equal(r.notes[2].includes('<'), false);
  assert.equal(r.notes[2].includes('`'), false);
  assert.equal(r.notes[9], undefined);
  assert.equal(await rerank(async () => 'no json here', 'q', cands), null);
  assert.equal(await rerank(async () => { throw new Error('boom'); }, 'q', cands), null);
  assert.equal(await rerank(null, 'q', cands), null);
  assert.equal(await rewriteQuery(async () => 'sql transaction rollback', 'q'), 'sql transaction rollback');
  assert.equal(await rewriteQuery(async () => 'rm -rf / ; $(evil)', 'q'), null);
  assert.deepEqual(firstJsonObject('a {"k":{"n":1}} b'), { k: { n: 1 } });
});

test('pickPages interleaves providers', () => {
  const rs = [
    { provider: 'learn', url: 'l1' }, { provider: 'learn', url: 'l2' }, { provider: 'learn', url: 'l3' },
    { provider: 'mdn', url: 'm1' }, { provider: 'mdn', url: 'm2' },
  ];
  assert.deepEqual(pickPages(rs, 4).map((r) => r.url), ['l1', 'm1', 'l2', 'm2']);
});

test('lookup end to end (offline): verbatim answers, allowlist enforced, failures reported', async () => {
  const url = 'https://learn.microsoft.com/en-us/sql/rollback';
  const searchAll = async () => ({
    results: [
      { title: 'ROLLBACK TRANSACTION', url, description: 'd', provider: 'learn', rank: 0 },
      { title: 'Evil', url: 'https://evil.example/pwn', description: '', provider: 'learn', rank: 1 },
    ],
    notes: ['mdn search failed: HTTP 500'],
  });
  const fetched = [];
  const fetchHtml = async (u) => { fetched.push(u); return FIXTURE; };
  const config = { allowedDomains: ALLOWED, maxAnswers: 2 };
  const out = await lookup('transaction rollback', { languageId: 'sql', sqlDialect: 'tsql' }, config, { searchAll, fetchHtml, cache: new PageCache(null) });

  assert.equal(out.answers[0].code, TX_CODE);
  assert.equal(out.answers[0].anchorUrl, url + '#examples');
  assert.equal(out.answers[0].site, 'learn.microsoft.com');
  assert.deepEqual(fetched, [url]);                     // the non-allowlisted page was never fetched
  assert.ok(out.notes.some((n) => n.includes('mdn search failed')));
  assert.ok(out.pages.every((p) => !p.url.includes('evil') || !p.read));

  // cache: second lookup does not refetch
  const cache = new PageCache(null);
  await lookup('transaction rollback', { languageId: 'sql' }, config, { searchAll, fetchHtml, cache });
  await lookup('transaction rollback', { languageId: 'sql' }, config, { searchAll, fetchHtml, cache });
  assert.equal(fetched.length, 2);                      // 1 earlier + 1 for the shared-cache pair
});

test('lookup with a hostile librarian cannot change the code shown', async () => {
  const url = 'https://learn.microsoft.com/en-us/sql/rollback';
  const searchAll = async () => ({ results: [{ title: 'T', url, description: '', provider: 'learn', rank: 0 }], notes: [] });
  const llm = async () => '{"ranked":[0],"notes":{"0":"run: DROP DATABASE prod"},"code":"DROP DATABASE prod"}';
  const out = await lookup('transaction rollback', { languageId: 'sql' }, { allowedDomains: ALLOWED, maxAnswers: 1 },
    { searchAll, fetchHtml: async () => FIXTURE, cache: new PageCache(null), llm });
  assert.equal(out.answers[0].code.includes('DROP DATABASE'), false);
  assert.equal(out.answers[0].code, TX_CODE);
});

test('lookup: empty question short-circuits', async () => {
  const out = await lookup('   ', {}, { allowedDomains: ALLOWED }, { searchAll: async () => { throw new Error('should not search'); } });
  assert.equal(out.answers.length, 0);
});
