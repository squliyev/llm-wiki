#!/bin/sh
# Hooks run synchronously (copilot-cli#3063) and must stay under 50 ms, so the hot path uses shell builtins
# and starts only `date`: no node, no jq, no network.
[ "$WIKI_HOOKS" = off ] && [ "$1" != capture ] && exit 0
exec 2>/dev/null
case $1 in session-end | pre-compact | capture) ;; *) exit 0 ;; esac
cd "${COPILOT_PROJECT_DIR:-.}" || exit 0

sid=
if [ "$1" != capture ]; then
  in=
  while IFS= read -r l || [ -n "$l" ]; do in="$in$l"; done
  # Only the key form `"sessionId": "<id>"` counts, so a string value "sessionId" can't match; a nested key still can.
  while :; do
    case $in in *'"sessionId"'*) in=${in#*\"sessionId\"} ;; *) break ;; esac
    v=${in#"${in%%[! 	]*}"}
    case $v in :*) ;; *) continue ;; esac
    v=${v#:} && v=${v#"${v%%[! 	]*}"}
    case $v in \"*\"*) v=${v#\"} && sid=${v%%\"*} ;; esac
    break
  done
fi
[ -n "$sid" ] || sid=$COPILOT_AGENT_SESSION_ID
case $sid in *[!A-Za-z0-9._-]*) sid= ;; esac

b='' sha=''
if [ -d .git ] && IFS= read -r ref <.git/HEAD; then
  case $ref in
    "ref: refs/heads/"*) b=${ref#ref: refs/heads/} && IFS= read -r sha <".git/refs/heads/$b" ;;
    *) b=HEAD sha=$ref ;;
  esac
fi
# Worktrees (.git is a file), packed refs and symbolic refs take the slower git path.
case $sha in '' | *[!0-9a-f]*) b=$(git rev-parse --abbrev-ref HEAD) sha=$(git rev-parse HEAD) ;; esac
# Always the first 7 characters, never core.abbrev, so both paths give the same head for matching.
h=
case $sha in ???????*) h=${sha%"${sha#???????}"} ;; esac
case $b in *[\"\\]*) b=$(printf '%s' "$b" | sed 's/[\\"]/\\&/g') ;; esac

mkdir -p .wiki-sync &&
  printf '{"ts":"%s","event":"%s","sessionId":"%s","branch":"%s","head":"%s"}\n' \
    "$(date -u +%FT%TZ)" "$1" "$sid" "$b" "$h" >>.wiki-sync/capture-queue.jsonl
if [ "$1" = pre-compact ]; then
  echo '{"type":"progress","message":"Run /wiki-curator capture before compaction if this task changed the repo."}'
fi
exit 0
