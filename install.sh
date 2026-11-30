#!/usr/bin/env bash
# Installs the llm-wiki kit into a project: ./install.sh <target> [options]
set -euo pipefail

usage() {
  cat <<'EOF'
usage: install.sh <target-dir> [--force] [--base <branch>] [--reviewer <user>] [--no-schedule]

  --force          overwrite kit files that already exist (default: skip them)
  --base <branch>  branch the wiki bots follow and open PRs into (default: main)
  --reviewer <u>   GitHub user the bot PRs request a review from (default: none)
  --no-schedule    keep wiki-maintain dispatch-only (default: weekly, Monday 05:00 UTC)
EOF
}

die() {
  echo "install.sh: $*" >&2
  exit 1
}

kit=$(cd "$(dirname "$0")" && pwd)
target=""
force=0
base=main
reviewer=""
schedule=1
while [ $# -gt 0 ]; do
  case "$1" in
  --force) force=1 ;;
  --base)
    [ $# -ge 2 ] || die "--base needs a branch"
    base=$2
    shift
    ;;
  --reviewer)
    [ $# -ge 2 ] || die "--reviewer needs a user"
    reviewer=$2
    shift
    ;;
  --no-schedule) schedule=0 ;;
  -h | --help)
    usage
    exit 0
    ;;
  -*) die "unknown option $1" ;;
  *)
    [ -z "$target" ] || die "one target only"
    target=$1
    ;;
  esac
  shift
done
[ -n "$target" ] || {
  usage >&2
  exit 2
}
[ -d "$target" ] || die "$target is not a directory"
target=$(cd "$target" && pwd)
[ "$target" != "$kit" ] || die "target is the kit itself"
# Values end up in YAML and in perl replacements, so allow only plain names.
[[ "$base" =~ ^[A-Za-z0-9._/-]+$ ]] || die "invalid --base: $base"
[ -z "$reviewer" ] || [[ "$reviewer" =~ ^[A-Za-z0-9-]+$ ]] || die "invalid --reviewer: $reviewer"
git -C "$target" rev-parse --git-dir >/dev/null 2>&1 || echo "warning: $target is not a git repository; the wiki scripts need one" >&2

if [ -f "$target/pnpm-lock.yaml" ]; then
  pm=pnpm
elif [ -f "$target/yarn.lock" ]; then
  pm=yarn
  if [ -f "$target/.yarnrc.yml" ] || grep -q '^__metadata:' "$target/yarn.lock"; then
    yarn_install="corepack enable && yarn install --immutable"
  else
    yarn_install="yarn install --frozen-lockfile --ignore-scripts"
  fi
elif [ -f "$target/bun.lock" ] || [ -f "$target/bun.lockb" ]; then
  pm=bun
else
  pm=npm
fi

# A symlinked destination or parent directory would make cp or >> write outside the target.
# Check every path before writing anything, so a refusal leaves the target untouched.
no_symlink() {
  local rel=$1 path=$target part
  local IFS=/
  for part in $rel; do
    path="$path/$part"
    [ ! -L "$path" ] || die "refusing to write through a symlink: ${path#"$target"/}"
  done
}
while read -r src dest || [ -n "$src" ]; do
  case "$src" in "" | \#*) continue ;; esac
  no_symlink "${dest:-$src}"
done <"$kit/kit.txt"
no_symlink .gitattributes
no_symlink .gitignore

written=()
skipped=()
while read -r src dest || [ -n "$src" ]; do
  case "$src" in "" | \#*) continue ;; esac
  dest=${dest:-$src}
  [ -f "$kit/$src" ] || die "kit file missing: $src"
  if [ -e "$target/$dest" ] && [ "$force" -eq 0 ]; then
    skipped+=("$dest")
    continue
  fi
  mkdir -p "$(dirname "$target/$dest")"
  cp "$kit/$src" "$target/$dest"
  written+=("$dest")
done <"$kit/kit.txt"

# Adapt only files written in this run; a skipped file is the project's own.
for f in "${written[@]+"${written[@]}"}"; do
  p="$target/$f"
  case "$f" in
  *.sh) chmod +x "$p" ;;
  esac
  case "$f" in
  .github/workflows/wiki-*.md | .github/workflows/wiki-check.yml)
    BASE="$base" perl -pi -e 's/\bmain\b/$ENV{BASE}/g' "$p"
    ;;
  esac
  case "$f" in
  .github/workflows/wiki-maintain.md | .github/workflows/wiki-capture-pr.md)
    if [ -n "$reviewer" ]; then
      REVIEWER="$reviewer" perl -pi -e 's/^(\s*)# reviewers: \[\] \(set by install\.sh --reviewer\)$/$1reviewers: [$ENV{REVIEWER}]/' "$p"
    fi
    if [ "$schedule" -eq 1 ]; then
      perl -pi -e 's/^  # schedule:$/  schedule:/; s/^  #   - cron: /    - cron: /' "$p"
    fi
    ;;
  esac
  case "$f" in
  .github/workflows/wiki-maintain.md | .github/workflows/wiki-capture-pr.md | .github/skills/*.md | docs/wiki/*.md)
    case "$pm" in
    pnpm)
      perl -pi -e 's/"npm run:\*"/"pnpm wiki:lint", "pnpm wiki:sync"/; s/npm run (wiki:\w+) -- /pnpm $1 /g; s/npm run (wiki:\w+)/pnpm $1/g; s/^(\s*run: )npm ci --ignore-scripts$/$1corepack enable && pnpm install --frozen-lockfile --ignore-scripts/' "$p"
      ;;
    yarn)
      YARN_INSTALL="$yarn_install" perl -pi -e 's/"npm run:\*"/"yarn wiki:lint", "yarn wiki:sync"/; s/npm run (wiki:\w+) -- /yarn $1 /g; s/npm run (wiki:\w+)/yarn $1/g; s/^(\s*run: )npm ci --ignore-scripts$/$1$ENV{YARN_INSTALL}/' "$p"
      ;;
    bun)
      # Agents keep `npm run wiki:*`: Copilot CLI can only allow bun as a whole (see runScript).
      perl -pi -e 's/^(\s*run: )npm ci --ignore-scripts$/$1bun install --frozen-lockfile --ignore-scripts/' "$p"
      ;;
    esac
    ;;
  esac
done

append_once() {
  local file=$1 line=$2
  if [ ! -f "$file" ] || ! grep -qxF "$line" "$file"; then
    if [ -s "$file" ] && [ -n "$(tail -c1 "$file")" ]; then echo >>"$file"; fi
    echo "$line" >>"$file"
    echo "  appended to ${file#"$target"/}: $line"
  fi
}

echo "llm-wiki → $target (package manager: $pm)"
for f in "${written[@]+"${written[@]}"}"; do echo "  wrote $f"; done
for f in "${skipped[@]+"${skipped[@]}"}"; do echo "  skipped $f (exists; --force overwrites)"; done
append_once "$target/.gitattributes" "docs/wiki/log.md merge=union text eol=lf"
append_once "$target/.gitignore" ".wiki-sync/"

case "$pm" in
npm) run="npm run" ;;
bun) run="bun run" ;;
*) run=$pm ;;
esac
cat <<EOF

Next steps:
1. Add to package.json "scripts":
     "wiki:lint": "node scripts/wiki-lint.mjs",
     "wiki:sync": "node scripts/wiki-sync.mjs"
   and run \`$run wiki:lint\` from your lint script, so CI and pre-commit enforce it.
2. Add this section to AGENTS.md (or your agent instructions file):

EOF
if [ "$pm" = npm ]; then
  sed 's/^/     /' "$kit/AGENTS.section.md"
else
  RUN="$run" perl -pe 's/npm run (wiki:\w+)/$ENV{RUN} $1/g; s/^/     /' "$kit/AGENTS.section.md"
fi
cat <<EOF

3. List your source documents in docs/wiki/index.md, set codeDirs/contractDirs in
   llm-wiki.config.json, then commit and run \`$run wiki:sync\` once to build the wiki.
4. Compile the bot workflows (https://github.github.com/gh-aw/):
     gh aw compile wiki-maintain wiki-capture-pr
   and commit the .md and .lock.yml files. Allow GitHub Actions to create pull requests.
5. The Copilot CLI hooks in .github/hooks/wiki.json record session ends for capture;
   see docs/guide.md in the llm-wiki repo to turn them off.
EOF
[ "$pm" != yarn ] || echo "note: yarn: the bot install step is \`$yarn_install\`; Yarn Berry runs lifecycle scripts there, so adjust it if you need them off." >&2
[ "$pm" != bun ] || echo "note: bun: add oven-sh/setup-bun to the bot workflows' pre-agent-steps before the install step." >&2
