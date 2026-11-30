#!/usr/bin/env bash
# The publish gate of wiki-capture-pr and wiki-maintain: code, not the model, decides whether the
# queued pull request is opened. The wiki_gate job runs it on a fresh runner, from a checkout of the base:
#   WIKI_GATE_TRUSTED=<clone> WIKI_GATE_BASE=<sha> bash "<clone>/scripts/wiki-gate.sh" <capture|maintain>
# WIKI_GATE_OUT (default /tmp/gh-aw) holds the aw-*.bundle and aw-*.patch safe_outputs will apply.
# Exit 0 means publish (or nothing queued); anything else blocks the PR.
# Kept bash 3.2 compatible so the tests run on macOS.
set -euo pipefail
shopt -s nullglob

# Paths and tool output in an ::error:: line must not start a new workflow command.
oneline() { printf '%s' "$*" | tr '\n' ' ' | sed 's/::/: :/g' | cut -c1-2000; }

usage() {
  echo "usage: wiki-gate.sh <capture|maintain>" >&2
  exit 2
}
[ $# -eq 1 ] || usage
mode=$1
case "$mode" in
  capture | maintain) ;;
  *) usage ;;
esac

T=${WIKI_GATE_TRUSTED:?WIKI_GATE_TRUSTED must name the trusted checkout}
base=${WIKI_GATE_BASE:?WIKI_GATE_BASE must name the base commit}
out_dir=${WIKI_GATE_OUT:-/tmp/gh-aw}

# The agent can write ~/.config, so ignore global and system git config and force hooks off, for node's git calls too.
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
unset GIT_CONFIG_PARAMETERS GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES
export GIT_CONFIG_COUNT=4 GIT_CONFIG_KEY_3=core.quotePath GIT_CONFIG_VALUE_3=false \
  GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0=/dev/null \
  GIT_CONFIG_KEY_1=core.fsmonitor GIT_CONFIG_VALUE_1=false GIT_CONFIG_KEY_2=core.attributesFile GIT_CONFIG_VALUE_2=/dev/null

# safe_outputs applies aw-*.bundle if present, else the .patch; check exactly what it will apply.
bundles=("$out_dir"/aw-*.bundle)
patches=("$out_dir"/aw-*.patch)
if [ ${#bundles[@]} -eq 0 ] && [ ${#patches[@]} -eq 0 ]; then
  echo "No pull request queued; nothing to publish."
  exit 0
fi
# safe_outputs looks the bundle up by the queued branch, so one bundle and its own patch, nothing else.
if [ ${#bundles[@]} -ne 1 ] || [ ${#patches[@]} -ne 1 ] || [ "${bundles[0]%.bundle}" != "${patches[0]%.patch}" ]; then
  echo "::error::Expected one bundle and its patch, found: ${bundles[*]-} ${patches[*]-}"
  exit 1
fi
bundle=${bundles[0]}

cd "$T"
base=$(git rev-parse --verify -q "$base^{commit}") || { echo "::error::Base $WIKI_GATE_BASE is not a commit in $T."; exit 1; }
git bundle verify -q "$bundle"
heads=$(git bundle list-heads "$bundle")
if [ "$(cut -d' ' -f1 <<<"$heads" | sort -u | wc -l)" -ne 1 ]; then
  echo "::error::The bundle must hold exactly one commit tip: $(oneline "$heads")"
  exit 1
fi
git fetch -q --no-tags "$bundle" "+$(head -n1 <<<"$heads" | cut -d' ' -f2):refs/wiki/tip"
tip=$(git rev-parse refs/wiki/tip)
git merge-base --is-ancestor "$base" "$tip" || { echo "::error::The bundle is not based on $base."; exit 1; }

bad=""
# A symlink under docs/wiki/ would pass the path check yet point anywhere when later read.
links=$(git diff --raw --no-renames "$base" "$tip")
links=$(printf '%s\n' "$links" | awk '$2 == "120000" { sub(/^[^\t]*\t/, ""); print }')
[ -z "$links" ] || bad=" $(printf '%s\n' "$links" | sed 's/$/(symlink)/')"
# Each diff is a plain assignment so a git failure exits under set -e; piped into grep or read
# through `< <(…)`, it would look like an empty diff and publish.
if [ "$mode" = maintain ]; then
  changed=$(git diff --name-only --no-renames "$base" "$tip")
  outside=$(printf '%s\n' "$changed" | grep -v -e '^docs/wiki/' -e '^$' || true)
  [ -z "$outside" ] || bad=" $outside"
else
  changed=$(git diff --name-status --no-renames "$base" "$tip")
  # docs/wiki/: any change. docs/raw/decisions/: new notes only. Other docs (any depth, as `*`
  # matches `/` in case): RESOLVE answers only, so lines may be added but none removed.
  # The status is one letter (--no-renames): `?:`, not `*:`, since a path may contain ':docs/wiki/'.
  while IFS=$'\t' read -r status path; do
    [ -n "$status" ] || continue
    case "$status:$path" in
      ?:docs/wiki/*) ;;
      ?:docs/raw/decisions/_template.md) bad="$bad $path" ;;
      A:docs/raw/decisions/*.md) ;;
      M:docs/*.md)
        removed=$(git diff --numstat "$base" "$tip" -- "$path" | cut -f2)
        [ "$removed" = "0" ] || bad="$bad $path(removes-lines)" ;;
      *) bad="$bad $path($status)" ;;
    esac
  done <<<"$changed"
fi
if [ -n "$bad" ]; then
  if [ "$mode" = maintain ]; then
    echo "::error::The pull request changes files outside docs/wiki/:$(oneline "$bad")"
  else
    echo "::error::The pull request changes files capture may not change:$(oneline "$bad")"
  fi
  exit 1
fi

# Lint and sync run in their own worktrees, so the clone's working tree, which holds this script, never changes.
work=$(mktemp -d "$T.gate.XXXXXX")
cleanup() {
  git -C "$T" worktree remove --force "$work/base" >/dev/null 2>&1 || true
  git -C "$T" worktree remove --force "$work/tip" >/dev/null 2>&1 || true
  rm -rf "$work"
  git -C "$T" worktree prune >/dev/null 2>&1 || true
}
trap cleanup EXIT
git worktree add -q --detach "$work/base" "$base"
git worktree add -q --detach "$work/tip" "$tip"

# Lint errors and (capture) pending sources already on the base are not this run's fault.
lint_errors() {
  local out
  out=$(cd "$1" || exit 0; node scripts/wiki-lint.mjs 2>&1) || true
  grep -q '^wiki:lint: ' <<<"$out" || { echo "::error::wiki:lint did not finish: $(oneline "$(head -n1 <<<"$out")")" >&2; return 1; }
  grep '^error ' <<<"$out" | sed -E 's/:[0-9]+:/:/' | sort || true
}
pending() {
  local out
  out=$(cd "$1" || exit 0; node scripts/wiki-sync.mjs --check 2>&1) || true
  grep -q '^wiki:sync: ' <<<"$out" || { echo "::error::wiki:sync --check did not finish: $(oneline "$(head -n1 <<<"$out")")" >&2; return 1; }
  grep '^pending ' <<<"$out" | sort || true
}

lint_before=$(lint_errors "$work/base")
lint_after=$(lint_errors "$work/tip")
added=$(comm -13 <(printf '%s\n' "$lint_before") <(printf '%s\n' "$lint_after") | sed '/^$/d')
if [ -n "$added" ]; then
  echo "::error::New wiki:lint errors: $(oneline "$added")"
  exit 1
fi

if [ "$mode" = maintain ]; then
  (cd "$work/tip" && node scripts/wiki-sync.mjs --check --strict)
else
  # Sources pending before the run stay pending (the skill leaves them for the next sync); none may be new.
  pending_before=$(pending "$work/base")
  pending_after=$(pending "$work/tip")
  new_pending=$(comm -13 <(printf '%s\n' "$pending_before") <(printf '%s\n' "$pending_after") | sed '/^$/d')
  if [ -n "$new_pending" ]; then
    echo "::error::Sources this run changed but didn't record: $(oneline "$new_pending")"
    exit 1
  fi
fi
echo "wiki-gate ($mode): $tip passes; safe_outputs may open the pull request."
