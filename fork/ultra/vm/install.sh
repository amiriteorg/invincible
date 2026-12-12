#!/usr/bin/env bash
# Installs a zone microVM's root files from this folder, a root-owned copy of fork/ultra/vm/ at a main commit, into
# /usr/local/lib/invz/vm (INVZ_VM_LIB in tests), as root: the broker, the supervisor its VMs mount (sv.py), the client
# the server runs for a routed agent (client.py), git's remote helper beside it (git-remote-invz) and unroute.py. Each
# is swapped in whole, and their sha256s printed as installed and kept beside them (installed.sha256). setup.sh runs
# it; run it alone after a change to them.
# Each file already installed must be the one the last install kept the sum of, one a file of known sums names
# ("<sha256>  <name>" a line, root's alone), or the new one, or nothing is installed: one changed by anything else has
# drifted. Where no install kept sums, as before this one, a file of the sums installed is named.
#   install.sh [<known sums>]
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "install.sh: as root" >&2; exit 1; }
HERE=$(cd "$(dirname "$0")" && pwd -P)
DEST=${INVZ_VM_LIB:-/usr/local/lib/invz/vm}
FILES="broker.py:644 sv.py:644 client.py:644 unroute.py:644 git-remote-invz:755"
KEPT="$DEST/installed.sha256"
# Root's alone, so no other user can change a file between its check and its copy.
untrusted() { [ "$(stat -c %u "$1")" != 0 ] || [ $((8#$(stat -c %a "$1") & 8#022)) != 0 ]; }
# And each folder above it root's, written by no one else but a sticky one, whose entries only their owners move: no
# other user can swap it, or a folder on its way, for another between its check and its read.
above() {
  local at=$1 mode
  while [ "$at" != / ]; do
    at=$(dirname "$at")
    mode=$((8#$(stat -c %a "$at")))
    if [ "$(stat -c %u "$at")" != 0 ] || { [ $((mode & 8#022)) != 0 ] && [ $((mode & 8#1000)) = 0 ]; }; then
      echo "install.sh: $at, above $1, isn't a folder of root's that no one else can write" >&2
      exit 1
    fi
  done
}
if untrusted "$HERE"; then
  echo "install.sh: $HERE isn't a folder of root's alone" >&2
  exit 1
fi
above "$HERE"
for entry in $FILES; do
  name=${entry%%:*}
  if [ -L "$HERE/$name" ] || [ ! -f "$HERE/$name" ] || untrusted "$HERE/$name"; then
    echo "install.sh: $HERE/$name isn't a file of root's alone" >&2
    exit 1
  fi
done
KNOWN=${1:-}
sums() { ! [ -L "$1" ] && [ -f "$1" ] && ! untrusted "$1"; }
if [ -n "$KNOWN" ]; then
  # Its folder resolved first, and each one on its way checked, then the file there: the one checked is the one read,
  # whatever a link on the way named meanwhile.
  folder=$(cd "$(dirname "$KNOWN")" 2> /dev/null && pwd -P) || folder=
  KNOWN="$folder/$(basename "$KNOWN")"
  [ -z "$folder" ] || above "$KNOWN"
  if [ -z "$folder" ] || ! sums "$KNOWN"; then
    echo "install.sh: $1 isn't a file of root's alone" >&2
    exit 1
  fi
fi
if { [ -e "$KEPT" ] || [ -L "$KEPT" ]; } && ! sums "$KEPT"; then
  echo "install.sh: $KEPT isn't a file of root's alone" >&2
  exit 1
fi
known() {
  { [ -n "$KNOWN" ] && grep -qxF "$1  $2" "$KNOWN"; } || { [ -f "$KEPT" ] && grep -qxF "$1  $2" "$KEPT"; }
}
for entry in $FILES; do
  name=${entry%%:*}
  if [ -L "$DEST/$name" ]; then
    echo "install.sh: $DEST/$name is a link" >&2
    exit 1
  fi
  [ -e "$DEST/$name" ] || continue
  now=$(sha256sum < "$DEST/$name" | cut -d " " -f 1)
  [ "$now" = "$(sha256sum < "$HERE/$name" | cut -d " " -f 1)" ] && continue
  if ! known "$now" "$name"; then
    echo "install.sh: $DEST/$name has drifted: its sum, $now, is neither a known one nor the new one" >&2
    exit 1
  fi
done
install -d -m 755 -o root -g root "$DEST"
# All five staged beside their places and synced before any is swapped in: one that can't be leaves what's installed
# as it was, and nothing beside it.
trap 'for entry in $FILES; do rm -f "$DEST/.${entry%%:*}.new"; done; rm -f "$DEST/.installed.sha256.new"' EXIT
staged=()
for entry in $FILES; do
  name=${entry%%:*}
  install -m "${entry#*:}" -o root -g root "$HERE/$name" "$DEST/.$name.new"
  staged+=("$DEST/.$name.new")
done
sync "${staged[@]}"
for entry in $FILES; do
  name=${entry%%:*}
  mv -f "$DEST/.$name.new" "$DEST/$name"
done
cd "$DEST"
sha256sum broker.py sv.py client.py unroute.py git-remote-invz > .installed.sha256.new
chmod 644 .installed.sha256.new
sync .installed.sha256.new
mv -f .installed.sha256.new installed.sha256
sync .
trap - EXIT
cat installed.sha256
