# Security policy

## Reporting a vulnerability
Please don't open a public issue. Use [GitHub private vulnerability reporting](https://github.com/squliyev/llm-wiki/security/advisories/new) or email samirquliyev@gmail.com with the details and steps to reproduce. You'll get a reply within a week.

## Scope
The kit runs on your machine and in your GitHub Actions. Reports that matter most:
- secrets or personal data escaping `scripts/wiki-redact.mjs` into the wiki, the capture queue or bot output;
- a source document or PR text that makes the bots act outside their allowlist or write outside `docs/wiki/`;
- `install.sh` writing outside the target directory.

Only the latest release is supported.
