#!/usr/bin/env bash
# quiet.sh [most-seconds]: waits, at most that long (1200), for this machine to be quiet enough for tests that time themselves
# (the web's browser tests, fork/ultra/tests.sh): no other runner's job running (a Runner.Worker that isn't this job's own),
# and the 1-minute load under a quarter of its threads (4 at least). Says what it waits for, each minute, and when it stops;
# it never fails: a busy machine still runs the tests, and this says it was busy.
set -uo pipefail
MOST=${1:-1200} STEP=${QUIET_STEP:-15}
threads=$(nproc)
under=$((threads / 4 > 4 ? threads / 4 : 4))
# This job's own Runner.Worker, an ancestor of this script (none where a person runs it).
mine=0 pid=$$
while [ "${pid:-0}" -gt 1 ]; do
  if [ "$(ps -o comm= -p "$pid" 2> /dev/null)" = Runner.Worker ]; then mine=$pid && break; fi
  pid=$(ps -o ppid= -p "$pid" 2> /dev/null | tr -d ' ')
done
waited=0 said=-60
while :; do
  jobs=$(pgrep -x Runner.Worker | grep -vx "$mine" | grep -c . || true)
  load=$(cut -d' ' -f1 "${QUIET_LOADAVG:-/proc/loadavg}")
  # As numbers (+ 0), and in a name gawk doesn't keep for itself (it refuses `load`, exiting 2: never quiet).
  if [ "$jobs" = 0 ] && awk -v now="$load" -v under="$under" 'BEGIN { exit !(now + 0 < under + 0) }'; then
    if [ "$waited" = 0 ]; then when=quiet; else when="quiet after $waited s"; fi
    echo "$when: no other runner's job, load $load (under $under)"
    exit 0
  fi
  if [ "$waited" -ge "$MOST" ]; then
    echo "busy still after $waited s ($jobs other runners' jobs, load $load, under $under wanted): the tests run all the same"
    exit 0
  fi
  if [ $((waited - said)) -ge 60 ]; then
    echo "busy: $jobs other runners' jobs, load $load (under $under wanted); waiting ($waited s of $MOST at most)"
    said=$waited
  fi
  sleep "$STEP"
  waited=$((waited + STEP))
done
