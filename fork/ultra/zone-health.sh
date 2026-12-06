#!/usr/bin/env bash
# zone-health.sh <zone> <port>: run as root every 5 minutes by invz-<zone>-health.timer. Exits 1, and its unit's OnFailure=
# tells the owner, when an enabled zone isn't serving or a table of its walls is gone while it runs; a missing table also
# stops the zone, failing closed: its agents would otherwise reach what the table kept from them. A disabled zone: exit 0.
set -uo pipefail
ZONE=${1:?zone} PORT=${2:?port}
UNIT=invz-$ZONE.service
[ "$(systemctl is-enabled "$UNIT" 2>/dev/null)" = enabled ] || exit 0
problems=()
# A restart (a deploy's) takes seconds: a zone that isn't active is looked at again before it counts.
for wait in 0 10 20; do
  sleep "$wait"
  state=$(systemctl is-active "$UNIT" 2>/dev/null)
  [ "$state" = active ] && break
done
if [ "$state" = active ]; then
  for table in "invz_$ZONE" "invz_${ZONE}_lo"; do
    nft list table inet "$table" > /dev/null 2>&1 || problems+=("table inet $table is gone")
  done
  if [ ${#problems[@]} -gt 0 ]; then
    systemctl stop "$UNIT" && problems+=("stopped $UNIT (fail closed)")
  else
    code=000
    for _ in 1 2 3; do
      code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "http://127.0.0.1:$PORT/" || true)
      [ "$code" = 200 ] && break
      sleep 5
    done
    [ "$code" = 200 ] || problems+=("http://127.0.0.1:$PORT/ answered $code")
  fi
else
  problems+=("$UNIT is $state")
fi
[ ${#problems[@]} -eq 0 ] && exit 0
for problem in "${problems[@]}"; do printf 'zone %s: %s\n' "$ZONE" "$problem" >&2; done
exit 1
