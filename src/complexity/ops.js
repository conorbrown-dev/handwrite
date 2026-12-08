'use strict';
// Costly non-loop operations (sorts, linear searches, whole-collection copies, ...)
// plus tiny receiver-type tracking so `set.has(x)` / `HashSet.Contains(x)` are not flagged as linear.

const C = require('./cost');

const REF = {
  bigO: { title: 'Big-O Cheat Sheet', url: 'https://www.bigocheatsheet.com/' },
  pyTime: { title: 'Python TimeComplexity (wiki)', url: 'https://wiki.python.org/moin/TimeComplexity' },
  pySorting: { title: 'Python Sorting HOWTO', url: 'https://docs.python.org/3/howto/sorting.html' },
  pyJoin: { title: 'str.join (Python docs)', url: 'https://docs.python.org/3/library/stdtypes.html#str.join' },
  pyDeque: { title: 'collections.deque (Python docs)', url: 'https://docs.python.org/3/library/collections.html#collections.deque' },
  mdnSort: { title: 'Array.prototype.sort (MDN)', url: 'https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Array/sort' },
  mdnIncludes: { title: 'Array.prototype.includes (MDN)', url: 'https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Array/includes' },
  mdnSet: { title: 'Set (MDN)', url: 'https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Set' },
  netContains: { title: 'List<T>.Contains (Microsoft Learn)', url: 'https://learn.microsoft.com/en-us/dotnet/api/system.collections.generic.list-1.contains' },
  netHashSet: { title: 'HashSet<T> (Microsoft Learn)', url: 'https://learn.microsoft.com/en-us/dotnet/api/system.collections.generic.hashset-1' },
  netOrderBy: { title: 'Enumerable.OrderBy (Microsoft Learn)', url: 'https://learn.microsoft.com/en-us/dotnet/api/system.linq.enumerable.orderby' },
  netStringBuilder: { title: 'StringBuilder (Microsoft Learn)', url: 'https://learn.microsoft.com/en-us/dotnet/api/system.text.stringbuilder' },
  javaArrayList: { title: 'ArrayList (Oracle Java docs)', url: 'https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/util/ArrayList.html' },
  javaHashSet: { title: 'HashSet (Oracle Java docs)', url: 'https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/util/HashSet.html' },
  javaStringBuilder: { title: 'StringBuilder (Oracle Java docs)', url: 'https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/lang/StringBuilder.html' },
};

const HINT = {
  search: 'Each call scans the collection. If you do many lookups, build a hash set/dictionary once (outside any loop) and look up in O(1) on average.',
  sort: 'Comparison sorts are O(n log n). Inside a loop that multiplies; sort once outside, or keep the data in an ordered structure / heap.',
  copy: 'This touches up to n elements every time it runs. Inside a loop that adds a factor of n; prefer indexes, iterators or views over copying.',
  concat: 'Strings are immutable, so += copies the whole string each time. Collect the pieces and join/build once.',
  front: 'Inserting or removing at the front shifts every element. Use a deque, a linked structure, or an index pointer instead.',
};

// ---- receiver type tracking -------------------------------------------------------------
const HASH = {
  js: [/([A-Za-z_$][\w$]*)\s*(?::[^=;\n]+)?=\s*new\s+(?:Set|Map|WeakSet|WeakMap)\b/g],
  python: [
    /([A-Za-z_]\w*)\s*(?::[^=\n]+)?=\s*(?:set|frozenset|dict|defaultdict|Counter|OrderedDict|collections\.\w+)\s*\(/g,
    /([A-Za-z_]\w*)\s*(?::[^=\n]+)?=\s*\{/g,
    /([A-Za-z_]\w*)\s*:\s*(?:set|dict|Set|Dict|frozenset|FrozenSet|Mapping|DefaultDict|Counter)\b/g,
  ],
  csharp: [
    /\b(?:HashSet|Dictionary|ConcurrentDictionary|ISet|IDictionary|ImmutableHashSet|ImmutableDictionary|FrozenSet|FrozenDictionary)\s*<[^;=(){}]*>\s+(\w+)/g,
    /(\w+)\s*=\s*new\s+(?:HashSet|Dictionary|ConcurrentDictionary)\b/g,
  ],
  java: [
    /\b(?:HashSet|HashMap|LinkedHashSet|LinkedHashMap|ConcurrentHashMap|EnumSet|EnumMap|Set|Map)\s*<[^;=(){}]*>\s+(\w+)/g,
    /(\w+)\s*=\s*new\s+(?:HashSet|HashMap|LinkedHashSet|LinkedHashMap|ConcurrentHashMap)\b/g,
  ],
  go: [/(\w+)\s*:?=\s*(?:make\()?map\[/g],
  rust: [/let\s+(?:mut\s+)?(\w+)\s*(?::[^=]+)?=\s*(?:std::collections::)?(?:HashSet|HashMap)\b/g],
};
const TREE = {
  csharp: [/\b(?:SortedSet|SortedDictionary|SortedList)\s*<[^;=(){}]*>\s+(\w+)/g, /(\w+)\s*=\s*new\s+(?:SortedSet|SortedDictionary)\b/g],
  java: [/\b(?:TreeSet|TreeMap|ConcurrentSkipListSet|ConcurrentSkipListMap)\s*<[^;=(){}]*>\s+(\w+)/g, /(\w+)\s*=\s*new\s+(?:TreeSet|TreeMap)\b/g],
  rust: [/let\s+(?:mut\s+)?(\w+)\s*(?::[^=]+)?=\s*(?:std::collections::)?(?:BTreeSet|BTreeMap)\b/g],
};

function collectTypes(text, lang) {
  const types = new Map();
  const run = (list, kind) => {
    for (const proto of list || []) {
      const re = new RegExp(proto.source, 'g');
      let m;
      while ((m = re.exec(text))) types.set(m[1], kind);
    }
  };
  run(HASH[lang], 'hash');
  run(TREE[lang], 'tree'); // tree wins if a name is declared both ways
  return types;
}

function receiverOf(text, dotIdx) {
  const before = text.slice(Math.max(0, dotIdx - 80), dotIdx);
  const m = /([A-Za-z_$][\w$]*)\s*(?:\[[^\]]*\]\s*)?$/.exec(before);
  return m ? m[1] : null;
}

// ---- operation tables -------------------------------------------------------------------
const nonEmpty = (a) => a.trim().length > 0;
// min(a, b) / max(a, b) on two scalars is O(1); min(xs) or max(xs, key=f) scans.
const scansIterable = (a) => nonEmpty(a) && (!/,/.test(a) || /\b(?:key|default)\s*=/.test(a));

function op(re, cost, label, hint, refs, extra) {
  return { re, cost, label, hint, refs, ...extra };
}

function opTable(lang) {
  switch (lang) {
    case 'python':
      return [
        op(/(?<![\w.])sorted\s*\(|\.sort\s*\(/g, C.NLOGN, 'comparison sort', HINT.sort, [REF.pySorting, REF.pyTime]),
        op(/\.(?:index|count|remove)\s*\(/g, C.N, 'linear scan of a list/str', HINT.search, [REF.pyTime], { receiver: true, args: nonEmpty }),
        op(/\.insert\s*\(\s*0\s*,|\.pop\s*\(\s*0\s*\)/g, C.N, 'front insert/remove shifts every element', HINT.front, [REF.pyDeque, REF.pyTime]),
        op(/(?<![\w.])(?:list|set|tuple|frozenset|dict|sum|any|all|reversed)\s*\(/g, C.N, 'consumes the whole iterable', HINT.copy, [REF.pyTime], { args: nonEmpty }),
        op(/(?<![\w.])(?:min|max)\s*\(/g, C.N, 'scans the whole iterable', HINT.copy, [REF.pyTime], { args: scansIterable }),
        op(/\.join\s*\(/g, C.N, 'join walks every piece', HINT.copy, [REF.pyJoin]),
        op(/\.copy\s*\(|\bdeepcopy\s*\(/g, C.N, 'copies the whole collection', HINT.copy, [REF.pyTime]),
        op(/[\w)\]]\s*\[[^\[\]\n]*:[^\[\]\n]*\]/g, C.N, 'slice copies up to n elements', HINT.copy, [REF.pyTime]),
        op(/\b[A-Za-z_]\w*\s*\+=\s*(?:f?["'])/g, C.N, 'str += copies the string each time', HINT.concat, [REF.pyJoin], { loopOnly: true }),
      ];
    case 'csharp':
      return [
        op(/\.(?:Sort|OrderBy|OrderByDescending|ThenBy|ThenByDescending)\s*\(/g, C.NLOGN, 'comparison sort', HINT.sort, [REF.netOrderBy]),
        op(/\.(?:Contains|IndexOf|LastIndexOf|Remove|RemoveAt|Insert|Find|FindIndex|FindAll|FindLast|Exists|TrueForAll|RemoveAll)\s*\(/g, C.N, 'linear scan of a list/array', HINT.search, [REF.netContains, REF.netHashSet], { receiver: true, args: nonEmpty }),
        op(/\.BinarySearch\s*\(/g, C.LOGN, 'binary search (requires sorted data)', '', [REF.bigO]),
        op(/\.(?:ToList|ToArray|ToHashSet|Reverse|Distinct|Concat|Union|Intersect|Except|Substring|Split|Replace|ToCharArray|CopyTo)\s*\(/g, C.N, 'copies/walks the whole collection', HINT.copy, [REF.bigO]),
        op(/\b[Ss]tring\.Join\s*\(/g, C.N, 'join walks every piece', HINT.copy, [REF.netStringBuilder]),
        op(/\b[A-Za-z_]\w*\s*\+=\s*(?:\$|@)?"/g, C.N, 'string += copies the string each time', HINT.concat, [REF.netStringBuilder], { loopOnly: true }),
      ];
    case 'java':
      return [
        op(/\bCollections\.sort\s*\(|\bArrays\.sort\s*\(|\.sort\s*\(|\.sorted\s*\(/g, C.NLOGN, 'comparison sort', HINT.sort, [REF.javaArrayList]),
        op(/\.(?:contains|indexOf|lastIndexOf|remove|removeAll|retainAll|containsAll)\s*\(/g, C.N, 'linear scan of a list', HINT.search, [REF.javaArrayList, REF.javaHashSet], { receiver: true, args: nonEmpty }),
        op(/\.add\s*\(\s*0\s*,/g, C.N, 'front insert shifts every element', HINT.front, [REF.javaArrayList]),
        op(/\.(?:toArray|substring|split|clone|toList)\s*\(|\bArrays\.copyOf(?:Range)?\s*\(/g, C.N, 'copies the whole collection', HINT.copy, [REF.bigO]),
        op(/\b[A-Za-z_]\w*\s*\+=\s*"/g, C.N, 'String += copies the string each time', HINT.concat, [REF.javaStringBuilder], { loopOnly: true }),
      ];
    case 'js':
      return [
        op(/\.(?:sort|toSorted)\s*\(/g, C.NLOGN, 'comparison sort', HINT.sort, [REF.mdnSort]),
        op(/\.(?:includes|indexOf|lastIndexOf)\s*\(/g, C.N, 'linear search of an array/string', HINT.search, [REF.mdnIncludes, REF.mdnSet], { receiver: true }),
        op(/\.(?:slice|concat|splice|reverse|toReversed|toSpliced|join|flat|split|shift|unshift)\s*\(/g, C.N, 'copies/shifts up to n elements', HINT.copy, [REF.bigO]),
        op(/\bArray\.from\s*\(|\bObject\.(?:keys|values|entries)\s*\(/g, C.N, 'builds an n-element array', HINT.copy, [REF.bigO]),
        op(/\[\s*\.\.\.[\w$.]+|\{\s*\.\.\.[\w$.]+/g, C.N, 'spread copies the whole collection', HINT.copy, [REF.bigO]),
      ];
    default:
      return [
        op(/\.(?:sort|Sort)\s*\(|\bsort\.(?:Slice|Ints|Strings)\s*\(/g, C.NLOGN, 'comparison sort', HINT.sort, [REF.bigO]),
        op(/\.(?:contains|indexOf|Contains|IndexOf)\s*\(/g, C.N, 'linear scan', HINT.search, [REF.bigO], { receiver: true, args: nonEmpty }),
      ];
  }
}

// ---- python membership: `x in some_list` ------------------------------------------------
function pyMembership(text, types) {
  const out = [];
  let off = 0;
  for (const line of text.split('\n')) {
    // Hide `for ... in` so only genuine membership tests remain.
    const hidden = line.replace(/\bfor\b[^\n]*?\bin\b/g, (m) => ' '.repeat(m.length));
    const re = /\bin\s+([A-Za-z_][\w.]*)/g;
    let m;
    while ((m = re.exec(hidden))) {
      const after = hidden[m.index + m[0].length];
      const rest = hidden.slice(m.index + m[0].length).trimStart();
      if (after === '(' || rest[0] === '(' || rest[0] === '[') continue; // call or subscript: unknown
      const name = m[1].split('.').pop();
      if (types.get(name) === 'hash') continue;
      out.push({
        kind: 'op', at: off + m.index, start: off + m.index, end: off + m.index + m[0].length,
        cost: C.N, confidence: 'likely', label: '`in` on a list/str scans linearly',
        hint: HINT.search, refs: [REF.pyTime], loopOnly: false,
      });
    }
    off += line.length + 1;
  }
  return out;
}

function findOps(text, lang) {
  const types = collectTypes(text, lang);
  const out = [];
  for (const entry of opTable(lang)) {
    const re = new RegExp(entry.re.source, 'g');
    let m;
    while ((m = re.exec(text))) {
      let cost = entry.cost;
      let label = entry.label;
      if (entry.receiver) {
        const kind = types.get(receiverOf(text, m.index));
        if (kind === 'hash') continue;
        if (kind === 'tree') { cost = C.LOGN; label = 'ordered-tree lookup'; }
      }
      if (entry.args) {
        const open = m.index + m[0].length - 1;
        if (text[open] === '(') {
          let depth = 0;
          let close = -1;
          for (let k = open; k < text.length; k++) {
            if (text[k] === '(') depth++;
            else if (text[k] === ')' && --depth === 0) { close = k; break; }
          }
          if (close > 0 && !entry.args(text.slice(open + 1, close))) continue;
        }
      }
      out.push({
        kind: 'op', at: m.index, start: m.index, end: m.index + m[0].length, cost,
        confidence: 'likely', label, hint: entry.hint, refs: entry.refs, loopOnly: !!entry.loopOnly,
      });
    }
  }
  if (lang === 'python') out.push(...pyMembership(text, types));
  return out;
}

module.exports = { findOps, collectTypes, REF };
