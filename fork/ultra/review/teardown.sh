#!/usr/bin/env bash
# teardown.sh --remove: the App Review zone gone, on the owner's word once the app is approved. As root on Ultra:
# `bash fork/ultra/review/teardown.sh --remove`.
#
# It stops and removes everything the review's steps made, and what setup.sh and the zone's releases made for inv2r:
# - first, its accounts (the zone's, the tunnel's, the proxy's) locked and expired, with their cron and at jobs gone, so
#   nothing of theirs starts again while their units stop;
# - the tunnel (its unit, its tables, cloudflared, its user);
# - the review's metering proxy (its unit and its run's, its table, its code, config and state, its user); its ledger is
#   kept first, root's, as /root/invz-review-ledger-<utc>.jsonl: what the review spent, request by request (a copy that
#   fails stops the teardown before anything is removed);
# - zone inv2r (its units and their drop-ins, its tables, /opt/invz-inv2r, /etc/invz-inv2r, its database snapshots, its
#   command, its home's own file system and image, its user and home: every thread, project and pairing of the review),
#   and its lines in /etc/cron.deny and /etc/at.deny;
# - /root/invz-review: the review's DeepSeek key and the tunnel's token.
# What the zone has in the offsite bucket (backups made before extras.sh turned them off) is listed, never deleted here:
# deleting is a root step of its own. Nothing another zone uses is touched: /usr/local/sbin/invz-nft-load, /usr/local/lib/
# invz and the sshd drop-in that denies every zone's group stay. A step with nothing to remove goes on. It refuses to remove
# a user while a process of theirs runs (it kills nothing by name or pattern).
#
# Then, on the owner's side: the tunnel and its DNS record deleted in Cloudflare, and the review's DeepSeek key revoked.
set -uo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=fork/ultra/review/vars.sh
. "$HERE/vars.sh"
[ "$(id -u)" = 0 ] || { echo "as root" >&2; exit 1; }
[ "${1:-}" = --remove ] || { echo "teardown.sh --remove: removes zone $REVIEW_ZONE and all of the review, for good" >&2; exit 1; }
USERS=("$TUNNEL_USER" invmeter-review "$REVIEW_USER")
METER_UNITS=(invmeter-review.service "invz-$REVIEW_ZONE-meter-run.service" "invz-$REVIEW_ZONE-meter-run.timer")
ZONE_UNITS=("$TUNNEL_UNIT" "${METER_UNITS[@]}" "$REVIEW_UNIT" "invz-$REVIEW_ZONE-egress.service"
  "invz-$REVIEW_ZONE-agents.service" "invz-$REVIEW_ZONE-agents.timer" "invz-$REVIEW_ZONE-health.service"
  "invz-$REVIEW_ZONE-health.timer" "invz-$REVIEW_ZONE-backup.service" "invz-$REVIEW_ZONE-backup.timer"
  "invz-$REVIEW_ZONE-backup-drill.service" "invz-$REVIEW_ZONE-backup-drill.timer" "invz-$REVIEW_ZONE-vm.socket"
  "invz-$REVIEW_ZONE-vm@.service" "invz-$REVIEW_ZONE-vm.slice" "$REVIEW_HOME_MOUNT")

# The accounts first: no login, no cron or at job of theirs, before anything stops.
for user in "${USERS[@]}"; do
  id "$user" > /dev/null 2>&1 || continue
  usermod --lock --expiredate 1 "$user"
  ! command -v crontab > /dev/null || crontab -r -u "$user" 2> /dev/null
  ! command -v atq > /dev/null || atq | awk -v user="$user" '$NF == user {print $1}' | xargs -r atrm
done

# The units, the tunnel's and the proxy's before the zone's, and the zone's home last: nothing of the review runs once
# they're stopped.
for unit in "${ZONE_UNITS[@]}"; do
  [ -e "/etc/systemd/system/$unit" ] || continue
  systemctl disable --now "$unit" 2> /dev/null
done
for user in "${USERS[@]}"; do
  if id "$user" > /dev/null 2>&1 && pgrep -u "$user" > /dev/null; then
    echo "a process of $user still runs: see pgrep -u $user -l; nothing more is removed" >&2
    exit 1
  fi
done
# Its home's mount stopped with them, checked while that mount's unit is still there: a teardown run again stops it again.
mountpoint -q "$REVIEW_HOME" && { echo "$REVIEW_HOME is still mounted: nothing more is removed" >&2; exit 1; }

# What the review spent, kept before anything is removed: a copy that fails stops here, the ledger where it was. Its
# folder is the proxy's user's, so root copies only a regular file there, never what a link names.
ledger=${INVZ_REVIEW_LEDGER:-/var/lib/invmeter-review/ledger.jsonl}
if [ -L "$ledger" ] || { [ -e "$ledger" ] && [ ! -f "$ledger" ]; }; then
  echo "the review's ledger, $ledger, is a link or not a regular file: nothing is removed; look at it first" >&2
  exit 1
fi
if [ -f "$ledger" ]; then
  kept="${INVZ_REVIEW_KEPT:-/root}/invz-review-ledger-$(date -u +%Y%m%dT%H%M%SZ).jsonl"
  install -m 600 -o root -g root "$ledger" "$kept" \
    || { echo "the review's ledger couldn't be kept in $kept: nothing is removed, it stays in $ledger" >&2; exit 1; }
  echo "the review's ledger is kept in $kept"
fi

for table in "invz_$REVIEW_ZONE" "invz_${REVIEW_ZONE}_lo" "invz_${REVIEW_ZONE}_tunnel" "invz_${REVIEW_ZONE}_tunnel_lo" \
  "invz_${REVIEW_ZONE}_meter"; do
  nft delete table inet "$table" 2> /dev/null
done

# What of the zone is in the offsite bucket: listed by backup.sh with the bucket's key as its units read it, never printed.
if [ -f /root/invincible-backups/r2/credentials.env ] && [ -x /usr/local/lib/invz/backup.sh ]; then
  creds=$(mktemp -d)
  ln -s /root/invincible-backups/r2/credentials.env "$creds/r2"
  CREDENTIALS_DIRECTORY=$creds INVAPP_ZONE=$REVIEW_ZONE INVAPP_PORT=$REVIEW_PORT /usr/local/lib/invz/backup.sh list \
    || echo "the bucket couldn't be listed for zone $REVIEW_ZONE: look there yourself" >&2
  rm -rf "$creds"
fi

for unit in "${ZONE_UNITS[@]}"; do
  rm -rf "/etc/systemd/system/$unit" "/etc/systemd/system/$unit.d" "/etc/systemd/system/.$unit"
done
rm -f "/etc/systemd/system/.$REVIEW_UNIT.new"
systemctl daemon-reload
systemctl reset-failed 2> /dev/null
rm -rf "$REVIEW_ETC" "$REVIEW_BASE" "/var/backups/invz-$REVIEW_ZONE" "/usr/local/bin/invapp-$REVIEW_ZONE" \
  "/run/invz-$REVIEW_ZONE.lock" "/run/invz-$REVIEW_ZONE.started" "$TUNNEL_DIR" /opt/invmeter-review /etc/invmeter-review \
  /var/lib/invmeter-review "$REVIEW_KEYS" "$(dirname "$REVIEW_HOME_IMAGE")"
for deny in /etc/cron.deny /etc/at.deny; do
  [ -f "$deny" ] || continue
  grep -vxF -e "$REVIEW_USER" -e "$TUNNEL_USER" "$deny" > "$deny.new"
  chmod 644 "$deny.new"
  mv -f "$deny.new" "$deny"
done
for user in "$TUNNEL_USER" invmeter-review; do
  ! id "$user" > /dev/null 2>&1 || userdel "$user"
done
! id "$REVIEW_USER" > /dev/null 2>&1 || userdel --remove "$REVIEW_USER" 2> /dev/null
id "$REVIEW_USER" > /dev/null 2>&1 && { echo "$REVIEW_USER is still there: userdel --remove $REVIEW_USER" >&2; exit 1; }
echo "zone $REVIEW_ZONE and the review are gone. The owner's side: delete the tunnel and its DNS record in Cloudflare, and"
echo "revoke the review's DeepSeek key."
