# Wiki schema

This wiki holds **compiled project knowledge** that an agent can't reliably get from the code or the always-loaded rules. Sources beat the wiki. If they disagree, trust the source and flag the page.
Keep knowledge that would change how the next person or agent works here (a cause, a constraint, a reason), not what a task produced.

## Admission test (all three required)
1. **C1:** without this note, the next person or agent would likely repeat a material mistake or investigation, or lose a reason that still constrains the work, even with `AGENTS.md`, `.github/instructions` and the contract loaded.
2. **C2:** a human chose this trade-off, **or** it is a runtime trap that compiles but fails (wiring, startup, schema), **or** a failure whose cause isn't visible in the repo, **or** the agent can't see it from this repo (another repo, an external system, real data scale).
3. **C3:** it rests on durable evidence and stays useful beyond this task and a plausible refactor.

**Never in the wiki:**
- anything an always-loaded file already states;
- anything a document the index links already states plainly in one place (the index sends the agent there);
- live data or one-run numbers;
- code summaries;
- feature or story status;
- one-off choices that no source states;
- secrets, credentials or personal data (`node scripts/wiki-lint.mjs` blocks tokens and keys in `docs/wiki/` and `docs/raw/`, and warns on email addresses; a line containing `<!-- wiki-lint:allow-secret -->` is exempt).

**Open questions are not judged, only filtered:** they are copied from a source's explicit gap list, with a citation. Copy a gap if it is marked `blocking: S<n>`, has no default, or names a human decider; copy every `[CONFLICT]`. A gap that blocks nothing, has a default and leaves the call to the implementer is an assumption: it stays in its source.

## Layout
- `index.md`: one line per page, `- [title](path): one-line summary`. It's read first and never repeats always-loaded rules.
- `log.md`: append-only, `## [YYYY-MM-DD] ingest|capture|lint|dream | <title>`, then 1–3 lines: what changed. Lint rejects any `## ` line that isn't this heading with a real calendar day and a title starting with a non-space character. Dates in headings, `review_after` and `effective` are UTC days; lint's "today" is the UTC date. A `dream` entry (`<title>` is the branch) records a wiki-curator consolidation; `node scripts/wiki-sync.mjs --dream-due` counts the captures after the latest one. An ingest entry ends with `Sources: <path>@<blob7>, …`, written only by `node scripts/wiki-sync.mjs` (automatic, or `--record <paths>` after a manual ingest). The latest entry per path is the ingested version; a source whose current content differs is pending. An ingested source that no longer exists is pending (deleted) until a sync re-cites or strikes its claims and logs it as `<path>@deleted`. `.gitattributes` sets `merge=union` for this file: local merges and rebases keep every line from both sides, but not entry boundaries or date order (entries with the same heading can fold into one, and merge order decides which `Sources:` line counts as latest), so run `node scripts/wiki-sync.mjs --check --strict` after the merge. GitHub's web merge still reports a conflict, so resolve it locally.
- `node scripts/wiki-lint.mjs` errors on broken structure (frontmatter, index ↔ pages, log headings, links, missing sources) and on a feature doc the index doesn't link (`featureDocs` in `llm-wiki.config.json`; by default `design.md`, `spec.md` or `*-spec.md` under `docs/features/`). Freshness (a pending source, a page whose source changed) is a warning, so editing an indexed doc never blocks a commit; `node scripts/wiki-sync.mjs --check` lists it. Deleting a cited source does block it (`source missing`): delete the file, run `node scripts/wiki-sync.mjs` before committing so the pages are re-cited or struck, then commit both together.
- `invariants/<slug>.md`: domain rules, human trade-offs, runtime traps. One kebab-case page per domain noun (e.g. `auth-rules.md`), not one per claim.
- `entities/external-apis.md`: systems this code calls or is called by, whose source isn't in this repo.
- `open-questions.md`: copied gaps, one `## <source path>` heading per source. Each line ends `owner: <role | unassigned>. needed-by: <S<n> | milestone>. raised: YYYY-MM-DD.` before its citation. `raised` is the date of the first copy: a re-ingest keeps it, and a reopened question gets a new line with a new date. When a question is resolved, move it, struck through, to the archive under the same heading. `node scripts/wiki-lint.mjs` warns on an active line raised more than 90 days ago.
- `open-questions-archive.md`: struck questions only, never deleted: `~~<question>~~ resolved by <link> (YYYY-MM-DD)`, `source deleted (date)`, `moved to assumptions (date): stays in <source>` or `accepted default by <decider role> (date): <default>` (only for an item that has a default; a `[CONFLICT]` needs an answer), each keeping its `raised:`. A moved question keeps its `<a id>` key first inside the strike; rewrite every `open-questions.md#key` link (and a same-page `#key`) to `open-questions-archive.md#key`.
- Both question pages are created by the first ingest or capture that needs them, with a line in `index.md`; a new wiki has neither.
- `concepts/data-scale-profile.md`: only when a source has real numbers.
- `lessons.md`: causes and reasons learned from work, mostly written by capture (ingest may add them from explicit sources such as postmortems). Claim: `- **<context>:** <risk>. Because <cause>, <rule>. (source: <evidence>; rationale: <decision or doc>)`. Above 15 active lessons, split it by domain (`lessons/<domain>.md`) before adding more; merge only claims that truly overlap.
- Create a page or category only when it has content.
- `docs/raw/` (sources, not wiki pages): `decisions/` holds who decided what, why and when (capture writes these directly); `incidents/` holds failures whose cause the repo doesn't show. Files whose name starts with `_` are templates and are never pending.
- **Copilot Memory boundary:** One home per fact. A lesson starts in `lessons.md`; a short, code-cited one may move to Copilot Memory after `store n`, and is then struck here. Copilot Memory is a hint, not a rule. Never keep a fact active in both; rules every task needs go to AGENTS.md.
- Above 50 pages or 150 `index.md` lines, `node scripts/wiki-lint.mjs` warns once: revisit index-first navigation: split pages by domain, or add a search layer.

## Page format
```
---
title: <short title>
type: invariant | entity | open-questions | concept | lesson
status: observed | verified        # verified only if a test or an enforced contract (for example an OpenAPI schema) proves every active claim
sources:
  - {path: <repo path>, ref: <commit at ingest>}
updated_at_commit: <commit>
review_after: <YYYY-MM-DD>         # optional: when to re-check facts that can go stale outside the repo
---
- <claim, 1–2 lines>. (source: <path> §<heading> | <contract id, e.g. OpenAPI operationId or components/schemas/<Name>> | <code symbol>)
- <a id="<kebab-key>"></a><claim>. (source: …) (review_after: <YYYY-MM-DD>) (effective: <YYYY-MM-DD>..<YYYY-MM-DD>)
- ~~<a id="<old-key>"></a><old claim> (source: …)~~ superseded by <link> (YYYY-MM-DD)
- [CONFLICT] <claim A> (source: …) vs <claim B> (source: …) (YYYY-MM-DD)
```
- Every claim cites its source. Code citations use stable symbols, never line numbers. Backtick each symbol (`` `parseExportDate` ``, `` `components/schemas/Widget` ``): lint warns when a backticked symbol in a citation no longer occurs in the `codeDirs` or `contractDirs` of `llm-wiki.config.json` (schema references are checked only when `contractDirs` is set).
- Optional claim suffixes come after the citation on the bullet's own line (lint reads only that line), in this order: the dates, then a memory suffix. An optional key goes first, as `<a id="key"></a>` right after `- ` (or after `- ~~` when struck); GitHub renders it as a link target. The old trailing `{#key}` still lints in 0.2.x with a warning and stops working in 0.3.0. `review_after` past → lint warns. `effective` is an inclusive range: a bad date or start after end is an error; a range that has ended on an active claim warns (strike the claim or extend it). The key is kebab-case and unique among active claims; link to it as `page.md#key` (or `#key` on the same page). A fragment link to a wiki page must match a key or a heading on it. When striking a keyed claim, keep the `<a id>` first inside the `~~ ~~` so links to it still resolve; a struck claim's dates are no longer checked.
- Memory suffixes (lessons only; wiki-curator `store-memories`): a lesson carries at most one. `(memory-candidate)` marks a lesson that passed the routing rule (it may be one sentence instead of the risk/cause/rule form) and needs an `<a id>` key; `(memory: unknown <YYYY-MM-DD>)` replaces it when a store result was unclear, so it is never listed again. A moved lesson is struck with its citation, without the suffix: `- ~~<a id="key"></a><claim> (source: …)~~ moved to Copilot Memory (YYYY-MM-DD)`, and never revived or recompiled. Lint errors on a misspelled or unclosed memory suffix, a bad unknown date, more than one suffix, a suffix before the dates, a candidate without an `<a id>` key, a memory suffix or moved receipt outside `lessons.md`/`lessons/<domain>.md`, and a moved lesson not in the struck form above; `store-memories` still re-validates the claim itself.
- Links are relative to the page file. From `docs/wiki/<page>.md` a feature doc is `../features/<slug>/<file>.md`; from a subfolder page (`docs/wiki/invariants/<page>.md`) add one more `../`. Code paths come from `codeDirs` in `llm-wiki.config.json`: code is read directly and never ingested.
- A captured claim cites the test, fixture or code symbol that enforces it. Its why must be written in a citable place in the same change: a design doc or a `docs/raw/` decision note saying who decided, why and when. Cite that too. A code comment written to justify the capture doesn't count. It stays `observed` until a test proves it. A memory candidate records no human decision, so existing code, tests, config or fixtures may show both its behaviour and its reason without a rationale document.
- A superseded claim is struck through and links its replacement; it is never deleted, except where the dream deletes an unkeyed claim on evidence (wiki-curator `dream`). Keyed claims, `[CONFLICT]` lines and open questions are never deleted; a resolved question moves to `open-questions-archive.md`.
- Contradictions (between sources, or between a source and the wiki) are flagged with a `[CONFLICT]` line on the page and in the ingest report, never resolved silently.
