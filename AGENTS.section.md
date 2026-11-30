## Project wiki

- Before planning, read [docs/wiki/index.md](docs/wiki/index.md) and the relevant linked documents and pages. In the plan, list `Sources used:`.
- Add or change compiled pages under `docs/wiki/` only with `/wiki-curator` or `npm run wiki:sync`.
- Don't run `npm run wiki:sync` after editing an index-linked document: after merge, `wiki-capture-pr` (or the weekly `wiki-maintain`) ingests it into a draft PR a human merges, and the Wiki check only warns. Run it before committing only when you delete a cited source (lint blocks that). Both bots only follow the default branch: on a branch that never merges into it, run `npm run wiki:sync` yourself after committing.
- After a task changes the repo and its verification passes, run `/wiki-curator capture` once before your final answer, even for a small change: the skill decides whether anything qualifies. Skip it only for wiki-curator or `wiki:sync` work. Put its one-line result in the report.
