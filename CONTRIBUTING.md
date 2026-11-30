# Contributing

Thanks for helping. Issues and pull requests are welcome.

## Before you open a PR
- Run `npm ci`, then `npm run lint && npm test`. Both must pass.
- Keep the kit generic: no project-, company- or product-specific names, paths or examples in kit files (see `kit.txt`).
- If you change `.github/workflows/wiki-*.md`, run `gh aw compile wiki-maintain wiki-capture-pr` and commit the `.lock.yml` files too.
- If you change what `install.sh` copies or rewrites, update `kit.txt` and `scripts/install.test.mjs`.
- No runtime dependencies: the scripts run on Node 22 with the standard library only.

## Commits
- Use [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `docs:` …).
- Commit under your own name. Don't add AI co-author trailers (`Co-authored-by:` for an assistant or bot); you are the author of what you submit, whatever tools you used.

## License
By contributing you agree that your contributions are licensed under the MIT License.
