# llm-wiki

A small, git-native project wiki that coding agents keep current, built for **GitHub Copilot CLI**.

Agents forget between sessions, and a growing pile of notes goes stale. llm-wiki keeps only what the code and your always-loaded rules can't tell the next person or agent: decisions and their reasons, runtime traps, outside-system facts. Every claim cites its source; a linter checks the citations; bots keep the wiki in step with the sources.

- **Plain Markdown in your repo.** Reviewed in PRs, shared by the whole team through git, no server and no database.
- **Index first.** `docs/wiki/index.md` points the agent at your real documents; compiled pages hold only what the documents don't say plainly.
- **A strict gate.** The `wiki-curator` skill writes a claim only if it passes three tests (it prevents a repeated mistake, a human or the outside world decided it, and it's durable). "Nothing passes" is the usual answer.
- **Capture and dream.** After a task, `capture` records what was learned. Every few captures, `dream` merges duplicates, fixes dates and strikes contradicted claims, so the wiki stays short and true.
- **Checked, not trusted.** `wiki:lint` fails on missing sources, broken links and leaked secrets; `wiki:sync --check` lists sources that changed since they were ingested.

## Quick start

Requirements: Node 22+, git, a Node package manager, and [GitHub Copilot CLI](https://docs.github.com/copilot/how-tos/use-copilot-agents/use-copilot-cli). The bots also need [gh-aw](https://github.github.com/gh-aw/).

```sh
git clone https://github.com/squliyev/llm-wiki
./llm-wiki/install.sh path/to/your-project
```

Install at the repository root (subdirectory and monorepo installs are refused). The installer copies the files listed in [`kit.txt`](kit.txt), skips files that already exist, records the version and options in `.llm-wiki-version`, adapts commands to your package manager (npm, pnpm, yarn or bun, from the lockfile), adds `scripts/LICENSE.llm-wiki` (the MIT notice for the copied files) and prints the remaining steps: two `package.json` scripts, a section for your `AGENTS.md`, and `gh aw compile` for the bots.

| Option | Effect |
|---|---|
| `--upgrade` | Replace the kit code with this version, keeping the recorded options. Never touches `index.md`, `log.md` or `llm-wiki.config.json`. |
| `--force` | Overwrite kit code that already exists (same scaffold rule as `--upgrade`). |
| `--base <branch>` | Branch the bots follow and open PRs into (default `main`). |
| `--reviewer <user>` | GitHub user the bot PRs request a review from (default: none). |
| `--no-schedule` | Keep `wiki-maintain` manual-only instead of weekly. |

To upgrade, pull this repository and run `./llm-wiki/install.sh path/to/your-project --upgrade`, review the diff, then `gh aw compile wiki-maintain wiki-capture-pr`. The [guide](docs/guide.md#upgrade-and-uninstall) covers uninstalling.

Then list your source documents in `docs/wiki/index.md`, set `codeDirs` in `llm-wiki.config.json`, commit, and run `npm run wiki:sync` once.

## How you use it

| You run | What happens |
|---|---|
| `/wiki-curator ingest <doc>` | Proposes KEEP/DROP candidates from a document; writes after you approve. |
| `/wiki-curator capture` | After a verified task: writes up to three gated lessons or decision notes, no questions asked (the PR diff is the review). |
| `/wiki-curator dream` | Consolidates the wiki. Capture starts it on its own when one is due. |
| `npm run wiki:lint` | Mechanical checks; put it in your lint script. |
| `npm run wiki:sync` | Headless ingest of every pending source with Copilot CLI. `--check` lists them; `--audit` asks a second model whether claims match sources. |

Two bot workflows run it for you: `wiki-maintain` (weekly sync and dream, opens a PR) and `wiki-capture-pr` (capture after each merged PR). `wiki-check` runs `wiki-lint` on every PR (it fails on a broken wiki) and warns about sources not yet ingested.

## Docs
- [User guide](docs/guide.md): daily use, hooks, bots, configuration.
- [Design](docs/design.md): why it works this way, and the trade-offs.
- [Evidence](docs/evidence.md): the A/B experiment behind the design.
- [Comparison](docs/comparison.md): llm-wiki next to agent-memory tools.
- [History](docs/history.md) and [CHANGELOG](CHANGELOG.md).
- [Bot workflows](.github/workflows/README.md) and a worked [example](examples/demo/).

## Contributing
See [CONTRIBUTING.md](CONTRIBUTING.md). Security reports: [SECURITY.md](SECURITY.md).

## License
[MIT](LICENSE) © 2026 Samir Quliyev
