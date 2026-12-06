#!/usr/bin/env bash
# Run as root on the server's machine, by fork/release-ultra.sh, after fork/ultra/zone.sh (with INVAPP_ZONE and INVAPP_PORT)
# and fork/ultra/switch.sh:
#   cat fork/ultra/zone.sh fork/ultra/switch.sh fork/ultra/release.sh | ssh root@<host> "INVAPP_ZONE=… INVAPP_PORT=… bash -s -- <build-name> <sha> [--candidate]"
# What invrelease built becomes $ZONE_BASE/releases/<sha>, root's and read-only; the database is snapshotted, `current`
# points at it, and the zone's server restarts, going back to the release before if the new one doesn't answer
# (switch.sh). --candidate stops before `current` moves; the same call without it, later, finishes. Nothing of another
# zone, or of the old fork's live server, is touched.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "as root" >&2; exit 1; }
[ -n "${ZONE_BASE:-}" ] || { echo "fork/ultra/zone.sh first" >&2; exit 1; }
declare -F switch_to > /dev/null || { echo "fork/ultra/switch.sh first" >&2; exit 1; }
# The zone's unit loads its loopback rule through the guard: a zone set up before either would not start.
[ -x /usr/local/sbin/invz-nft-load ] && [ -f "$ZONE_ETC/loopback.nft" ] ||
  { echo "zone $INVAPP_ZONE was set up before its loopback rule: run fork/ultra/setup.sh for it first" >&2; exit 1; }
# One release into a zone at a time, by hand or by Ultra's runner (fork/ultra/runner/deploy.sh holds this lock and passes it
# on as fd 9).
{ true >&9; } 2> /dev/null || open_lock
flock 9
NAME=${1:?build name} SHA=${2:?commit} BASE=$ZONE_BASE
case "${3:-}" in "" | --candidate) ;; *) echo "bad option: $3 (only --candidate)" >&2; exit 1 ;; esac
case "$NAME" in *[!a-z0-9-]*) echo "bad name" >&2; exit 1;; esac
case "$SHA" in *[!0-9a-f]*) echo "bad sha" >&2; exit 1;; esac
[ ${#SHA} = 40 ] || { echo "a full sha" >&2; exit 1; }
SRC=/home/invrelease/src/$NAME DEST=$BASE/releases/$SHA
cd /

if [ ! -d "$DEST" ]; then
  STAGE=$(mktemp -d "$BASE/releases/.new-XXXXXX"); trap 'chmod -R u+w "$STAGE" 2>/dev/null; rm -rf "$STAGE"' EXIT
  # Read by invrelease, so a link it planted opens nothing of root's; written by a root with no capabilities that can write
  # this folder alone, so an archive it made lands nowhere else.
  # apps/server/dist/client already carries the bundled web client; patches/ is install-time only.
  runuser -u invrelease -- tar -C "$SRC" --exclude=./.git --exclude=./apps/web/dist --exclude=./patches -cf - . |
    systemd-run --quiet --pipe --wait --collect -p ProtectSystem=strict -p ProtectHome=yes -p PrivateTmp=yes -p PrivateNetwork=yes \
      -p CapabilityBoundingSet= -p NoNewPrivileges=yes -p ReadWritePaths="$STAGE" tar -C "$STAGE" -xf - --no-same-owner --warning=no-unknown-keyword
  [ -f "$STAGE/apps/server/dist/bin.mjs" ] && [ -f "$STAGE/apps/server/dist/client/index.html" ] || { echo "no build in $SRC" >&2; exit 1; }
  # Plain files, folders and links that stay inside: anything else is refused, never cleaned up.
  python3 -I - "$STAGE" <<'PY'
import os, stat, sys
root = os.path.realpath(sys.argv[1]); bad = []
for folder, folders, files in os.walk(root):
    for name in folders + files:
        at = os.path.join(folder, name); mode = os.lstat(at).st_mode
        if stat.S_ISLNK(mode):
            to = os.path.realpath(at)
            if os.path.isabs(os.readlink(at)) or not (to == root or to.startswith(root + os.sep)): bad.append(at + " -> " + os.readlink(at))
        elif not (stat.S_ISREG(mode) or stat.S_ISDIR(mode)): bad.append(at + " is no plain file")
for line in bad[:20]: print(line, file=sys.stderr)
sys.exit(1 if bad else 0)
PY
  find "$STAGE" -type d -exec chmod 0555 {} +
  find "$STAGE" -type f -perm /111 -exec chmod 0555 {} + , -type f ! -perm /111 -exec chmod 0444 {} +
  mv -T "$STAGE" "$DEST"; trap - EXIT
fi
[ -z "$(find "$DEST" \( ! -user root -o -perm /6000 -o \( ! -type l -perm /022 \) \) -print -quit)" ] || { echo "$DEST isn't root's alone" >&2; exit 1; }
# The node the unit runs sends a response whole however it is written: Node 26.9 to 26.13.1 stop one written in pieces of text
# that isn't ASCII (fork/ultra/node-writes.mjs). Run by nobody, with no network but its own loopback, in a few seconds at most.
# The node of the unit this release brings (staged by the caller), or of the one in place.
UNIT=$ZONE_UNIT_FILE
[ ! -f "$ZONE_UNIT_STAGED" ] || UNIT=$ZONE_UNIT_STAGED
NODE=$(sed -n 's#^ExecStart=\([^ ]*\) .*#\1#p' "$UNIT")
[ -x "$NODE" ] || { echo "no node in the unit: $NODE" >&2; exit 1; }
# Built on that node (build.sh's record): a folder kept from an earlier build is held to it too, and one with no record goes
# nowhere.
BUILT=$(cat "$DEST/.fork-node-version" 2> /dev/null || true) RUNS=$("$NODE" -v 2> /dev/null || true)
[[ $BUILT =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] && [ "$BUILT" = "$RUNS" ] ||
  { echo "no release of $SHA: it was built on Node ${BUILT:-unknown (no record in $DEST)}, and the unit runs ${RUNS:-unknown}" >&2; exit 1; }
systemd-run --quiet --pipe --wait --collect -p DynamicUser=yes -p PrivateNetwork=yes -p ProtectSystem=strict -p ProtectHome=yes \
  -p NoNewPrivileges=yes -p RuntimeMaxSec=60 "$NODE" "$DEST/fork/ultra/node-writes.mjs" > /dev/null ||
  { echo "$NODE doesn't send every response whole (fork/ultra/node-writes.mjs): no release on it" >&2; exit 1; }

[ "${3:-}" = --candidate ] && { echo "$SHA in place, not current"; exit 0; }
switch_to "$SHA"
