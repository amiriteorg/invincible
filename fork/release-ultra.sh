#!/usr/bin/env bash
# Builds this commit on the build machine as invrelease, which runs nothing else, and puts it in a zone's place there
# (fork/ultra/zone.sh: INVAPP_ZONE and INVAPP_PORT name the zone; there is no default, and never the old fork's live server).
# A clean tree only: a release is a commit. And only a commit that passed the whole gate on that machine: fork/sync-ultra.sh
# --gate, which runs every suite and the typecheck (fork/ultra/tests.sh --release). That is asked first, before anything is
# built or put in place (fork/ultra/gate.sh), so a build that only compiled is never shipped.
# usage: INVAPP_BUILD_HOST=root@<host> INVAPP_ZONE=<zone> INVAPP_PORT=<port> fork/release-ultra.sh [--candidate]
#   (--candidate: built and in place, and the zone's server left as it is; again without it, that commit goes live)
set -euo pipefail
cd "$(dirname "$0")/.."
HOST="${INVAPP_BUILD_HOST:?user@host of the build machine}"
case "${1:-}" in "" | --candidate) ;; *) echo "bad option: $1" >&2; exit 1;; esac
[ -z "$(git status --porcelain)" ] || { echo "the tree isn't clean" >&2; exit 1; }
# shellcheck source=fork/ultra/zone.sh
. fork/ultra/zone.sh
SHA=$(git rev-parse HEAD) SHORT=$(git rev-parse --short=12 HEAD)
# A build folder of this attempt's own, which it alone removes: the runner's deploy builds in rel-<sha12> and removes that.
NAME="rel-$SHORT-manual-$(date -u +%Y%m%dt%H%M%Sz)" GATE="/home/invbuild/src/inv2-$SHORT"
ssh() { command ssh -o BatchMode=yes -o ServerAliveInterval=30 "$@"; }

# Read as invbuild, whose files they are: root opens nothing in its folder.
VERDICT=$(ssh "$HOST" "cd / && runuser -u invbuild -- env -i PATH=/usr/bin:/bin bash -s -- $GATE $SHA" < fork/ultra/gate.sh || true)
printf '%s\n' "$VERDICT"
printf '%s\n' "$VERDICT" | tail -1 | grep -Eqx "gate passed: $SHA \([0-9]+ suites\)" ||
  { echo "no release of $SHA: it has no whole gate on $HOST (fork/sync-ultra.sh --gate)" >&2; exit 1; }

# The unit this release writes loads the zone's loopback rule through the guard (fork/ultra/invz.service): a zone set up
# before either has neither, and its server wouldn't start. Asked before anything is built or written.
ssh "$HOST" "test -x /usr/local/sbin/invz-nft-load && test -f $ZONE_ETC/loopback.nft" ||
  { echo "no release into zone $INVAPP_ZONE: it was set up before its loopback rule; run fork/ultra/setup.sh for it first" >&2; exit 1; }

INVAPP_BUILD_USER=invrelease fork/sync-ultra.sh "$NAME"
# One session, holding the zone's lock from first to last, as the runner's deploy does: the unit this checkout brings is
# staged under it, and release.sh (on fd 9, the same lock) tests it and switch.sh puts it in, with no other release between.
# The unit comes from this checkout, never from the build's folder: what it says, root does. A candidate brings none. The
# database is snapshotted with root's fork/ultra/userdata.py there (fork/ultra/setup.sh installs it).
{
  cat fork/ultra/zone.sh fork/ultra/switch.sh
  echo 'open_lock && flock 9 || { echo "the zone'"'"'s lock couldn'"'"'t be taken" >&2; exit 1; }'
  if [ "${1:-}" = --candidate ]; then
    echo 'rm -f "$ZONE_UNIT_STAGED"'
  else
    echo '(umask 022 && cat > "$ZONE_UNIT_STAGED") << '"'"'INVZ_UNIT'"'"' || exit 1'
    sed -e "s#@ZONE@#$INVAPP_ZONE#g" -e "s#@PORT@#$INVAPP_PORT#g" fork/ultra/invz.service
    echo INVZ_UNIT
  fi
  cat fork/ultra/release.sh
} | ssh "$HOST" "INVAPP_ZONE=$INVAPP_ZONE INVAPP_PORT=$INVAPP_PORT bash -s -- $NAME $SHA ${1:-}" || {
  echo "no release of $SHA into zone $INVAPP_ZONE: its build stays in /home/invrelease/src/$NAME on $HOST for a look" >&2
  exit 1
}
# The release has its own copy now: the attempt's build goes.
ssh "$HOST" "cd / && runuser -u invrelease -- rm -rf /home/invrelease/src/$NAME"
