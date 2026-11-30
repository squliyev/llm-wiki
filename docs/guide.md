# Guide

How to install and use `llm-wiki` in a project. The rules the agent follows are in the [`wiki-curator` skill](../.github/skills/wiki-curator/SKILL.md) and [SCHEMA](wiki/SCHEMA.md); when this guide and those files disagree, they win. Why it works this way: [design](design.md).

## Install

Follow the [README](../README.md): from a clone of this repository, run `./install.sh` against your project. It copies the skill, scripts, hook config, workflows, the schema and the note templates; existing files are skipped unless you pass `--force`, and `index.md`, `log.md` and `llm-wiki.config.json` are never overwritten. Install at the repository root: subdirectory and monorepo installs are refused. The README lists every option (for example `--no-schedule` keeps the weekly bot manual-only).

Then check that your project has:

- the `## Project wiki` section from [`AGENTS.section.md`](../AGENTS.section.md) in its `AGENTS.md`;
- package scripts `"wiki:lint": "node scripts/wiki-lint.mjs"` and `"wiki:sync": "node scripts/wiki-sync.mjs"`, and `wiki:lint` in your normal lint;
- `.wiki-sync/` in `.gitignore` (run output and the hook queue);
- `docs/wiki/log.md merge=union text eol=lf` in `.gitattributes`;
- an `index.md` with one line per design, spec and contract the agent should read;
- an [`llm-wiki.config.json`](../llm-wiki.config.json) that matches your layout (see [Config](#config)).

Requirements: Node 22 or later, git, and GitHub Copilot CLI (`copilot` on `PATH`) for `wiki:sync` and `--audit`. The bots need GitHub Actions and the [gh-aw](../.github/workflows/README.md) setup.


## Upgrade and uninstall

- **Upgrade:** `./llm-wiki/install.sh <project> --upgrade` replaces the `[code]` files of [`kit.txt`](../kit.txt) and reuses the base branch, reviewer and schedule recorded in `.llm-wiki-version` (an option on the command line wins). It prints `updated` for every file whose local edits it replaced, so review `git diff`, then recompile with `gh aw compile wiki-maintain wiki-capture-pr` and read the CHANGELOG for that version.
- **Uninstall:** delete the `[code]` destinations listed in `kit.txt`, the compiled `.github/workflows/wiki-maintain.lock.yml` and `wiki-capture-pr.lock.yml` (GitHub keeps running them otherwise), `.llm-wiki-version`, the two `wiki:*` package scripts, the `## Project wiki` section in `AGENTS.md`, and the `docs/wiki/log.md` line in `.gitattributes`. Keep or delete `docs/wiki/` and `docs/raw/` as you like: they are your content.
## Daily use

1. **Before planning,** the agent reads `docs/wiki/index.md` and the linked documents and pages it needs, and lists `Sources used:` in its plan. `AGENTS.md` tells it to; you only check the list.
2. **Do the task** as usual.
3. **After the task passes verification,** the agent runs `/wiki-curator capture` once and puts its one-line result in its report. Capture asks nothing: it writes what passes the gate (at most 3 items), and you review the wiki diff in the PR like any other change. Most of the time the result is `capture: nothing — <reason>`. That's normal.
4. **Merge.** The `wiki-capture-pr` bot then ingests any changed sources and captures what the PR text and review threads taught, in a draft PR you review and merge.

Don't run `npm run wiki:sync` after editing an indexed document: the bot ingests it after merge. Run it yourself only when you delete a cited source (lint blocks that commit), or on a branch that never merges into `main`.

### Skill modes

| Mode | When | What it does | Asks you? |
|---|---|---|---|
| `/wiki-curator capture` | Once, after a repo-changing task passes verification. Not after wiki work. | Inventories mistakes, human decisions and confirmations, and answered questions. Writes LESSONs to `lessons.md`, RESOLVE answers into the question's source, and new decision notes in `docs/raw/decisions/`. Reports PROMOTE lines for `AGENTS.md`, never writes them. Starts a dream when one is due and the wiki had no uncommitted edits. In plan mode it only reports. | No |
| `/wiki-curator ingest <source>` | You want to walk through a new or changed source. | Lists KEEP/DROP candidates with the deciding criterion, then waits. After your approval, writes the KEEPs and runs `node scripts/wiki-sync.mjs --record <sources>`. | Yes |
| `/wiki-curator ingest --auto <sources>` | Run by `wiki:sync` and the bots, not by you. | The same, without asking. Writes only `docs/wiki/`; the script records the log entry. | No |
| `/wiki-curator dream` | When capture finds it due, weekly by the bot, or on request. | Merges duplicates, makes dates absolute, strikes or removes claims their source now contradicts, prunes the index. Writes only `docs/wiki/`. Ends with `dream: merged n, removed n, struck n, conflicts n, overdue reviews n`. | No |
| `/wiki-curator lint` | Any time. | Runs `wiki-lint`, then reports contradictions, orphan pages, uncited claims and gate failures. Never edits. | n/a |
| `/wiki-curator store-memories` | After capture has tagged lessons `(memory-candidate)` and they are merged. Interactive only. | Moves short, code-backed lessons to Copilot Memory. See [Copilot Memory](#copilot-memory). | Yes: `store <n>` |

What capture keeps, by example:

| Candidate | Result |
|---|---|
| "The identity provider issues the session token; this service only verifies it, so never mint tokens here." (cites a vendor doc) | KEEP: the agent can't see it from this repo |
| "Uploads are capped at 25 MB per file" when `docs/limits.md` says so and the index links it | DROP: the index already sends the agent there |
| "Added the documents list endpoint", "84 tests pass" | DROP: work output, not knowledge |
| A design doc adds write endpoints while `AGENTS.md` says the service is read-only | KEEP as `[CONFLICT]` in `open-questions.md`, citing both. A human decides. |

## Commands

Run them from the project root. Pass flags to `npm run` after `--`.

| Command | What it does |
|---|---|
| `npm run wiki:lint` | Mechanical checks of `docs/wiki/`, `docs/raw/`, `AGENTS.md` and `.github/instructions/`. Read-only. Exit 1 on any error; warnings never fail. Prints `wiki:lint: <n> error(s), <n> warning(s)`. |
| `npm run wiki:sync` | Finds pending sources and runs `/wiki-curator ingest --auto` on them in a headless `copilot` session, then appends the ledger entry. Prints `wiki up to date (0 agent calls)` when nothing is pending. Never commits: review with `git diff docs/wiki`. |
| `npm run wiki:sync -- --check` | Lists pending sources (`new`, `changed` or `deleted`). No model call. |
| `npm run wiki:sync -- --check --strict` | The same, but exits 1 if anything is pending. |
| `npm run wiki:sync -- --record <paths>` | Appends a `Sources:` entry for sources you ingested by hand. Used by the manual `ingest`; never write `Sources:` lines yourself. |
| `npm run wiki:sync -- --audit` | A second model checks each claim against its cited source and saves `.wiki-sync/audit.md`. Read-only. Audits uncommitted page changes if there are any, else every compiled page. If sources are pending, it ingests them first. |
| `npm run wiki:sync -- --dream-due` | Prints `dream: due — …` or `dream: not due — <n> of 5 captures …`. Reads only `log.md`; always exits 0. |
| `--root <dir>` | Works on another project directory. Accepted by `wiki-sync` and `wiki-lint`. |
| `node scripts/wiki-capture-queue.mjs` | Lists sessions that ended without a capture, then the `--dream-due` line. Report only. |
| `node scripts/wiki-capture-queue.mjs --prune` | Drops queue lines older than 30 days. Run it only when no Copilot session is open in this project, or a hook append can be lost. |

You can also call the scripts directly, for example `node scripts/wiki-sync.mjs --check`.

Environment variables:

| Variable | Default | Effect |
|---|---|---|
| `WIKI_SYNC_MODEL` | `claude-sonnet-5.5` | Model for the headless ingest. |
| `WIKI_AUDIT_MODEL` | `gpt-5.6-sol` | Model for `--audit`. Keep it from a different family than the ingest model. |
| `WIKI_HOOKS` | unset | `off` stops the session hooks from recording. |

## The bots

Two agentic workflows keep the wiki current without anyone remembering. Setup and troubleshooting: [workflows README](../.github/workflows/README.md).

| Workflow | Trigger | What you get |
|---|---|---|
| `wiki-check.yml` | push to `main`, PRs | Runs `wiki-lint` (fails the PR on a broken wiki), then a warning for each pending source. No agent, no tokens. |
| `wiki-capture-pr` | a PR merged into `main` | One draft PR, `[wiki] capture: pr-<n>`: pending sources ingested, plus what the merged PR taught. Skipped for PRs labelled `no-capture`, bot PRs, `wiki-bot/*` branches, forks, and PRs that only touch `docs/wiki/**`. |
| `wiki-maintain` | weekly (if scheduled), or dispatch | One draft PR, `[wiki] maintain: <date>`: remaining sources ingested, a second-model audit, then a dream. |

Both run on `main` and write only through their draft PR, labelled `wiki` and `no-capture`. A gate script, run in its own job from the base commit recorded before the agent started, checks the queued commit and blocks the PR if it touches disallowed paths, adds lint errors or leaves sources newly pending. You review the diff and merge. Merge bot drafts oldest first.

## Hooks and the capture queue

[`.github/hooks/wiki.json`](../.github/hooks/wiki.json) registers two Copilot CLI hooks that call [`scripts/wiki-hook.sh`](../scripts/wiki-hook.sh):

| Event | Records | Also |
|---|---|---|
| `sessionEnd` | one line in `.wiki-sync/capture-queue.jsonl` | nothing |
| `preCompact` | one line | prints a reminder to run `/wiki-curator capture` before compaction if the task changed the repo |

Each line is `{"ts", "event", "sessionId", "branch", "head"}`: the UTC time, the event, the session id, the branch and the first 7 characters of the HEAD commit. Nothing else: no prompt, no code, no output. The hook uses shell builtins only, has a 1-second timeout and always exits 0.

Capture writes its own `capture` line as a receipt (`sh scripts/wiki-hook.sh capture`). `node scripts/wiki-capture-queue.mjs` matches each session end with a capture receipt from the same session since that session's previous end. When a line has no session id, it falls back to branch plus commit, which can match the wrong session if two share a commit. Sessions that changed nothing are listed too: judge each one.

**Opt out:**

- `WIKI_HOOKS=off` in your shell stops `sessionEnd` and `preCompact` from recording. Capture receipts are still written.
- Copilot CLI's own user settings can disable one hook or all hooks, without editing the repo.
- To remove them for everyone, delete `.github/hooks/wiki.json`.

`wiki:sync` sets `WIKI_HOOKS=off` for its own headless run, so a sync never shows up as a missed capture.

## Copilot Memory

One home per fact. A lesson starts in `lessons.md`. Capture tags it `(memory-candidate)` with an `<a id="key"></a>` anchor only if it fits in one sentence of at most 200 characters, code, tests, config or fixtures show both the behaviour and the reason, it holds for anyone in the repo, and it records no human decision.

`/wiki-curator store-memories` moves tagged lessons to Copilot Memory:

1. It stops with `store-memories: unavailable — <reason>` if the session is headless, has no `store_memory` tool, the working tree is dirty, nothing is eligible, or a receipt is outstanding.
2. It pins the default branch, re-validates each candidate against it, and shows one numbered list: subject, `store` or `upvote`, the exact fact, the reason and the citations.
3. Only your literal reply `store <n>[, <m>…]` approves. Nothing is called before it.
4. Just before the first call, it creates a branch `wiki/store-memories-<date>-<n>`. On success it strikes the lesson as `moved to Copilot Memory (date)`; on an unclear result it marks `(memory: unknown <date>)` and never retries it; on an explicit error it leaves the line.
5. It appends a `capture | store-memories` entry to `log.md` with subjects and outcomes, never the fact text, and tells you to commit, push and merge the branch.

**The receipt** is that branch. Until it is merged into the default branch (and the local branch deleted), the next run stops and lists it. After a squash merge, delete the remote branch too. Run `store-memories` from one clone, by one person with write access: a run from another clone can't see an unpushed receipt. Memory can't be edited: to correct one, delete it in the repository's Copilot Memory settings, and fix the lesson with a normal capture.

## Config

`llm-wiki.config.json` at the project root. Every key is optional.

| Key | Default | Used for |
|---|---|---|
| `codeDirs` | `["src", "test", "scripts"]` | Where cited code symbols are looked up (`git grep -w`). Files here are never tracked as wiki sources: the agent reads code directly. |
| `contractDirs` | `[]` | Also searched for cited symbols (for example an API operation id). `components/schemas/<Name>` citations are checked only here, so only when this is set. |
| `featureDocs` | `{"dir": "docs/features", "names": ["design.md", "spec.md", "*-spec.md"]}` | Feature designs and specs that must have an index line (lint error otherwise). A name starting with `*` matches a suffix. |
| `reviewWorkflow` | `null` (off) | A workflow file name under `.github/workflows/` (for example `"review.yml"`) that the bots dispatch on their PR branch, like `ci.yml` and `wiki-check.yml`, when it declares `workflow_dispatch`. Use it for an automated PR review. |
| `commandParity` | `null` (off) | When set, lint checks that the check command under `## Verify` in `AGENTS.md` matches the CI job and the pre-commit script. Fields: `ciWorkflow` (default `.github/workflows/ci.yml`), `ciJob` (default `ci`), `preCommitScript` (default `pre-commit`; `null` skips the package.json check). |

Directories are repo-relative and may not contain `..`. Invalid JSON is an error.

## Troubleshooting

| You see | What to do |
|---|---|
| `feature design/spec not in docs/wiki/index.md → add one line for it` | Add one index line for that file. |
| `warn … pending ingest (changed)` or a Wiki check warning on your PR | A tracked source changed. Nothing to do: the capture bot ingests it after merge. |
| `source missing: <path>` after deleting a document | Run `npm run wiki:sync` before committing, so pages are re-cited or struck, then commit both together. |
| `docs/wiki/ has uncommitted changes. Commit or discard them first` | Commit or discard your wiki edits, then sync again. |
| `` `copilot` is not on PATH `` | Install GitHub Copilot CLI, or run only `--check`, `--record` and `--dream-due`, which need no model. |
| `wiki:lint failed after the run; its docs/wiki/ changes were discarded` | The run's diff is in `.wiki-sync/failed.diff`. Run `npm run wiki:sync` again. |
| `the agent changed files outside docs/wiki/` | Nothing was recorded. Inspect and revert those files, then sync again. |
| `uncited claim: …` | Add `(source: …)` to the line, or strike it. |
| `cited symbol not found: <symbol>` | The code was renamed or removed. Re-cite the claim or strike it. |
| `possible <kind> → remove it and rotate the credential` | Remove the value and rotate it. For a documented false positive, add `<!-- wiki-lint:allow-secret -->` on that line. |
| `index-first navigation is getting long` | Split pages by domain or add a search layer. See [design: Scale](design.md#scale). |
| `capture: nothing — <reason>` | The usual outcome. Capture keeps causes and reasons, not what the task produced. |
| `capture: unavailable — wiki scaffold missing` | `docs/wiki/SCHEMA.md` or `index.md` is missing. Reinstall. |
| `capture-queue: <n> session(s) ended without capture` | For each session that changed the repo, run `/wiki-curator capture` in a new session on that branch, or ignore it if nothing was worth keeping. |
| `store-memories: unavailable — …` with a `wiki/store-memories-*` branch | Merge that receipt branch (or reconcile it by hand), then delete it locally. |
| `log.md` conflict on GitHub between two PRs | Merge locally (`merge=union` keeps both sides), run `npm run wiki:sync -- --check --strict`, push, then merge. |
| No PR after a bot run | Read the `wiki_gate` job's `Verify the queued pull request` step: the gate prints why it refused. |
| A sync archived an open question nobody decided | Restore those lines with `git restore -p docs/wiki/open-questions.md docs/wiki/open-questions-archive.md`. An answer needs a named decider. |
