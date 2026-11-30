# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [0.1.0] - 2026-11-30
### Added
- `wiki-curator` skill for GitHub Copilot CLI: `ingest`, `capture`, `dream` and `lint`, with a three-part admission gate.
- `wiki-lint` (citations, index, dates, context checks) and `wiki-sync` (pending sources, headless ingest, `--record`, `--check`, `--dream-due`, `--audit`).
- Copilot CLI hooks that queue session ends for capture, with secret redaction.
- gh-aw bot workflows: `wiki-maintain` (scheduled sync and dream) and `wiki-capture-pr` (capture after a merged PR); `wiki-check` CI gate.
- `llm-wiki.config.json` for code dirs, contract dirs, feature docs and context-lint parity.
- `install.sh` with package-manager detection (npm, pnpm, yarn, bun), `--base`, `--reviewer`, `--no-schedule` and `--force`.

[0.1.0]: https://github.com/squliyev/llm-wiki/releases/tag/v0.1.0
