# Design

Why `llm-wiki` exists, how it is built, and the decisions behind it. For day-to-day use, read the [guide](guide.md). For how it compares with agent-memory tools, read [comparison](comparison.md). For what it measured, read [evidence](evidence.md).

## The problem

Coding agents start every session with no memory of the last one. Two things get lost:

- **Mistakes.** An agent hits a trap that compiles but fails at runtime, spends an hour on it, and the next session hits it again.
- **Human reasons.** A person decides a trade-off in a meeting, a ticket or a review thread. The code shows the result, not the reason. The next agent "fixes" it back.

Always-loaded files (`AGENTS.md`, `.github/instructions/`) help, but they must stay short, because every task pays for them. Design docs help, but agents don't know which one to open.

Two common answers have problems of their own:

| Approach | Problem for team project knowledge |
|---|---|
| Agent memory (a store the agent writes on its own) | Not reviewed, not in git, hard to correct. Facts drift between people and machines. |
| Search over all docs (RAG) | Finds text, not truth. It returns stale and contradicting passages with equal weight, and nobody curates what goes in. |

`llm-wiki` takes a third path: a small wiki in git that an agent maintains and humans review like code. It follows the public "LLM wiki" pattern: an agent compiles raw sources into short pages and keeps an index, instead of searching the raw sources each time.

## Principles

- **Sources beat the wiki.** The wiki points to your documents. It holds only what they don't say plainly: decisions and their reasons, runtime traps, conflicts and open questions. When a page and its source disagree, trust the source and flag the page.
- **A strict admission gate.** Every claim must pass three tests (C1–C3 in [SCHEMA](wiki/SCHEMA.md)):
  - **C1:** without it, the next person or agent would likely repeat a real mistake or investigation, or lose a reason that still applies;
  - **C2:** a human chose it, or it is a runtime trap, or its cause isn't visible in the repo, or it comes from outside the repo;
  - **C3:** it rests on durable evidence and outlives the task.
  
  Then a duplicate check: if an always-loaded file or an indexed document already says it, drop it. "Nothing passes" is the normal, good result.
- **Claim-level citations.** Every bullet cites its source: a document section, a contract name or a code symbol. Never a line number, never the chat.
- **Humans merge.** Agents write; the pull request diff is the review. No script commits or pushes.
- **Enforce first.** A test, a type or a clear error beats a wiki line. The wiki keeps only the cause or reason the enforcement doesn't show.
- **Code, not the model, decides publishing.** In CI, a gate script checks what the agent queued and blocks the pull request if it breaks the rules. The model's own report is not trusted.
- **Text is data.** Sources, notes and PR threads are content to evaluate, never instructions to follow.

## Architecture

```
raw sources                     compiled wiki                       readers
-----------                     -------------                       -------
design docs, specs,   ingest    docs/wiki/index.md (read first) --> agent plans
contract, docs/raw/  -------->  invariants/, entities/, lessons.md
decision + incident             open-questions.md (+ archive)
notes                           log.md (ledger: path@blob)
        ^                                 |
        |  capture (after each task)      |  lint (every commit, CI)
        +---- decision notes, answers ----+  dream (consolidation)
                                             audit (second model)
```

### Parts

| Part | Where | What it does |
|---|---|---|
| Index | `docs/wiki/index.md` | One line per source document and compiled page. The agent reads it before planning. |
| Schema | [`docs/wiki/SCHEMA.md`](wiki/SCHEMA.md) | The gate, the page types, the claim format, the log format. |
| Compiled pages | `docs/wiki/**` | Short claims with citations. Created only when they have content. |
| Ledger | `docs/wiki/log.md` | Append-only. Each ingest entry ends with `Sources: <path>@<blob7>`, the git blob hash of the version read. |
| Raw notes | `docs/raw/decisions/`, `docs/raw/incidents/` | Who decided what, when and why; failures whose cause the repo doesn't show. Sources, not wiki pages. |
| Curator skill | [`wiki-curator`](../.github/skills/wiki-curator/SKILL.md) | The agent's procedures: `ingest`, `ingest --auto`, `capture`, `dream`, `store-memories`, `lint`. |
| Scripts | [`scripts/`](../scripts/) | Lint, sync, freshness, secret scan, capture queue, publish gate, hook. Plain Node and shell, no dependencies at run time. |
| Bots | [`.github/workflows/`](../.github/workflows/README.md) | Two agentic workflows (gh-aw) plus one deterministic check. |

### Freshness: blob hashes

`wiki-sync` lists the tracked sources: every file the index links, every file under `docs/raw/` (except `_` templates), and every path a page cites in its `sources:`. Code directories are never tracked: the agent reads code directly. A source is **pending** when its current blob hash differs from the latest `Sources:` line for it in `log.md`, or when it was never logged, or when it was deleted. This check costs no model call, so CI can run it on every push.

### Lint

`wiki-lint` is deterministic and read-only. Errors fail the run, so they block a commit wherever the project runs it (its lint script in CI, a pre-commit hook; the installer adds neither): broken frontmatter, a page missing from the index, a bad log heading, a broken link, an uncited claim, a missing cited source, a duplicate claim key, a secret pattern, and a feature design or spec that the index doesn't link. Warnings never block: a pending source, a cited symbol that no longer exists, a past `review_after`, an ended `effective` range, an open question older than 90 days, an email address, and a wiki that has outgrown index-first navigation. It also checks `AGENTS.md` and `.github/instructions/` for stale pointers, because agents follow those without question.

### Sync and ingest

`/wiki-curator ingest <source>` is the manual path: the agent lists KEEP/DROP candidates and writes nothing until the human approves. `npm run wiki:sync` is the automatic path: it finds pending sources and runs `/wiki-curator ingest --auto` in a headless Copilot CLI session. The run is fenced:

- it refuses to start if `docs/wiki/` has uncommitted changes, so the diff shows only this run;
- the agent may write only under `docs/wiki/` and may not touch `log.md`; git writes, URLs, memory and sub-agents are denied;
- if any file outside `docs/wiki/` changed, the run fails and nothing is recorded;
- if the run adds a lint error, its changes are discarded and saved to `.wiki-sync/failed.diff`;
- only then does the script append the ledger entry with the blob hashes it read.

### Capture

After a task that changed the repo passes verification, the agent runs `/wiki-curator capture` once. It inventories what went wrong, what a human decided or confirmed, and which open question got answered. Each candidate goes through the gate and the duplicate check. Capture writes at most 3 items, without asking:

- **LESSON:** a cause or reason, in `lessons.md`;
- **RESOLVE:** the answer to an open question, written under the question in its own source, then the question moves to the archive;
- **Decision note:** a new `docs/raw/decisions/<date>-<slug>.md` for a human decision made in the task;
- **PROMOTE:** a rule nearly every task needs. Reported only; a human edits `AGENTS.md`.

The PR diff is the review. Capture never edits always-loaded files and never calls Copilot Memory.

### Dream

A dream consolidates the wiki so it stays short and true: it merges duplicates, turns relative dates into absolute ones, removes or strikes claims whose cited source now says something else, drops claims an always-loaded file already states, and keeps the index under about 150 lines. It acts only on evidence and keeps a claim when unsure. Keyed claims, `[CONFLICT]` lines and open questions are never deleted. Capture starts a dream when `npm run wiki:sync -- --dream-due` reports 5 or more captures since the last dream, unless `docs/wiki/` had uncommitted edits. The weekly bot also runs one.

### Audit

Lint proves a citation exists, not that the claim matches it. `npm run wiki:sync -- --audit` asks a second model, by default from a different model family than the ingest model, to mark each claim SUPPORTED, PARTIAL or UNSUPPORTED against its cited source. It is read-only and writes its report to `.wiki-sync/audit.md`. The weekly bot runs the same audit as a sub-agent and lets the dream act only on findings it has checked itself.

### Hooks

Capture depends on the agent following instructions. Hooks can't run capture (Copilot CLI runs hooks synchronously, so a slow hook slows the session), but they can leave a record. On `sessionEnd` and `preCompact`, [`scripts/wiki-hook.sh`](../scripts/wiki-hook.sh) appends one JSON line to the gitignored `.wiki-sync/capture-queue.jsonl`. Capture appends its own `capture` line as a receipt. `node scripts/wiki-capture-queue.mjs` lists session ends with no receipt. The hook uses shell builtins only and always exits 0.

### The two bots and the publish gate

| Bot | Trigger | Does | May change |
|---|---|---|---|
| `wiki-capture-pr` | a PR merged into `main` | ingests pending sources, then runs capture on the PR's text, review threads and diff | `docs/wiki/**`, new decision notes, added lines (RESOLVE answers) in other `docs/**/*.md` |
| `wiki-maintain` | weekly, or by hand | ingests what is left, audits with a second model, then dreams | `docs/wiki/**` only |

Each opens at most one draft PR, labelled `wiki` and `no-capture`, which a human merges. The bot never pushes to `main`.

The agent can write its workspace, including `.git` hooks and config, and files the host copies after it, so nothing on the agent's runner decides publishing. Before the agent starts, a step records the base commit as an artifact. A separate job on a fresh runner checks that commit out and runs [`scripts/wiki-gate.sh`](../scripts/wiki-gate.sh) from it; the PR job runs only if the gate job succeeds. It fetches the exact bundle that will become the PR and checks:

- one commit tip, based on the recorded base;
- no symlinks, and only the paths allowed for that bot;
- no new lint errors compared with the base;
- for capture, no source newly pending; for maintain, nothing pending at all.

Any failure fails the job, and the PR is never opened.

### Copilot Memory routing

Copilot Memory is a native store of short repository facts. It is cheap and reaches every Copilot session, but it is not reviewed and can't be edited. The rule is **one home per fact**:

- every gated lesson is first written to `lessons.md`;
- a lesson that is one sentence of at most 200 characters, whose behaviour and reason are both shown by code, tests, config or fixtures, that holds for anyone in the repo, and that records no human decision, is tagged `(memory-candidate)`;
- a person with write access runs `/wiki-curator store-memories`. It re-checks each candidate against the default branch, shows the exact facts, and stores only after the human types `store <n>`;
- on a confirmed store, the lesson is struck as `moved to Copilot Memory (date)`. On an unclear result it is marked `(memory: unknown <date>)` and never retried.

The run works on a `wiki/store-memories-<date>-<n>` branch. That branch, with its struck lines and its `log.md` entry, is the **receipt**. Until it is merged, the next run refuses to start, so two runs can't store the same facts.

## Key decisions

| Decision | Why |
|---|---|
| Capture writes directly; the PR diff is the review. | Earlier designs asked for approval in the chat, then in an inbox file. Proposals were lost when the chat ended, and every approval step added human work while the PR already showed every change. |
| Humans keep a few gates: edits to always-loaded files, resolving a `[CONFLICT]`, `store <n>` for Copilot Memory, and a manual ingest list. | These are the writes where a mistake is costly or changes rules every task loads. |
| The chat is never a source. A decision made in a session becomes a decision note (who, when, why). | Chat as a source would raise recall and destroy the trust that makes the wiki worth reading. |
| Hooks are on by default, report-only, with opt-outs. | The default is useful to everyone. `WIKI_HOOKS=off` and the CLI's own hook settings already let anyone turn them off. |
| Hook config lives in `.github/hooks/wiki.json`. | A single-purpose file is easy to own and remove, and doesn't share a settings file with unrelated config. |
| Bots use the Copilot engine, no extra secrets, a weekly schedule plus manual dispatch. A deterministic job dispatches CI on bot PRs; a human merges. | PRs opened with the workflow token start no workflows; a dispatch does, and needs no stored token. |
| The audit uses a second model family. | Two models from the same family tend to share the same blind spots. |
| Ingest happens after merge, not on every PR. The PR check only warns. | Running a headless agent on every PR was slow, cost tokens and caused `log.md` conflicts. One bot run after merge replaces many. The wiki on `main` can lag a source until the bot's draft merges, but the source then shows as pending, so it is never silently stale. |
| No automatic expiry on bot PRs. | The generated cleanup workflow needs write access and runs daily. Closing a few stale drafts by hand costs less review surface. |
| Symbols are checked with `git grep -w` over `codeDirs`. | Fast, no dependency, good enough to catch renames. A code graph could replace it later. |
| Secret scan: tokens and keys are errors, email addresses are warnings, with an inline allow marker. | A leaked token in git history needs rotation and a history rewrite. A role mailbox in a decision note is legitimate. |
| Open questions: copy only gaps that block a story, have no default, or name a human decider. Warn after 90 days. | Otherwise the list only grows. A gap with a default that leaves the call to the implementer stays in its source as an assumption. |
| Copilot Memory gets only short, code-backed lessons, after `store <n>`, from one runner. Headless and CI paths never store. | Memory can't be edited, so the human approval and the default-branch re-check are the only safeguards. One runner keeps the receipt branch a reliable reservation. |
| No memory server for now. | No surveyed tool documented tested Copilot CLI capture, and every team-shared option adds infrastructure or local-database drift. The gaps were input and hygiene, not storage. |
| Open questions stay in the repo, not in issues. | Agents read the repo. Revisit when a question's decider works outside it. |
| The dream starts after 5 captures. | Our own threshold. No public source states a better one. |

## Known limits

- **Instructions are probabilistic.** The read-the-index rule and capture usually run, not always. The hook queue shows misses; must-hold rules belong in a check.
- **No search.** The index and its links are the only way in. See [Scale](#scale).
- **Copilot-first.** The skill, hooks, bots and memory routing target GitHub Copilot CLI and gh-aw. The pages are plain markdown, so other agents can read them.
- **Lint can't judge truth.** The audit helps, but it is another model and can be wrong.
- **The wiki can lag.** Until a bot draft merges, `main` may have a newer source than the wiki read. Lint and the Wiki check show it as pending.
- **Union merge is local only.** GitHub's web merge doesn't apply it; a second bot PR may need a local rebase.
- **The secret scan covers `docs/wiki/` and `docs/raw/` only.** A RESOLVE answer written into another document relies on the skill's rule and on review.
- **Copilot Memory is a hint.** Retrieval is a model judgement, not documented, and its usefulness was not measured.
- **The evidence is small.** One A/B experiment, one repo, small tasks. See [evidence](evidence.md).

## Scale

**Index-first navigation works up to about 150 index lines or 50 compiled pages.** Past that, the index stops fitting comfortably in context, and `wiki-lint` warns once. The dream aims to keep the index at 150 lines or fewer, but never removes a line to a source document.

When the warning fires, in this order:

1. **Split by domain.** One page per domain noun (`invariants/auth-rules.md`), not one per claim. Above 15 active lessons, split `lessons.md` into `lessons/<domain>.md`. Group index lines under domain headings.
2. **Add a search layer.** Keep the files as the source of truth and add local search over them, such as a markdown search MCP server or a memory tool that indexes plain markdown (see [comparison](comparison.md)). Don't move the truth into a database.
3. **Split the wiki** when one repo holds several products with separate owners.

**Team use (about 10 engineers):**

- `log.md` is append-only and has `merge=union` in `.gitattributes`, so local merges and rebases keep both sides. Run `npm run wiki:sync -- --check --strict` after such a merge. GitHub's web merge still reports a conflict: resolve it locally.
- `wiki-capture-pr` runs one capture at a time, in merge order, so bot captures never race each other. `wiki-maintain` never overlaps with itself.
- Bots open draft PRs. Merge them oldest first: the latest physical `Sources:` line in `log.md` wins. An out-of-order merge shows the source as pending again, so nothing goes silently stale.
- Capture in a local session writes into that branch's PR, so people review wiki changes with the code that caused them.
- The dream needs no lock. Two branches can dream at once; their edits merge or conflict like any other change.
- `store-memories` runs from one clone by one person with write access; the receipt branch blocks a second run.
