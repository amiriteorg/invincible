#!/usr/bin/env bash
# end-left.sh --gone <gates folder> | --in <folder>: ends, by PID, what the running user has left behind, and says each
# (fork/ultra/tests.sh). --gone: every process whose working folder was under a gate folder of <gates folder> that is no
# longer there (a gate's own folder goes once three newer ones are kept: ultra.yml), so a server an earlier gate's test
# left can't load this one. --in: every process whose working folder is under <folder>, once a gate's suites have all
# run, so nothing a test started outlives its gate. Never another user's process, never what runs this. TERM, then KILL
# five seconds on. Each line: "ended, left by <what>: <pid> <name>, in <folder>"; nothing at all where nothing was left.
set -euo pipefail
mode=${1:-} where=${2:-}
case "$mode" in --gone | --in) ;; *) echo "end-left.sh --gone <gates folder> | --in <folder>" >&2; exit 2 ;; esac
[ -n "$where" ] && [ "${where#/}" != "$where" ] || { echo "end-left.sh: $mode takes an absolute folder" >&2; exit 2; }
where=${where%/}
# What runs this, to 1 (left.sh's way): never ended.
mine=" " pid=$$
while [ -n "$pid" ]; do
  mine+="$pid "
  [ "$pid" -gt 1 ] || break
  pid=$(awk '/^PPid:/ {print $2}' "/proc/$pid/status" 2> /dev/null) || break
done
targets=()
while read -r pid name; do
  [[ $mine != *" $pid "* ]] || continue
  at=$(readlink "/proc/$pid/cwd" 2> /dev/null) || continue
  folder=${at% (deleted)}
  case "$mode" in
    --gone)
      case "$folder" in "$where"/*) ;; *) continue ;; esac
      gate=${folder#"$where"/}
      gate=${gate%%/*}
      [ ! -d "$where/$gate" ] || continue
      by="a gate whose folder is gone ($gate)"
      ;;
    --in)
      case "$folder" in "$where" | "$where"/*) ;; *) continue ;; esac
      by="this gate"
      ;;
  esac
  printf 'ended, left by %s: %s %s, in %s\n' "$by" "$pid" "$name" "$at"
  kill -TERM "$pid" 2> /dev/null || true
  targets+=("$pid")
done < <({ ps -u "$(id -un)" -o pid=,comm= || [ $? = 1 ]; })
[ "${#targets[@]}" -gt 0 ] || exit 0
for _ in 1 2 3 4 5 6 7 8 9 10; do
  alive=()
  for pid in "${targets[@]}"; do
    state=$(awk '/^State:/ {print $2}' "/proc/$pid/status" 2> /dev/null) || continue
    [ "$state" = Z ] || alive+=("$pid")
  done
  [ "${#alive[@]}" -gt 0 ] || exit 0
  targets=("${alive[@]}")
  sleep 0.5
done
for pid in "${targets[@]}"; do
  kill -KILL "$pid" 2> /dev/null || true
  echo "ended, at KILL: $pid"
done
