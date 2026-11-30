#!/usr/bin/env bash
# Installs the llm-wiki kit into a project: ./install.sh <target> [options]
set -euo pipefail

usage() {
  cat <<'EOF'
usage: install.sh <target-dir> [--upgrade | --force] [--base <branch>] [--reviewer <user>] [--no-schedule]

  --upgrade        update an installed kit: overwrite the code files (scripts, skill, workflows,
                   schema, templates) and reuse the options recorded in .llm-wiki-version
  --force          overwrite code files that already exist (default: skip them)
                   Neither flag ever touches docs/wiki/index.md, log.md or llm-wiki.config.json.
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
upgrade=0
base=""
reviewer=""
reviewer_set=0
schedule=""
while [ $# -gt 0 ]; do
  case "$1" in
  --force) force=1 ;;
  --upgrade) upgrade=1 force=1 ;;
  --base)
    [ $# -ge 2 ] || die "--base needs a branch"
    base=$2
    shift
    ;;
  --reviewer)
    [ $# -ge 2 ] || die "--reviewer needs a user"
    reviewer=$2
    reviewer_set=1
    shift
    ;;
  --no-schedule) schedule=0 ;;
  --schedule) schedule=1 ;;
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
if top=$(git -C "$target" rev-parse --show-toplevel 2>/dev/null); then
  # The scripts, hooks and workflows all assume the wiki sits at the repository root.
  [ "$(cd "$top" && pwd -P)" = "$(cd "$target" && pwd -P)" ] ||
    die "$target is inside the repository $top; install at the repository root (subdirectory and monorepo installs are not supported)"
else
  echo "warning: $target is not a git repository; the wiki scripts need one" >&2
fi

stamp="$target/.llm-wiki-version"
version=$(sed -n 's/^  "version": "\(.*\)",$/\1/p' "$kit/package.json")
[ "$upgrade" -eq 0 ] || [ -f "$target/docs/wiki/SCHEMA.md" ] || die "no kit installed in $target; run without --upgrade"
# Any re-run (plain, --force or --upgrade) keeps the recorded options; the command line wins.
if [ -f "$stamp" ] && [ ! -L "$stamp" ]; then
  while IFS='=' read -r key value; do
    case "$key" in
    base) [ -n "$base" ] || base=$value ;;
    reviewer) [ "$reviewer_set" -eq 1 ] || reviewer=$value ;;
    schedule) [ -n "$schedule" ] || schedule=$value ;;
    esac
  done <"$stamp"
elif [ "$upgrade" -eq 1 ]; then
  echo "warning: no .llm-wiki-version (installed before 0.2.0): pass your original --base, --reviewer and --no-schedule again; defaults are --base main, no reviewer, weekly schedule" >&2
fi
base=${base:-main}
schedule=${schedule:-1}
[[ "$schedule" =~ ^[01]$ ]] || die "invalid schedule in .llm-wiki-version: $schedule"
# Values end up in YAML and in perl replacements, so allow only plain names.
if ! [[ "$base" =~ ^[A-Za-z0-9._/-]+$ ]] || ! git check-ref-format --branch "$base" >/dev/null 2>&1; then
  die "invalid --base: $base"
fi
[ -z "$reviewer" ] || [[ "$reviewer" =~ ^[A-Za-z0-9-]+$ ]] || die "invalid --reviewer: $reviewer"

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
case "$pm" in
pnpm) lock=pnpm-lock.yaml pm_install="corepack enable && pnpm install --frozen-lockfile --ignore-scripts --ignore-pnpmfile" ;;
yarn) lock=yarn.lock pm_install=$yarn_install ;;
bun) if [ -f "$target/bun.lock" ]; then lock=bun.lock; else lock=bun.lockb; fi
  pm_install="bun install --frozen-lockfile --ignore-scripts" ;;
*) lock=package-lock.json pm_install="npm ci --ignore-scripts" ;;
esac

# kit.txt: [code] files are the kit and --upgrade/--force replace them; [scaffold] files are the
# project's own from the first run on, so they are only ever created.
srcs=()
dests=()
kinds=()
section=""
while read -r src dest || [ -n "$src" ]; do
  case "$src" in
  "" | \#*) continue ;;
  "[code]" | "[scaffold]") section=$src && continue ;;
  esac
  [ -n "$section" ] || die "kit.txt: $src is outside a [code] or [scaffold] section"
  srcs+=("$src")
  dests+=("${dest:-$src}")
  kinds+=("$section")
done <"$kit/kit.txt"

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
for i in "${!srcs[@]}"; do
  [ -f "$kit/${srcs[$i]}" ] || die "kit file missing: ${srcs[$i]}"
  no_symlink "${dests[$i]}"
done
no_symlink .gitattributes
no_symlink .gitignore
no_symlink .llm-wiki-version

backup=$(mktemp -d)
trap 'rm -rf "$backup"' EXIT
written=()
skipped=()
for i in "${!srcs[@]}"; do
  src=${srcs[$i]} dest=${dests[$i]}
  if [ -e "$target/$dest" ]; then
    if [ "$force" -eq 0 ] || [ "${kinds[$i]}" = "[scaffold]" ]; then
      skipped+=("$dest")
      continue
    fi
    mkdir -p "$(dirname "$backup/$dest")"
    cp "$target/$dest" "$backup/$dest"
  fi
  mkdir -p "$(dirname "$target/$dest")"
  cp "$kit/$src" "$target/$dest"
  written+=("$dest")
done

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
      perl -pi -e 's/"npm run:\*"/"pnpm wiki:lint", "pnpm wiki:sync"/; s/npm run (wiki:\w+) -- /pnpm $1 /g; s/npm run (wiki:\w+)/pnpm $1/g' "$p"
      ;;
    yarn)
      perl -pi -e 's/"npm run:\*"/"yarn wiki:lint", "yarn wiki:sync"/; s/npm run (wiki:\w+) -- /yarn $1 /g; s/npm run (wiki:\w+)/yarn $1/g' "$p"
      ;;
    # bun: agents keep `npm run wiki:*`; Copilot CLI can only allow bun as a whole (see runScript).
    esac
    ;;
  esac
  case "$f" in
  .github/workflows/wiki-maintain.md | .github/workflows/wiki-capture-pr.md)
    LOCK="$lock" INSTALL="$pm_install" perl -pi -e 's/^(\s*run: if \[ -f )package-lock\.json( \]; then )npm ci --ignore-scripts(; else echo "No )package-lock\.json/$1$ENV{LOCK}$2$ENV{INSTALL}$3$ENV{LOCK}/' "$p"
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
for f in "${written[@]+"${written[@]}"}"; do
  if [ ! -e "$backup/$f" ]; then
    echo "  wrote $f"
  elif cmp -s "$backup/$f" "$target/$f"; then
    echo "  unchanged $f"
  else
    echo "  updated $f"
  fi
done
for f in "${skipped[@]+"${skipped[@]}"}"; do
  echo "  skipped $f (exists)"
done
printf 'version=%s\nbase=%s\nreviewer=%s\nschedule=%s\n' "$version" "$base" "$reviewer" "$schedule" >"$stamp"
echo "  recorded .llm-wiki-version ($version)"
append_once "$target/.gitattributes" "docs/wiki/log.md merge=union text eol=lf"
append_once "$target/.gitignore" ".wiki-sync/"

case "$pm" in
npm) run="npm run" ;;
bun) run="bun run" ;;
*) run=$pm ;;
esac
if [ "$upgrade" -eq 1 ]; then
  cat <<EOF

Upgraded to llm-wiki $version. Next:
1. Review \`git diff\`: local edits to the files listed as updated were replaced.
2. Recompile the bot workflows and commit the .md and .lock.yml files:
     gh aw compile wiki-maintain wiki-capture-pr
3. Read the CHANGELOG in the llm-wiki repo for steps this version needs.
EOF
  exit 0
fi
cat <<EOF

Next steps:
1. Add to package.json "scripts":
     "wiki:lint": "node scripts/wiki-lint.mjs",
     "wiki:sync": "node scripts/wiki-sync.mjs"
   and run \`$run wiki:lint\` from your lint script, so CI enforces it. Nothing installs a
   git hook; to block commits locally too, add \`node scripts/wiki-lint.mjs\` to your
   pre-commit hook (husky, lefthook or .git/hooks/pre-commit).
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
