# Workflows

| Workflow | Trigger | What it does |
|---|---|---|
| `ci.yml` | push to main, PR, dispatch | This repo's own lint, tests and shellcheck. Not part of the kit. |
| `wiki-check.yml` | push to main, PR, dispatch | Deterministic: runs wiki-lint (fails on a broken wiki), then lists sources not yet ingested (warning only). No agent, no tokens. |
| `wiki-capture-pr.md` → `.lock.yml` | PR merged into main | gh-aw agent: ingests pending sources, then runs `/wiki-curator capture` on the PR's text, threads and diff. |
| `wiki-maintain.md` → `.lock.yml` | weekly (when scheduled), dispatch | gh-aw agent: ingest, audit with a second model, then `/wiki-curator dream`. |

In this repository `wiki-maintain` runs on `workflow_dispatch` only, and `wiki-capture-pr` runs after each merged PR from this repository (fork PRs are skipped, so a maintainer dispatches `wiki-maintain` to ingest them). `install.sh` enables the weekly schedule in your project unless you pass `--no-schedule`.

## Wiki workflows

Both keep `docs/wiki/` up to date without anyone remembering to. They write only through one draft PR each, labelled `wiki` and `no-capture`. A human reviews the diff and merges.

```
wiki-maintain (weekly | dispatch)          wiki-capture-pr (PR merged into main)
        │                                           │ skip: no-capture label · bot author ·
        │                                           │       wiki-bot/* branch · fork · only docs/wiki/**
        ▼                                           ▼
  agent on main ── lint · check · ingest      agent on main ── read PR text, threads, files
                   audit (task sub-agent)                    ingest pending (skip open bot drafts)
                                                             /wiki-curator capture (no dream)
                   /wiki-curator dream
        │                                           │
        ▼                                           ▼
  gate (code): scripts/wiki-gate.sh <maintain|capture> from a clone of main made before the agent ran,
        checks the queued bundle itself: one tip based on main · only allowed paths ·
        no new lint errors · nothing newly pending (maintain: nothing pending)
        │ fail → no PR
        ▼
  safe_outputs: 1 draft PR, branch wiki-bot/…
        ▼
  checks job (code): PR is this repo → main, then dispatches ci.yml and wiki-check.yml
        on the branch, each only if it exists and declares workflow_dispatch
        (PRs opened with GITHUB_TOKEN start no workflows; dispatches do)
```

- **Why a separate clone:** the agent can write the workspace's `.git` (a hook or `core.fsmonitor` would run during any later `git` command), and could queue a commit and then reset. So the gate never runs `git` or `node` in the workspace. A pre-agent step clones `main` to `$RUNNER_TEMP/wiki-trusted`, outside the sandbox, and records its commit in `$RUNNER_TEMP/wiki-base`.
- **The gate script:** the post-step runs `bash "$T/scripts/wiki-gate.sh" <capture|maintain>` with `WIKI_GATE_TRUSTED` (the clone), `WIKI_GATE_BASE` (its commit) and `WIKI_GATE_OUT` (`/tmp/gh-aw`, where `safe_outputs` finds the bundle). The script comes from the clone of `main`, never from the agent's workspace. It fetches the exact bundle `safe_outputs` will apply into the clone, then runs `wiki-lint` and `wiki-sync --check` on the base and on the tip in two throwaway worktrees. Any non-zero exit fails the agent job and `safe_outputs` is skipped; a missing script or mode fails too (fail closed).
- **Paths:** maintain may change only `docs/wiki/**` (deletes included). Capture may change `docs/wiki/**`, add `docs/raw/decisions/*.md` notes (not `_template.md`) and add lines (a RESOLVE answer) to other `docs/**/*.md`; removing a line there, a binary edit, a delete or a non-`.md` file fails the gate. Renames count as a delete plus an add.
- **Pending sources:** PRs don't run `wiki:sync`, and the Wiki check only warns. Capture ingests what is pending after each merge, skipping a source an open `wiki-bot/*` draft already ingests; its gate fails only on sources newly pending at the tip. Maintain ingests everything left, and its gate fails if any remains (`--check --strict`). Merge bot drafts oldest first: `log.md`'s latest physical `Sources:` line wins.
- **Concurrency:** captures queue (`queue: max`) and run one at a time. Two open bot PRs can both append to `log.md`; union merge (`.gitattributes`) resolves local merges, but GitHub's web merge doesn't apply it, so the second PR may need a local rebase.
- **Allowlist:** Copilot CLI denies `node scripts/…` in this sandbox, so the agents run the scripts as package scripts (`npm run wiki:lint`, `npm run wiki:sync -- --check`). Copilot CLI matches npm by its subcommand, so the grant is `npm run:*`, which allows any package script. `install.sh` narrows it to `pnpm wiki:lint` and `pnpm wiki:sync` (or the yarn forms). Bun projects keep `npm run`: the CLI can only allow bun as a whole, `bun -e` included.
- **Not verified until merged:** GitHub registers new workflows from the default branch only, so the first dispatch and the first capture are the live tests.

## `.md` vs `.lock.yml`

GitHub Actions runs only the `.lock.yml`. The `.md` is the source, and the [gh-aw](https://github.github.com/gh-aw/) CLI compiles it:

```bash
gh extension install github/gh-aw
gh aw compile wiki-maintain wiki-capture-pr
git add .github/workflows/wiki-*.md .github/workflows/wiki-*.lock.yml
```

| You changed | Recompile? | What happens |
|---|---|---|
| Prompt text in the body | no | The lock imports the body at run time from the base branch |
| Frontmatter (triggers, permissions, tools, `safe-outputs`, steps, jobs) | **yes**: `gh aw compile`, commit both | A stale lock keeps running the old config; gh-aw flags the hash mismatch |
| `.lock.yml` by hand | never | Overwritten by the next compile |

## Setup in your repository

- Enable GitHub Actions and allow it to create pull requests (Settings → Actions → General).
- The agents use gh-aw's Copilot engine with `copilot-requests: write` (already declared); see the [gh-aw engine docs](https://github.github.com/gh-aw/) for what your account needs.
- Optionally make `Wiki check` a required check.

## Troubleshooting

| Symptom | Look at |
|---|---|
| No PR after a run | the agent job's `Verify the queued pull request` step: the gate prints why it refused |
| A capture failed | `gh run rerun <run-id>`, or let the next capture or maintain retry the pending sources |
| CI didn't start on a bot PR | the `checks` job log: a workflow without `workflow_dispatch` is skipped |
| `log.md` conflict between two bot PRs | merge the older first, then rebase the newer locally (union merge) |
