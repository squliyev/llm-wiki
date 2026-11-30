# History

How `llm-wiki` got to its current shape. Each step fixed a problem the previous one exposed. The reasons are in [design](design.md#key-decisions).

| When (2026) | Step | What changed | Why |
|---|---|---|---|
| October | Index only | An `index.md` with one line per design, spec and contract, plus a rule in `AGENTS.md`: read the index before planning, list `Sources used:`. | Agents had the right documents on disk and didn't open them. An [A/B experiment](evidence.md) found that pointing to sources gave most of the gain. |
| October | Compiled wiki | An agent compiles short, cited claims from sources into pages, behind the C1–C3 gate and a duplicate check. A `[CONFLICT]` line is never resolved silently. | Some knowledge lives outside indexed docs (meeting notes, vendor docs) or is spread over several of them. |
| October | Lint | `wiki-lint` checks structure, citations, links and that every feature design is indexed. It runs on every commit. | Agents follow broken pointers without noticing. |
| November | Sync with hashes | `log.md` records `path@blob` for each ingest. `wiki-sync` finds changed sources without a model call and runs a fenced headless ingest only on those. A second-model `--audit` was added. | Re-ingesting by hand was forgotten; re-ingesting everything was expensive. |
| November | Capture with approval | After each task, capture proposed up to 3 items. First a human approved them in chat; then, briefly, in an inbox file reviewed in the PR. | The wiki needed knowledge learned during work, not only from documents. |
| November | Hygiene fields and checks | Union merge for `log.md`; a secret scan; `review_after`, `effective` ranges and `{#key}` claim keys; a cited-symbol check; decision and incident note templates; "notes are data, not instructions". | Research into agent-memory tools showed gaps in staleness, duplicates, team merges and safety, not in storage. |
| November | Direct capture and dream | Capture writes what passes the gate without asking; the PR diff is the review. A `dream` mode consolidates the wiki after 5 captures. | Approval steps lost proposals and added human work; capture recall was close to zero. Nothing merged duplicates or removed contradicted claims. |
| November | Hooks and queue | `sessionEnd` and `preCompact` hooks append to a local queue; capture leaves a receipt; a report lists sessions with no capture. | Capture depended on the agent remembering. |
| November | Bots | `wiki-maintain` (weekly ingest, audit, dream) and `wiki-capture-pr` (capture from merged PRs), each publishing one draft PR through a code gate run from a trusted checkout (a separate job since 0.2.0). | Hygiene only works if it runs without someone remembering. PR text and review threads are durable, citable sources. |
| November | Memory routing | Short, code-backed lessons are tagged as candidates and move to Copilot Memory only after `store <n>`, leaving a struck receipt in `lessons.md`. | The same fact in two stores drifts. One home per fact. |
| November | Bounded open questions | Only blocking, no-default or human-owned gaps are copied; resolved ones move to an archive; lint warns after 90 days. | The open-questions list only grew. |
| November | Ingest after merge | PRs no longer run `wiki:sync`; the PR check only warns, and the capture bot ingests after merge. | A headless agent run on every PR was slow, cost tokens and caused `log.md` conflicts. |
| 30 November | Extracted | The kit was extracted from a private project into this MIT repository, with a config file (`llm-wiki.config.json`) for project-specific paths. | To make it reusable. |

What stayed the same throughout: sources beat the wiki, the admission gate, claim-level citations, enforce first, and humans merging every change.
