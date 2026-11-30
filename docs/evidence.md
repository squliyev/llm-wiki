# Evidence

A short summary of the one controlled experiment behind `llm-wiki`. It was run on a private project before the extraction; no project data is reproduced here. The design choices it supports are in [design](design.md).

## Question

All agents have the same human knowledge on disk, as a raw notes file. Does **compiling** that knowledge into a wiki help an agent implement a feature better than having it raw? And is an **index** that points to the sources enough on its own?

## Setup

- **Service:** a small read-only HTTP service with seeded in-memory data, an OpenAPI contract, an architecture doc and an `AGENTS.md`.
- **Tasks:** two small features on that service: a list endpoint (23 hidden tests) and a summary endpoint (19 hidden tests).
- **Hidden traps:** a raw design-review notes file held the human decisions. Some decisions were not in the contract or the code, for example:
  - a boolean query parameter is strict: any value other than `true` or `false` must return 400;
  - the example counts in the contract are not the seed data;
  - the summary ignores a status filter.
- **Arms** (identical prompts; same agent model in plan mode; same reviewer model; same graders):

  | Arm | What the agent had |
  |---|---|
  | A: raw | The docs and the raw notes file, with no pointer to the notes |
  | I: index only | A, plus a topic-only `index.md` linking the sources and a two-line read rule in `AGENTS.md` |
  | W: full wiki | A, plus a compiled wiki (11 claims and 2 open questions from one ingest, audited by a second model, then frozen) and the same read rule |

- **Reviewer:** a second model reviewed each first plan against a fixed checklist and answered APPROVE or CHANGES.
- **Size:** 5 runs per arm per task, 30 scored runs, interleaved and rotated. The protocol and its decision rule were written down before any scored run. Harness fixes found in dry runs applied to every arm.
- **Gate test:** separately, the curator skill classified 20 labelled KEEP/DROP candidates three times.

## Results

| Measure | A: raw | I: index only | W: full wiki |
|---|---|---|---|
| First plan needed correction | 5 of 10 runs | 1 of 10 | 0 of 10 |
| First-pass acceptance | 10 of 10 | 10 of 10 | 10 of 10 |
| Final acceptance | 9 of 10 ¹ | 10 of 10 | 10 of 10 |
| Hidden tests failed | 0 | 0 | 0 |
| Judge score (median of task medians) | about 91% | about 90% | about 92% |
| Agent cost vs A (median) | baseline | about equal or lower | +19% on one task, −5% on the other |
| Read the raw notes before writing code | 0 of 10 | 10 of 10 | 1 of 10 (read its wiki page instead, 10 of 10) |

¹ One raw-arm run failed final grading on an unrelated existing test suite that also failed intermittently with the feature present. Excluding it changes no conclusion.

Every correction in the raw arm was a fact stated in the notes: the strict boolean (4 runs), the contract examples (3 runs, some runs had more than one) and the ignored status filter (1 run).

**Capture:** after each run in the full-wiki arm, capture wrote nothing in 10 of 10 runs. That was the expected result: both features re-verified known rules, and the gate dropped duplicates, code summaries and one-run numbers.

**Gate test:** 19/20, 20/20 and 20/20. The one miss dropped a synthetic external fact because its cited source didn't exist, a cautious and defensible answer.

## What it showed

- **Pointing beats not pointing.** The raw arm had the notes on disk and never opened them. The index plus a read rule made the agent open them every time. That alone removed almost all plan corrections.
- **Compiling did not beat pointing at this size.** With one notes file and 11 claims, the index and the full wiki were within one run of each other. By the pre-registered rule, the result was "ship the index only".
- **The gain is narrow.** Code quality was the same in every arm, because the reviewer caught the same facts. What the notes saved was review corrections: someone who doesn't know the rule doesn't have to catch it.
- **The wiki pays off only when human decisions exist in raw material.** The traps were decisions written in notes that no indexed document stated. Without such notes, there is nothing to point to or compile.
- **The gate holds.** It rejected noise consistently, both in the gate test and in live captures.

Hence `llm-wiki`'s advice: start with the index and the read rule; compile pages only when knowledge is scattered across sources, lives outside indexed documents, or contradicts itself.

## Limits

- **Small sample:** one service, one agent model, two small tasks, 5 runs per cell.
- **Partial blinding:** the reviewer could see `Sources used: docs/wiki` in the index and wiki arms' plans.
- **Convergence:** the reviewer's checklist held the same decisions as the notes, so every arm converged after correction. The wiki could only show up in first-plan corrections, first-pass results and cost.
- **Frozen wiki:** drift, maintenance cost, capture recall over time, the dream and the bots were not measured. They were built after this experiment.
- **Not tested:** a one-line pointer to the notes in `AGENTS.md`, with no index. At this size it may be enough.
- **Copilot Memory routing** was not measured either: whether a stored lesson actually changes what the agent does is still an open question.
