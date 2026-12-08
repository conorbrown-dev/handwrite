'use strict';
// The optional "librarian": a model that may only CHOOSE among passages already retrieved from the allowlist.
// It never writes code. Its output is validated down to passage indexes and short notes, so a misbehaving
// model can at worst reorder results. Notes are shown to the user labelled as generated.

const SYSTEM =
  'You help a developer find the right passage in official documentation. ' +
  'You never write, edit or complete code. You only choose from the numbered passages provided. ' +
  'Reply with a single JSON object and nothing else.';

function firstJsonObject(text) {
  const start = text.indexOf('{');
  if (start < 0) return null;
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}' && --depth === 0) {
      try {
        return JSON.parse(text.slice(start, i + 1));
      } catch {
        return null;
      }
    }
  }
  return null;
}

function describe(c, i) {
  const code = c.code ? '\n' + c.code.split('\n').slice(0, 6).join('\n') : '';
  return `[${i}] ${c.pageTitle} > ${c.heading}\n${(c.context || '').slice(0, 220)}${code}`;
}

// Returns { order: number[], notes: { [index]: string } } or null if the model's answer is unusable.
async function rerank(llm, question, candidates, { keep = 5 } = {}) {
  if (!llm || candidates.length < 2) return null;
  const user =
    `Question: ${question}\n\nPassages:\n${candidates.map(describe).join('\n\n')}\n\n` +
    `Return JSON: {"ranked":[passage numbers, best first, at most ${keep}],"notes":{"<number>":"why it answers the question, max 15 words"}}`;
  let raw;
  try {
    raw = await llm(SYSTEM, user);
  } catch {
    return null;
  }
  const obj = firstJsonObject(String(raw || ''));
  if (!obj || !Array.isArray(obj.ranked)) return null;

  const order = [];
  for (const v of obj.ranked) {
    const n = Number(v);
    if (Number.isInteger(n) && n >= 0 && n < candidates.length && !order.includes(n)) order.push(n);
  }
  if (!order.length) return null;

  const notes = {};
  if (obj.notes && typeof obj.notes === 'object') {
    for (const [k, v] of Object.entries(obj.notes)) {
      const n = Number(k);
      if (Number.isInteger(n) && order.includes(n) && typeof v === 'string') {
        notes[n] = v.replace(/[`<>]/g, '').slice(0, 160);
      }
    }
  }
  return { order: order.slice(0, keep), notes };
}

// Optional: turn a chatty question into search keywords. Output is validated to plain words only.
async function rewriteQuery(llm, question, languageLabel) {
  if (!llm) return null;
  const user =
    `Turn this developer question into 3 to 8 search keywords for official documentation` +
    `${languageLabel ? ' about ' + languageLabel : ''}. Reply with the keywords only, space separated.\n\n${question}`;
  try {
    const raw = String(await llm(SYSTEM, user)).trim().split('\n')[0];
    return /^[\w\s#+.\-]{2,80}$/.test(raw) ? raw : null;
  } catch {
    return null;
  }
}

module.exports = { rerank, rewriteQuery, firstJsonObject };
