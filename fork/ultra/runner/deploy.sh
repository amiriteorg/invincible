#!/usr/bin/env bash
# invz-deploy <zone> <commit>: puts a commit of amiriteorg/invincible's main that passed its whole gate on this machine into a
# zone, for the CI runner's deploy job (.github/workflows/ultra.yml; `sudo -n`, the runner's one command, /etc/sudoers.d/invci).
# Root's own copy in /usr/local/sbin, of fork/ultra/runner/deploy.sh as setup.sh installed it. Nothing of the commit runs as
# root, and of the runner's files root reads none: the gate's record is read as the runner's user, by root's copy of gate.sh.
#   1. the commit is on main (main's history from GitHub, its commits alone), and isn't older than the zone's live one: a
#      re-run of an older run never moves a zone back (fork/release-ultra.sh, by hand, can); all under the zone's release
#      lock, which release.sh takes too;
#   2. its gate passed (/home/invci/gates/inv2-<sha12>, fork/ultra/gate.sh), on the Node the zone's unit runs;
#   3. the release builder builds it from the commit fetched anew (fork/ultra/build.sh, as invrelease), on the Node its gate
#      ran on, by the build's own record;
#   4. root's copies of the zone's unit and release script put it in place (fork/ultra/release.sh and switch.sh: the
#      database snapshotted first, and back to the release before if the new one doesn't answer); then its build's folder,
#      a whole install that is the release's now, goes.
set -euo pipefail
umask 022
# In a unit of its own, never the CI runner's cgroup: a stop or restart of the runner (its KillMode=mixed) would SIGKILL
# it mid-switch and leave the zone half-moved. Its output goes to the journal, not a pipe to the job (a job killed
# mid-way would break the pipe and so the deploy); the job gets its exit code, and its log once it ends.
if [ -z "${INVZ_OWN_UNIT:-}" ]; then
  unit=invz-deploy-$(date +%s%N) rc=0
  systemd-run --quiet --wait --collect --expand-environment=no --unit="$unit" --setenv=INVZ_OWN_UNIT=1 \
    -p KillMode=control-group -p StandardOutput=journal -p StandardError=journal "$0" "$@" || rc=$?
  journalctl -q -u "$unit" -o cat --no-pager || true
  exit "$rc"
fi
[ "$(id -u)" = 0 ] || { echo "as root" >&2; exit 1; }
ZONE=${1:?zone} SHA=${2:?commit}
LIB=/usr/local/lib/invz REPO=https://github.com/amiriteorg/invincible.git
PORT=$(awk -v z="$ZONE" '$1 == z && $2 ~ /^[0-9]+$/ {print $2; exit}' /etc/invz-deploy.zones)
[ -n "$PORT" ] || { echo "$ZONE isn't a zone this machine deploys to (/etc/invz-deploy.zones)" >&2; exit 1; }
[[ $SHA =~ ^[0-9a-f]{40}$ ]] || { echo "not a commit id: $SHA" >&2; exit 1; }
SHORT=${SHA:0:12}
GATE=/home/invci/gates/inv2-$SHORT NAME=rel-$SHORT
as() {
  local user=$1; shift
  # Without the zone's lock (fd 9): it's root's, and nothing another user runs holds it.
  (cd / && runuser -u "$user" -- env -i HOME="/home/$user" USER="$user" LOGNAME="$user" SHELL=/bin/bash LANG=C.UTF-8 PATH=/usr/bin:/bin "$@" 9>&-)
}

export INVAPP_ZONE=$ZONE INVAPP_PORT=$PORT
# shellcheck source=fork/ultra/zone.sh
. "$LIB/zone.sh"
# One release into a zone at a time: this lock is release.sh's too (passed on as fd 9), so a release by hand waits for it,
# and what's live can't change between the check below and the release. Root's alone (open_lock, zone.sh).
open_lock
flock 9
# The unit below loads the zone's loopback rule through the guard: a zone set up before either has neither, and its server
# wouldn't start. Refused before the unit is written.
[ -x /usr/local/sbin/invz-nft-load ] && [ -f "$ZONE_ETC/loopback.nft" ] ||
  { echo "no release into zone $ZONE: it was set up before its loopback rule; run fork/ultra/setup.sh for it first" >&2; exit 1; }
# Staged first, and staged anew by each deploy: switch.sh puts the unit in place once the release's gate (the database's
# snapshot) has passed, so a release refused leaves the unit the live one runs under as it was; and whether the server runs
# what this would put in place (same, below) is asked of this unit.
sed -e "s#@ZONE@#$INVAPP_ZONE#g" -e "s#@PORT@#$INVAPP_PORT#g" "$LIB/invz.service" > "$ZONE_UNIT_STAGED"
CURRENT=$(readlink "/opt/invz-$ZONE/current" 2> /dev/null || true) LIVE=
if [ -n "$CURRENT" ]; then
  LIVE=$(printf '%s\n' "$CURRENT" | sed -n 's#^releases/\([0-9a-f]\{40\}\)$#\1#p')
  [ -n "$LIVE" ] || { echo "$ZONE's current release isn't one this can read ($CURRENT): a person looks first" >&2; exit 1; }
fi
# Live only if its server started after current last moved, or runs the same server byte for byte (a release that changed
# nothing it runs moves current without a restart: switch.sh's unchanged), and runs and answers: a release cut short after
# current moved (the release before still running) is put in place again. When unsure, it is: that restarts the same release.
# Below the second: release.sh restarts the server within a second of moving current. %N whole: Ultra's date (uutils
# coreutils) drops a shortened one's leading zeros.
started=$(date -d "$(systemctl show -p ExecMainStartTimestamp --value --timestamp=us+utc "invz-$ZONE.service")" +%s.%N 2> /dev/null || echo 0)
moved=$(stat -c %.6Y "/opt/invz-$ZONE/current" 2> /dev/null || echo 0)
same() { (. "$LIB/switch.sh" && unchanged "$SHA"); }
if [ "$LIVE" = "$SHA" ] && { awk -v a="$started" -v b="$moved" 'BEGIN { exit !(a > b) }' || same; } &&
  systemctl is-active --quiet "invz-$ZONE.service" &&
  curl -fs -m 5 -o /dev/null "http://127.0.0.1:$PORT/.well-known/t3/environment"; then
  echo "$SHORT is live in $ZONE already, and answers"
  exit 0
fi
[ "$LIVE" != "$SHA" ] || LIVE=
code=0
as invrelease bash -c 'set -e; t=$(mktemp -d); trap "rm -rf \"$t\"" EXIT
  git clone -q --bare --filter=tree:0 --single-branch --branch main --no-tags "$1" "$t"
  GIT_NO_LAZY_FETCH=1 git -C "$t" merge-base --is-ancestor "$2" main || exit 2
  [ -n "$3" ] || exit 0
  # 0: older than what is live; 1: not; anything else (the live commit isn'"'"'t on main): a person decides.
  older=0; GIT_NO_LAZY_FETCH=1 git -C "$t" merge-base --is-ancestor "$2" "$3" 2> /dev/null || older=$?
  case $older in 0) exit 3 ;; 1) exit 0 ;; *) exit 4 ;; esac' \
  _ "$REPO" "$SHA" "$LIVE" || code=$?
case $code in
  0) echo "$SHORT is on main, after what's live in $ZONE (${LIVE:0:12})" ;;
  2) echo "no release of $SHA: it isn't on main" >&2; exit 1 ;;
  3) echo "no release of $SHA: it is older than what's live in $ZONE (${LIVE:0:12})" >&2; exit 1 ;;
  4) echo "no release of $SHA: what's live in $ZONE (${LIVE:0:12}) isn't on main, so a person decides" >&2; exit 1 ;;
  *) echo "no release of $SHA: main couldn't be read" >&2; exit 1 ;;
esac

VERDICT=$(as invci bash "$LIB/gate.sh" "$GATE" "$SHA" || true)
printf '%s\n' "$VERDICT"
printf '%s\n' "$VERDICT" | tail -1 | grep -Eqx "gate passed: $SHA \([0-9]+ suites\)" ||
  { echo "no release of $SHA: it has no whole gate here" >&2; exit 1; }
# The gate vouches for its Node alone (fork/ultra/tests.sh writes `node -v`): the zone's unit must run the same one.
GATE_NODE=$(as invci cat "$GATE/gate-out/$SHA/node-version" 2> /dev/null || true)
UNIT_NODE=$(sed -n 's#^ExecStart=\([^ ]*\) .*#\1#p' "$LIB/invz.service" | sed "s#@ZONE@#$ZONE#g")
UNIT_NODE=$("$UNIT_NODE" -v 2> /dev/null || true)
[[ $GATE_NODE =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] && [ "$GATE_NODE" = "$UNIT_NODE" ] ||
  { echo "no release of $SHA: its gate ran on Node ${GATE_NODE:-unknown}, and zone $ZONE's unit runs ${UNIT_NODE:-unknown}" >&2; exit 1; }

as invrelease bash -c 'set -e; d=/home/invrelease/src/$1; rm -rf "$d"; mkdir -p "$d"; t=$(mktemp -d); trap "rm -rf \"$t\"" EXIT
  git -C "$t" init -q && git -C "$t" fetch -q --no-tags --depth 1 "$2" "$3"
  [ "$(git -C "$t" rev-parse FETCH_HEAD)" = "$3" ]
  git -C "$t" archive FETCH_HEAD -- . ":!.repos" | tar -x -C "$d"' _ "$NAME" "$REPO" "$SHA"
as invrelease env INVAPP_ZONE="$ZONE" bash "/home/invrelease/src/$NAME/fork/ultra/build.sh" "/home/invrelease/src/$NAME" < /dev/null 2>&1 | tail -15
# Built on the Node its gate ran on (build.sh's record, read as its user).
BUILT_NODE=$(as invrelease cat "/home/invrelease/src/$NAME/.fork-node-version" 2> /dev/null || true)
[ "$BUILT_NODE" = "$GATE_NODE" ] ||
  { echo "no release of $SHA: it was built on Node ${BUILT_NODE:-unknown}, and its gate ran on $GATE_NODE" >&2; exit 1; }

cat "$LIB/zone.sh" "$LIB/switch.sh" "$LIB/release.sh" | bash -s -- "$NAME" "$SHA"
as invrelease rm -rf "/home/invrelease/src/$NAME"
