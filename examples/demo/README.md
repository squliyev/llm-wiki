# demo: a wiki for a tiny project

A ten-line date formatter with a filled-in wiki, to show what llm-wiki produces. `docs/wiki/` holds one compiled lesson that cites a decision note and the code symbol that enforces it.

Try it in a scratch repo:

```sh
cp -R examples/demo /tmp/demo && cd /tmp/demo && git init -q && git add -A && git commit -qm demo
/path/to/llm-wiki/install.sh .      # skips the demo's own index, log and config
node scripts/wiki-lint.mjs && node scripts/wiki-sync.mjs --check --strict
```
