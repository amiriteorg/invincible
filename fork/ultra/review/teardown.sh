#!/usr/bin/env bash
# teardown.sh --remove: the App Review zone gone, on the owner's word once the app is approved. As root on Ultra:
# `bash fork/ultra/review/teardown.sh --remove`.
#
# It stops and removes everything the review's steps made, and what setup.sh and the zone's releases made for inv2r:
# - the tunnel (its unit, its egress table, cloudflared, its user);
# - the review's metering proxy (its unit and its run's, its code, config and state, its user); its ledger is kept first,
#   root's, as /root/invz-review-ledger-<utc>.jsonl: what the review spent, request by request;
# - zone inv2r (its units and their drop-ins, its egress and loopback tables, /opt/invz-inv2r, /etc/invz-inv2r, its
#   database snapshots, its command, its user and home: every thread, project and pairing of the review);
# - /root/invz-review: the review's DeepSeek key and the tunnel's token.
# Nothing another zone uses is touched: /usr/local/sbin/invz-nft-load and /usr/local/lib/invz stay. A step with nothing to
# remove goes on. It refuses to remove a user while a process of theirs runs (it kills nothing by name or pattern).
#
# Then, on the owner's side: the tunnel and its DNS record deleted in Cloudflare, and the review's DeepSeek key revoked.
set -uo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=fork/ultra/review/vars.sh
. "$HERE/vars.sh"
[ "$(id -u)" = 0 ] || { echo "as root" >&2; exit 1; }
[ "${1:-}" = --remove ] || { echo "teardown.sh --remove: removes zone $REVIEW_ZONE and all of the review, for good" >&2; exit 1; }
METER_UNITS=(invmeter-review.service "invz-$REVIEW_ZONE-meter-run.service" "invz-$REVIEW_ZONE-meter-run.timer")
ZONE_UNITS=("$TUNNEL_UNIT" "${METER_UNITS[@]}" "$REVIEW_UNIT" "invz-$REVIEW_ZONE-egress.service"
  "invz-$REVIEW_ZONE-agents.service" "invz-$REVIEW_ZONE-agents.timer" "invz-$REVIEW_ZONE-health.service"
  "invz-$REVIEW_ZONE-health.timer" "invz-$REVIEW_ZONE-backup.service" "invz-$REVIEW_ZONE-backup.timer"
  "invz-$REVIEW_ZONE-backup-drill.service" "invz-$REVIEW_ZONE-backup-drill.timer" "invz-$REVIEW_ZONE-vm.socket"
  "invz-$REVIEW_ZONE-vm@.service" "invz-$REVIEW_ZONE-vm.slice")

# The units first, the tunnel's and the proxy's before the zone's: nothing of the review runs once they're stopped.
for unit in "${ZONE_UNITS[@]}"; do
  [ -e "/etc/systemd/system/$unit" ] || continue
  systemctl disable --now "$unit" 2> /dev/null
done
for user in "$TUNNEL_USER" invmeter-review "$REVIEW_USER"; do
  if id "$user" > /dev/null 2>&1 && pgrep -u "$user" > /dev/null; then
    echo "a process of $user still runs: see pgrep -u $user -l; nothing more is removed" >&2
    exit 1
  fi
done
for table in "invz_$REVIEW_ZONE" "invz_${REVIEW_ZONE}_lo" "invz_${REVIEW_ZONE}_tunnel"; do
  nft delete table inet "$table" 2> /dev/null
done

# What the review spent, kept before the proxy's state goes.
ledger=/var/lib/invmeter-review/ledger.jsonl
if [ -f "$ledger" ]; then
  kept="/root/invz-review-ledger-$(date -u +%Y%m%dT%H%M%SZ).jsonl"
  install -m 600 -o root -g root "$ledger" "$kept" && echo "the review's ledger is kept in $kept"
fi

for unit in "${ZONE_UNITS[@]}"; do
  rm -rf "/etc/systemd/system/$unit" "/etc/systemd/system/$unit.d" "/etc/systemd/system/.$unit"
done
rm -f "/etc/systemd/system/.$REVIEW_UNIT.new"
systemctl daemon-reload
systemctl reset-failed 2> /dev/null
rm -rf "$REVIEW_ETC" "$REVIEW_BASE" "/var/backups/invz-$REVIEW_ZONE" "/usr/local/bin/invapp-$REVIEW_ZONE" \
  "/run/invz-$REVIEW_ZONE.lock" "/run/invz-$REVIEW_ZONE.started" "$TUNNEL_DIR" /opt/invmeter-review /etc/invmeter-review \
  /var/lib/invmeter-review "$REVIEW_KEYS"
for user in "$TUNNEL_USER" invmeter-review; do
  ! id "$user" > /dev/null 2>&1 || userdel "$user"
done
! id "$REVIEW_USER" > /dev/null 2>&1 || userdel --remove "$REVIEW_USER" 2> /dev/null
id "$REVIEW_USER" > /dev/null 2>&1 && { echo "$REVIEW_USER is still there: userdel --remove $REVIEW_USER" >&2; exit 1; }
echo "zone $REVIEW_ZONE and the review are gone. The owner's side: delete the tunnel and its DNS record in Cloudflare, and"
echo "revoke the review's DeepSeek key."
