'use strict';
// Dependency-free, tolerant HTML extraction: headings (with anchor ids), paragraphs and <pre> code blocks.
// Code is returned verbatim (entities decoded, indentation preserved). Nothing is paraphrased or generated.

const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…', ndash: '–', mdash: '—',
  copy: '©', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', times: '×', rarr: '→', larr: '←',
};

function safeChar(code) {
  try {
    return String.fromCodePoint(code);
  } catch {
    return '';
  }
}

function decode(s) {
  return s.replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi, (m, d, x, n) => {
    if (d) return safeChar(parseInt(d, 10));
    if (x) return safeChar(parseInt(x, 16));
    const v = ENTITIES[n.toLowerCase()];
    return v === undefined ? m : v;
  });
}

function textOf(html) {
  return decode(html.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function codeOf(inner) {
  let s = inner;
  if (!s.includes('\n')) s = s.replace(/<\/(?:div|li|tr)>/gi, '\n'); // line-per-div highlighters
  s = s.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '');
  return decode(s).replace(/\r/g, '').replace(/^\n+/, '').replace(/\s+$/, '');
}

function langOf(attrs) {
  const m =
    /data-lang\s*=\s*"([^"]+)"/i.exec(attrs) ||
    /(?:language|lang|brush:|highlight-source)[-:\s]*([A-Za-z0-9#+_.-]+)/i.exec(attrs);
  return m ? m[1].toLowerCase() : '';
}

function extract(html, baseUrl) {
  let h = html.replace(/<!--[\s\S]*?-->/g, '');
  h = h.replace(/<(script|style|noscript|svg|nav|footer|form|button|template)\b[\s\S]*?<\/\1>/gi, '');

  const titleTag = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(h);
  let title = titleTag ? textOf(titleTag[1]) : '';
  const main = /<main\b[\s\S]*<\/main>/i.exec(h);
  const body = main ? main[0] : h;

  const blocks = [];
  const paragraphs = [];
  let heading = title;
  let headingId = '';
  let lastPara = '';

  const re = /<(h[1-4])\b([^>]*)>([\s\S]*?)<\/\1>|<pre\b([^>]*)>([\s\S]*?)<\/pre>|<p\b[^>]*>([\s\S]*?)<\/p>/gi;
  let m;
  while ((m = re.exec(body))) {
    if (m[1]) {
      const t = textOf(m[3]);
      if (!t) continue;
      if (m[1].toLowerCase() === 'h1' && !title) title = t;
      heading = t;
      const id = /\bid\s*=\s*"([^"]+)"/i.exec(m[2]);
      headingId = id ? id[1] : '';
      lastPara = '';
    } else if (m[5] !== undefined) {
      const code = codeOf(m[5]);
      const codeTag = /<code\b([^>]*)>/i.exec(m[5]);
      const lines = code.split('\n').length;
      if (code.length < 6 || lines > 200) continue;
      blocks.push({
        code,
        lang: langOf((m[4] || '') + ' ' + (codeTag ? codeTag[1] : '')),
        heading,
        headingId,
        context: lastPara.slice(0, 400),
        url: baseUrl ? (headingId ? baseUrl.split('#')[0] + '#' + headingId : baseUrl) : '',
      });
    } else if (m[6] !== undefined) {
      const t = textOf(m[6]);
      if (t.length > 20) {
        lastPara = t;
        paragraphs.push({ text: t, heading });
      }
    }
  }
  return { title, blocks, paragraphs };
}

module.exports = { extract, decode, textOf };
