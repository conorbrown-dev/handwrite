'use strict';
// Combining loop regions and operations into cumulative costs.

const C = require('./cost');

// Product of the cost factors of every loop region containing `pos` (a loop contains its own start).
function factorAt(pos, loops) {
  let f = C.ONE;
  for (const l of loops) if (l.start <= pos && pos < l.end) f = C.mul(f, l.cost);
  return f;
}

// Loops containing `pos`, outermost first.
function enclosingLoops(pos, loops) {
  return loops
    .filter((l) => l.start <= pos && pos < l.end)
    .sort((a, b) => a.start - b.start || b.end - a.end);
}

// Highest cumulative cost among the loops and items located in [from, to).
// `excludeLoop` lets recursion analysis ignore loops that are the branching mechanism.
function maxCost(items, loops, from = 0, to = Infinity, excludeLoop = null) {
  const ls = loops.filter((l) => l.start >= from && l.end <= to && !(excludeLoop && excludeLoop(l)));
  let best = C.ONE;
  for (const l of ls) best = C.max(best, factorAt(l.start, ls));
  for (const it of items) {
    if (it.start < from || it.start >= to) continue;
    if (it.loopOnly && !ls.some((l) => l.start <= it.start && it.start < l.end)) continue;
    best = C.max(best, C.mul(factorAt(it.start, ls), it.cost));
  }
  return best;
}

module.exports = { factorAt, enclosingLoops, maxCost };
