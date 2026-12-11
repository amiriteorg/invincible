#!/usr/bin/env bash
# invz-rollback <zone> [--now] [--from <sha>]: puts the release put in place before a zone's live one back, by hand or by the CI runner's dispatch
# (.github/workflows/ultra.yml, "Roll zone inv2a back"; `sudo -n`, the runner's second root command, /etc/sudoers.d/invci).
# Root's own copy in /usr/local/sbin, of fork/ultra/runner/rollback.sh as setup.sh installed it, with root's copies of the
# zone's scripts (/usr/local/lib/invz), under the zone's release lock, which invz-deploy and release.sh take too. What it
# does is fork/ultra/switch.sh's roll_back: the server stopped, the database as the live release left it snapshotted, the
# earlier release's snapshot put back if the live one migrated the database since, current moved, the server restarted; it
# must answer and run 2 minutes with no restart. Nothing of the commit's runs here.
set -euo pipefail
umask 022
# In a unit of its own, never the CI runner's cgroup: a stop or restart of the runner (its KillMode=mixed) would SIGKILL
# it mid-switch and leave the zone half-moved. Its output goes to the journal, not a pipe to the job (a job killed
# mid-way would break the pipe and so the rollback); the job gets its exit code, and its log once it ends.
if [ -z "${INVZ_OWN_UNIT:-}" ]; then
  unit=invz-rollback-$(date +%s%N) rc=0
  systemd-run --quiet --wait --collect --expand-environment=no --unit="$unit" --setenv=INVZ_OWN_UNIT=1 \
    -p KillMode=control-group -p StandardOutput=journal -p StandardError=journal "$0" "$@" || rc=$?
  journalctl -q -u "$unit" -o cat --no-pager || true
  exit "$rc"
fi
[ "$(id -u)" = 0 ] || { echo "as root" >&2; exit 1; }
ZONE=${1:?zone}
shift
# Turns under way end first, 20 minutes at most, as before a release's restart; --now goes back at once, ending them.
# --from <sha>: only where that release is live (by a person; the runner's sudo rule allows neither form with it).
# --from's operand is never empty: an empty one would go back without the check.
case "$#:${1:-}:${2:-}:${3:-}" in
  0::: | 1:--now:: | 2:--from:?*: | 3:--now:--from:?*) ;;
  *) echo "usage: invz-rollback <zone> [--now] [--from <sha>]" >&2; exit 2 ;;
esac
LIB=/usr/local/lib/invz
PORT=$(awk -v z="$ZONE" '$1 == z && $2 ~ /^[0-9]+$/ {print $2; exit}' /etc/invz-deploy.zones)
[ -n "$PORT" ] || { echo "$ZONE isn't a zone this machine deploys to (/etc/invz-deploy.zones)" >&2; exit 1; }
export INVAPP_ZONE=$ZONE INVAPP_PORT=$PORT
# shellcheck source=fork/ultra/zone.sh
. "$LIB/zone.sh"
# shellcheck source=fork/ultra/switch.sh
. "$LIB/switch.sh"
# The zone's lock, root's alone (open_lock, zone.sh), held while it goes back.
open_lock
flock 9
cd /
roll_back "$@"
