# AGENTS.md

llm-wiki: a project wiki that coding agents (GitHub Copilot CLI first) maintain under strict rules, plus the scripts and GitHub Agentic Workflows that keep it true. Node 22, plain ES modules (`.mjs`, JSDoc-checked), npm, `node --test`, Biome.
Design and rationale: [docs/design.md](docs/design.md). User guide: [docs/guide.md](docs/guide.md).

## Project wiki

- Before planning, read [docs/wiki/index.md](docs/wiki/index.md) and the relevant linked documents and pages. In the plan, list `Sources used:`.
- Add or change compiled pages under `docs/wiki/` only with `/wiki-curator` or `npm run wiki:sync`.
- Don't run `npm run wiki:sync` after editing an index-linked document: after merge, `wiki-capture-pr` (or the weekly `wiki-maintain`) ingests it into a draft PR a human merges, and the Wiki check only warns. Run it before committing only when you delete a cited source (lint blocks that). Both bots only follow the default branch: on a branch that never merges into it, run `npm run wiki:sync` yourself after committing.
- After a task changes the repo and its verification passes, run `/wiki-curator capture` once before your final answer, even for a small change: the skill decides whether anything qualifies. Skip it only for wiki-curator or `wiki:sync` work. Put its one-line result in the report.

## Verify

- `npm run lint && npm test`. Both must pass. CI also runs shellcheck on `install.sh` and `scripts/*.sh`.

## Rules the code won't tell you

- The kit is what `kit.txt` lists; `install.sh` copies it into other repositories. Keep kit files project-neutral: no project names, people or private URLs, and examples that teach a rule without naming a real system.
- Kit prose and workflows say `npm run wiki:*`; `install.sh` rewrites it for pnpm, yarn or bun. Keep the commands as package scripts: the gh-aw sandbox denies `node scripts/…`.
- After changing the frontmatter of `.github/workflows/wiki-*.md`, run `gh aw compile wiki-maintain wiki-capture-pr` and commit the `.lock.yml` files with it.
- Biome doesn't format Markdown here: its Markdown formatter breaks the gh-aw frontmatter.
- No new runtime dependencies: the scripts use Node built-ins only.
- Comments explain only what the code can't: a reason, a workaround, an external limit.
- Commits carry no AI co-author trailers (see [CONTRIBUTING.md](CONTRIBUTING.md)).
