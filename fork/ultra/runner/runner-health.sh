#!/usr/bin/env bash
# runner-health.sh <unit> [<minutes>]: as root, by invz-runner-health.service every 5 minutes. Fails (exit 1, and Ultra's
# sovware-alert tells the owner) when the gate runner hasn't run steadily for more than <minutes> (10): gates queue with
# nobody to run them. Steadily: active, and since 2 minutes at least. A runner that dies right after each start is
# active for a moment at every look, so the time of the last steady look is kept, in the unit's RuntimeDirectory
# (INVZ_RUNNER_HEALTH_STATE in its test), and counted from. INVZ_UPTIME stands for /proc/uptime in its test. It fails too,
# running or not, while the unit has no memory cap (setup.sh's drop-in MemoryMax=).
set -uo pipefail
UNIT=${1:?unit} MINUTES=${2:-10}
STATE=${INVZ_RUNNER_HEALTH_STATE:-/run/invz-runner-health}/last-stable
show() { systemctl show -p "$1" --value "$UNIT"; }
count() { [[ $1 =~ ^[0-9]+$ ]] && echo "$1" || echo 0; }
keep() {
  printf '%s\n' "$1" > "$STATE.new" 2> /dev/null && mv -f "$STATE.new" "$STATE" 2> /dev/null ||
    { echo "can't keep the runner's last steady look in $STATE: its RuntimeDirectory is missing" >&2; exit 1; }
}
# Uncapped, a gate that outgrows itself meets the machine's OOM killer, not its own (10 Dec, twice). Said with the rest.
max=$(show MemoryMax)
nocap=''
[[ $max =~ ^[0-9]+$ ]] || nocap="gate runner $UNIT has no memory cap (MemoryMax ${max:-unknown}): setup.sh's drop-in isn't in place"
finish() {
  [ -z "$nocap" ] || { echo "$nocap" >&2; exit 1; }
  exit "$1"
}
# Seconds since boot, as systemd's monotonic timestamps count them.
now=$(awk '{printf "%d", $1}' "${INVZ_UPTIME:-/proc/uptime}")
state=$(show ActiveState)
entered=$(($(count "$(show ActiveEnterTimestampMonotonic)") / 1000000))
if [ "$state" = active ] && [ "$entered" -gt 0 ] && [ $((now - entered)) -ge 120 ]; then
  keep "$now"
  finish 0
fi
# The first look since boot (/run is new at each boot) has nothing kept: the count starts here.
[ -s "$STATE" ] || keep "$now"
last=$(count "$(cat "$STATE" 2> /dev/null)")
down=$(((now - last) / 60))
[ "$down" -le "$MINUTES" ] && finish 0
echo "gate runner $UNIT hasn't run steadily for $down minutes (${state:-unknown} now, $(count "$(show NRestarts)") restarts): gates queue with nobody to run them" >&2
finish 1
