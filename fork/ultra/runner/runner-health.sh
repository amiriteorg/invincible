#!/usr/bin/env bash
# runner-health.sh <unit> [<minutes>]: as root, by invz-runner-health.service every 5 minutes. Fails (exit 1, and Ultra's
# sovware-alert tells the owner) when the gate runner's unit hasn't been active for more than <minutes> (10): gates queue
# with nobody to run them. Counted from when it last stopped being active, so a runner restarting again and again, its
# state flipping, counts as down too. INVZ_UPTIME stands for /proc/uptime in its test.
set -uo pipefail
UNIT=${1:?unit} MINUTES=${2:-10}
state=$(systemctl show -p ActiveState --value "$UNIT")
[ "$state" = active ] && exit 0
# Microseconds since boot, when it last stopped being active: 0 when it never was since the machine started.
exited=$(systemctl show -p ActiveExitTimestampMonotonic --value "$UNIT")
[[ $exited =~ ^[0-9]+$ ]] || exited=0
now=$(awk '{printf "%d", $1 * 1000000}' "${INVZ_UPTIME:-/proc/uptime}")
down=$(((now - exited) / 60000000))
[ "$down" -le "$MINUTES" ] && exit 0
echo "gate runner $UNIT is ${state:-unknown}, not active, for $down minutes: gates queue with nobody to run them" >&2
exit 1
