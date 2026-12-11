#!/usr/bin/env bash
# Installs a zone microVM's root files from this folder, a root-owned copy of fork/ultra/vm/ at a main commit, into
# /usr/local/lib/invz/vm (INVZ_VM_LIB in tests), as root: the broker, the supervisor its VMs mount (sv.py), the client
# the server runs for a routed agent (client.py), git's remote helper beside it (git-remote-invz) and unroute.py. Each
# is swapped in whole, and their sha256s printed as installed. setup.sh runs it; run it alone after a change to them.
# With a file of known sums ("<sha256>  <name>" a line, root's alone), each file already installed must be its known
# one or the new one, or nothing is installed: one changed by anything else has drifted.
#   install.sh [<known sums>]
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "install.sh: as root" >&2; exit 1; }
HERE=$(cd "$(dirname "$0")" && pwd -P)
DEST=${INVZ_VM_LIB:-/usr/local/lib/invz/vm}
FILES="broker.py:644 sv.py:644 client.py:644 unroute.py:644 git-remote-invz:755"
# Root's alone, so no other user can change a file between its check and its copy.
untrusted() { [ "$(stat -c %u "$1")" != 0 ] || [ $((8#$(stat -c %a "$1") & 8#022)) != 0 ]; }
if untrusted "$HERE"; then
  echo "install.sh: $HERE isn't a folder of root's alone" >&2
  exit 1
fi
for entry in $FILES; do
  name=${entry%%:*}
  if [ -L "$HERE/$name" ] || [ ! -f "$HERE/$name" ] || untrusted "$HERE/$name"; then
    echo "install.sh: $HERE/$name isn't a file of root's alone" >&2
    exit 1
  fi
done
KNOWN=${1:-}
if [ -n "$KNOWN" ]; then
  if [ -L "$KNOWN" ] || [ ! -f "$KNOWN" ] || untrusted "$KNOWN"; then
    echo "install.sh: $KNOWN isn't a file of root's alone" >&2
    exit 1
  fi
  for entry in $FILES; do
    name=${entry%%:*}
    if [ -L "$DEST/$name" ]; then
      echo "install.sh: $DEST/$name is a link" >&2
      exit 1
    fi
    [ -e "$DEST/$name" ] || continue
    now=$(sha256sum < "$DEST/$name" | cut -d " " -f 1)
    [ "$now" = "$(sha256sum < "$HERE/$name" | cut -d " " -f 1)" ] && continue
    if ! grep -qxF "$now  $name" "$KNOWN"; then
      echo "install.sh: $DEST/$name has drifted: its sum, $now, is neither its known one nor the new one" >&2
      exit 1
    fi
  done
fi
install -d -m 755 -o root -g root "$DEST"
for entry in $FILES; do
  name=${entry%%:*}
  install -m "${entry#*:}" -o root -g root "$HERE/$name" "$DEST/.$name.new"
  mv -f "$DEST/.$name.new" "$DEST/$name"
done
cd "$DEST"
sha256sum broker.py sv.py client.py unroute.py git-remote-invz
