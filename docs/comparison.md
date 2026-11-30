# Comparison with agent-memory tools

How `llm-wiki` relates to tools that give a coding agent memory across sessions. Facts about other tools come from their own READMEs and docs, as of 2026-11. They change fast: check each project before you rely on a claim here. We wrote `llm-wiki`, so read its row with that bias in mind.

## Short version

`llm-wiki` is not a memory store. It is a small, reviewed wiki in git for **project knowledge a team must agree on**: decisions and their reasons, runtime traps, conflicts and open questions. Most memory tools optimize for recall (remember everything, search it later). `llm-wiki` optimizes for precision (admit little, cite everything, let humans merge it). They solve different problems and combine well.

## Overview

| Tool | What it is | Source of truth | License (as of 2026-11) |
|---|---|---|---|
| **llm-wiki** | A curator skill, scripts and bots that keep a markdown wiki in git | Markdown files in the repo, reviewed in PRs | MIT |
| [Copilot Memory](https://docs.github.com/en/copilot/concepts/prompting-and-context/copilot-memory) | GitHub's built-in store of repository facts and user preferences | GitHub, outside the repo | GitHub service |
| [Basic Memory](https://github.com/basicmachines-co/basic-memory) | An MCP server over plain markdown notes, with capture, reflect and defrag skills | Markdown files, plus a local search index | AGPL-3.0 |
| [Engram](https://github.com/Gentleman-Programming/engram) | One Go binary with CLI, MCP server and terminal UI | A local SQLite database with full-text search | MIT |
| [Hindsight](https://github.com/vectorize-io/hindsight) | A memory server with `retain`, `recall` and `reflect`, per-bank MCP endpoints | A server database (Postgres) | MIT |
| [Mem0](https://github.com/mem0ai/mem0) | A memory layer as a library, self-hosted server or cloud | A vector store (Postgres with pgvector when self-hosted) | Apache-2.0 |
| [claude-mem](https://github.com/thedotmack/claude-mem) | A second agent takes notes while you work and injects them at the next session | A local worker and database | Apache-2.0 |
| [Graphify](https://github.com/Graphify-Labs/graphify) | A code-structure graph built from parsing. Not memory. | A generated graph file | See its repository |

## On the same criteria

The criteria: **elegance** (clean, human-readable, doesn't clutter prompts), **team scale** (about ten engineers share it without drift or merge fights), **power** (what it stores and how it retrieves), **speed** (latency in a session), **simplicity** (setup and upkeep), **hygiene** (handles stale facts, duplicates, contradictions, consolidation) and **Copilot CLI fit** (works in GitHub Copilot CLI today). Descriptions, not scores.

| Tool | Elegance | Team scale | Power | Speed | Simplicity | Hygiene | Copilot CLI fit |
|---|---|---|---|---|---|---|---|
| **llm-wiki** | One index, one log, one gate, plain markdown | Strong: PR review, CI checks, no local database. `log.md` needs union merge. | Low by design: no search, no embeddings, small | File reads only | Node scripts, no server | Hash freshness, lint, symbol check, review dates, second-model audit, scheduled dream | Native: `AGENTS.md`, skills, hooks, headless `copilot`, gh-aw bots |
| Copilot Memory | Short facts with citations | Shared per repository; written by agents, not reviewed | Low: facts under 200 characters | Built in | Zero setup | Citations checked against the branch before use; facts expire | Native |
| Basic Memory | Markdown, frontmatter, wikilinks | Files work with git, but sync is manual; its cloud plan was personal | Full-text plus vector search | Local | One Python service | The best-designed capture, reflect and defrag skills we found; dated validity ranges | Generic MCP; Copilot CLI not in its documented clients |
| Engram | Stable `topic_key` per memory | Exported chunks committed to git; each machine imports them, so local databases can drift | Full-text search | Fast, local | One binary | `topic_key` upserts, `review_after` and `expires_at`, conflict listing | Generic MCP; its setup command targets VS Code |
| Hindsight | Separates facts, experiences and consolidated observations | Strongest for teams: one central server | High | A network call | Docker, Postgres and an LLM provider | Background consolidation; optional redaction of secrets and personal data | Documented coding-agent integration that lists Copilot CLI |
| Mem0 | A library for apps | A shared server is possible | Vector search | A network call | Self-hosting needs a database | Its extraction was add-only, so stale facts accumulate | Generic MCP; agents often forget to call search |
| claude-mem | Automatic session notes | Personal | Session history and search | Local | A local worker and extra model spend | Some, through its note-taker | Its README states search only for Copilot CLI: no capture |
| Graphify | A graph of the code | Generated, so nothing to merge | Answers "what calls X", not "what did we decide" | Fast | One CLI | Rebuilt from code | Has a Copilot install target |

## What we borrowed

`llm-wiki` reuses ideas from these tools in its own form:

| Idea | From | In llm-wiki |
|---|---|---|
| Stable keys so a re-save updates instead of duplicating | Engram `topic_key` | `<a id="key">` anchors on claims |
| Review dates and expiry | Engram, Copilot Memory | `review_after`, `(effective: A..B)`, 90-day open-question warning |
| Plan-first consolidation, lossless fixes, conservative deletes | Basic Memory reflect and defrag | `dream` |
| Capture from merged PRs | Basic Memory CI capture | `wiki-capture-pr` |
| A pre-compaction nudge | Basic Memory hooks | `preCompact` hook |
| Recalled notes are data, not instructions | Basic Memory and others | Rule in the skill and every headless prompt |
| Scrub secrets before storing | Hindsight memory defense | Secret scan in `wiki-lint` |
| Citations checked against current code | Copilot Memory | Cited-symbol check in `wiki-lint` |

What we did not borrow: **the chat as a source.** Memory tools that capture from the conversation get high recall, but a claim then rests on what someone said in a session. `llm-wiki` turns a session decision into a decision note (who, when, why) and cites that.

## When to use which

| Your situation | Use |
|---|---|
| One repo, a team, decisions should be reviewed like code | `llm-wiki`, plus Copilot Memory |
| Short, code-backed facts every Copilot session should know, with zero setup | Copilot Memory |
| Solo, want the agent to remember across sessions, no infrastructure | Engram or Basic Memory |
| A central team memory across many repos and agents, and you can run a server and an LLM provider | Hindsight |
| Memory inside an app you are building | Mem0 |
| "What calls X?", "what breaks if I change Y?" | A code graph such as Graphify. Not memory. |
| Search over a large folder of notes | A markdown search tool or Basic Memory over the same files |

## How they combine

A practical stack for a team repository:

- **Always-loaded rules** (`AGENTS.md`, `.github/instructions/`): what every task needs. `llm-wiki` proposes these as PROMOTE lines; a human edits them.
- **`llm-wiki`**: decisions and their reasons, traps, conflicts, open questions. Reviewed in PRs.
- **Copilot Memory**: short, code-backed lessons that `store-memories` moved there after `store <n>`. Each fact has one home: a moved lesson is struck in the wiki.
- **A code graph** (for example Graphify): structure questions. It shows how the code is built, not why.
- **A search layer**, only when the wiki outgrows index-first navigation (about 150 index lines; see [design: Scale](design.md#scale)). Keep the markdown as the source of truth.

The boundaries matter more than the tools: one home per fact, rules that must always hold go in always-loaded files or checks, and the source documents stay the truth.

## When to revisit

Look again at a memory server when:

- the wiki outgrows the index and splitting by domain isn't enough;
- Copilot CLI runs hooks asynchronously, which would make hook-based capture cheap;
- a markdown-based tool such as Basic Memory documents Copilot CLI support for its hooks;
- your organization runs a shared LLM service that a team memory server could use.
