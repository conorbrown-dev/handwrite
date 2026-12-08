# Handwrite: Docs Quick Reference

A VS Code extension for people who want to stay sharp at writing code by hand.

Press a hotkey, ask a question ("transaction with rollback"), and get **verbatim snippets from official docs and trusted blogs, with links to the full reference**. It never generates code, never autocompletes, and never inserts anything into your editor. You read it, then type it yourself.

It also checks complexity ("does this violate O(n)?") with a **deterministic static analyzer that works with no AI at all**.

## Install

No build step and no dependencies.

- **Try it:** open this folder in VS Code and press `F5`.
- **Install it:** copy the folder to `~/.vscode/extensions/local.handwrite-0.1.0` (Windows: `%USERPROFILE%\.vscode\extensions\`) and restart VS Code. Or run `npx @vscode/vsce package` and install the `.vsix`.

Requires VS Code 1.90 or later.

## Use it

| Hotkey (rebindable) | Command | What it does |
|---|---|---|
| `Ctrl+Alt+R` / `Cmd+Alt+R` | Handwrite: Ask the Docs | Prompts for a question, shows passages in a side panel while your cursor stays in the editor |
| `Ctrl+Alt+O` / `Cmd+Alt+O` | Handwrite: Check Complexity | Analyzes your selection, or the function under the cursor, or the file |

If the question you type looks like a complexity question ("is this O(n²)?", "does this violate O(n)?"), Ask routes it to the analyzer for you.

### Complexity checking

- Static analysis of loops (including nesting), `forEach/map/filter` callbacks, comprehensions, recursion, sorts, linear searches, copies, and string concatenation in loops. Languages: JavaScript/TypeScript, Python, C#, Java, Go, Rust, C/C++/PHP (basic), and SQL (smells only).
- Detects: `O(1)`, `O(log n)` (halving loops, binary search), `O(n)`, `O(n log n)`, `O(n^k)`, `O(2^n)` (branching recursion, backtracking), memoized recursion, divide and conquer, and an O(n) helper called inside a loop.
- Knows `Set`/`Map`/`HashSet`/`Dictionary`/`dict` lookups are O(1), so they are not flagged as linear.
- **Target check:** type a target in the panel, or write `// @complexity O(n)` above the code. Handwrite tells you whether you exceed it and which lines push you over, and highlights them in the editor.
- Every finding links to a reference and carries a confidence tag (`certain`, `likely`, `guess`).

It is a heuristic, not a proof: it cannot see data sizes, runtime types, or library internals. Mutual recursion is not analyzed.

## How "reputable sources" is enforced

- **Allowlist** (`handwrite.allowedDomains`): only these sites are searched, fetched, or opened. Redirects off the list are blocked, and `http://` is refused. Defaults include Microsoft Learn, MDN, Python, PostgreSQL, MySQL, Oracle Java docs, Go, Rust, TypeScript, Node, plus a few well-known blogs. Add your own.
- **Verbatim only:** code is extracted from the page's `<pre>` blocks and shown unchanged (capped at 60 lines, always linked to the full section). Nothing is paraphrased or written by a model.
- **Search:** Microsoft Learn and MDN use their public search APIs (no key). Optionally add a Brave Search key (`Handwrite: Set Brave Search API Key`) to widen coverage to the other allowlisted docs and blogs.
- Ranking is deterministic (keyword match against heading, surrounding text, and code; language-aware, so a Python block is demoted in a SQL file).

## Practice features

- `handwrite.allowCopy` is **off** by default: code in the panel can't be selected or copied. This is a nudge, not DRM.
- `handwrite.revealMode`: blur the code until you click, so you can try recalling the syntax first.

## The optional librarian (off by default)

`handwrite.librarian.provider` can be `vscode-lm` (a model from VS Code, e.g. Copilot) or `anthropic` (your key). It may only **choose and order passages that were already retrieved**. Its output is validated down to passage numbers plus a short note labelled "AI librarian". It cannot add, edit, or write code, and your editor's code is never sent: only your question and short excerpts of the retrieved documentation.

## Settings

`allowedDomains`, `sqlDialect` (tsql/postgres/mysql/generic), `maxAnswers`, `maxPages`, `revealMode`, `allowCopy`, `librarian.provider`, `librarian.model`, `librarian.rewriteQuery`. Pages are cached for 7 days; clear with "Handwrite: Clear Page Cache".

## Limitations to know about

- Snippet extraction depends on each site's HTML. Learn and MDN-style `<pre><code>` pages work well; unusual layouts may yield fewer snippets and you will see the page link instead. Per-site tuning lives in `src/retrieval/html.js`.
- Prose-only answers show a short context paragraph, not a generated explanation.
- Default hotkeys may collide with your setup (especially on non-US keyboards, where `Ctrl+Alt` can be AltGr). Rebind in Keyboard Shortcuts.

## Development

```
npm test        # or: node --test test/*.test.js
```

Layout: `src/complexity/` (analyzer), `src/retrieval/` (allowlist, providers, HTML extraction, ranking, optional librarian), `src/view.js` (panel HTML), `src/extension.js` (VS Code wiring). To add a docs source, add a provider in `src/retrieval/providers.js` that returns `{title, url, description}` and add its domain to the allowlist.
