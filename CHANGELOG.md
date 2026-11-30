# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [0.2.0] - 2026-12-01
### Upgrading from 0.1.x
1. Pull this repository and run `./llm-wiki/install.sh path/to/your-project --upgrade`. Installs from 0.1.x have no `.llm-wiki-version`, so pass your original `--base`, `--reviewer` and `--no-schedule` options again.
2. Review `git diff`, then run `gh aw compile wiki-maintain wiki-capture-pr` and commit the lock files. The gate job only exists after recompiling.
3. Run your `wiki:lint` script. Fix new errors for cited files that no longer exist, and invalid `llm-wiki.config.json` keys. Move each trailing `{#key}` to the start of its claim as `- <a id="key"></a>…`: the old form warns in 0.2.x and stops working in 0.3.0.

### Security
- The publish gate runs in its own `wiki_gate` job on a fresh runner. Before, gh-aw's session-state copy ran on the agent's host after the agent, and it followed symlinks the agent could plant. This could let it overwrite files the gate relied on. The same gh-aw behaviour still reaches later host steps in the agent job, whose token is read-only (a test pins it): don't add `GH_AW_GITHUB_TOKEN` or `GH_AW_GITHUB_MCP_SERVER_TOKEN` secrets for these workflows. Reported upstream.
- Headless `wiki:sync` ingest no longer grants the agent any shell command. The script lints after the run and discards the run on new errors.
- `install.sh` refuses destinations that are symlinks or sit under a symlinked directory.
- Secret redaction in the session-end hooks covers prefixed GitHub tokens and JWT-shaped tokens.
- `release.yml` pins `actions/checkout` to a commit SHA.

### Changed (breaking)
- `kit.txt` is split into `[code]` and `[scaffold]`. `--force` and the new `--upgrade` overwrite code only, never `index.md`, `log.md` or `llm-wiki.config.json`.
- `install.sh` refuses a target that isn't the git toplevel (monorepo subdirectories), and validates `--base` as a branch name.
- Claim keys use a leading `<a id="key"></a>` anchor, which GitHub renders as a link target. A trailing `{#key}` is deprecated.
- `llm-wiki.config.json` is validated strictly: unknown keys, malformed `featureDocs` and `commandParity`, and absolute, `..` or empty dirs are errors. Dirs are normalised (`./src/` → `src`).
- `wiki-lint` errors when a claim cites a repo file that no longer exists: a bare path with a `/` and a file extension, or one under an existing top-level directory. Markdown links are checked per page, as before.
- `wiki-sync` refuses a `--root` or working directory that isn't the git toplevel. It exits 1 when it skipped a pending source with an unsafe path.

### Added
- `install.sh --upgrade` and a `.llm-wiki-version` file that records the version and install options.
- `scripts/wiki-dispatch.mjs`: the bots dispatch CI only when the full workflow file declares `workflow_dispatch` (block, list, flow-map and quoted forms). An API error fails loudly instead of counting as "no dispatch".
- Optional `reviewWorkflow` config, dispatched like CI on bot PRs.
- The installer prints a pre-commit hook snippet; no hook is installed for you.

### Fixed
- The bots install dependencies only when a lockfile exists, and the pnpm install keeps `--ignore-pnpmfile`.
- `wiki-check` checks out full history, so pending-source detection sees the recorded blobs.
- `sources: []` is valid on a page whose claims are all struck, at least one `source deleted (date)`.
- Uninstall instructions also remove the compiled `.lock.yml` workflows.
- No repo-wide `git grep` when no code or contract dirs exist.
- CRLF files lint and hash like LF files.
- Paths with spaces or non-ASCII characters survive wiki-sync's status parsing and its discard.

## [0.1.1] - 2026-11-30
### Fixed
- npm projects: the bot workflows and headless `wiki:sync` allowed `shell(npm run wiki:lint)`, which Copilot CLI never matches (it matches npm by subcommand), so the agents could not run the wiki scripts. The grant is now `shell(npm run:*)`; `install.sh` narrows it to per-script rules for pnpm and yarn.
- bun projects: agents run the scripts with `npm run`, because Copilot CLI can only allow bun as a whole.

## [0.1.0] - 2026-11-30
### Added
- `wiki-curator` skill for GitHub Copilot CLI: `ingest`, `capture`, `dream` and `lint`, with a three-part admission gate.
- `wiki-lint` (citations, index, dates, context checks) and `wiki-sync` (pending sources, headless ingest, `--record`, `--check`, `--dream-due`, `--audit`).
- Copilot CLI hooks that queue session ends for capture, with secret redaction.
- gh-aw bot workflows: `wiki-maintain` (scheduled sync and dream) and `wiki-capture-pr` (capture after a merged PR); `wiki-check` CI gate.
- `llm-wiki.config.json` for code dirs, contract dirs, feature docs and context-lint parity.
- `install.sh` with package-manager detection (npm, pnpm, yarn, bun), `--base`, `--reviewer`, `--no-schedule` and `--force`.

[0.2.0]: https://github.com/squliyev/llm-wiki/releases/tag/v0.2.0
[0.1.1]: https://github.com/squliyev/llm-wiki/releases/tag/v0.1.1
[0.1.0]: https://github.com/squliyev/llm-wiki/releases/tag/v0.1.0
