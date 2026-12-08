# zone.sh: sourced by the release scripts. A zone is one server of this fork on a machine, apart from every other: its own
# Linux user, folder, unit, port and egress rule. INVAPP_ZONE names it (lowercase letters and digits, 2-12) and INVAPP_PORT
# is its port; neither has a default, and neither may be the old fork's live server's (user invapp, unit invincible-app,
# port 7480): what these scripts put in place is a zone's alone.
case "${INVAPP_ZONE:-}" in
  "" | *[!a-z0-9]* | ? | ?????????????*) echo "INVAPP_ZONE: 2-12 lowercase letters and digits, the zone's name" >&2; exit 1 ;;
esac
case "${INVAPP_PORT:-}" in
  "" | *[!0-9]* | 0*) echo "INVAPP_PORT: the zone's port" >&2; exit 1 ;;
esac
[ "$INVAPP_PORT" -ge 1024 ] && [ "$INVAPP_PORT" -le 32767 ] || { echo "INVAPP_PORT: 1024-32767, below the ephemeral ports" >&2; exit 1; }
[ "$INVAPP_PORT" != 7480 ] || { echo "7480 is the old fork's live server's port" >&2; exit 1; }
ZONE_USER="invz-$INVAPP_ZONE"
ZONE_BASE="/opt/invz-$INVAPP_ZONE"
ZONE_UNIT="invz-$INVAPP_ZONE.service"
ZONE_UNIT_FILE="/etc/systemd/system/$ZONE_UNIT"
# A release's unit waits here till the release's gate (the database's snapshot) has passed: fork/ultra/switch.sh puts it in.
ZONE_UNIT_STAGED="/etc/systemd/system/.$ZONE_UNIT.new"
# What the zone's server runs, as a release last started it (fork/ultra/switch.sh): gone with a reboot, as the server is.
ZONE_STARTED="/run/invz-$INVAPP_ZONE.started"
ZONE_ETC="/etc/invz-$INVAPP_ZONE"
ZONE_TABLE="invz_$INVAPP_ZONE"
# Its server's data (the database, secrets/, settings.json), and root's snapshots of the database (fork/ultra/switch.sh).
ZONE_DATA="/home/$ZONE_USER/.invincible-app/userdata"
ZONE_BACKUPS="/var/backups/invz-$INVAPP_ZONE"
# One release into the zone at a time, and nothing that reads its live release while one goes in (release.sh, backup.sh).
ZONE_LOCK="/run/invz-$INVAPP_ZONE.lock"
# The zone's lock as file descriptor 9, root's alone (0600, an older file tightened): a lock another user could open, they
# could hold, timing backups out and holding releases up.
open_lock() { (umask 077 && : >> "$ZONE_LOCK") && chmod 600 "$ZONE_LOCK" && exec 9> "$ZONE_LOCK"; }
# The zone's Node (node -> node-<version>, in $ZONE_BASE) switched by one rename, under the zone's lock, as a release
# reads it (deploy.sh's check, release.sh's): no release runs on a Node half switched, nor sees it switch under it. One
# that is that Node already waits for nothing (setup.sh run again for its rules isn't held behind a release).
use_node() {
  [ "$(readlink "$ZONE_BASE/node" 2> /dev/null)" != "node-$1" ] || return 0
  (open_lock && flock 9 && { [ "$(readlink "$ZONE_BASE/node" 2> /dev/null)" = "node-$1" ] ||
    { ln -sfnT "node-$1" "$ZONE_BASE/.node" && mv -T "$ZONE_BASE/.node" "$ZONE_BASE/node"; }; })
}
# Root's copies of the fork's scripts that every zone of the machine shares (fork/ultra/runner/setup.sh, fork/ultra/setup.sh).
INVZ_LIB=/usr/local/lib/invz
# A zone's nft rule file from its template (fork/ultra/invz-<rules>.nft), its name, port and loopback mark filled in. A zone
# whose agents spend through a metering proxy on loopback (the review zone's, fork/ultra/review/) gets one line more in its
# egress rule, that proxy's port, right after its own: the template names no such port, and other zones' rules stay as they were.
# Those connections carry the zone's meter mark (meter_mark), and the proxy's own rule lets them land only on its unit.
zone_rules() {
  local template=$1 mark=$2 meter=${3:-}
  sed -e "s#@ZONE@#$INVAPP_ZONE#g" -e "s#@PORT@#$INVAPP_PORT#g" -e "s#@MARK@#$mark#g" "$template" |
    awk -v own="    oifname \"lo\" ip daddr 127.0.0.1 tcp dport $INVAPP_PORT accept" -v meter="$meter" \
      -v metermark="$(meter_mark "$mark")" '
      { print }
      meter != "" && $0 == own {
        print "    oifname \"lo\" ip daddr 127.0.0.1 tcp dport " meter " ct mark set " metermark " accept"; added = 1
      }
      END { if (meter != "" && !added) exit 1 }'
}
# Every zone's user kept from SSH logins (setup.sh): one sshd drop-in in $1 (sshd's drop-in folder) for every zone's
# group, checked whole by sshd. A machine with no such folder has no sshd to keep them from.
sshd_deny_zones() { # [drop-in folder]
  local dir=${1:-/etc/ssh/sshd_config.d} file wrote='' effective
  [ -d "$dir" ] || return 0
  file=$dir/01-invz-zones.conf
  if ! grep -qx 'DenyGroups invz-\*' "$file" 2> /dev/null; then
    printf '%s\n' "# Zones' users (fork/ultra/setup.sh): no SSH login, whatever a zone's thread writes in its home." \
      'DenyGroups invz-*' > "$file.new"
    chmod 644 "$file.new"
    mv -f "$file.new" "$file"
    wrote=1
  fi
  if ! sshd -t; then
    [ -z "$wrote" ] || rm -f "$file"
    echo "sshd's config doesn't check${wrote:+ with $file (removed again)}: nothing reloaded" >&2
    return 1
  fi
  # Loaded whenever it checks, not only after this run's write (a run that stopped before its reload left it unloaded),
  # then read back as sshd now reads its files.
  if systemctl is-active --quiet ssh.service; then systemctl reload ssh.service; fi
  effective=$(sshd -T)
  grep -qx 'denygroups invz-\*' <<< "$effective" \
    || { echo "sshd doesn't deny invz-* (a DenyGroups read before $file takes its place)" >&2; return 1; }
}
# A zone's connections to its metering proxy: 0x7b and the 24 bits of uid its loopback mark (0x7a…) holds, its own too.
meter_mark() { printf '0x7b%s' "${1#0x7a}"; }
# Whose port a metering proxy's would be (setup.sh's INVAPP_METER_PORT): another zone's, as its health unit (under $2)
# names it, or the rig's own metering proxy's (invmeter, 8787). Nothing where it is free.
meter_port_taken() { # <port> [units folder]
  {
    sed -n 's#^ExecStart=/usr/local/lib/invz/zone-health\.sh \([a-z0-9]*\) \([0-9]*\)$#zone \1 \2#p' \
      "${2:-/etc/systemd/system}"/invz-*-health.service 2> /dev/null
    echo "rig invmeter 8787"
  } | awk -v own="$INVAPP_ZONE" -v port="$1" '!found && $2 != own && $3 == port { print $1 " " $2; found = 1 }'
}
