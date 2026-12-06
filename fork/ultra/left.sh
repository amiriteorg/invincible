#!/usr/bin/env bash
# left.sh [hours] [user]: what that user has left running for longer than that (6), and where, which says whose it is; never
# what runs this (in a gate, its runner). The user is the one running this, or root names one. Nothing is ended. What it
# was started with isn't said: it may name a key.
set -euo pipefail
hours=${1:-6} user=${2:-}
if [ -z "$user" ]; then
  [ "$(id -u)" != 0 ] || { echo "as root, give a user: left.sh [hours] <user>" >&2; exit 1; }
  user=$(id -un)
fi
id -u "$user" > /dev/null 2>&1 || { echo "no user $user" >&2; exit 1; }
# What runs this, to 1 and with it (a container's first process may be one); a parent that can't be read ends it.
mine=" " pid=$$
while [ -n "$pid" ]; do
  mine+="$pid "
  [ "$pid" -gt 1 ] || break
  pid=$(awk '/^PPid:/ {print $2}' "/proc/$pid/status" 2> /dev/null) || break
done
# ps finding none (its 1) is nothing left.
{ ps -u "$user" -o pid=,etimes=,comm= || [ $? = 1 ]; } | while read -r pid age name; do
  [ "$age" -gt $((hours * 3600)) ] && [[ $mine != *" $pid "* ]] || continue
  # A process may end while it is looked at.
  at=$(readlink "/proc/$pid/cwd" 2>/dev/null) || continue
  printf 'left running by %s: %s %s, %d h, in %s\n' "$user" "$pid" "$name" $((age / 3600)) "$at"
done
