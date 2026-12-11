#!/usr/bin/env bash
# Makes a zone on the server's machine, as root, once and again after a change (fork/ultra/zone.sh names it). Copy fork/ultra/
# to a root-owned folder there, then: INVAPP_ZONE=<zone> INVAPP_PORT=<port> [INVAPP_PUBLIC_URL=https://<name>:<port>]
# [INVAPP_METER_PORT=<port>, a metering proxy's on loopback that the zone's agents spend through] bash setup.sh
# It makes: the zone's user (invz-<zone>, no sudo, no docker, a group of its own), its folder /opt/invz-<zone> with a Node
# checked by its sum, its egress rule and the unit that loads it, its loopback rule (loaded by the zone's own unit), the
# timer that keeps its agents on their newest builds (agents-update.mjs), the timers that back its data up offsite and read
# the newest copy back (backup.sh, which needs age installed first), /etc/invz-<zone>/public-url, its projects folder and
# microVM broker (fork/ultra/vm/broker.py, not enabled), and the zone's command
# (/usr/local/bin/invapp-<zone>, which runs as the zone's user whoever asks). The builders (invbuild, invrelease) are the
# machine's already. Nothing of another zone, or of the old fork's live server, is touched. The server's own unit comes with
# its first release (fork/release-ultra.sh).
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "as root" >&2; exit 1; }
HERE=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=fork/ultra/zone.sh
. "$HERE/zone.sh"
PUBLIC=${INVAPP_PUBLIC_URL:-}
case "$PUBLIC" in "" | https://* | http://*) ;; *) echo "not an address: $PUBLIC" >&2; exit 1;; esac
# A metering proxy's loopback port the zone's agents spend through (the review zone's, fork/ultra/review/): its egress rule
# lets that port through as well. Kept in the zone's folder, so a later run keeps it unless given another.
METER=${INVAPP_METER_PORT:-$(cat "$ZONE_ETC/meter-port" 2> /dev/null || true)}
case "$METER" in "") ;; *[!0-9]* | 0*) echo "INVAPP_METER_PORT: a port, not $METER" >&2; exit 1 ;; esac
if [ -n "$METER" ]; then
  [ "$METER" -ge 1024 ] && [ "$METER" -le 32767 ] && [ "$METER" != "$INVAPP_PORT" ] && [ "$METER" != 7480 ] \
    || { echo "INVAPP_METER_PORT: 1024-32767, below the ephemeral ports, and neither the zone's port nor 7480" >&2; exit 1; }
  taken=$(meter_port_taken "$METER")
  [ -z "$taken" ] || { echo "INVAPP_METER_PORT: $METER is taken: $taken's port" >&2; exit 1; }
fi
NODE=v26.14.0 SUM=9d71dc178e15eb59247e7acfc863b1ad501d0c8feffbec81ff775d43cfb0e8f1
for u in invbuild invrelease; do id "$u" > /dev/null 2>&1 || { echo "no $u: the machine's builders first" >&2; exit 1; }; done
# The zone's offsite backups encrypt with age (backup.sh): installed first (apt-get install age), or nothing is made.
command -v age > /dev/null || { echo "no age here: apt-get install age first (the zone's backups encrypt with it)" >&2; exit 1; }

id "$ZONE_USER" > /dev/null 2>&1 || useradd --create-home --shell /bin/bash --user-group --comment "Invincible zone $INVAPP_ZONE" "$ZONE_USER"
[ "$(id -Gn "$ZONE_USER")" = "$ZONE_USER" ] || { echo "$ZONE_USER is in another group: $(id -Gn "$ZONE_USER")" >&2; exit 1; }
chmod 700 "/home/$ZONE_USER"
# A zone's user runs nothing on its own schedule (its timers are root's) and never logs in: no cron or at jobs, and no SSH,
# whatever a thread writes in its home (~/.ssh/authorized_keys). One sshd drop-in for every zone's group, checked whole by
# sshd before it reloads. at.deny only where at is installed.
for deny in /etc/cron.deny /etc/at.deny; do
  [ "$deny" = /etc/cron.deny ] || command -v at > /dev/null || continue
  [ -f "$deny" ] || install -m 644 /dev/null "$deny"
  grep -qxF "$ZONE_USER" "$deny" || printf '%s\n' "$ZONE_USER" >> "$deny"
done
sshd_deny_zones

install -d -m 755 "$ZONE_BASE" "$ZONE_BASE/releases" "$ZONE_ETC"
if [ ! -x "$ZONE_BASE/node-$NODE/bin/node" ]; then
  T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
  curl -fsS -o "$T/node.tar.xz" "https://nodejs.org/dist/$NODE/node-$NODE-linux-x64.tar.xz"
  echo "$SUM  $T/node.tar.xz" | sha256sum --check --quiet
  mkdir "$T/node"
  tar -xJf "$T/node.tar.xz" -C "$T/node" --strip-components=1 --no-same-owner
  mv -T "$T/node" "$ZONE_BASE/node-$NODE"
fi
chown -hR root:root "$ZONE_BASE/node-$NODE"; chmod -R go-w,u+rwX,go+rX "$ZONE_BASE/node-$NODE"
use_node "$NODE"

umask 022
# The mark a zone's loopback connections carry is its own (from its uid), so one zone's rule never judges another's.
ZONE_UID=$(id -u "$ZONE_USER")
[ "$ZONE_UID" -ge 1000 ] || { echo "$ZONE_USER is uid $ZONE_UID: not a zone's" >&2; exit 1; }
# 0x7a and 24 bits of uid: a mark of 32 bits, one per zone.
[ "$ZONE_UID" -le 16777215 ] || { echo "$ZONE_USER is uid $ZONE_UID: more than a mark's 24 bits hold" >&2; exit 1; }
MARK=$(printf '0x7a%06x' "$ZONE_UID")
# Every nft rule of a zone loads through the guard: none may match root, a system account, nothing or a whole slice. A new
# rule file is checked before it takes the place of the one the zone's units load (one command a line: set -e). The loopback
# rule names the zone unit's cgroup, which is there only while it runs, so nft itself checks the egress rule alone.
install -m 755 "$HERE/nft-load.sh" /usr/local/sbin/invz-nft-load
[ -z "$METER" ] || printf '%s\n' "$METER" > "$ZONE_ETC/meter-port"
zone_rules "$HERE/invz-egress.nft" "$MARK" "$METER" > "$ZONE_ETC/.egress.nft"
zone_rules "$HERE/invz-loopback.nft" "$MARK" > "$ZONE_ETC/.loopback.nft"
for rules in egress loopback; do
  /usr/local/sbin/invz-nft-load --validate "$ZONE_ETC/.$rules.nft"
done
nft -c -f "$ZONE_ETC/.egress.nft"
for rules in egress loopback; do mv "$ZONE_ETC/.$rules.nft" "$ZONE_ETC/$rules.nft"; done
# A zone that runs takes its new rules now (each file is one transaction: the old table goes as the new one comes), not at
# its next start: the egress rule while its unit is up, the loopback rule while the zone's is (it names that unit's cgroup).
if systemctl is-active --quiet "invz-$INVAPP_ZONE-egress.service"; then /usr/local/sbin/invz-nft-load "$ZONE_ETC/egress.nft"; fi
if systemctl is-active --quiet "$ZONE_UNIT"; then /usr/local/sbin/invz-nft-load "$ZONE_ETC/loopback.nft"; fi
sed -e "s#@ZONE@#$INVAPP_ZONE#g" "$HERE/invz-egress.service" > "/etc/systemd/system/.invz-$INVAPP_ZONE-egress.service"
mv "/etc/systemd/system/.invz-$INVAPP_ZONE-egress.service" "/etc/systemd/system/invz-$INVAPP_ZONE-egress.service"
systemctl daemon-reload
systemctl enable --now "invz-$INVAPP_ZONE-egress.service"
nft list table inet "$ZONE_TABLE" > /dev/null
# The zone's agents kept on their newest builds, once its egress rule is in: its own copy of the updater (root's, in the
# zone's folder, so one zone's setup changes no other zone's), its unit and its timer.
install -m 644 "$HERE/agents-update.mjs" "$ZONE_BASE/agents-update.mjs"
for kind in service timer; do
  sed -e "s#@ZONE@#$INVAPP_ZONE#g" "$HERE/invz-agents.$kind" > "/etc/systemd/system/.invz-$INVAPP_ZONE-agents.$kind"
  mv "/etc/systemd/system/.invz-$INVAPP_ZONE-agents.$kind" "/etc/systemd/system/invz-$INVAPP_ZONE-agents.$kind"
done
systemctl daemon-reload
# The agents' timer runs, with the files just written; a pause is the zone's own file ($ZONE_ETC/agents-paused), which
# every run honours and setup leaves alone.
systemctl enable "invz-$INVAPP_ZONE-agents.timer"
systemctl restart "invz-$INVAPP_ZONE-agents.timer"
# The zone's health every 5 minutes: serving, and behind its walls; a problem alerts the owner (zone-health.sh, root's).
install -d -m 755 /usr/local/lib/invz
install -m 755 "$HERE/zone-health.sh" /usr/local/lib/invz/zone-health.sh
for kind in service timer; do
  sed -e "s#@ZONE@#$INVAPP_ZONE#g" -e "s#@PORT@#$INVAPP_PORT#g" "$HERE/invz-health.$kind" > "/etc/systemd/system/.invz-$INVAPP_ZONE-health.$kind"
  mv "/etc/systemd/system/.invz-$INVAPP_ZONE-health.$kind" "/etc/systemd/system/invz-$INVAPP_ZONE-health.$kind"
done
systemctl daemon-reload
systemctl enable --now "invz-$INVAPP_ZONE-health.timer"
# The zone's data offsite, daily and encrypted, and its newest copy read back after (backup.sh, root's, with zone.sh and
# userdata.py beside it); either failing tells the owner. The bucket's key and the age recipient are root's, in
# /root/invincible-backups/r2/; without them the backup fails, and says so.
install -d -m 700 "$ZONE_BACKUPS"
install -m 644 "$HERE/zone.sh" "$HERE/userdata.py" /usr/local/lib/invz/
# The loop's numbers from a snapshot (metrics.py), read by a walled dynamic user from root's copy beside userdata.py.
install -m 644 "$HERE/metrics.py" /usr/local/lib/invz/
install -m 755 "$HERE/backup.sh" /usr/local/lib/invz/backup.sh
for unit in backup.service backup.timer backup-drill.service backup-drill.timer; do
  sed -e "s#@ZONE@#$INVAPP_ZONE#g" -e "s#@PORT@#$INVAPP_PORT#g" "$HERE/invz-$unit" > "/etc/systemd/system/.invz-$INVAPP_ZONE-$unit"
  mv "/etc/systemd/system/.invz-$INVAPP_ZONE-$unit" "/etc/systemd/system/invz-$INVAPP_ZONE-$unit"
done
systemctl daemon-reload
# A zone whose data never leaves the machine (the review zone's: fork/ultra/review/extras.sh) has root's
# $ZONE_ETC/offsite-off: its timers stay off however often this runs again, and backup.sh honours it too.
if [ -e "$ZONE_ETC/offsite-off" ]; then
  systemctl disable --now "invz-$INVAPP_ZONE-backup.timer" "invz-$INVAPP_ZONE-backup-drill.timer"
else
  systemctl enable --now "invz-$INVAPP_ZONE-backup.timer" "invz-$INVAPP_ZONE-backup-drill.timer"
fi
[ -z "$PUBLIC" ] || printf '%s\n' "$PUBLIC" > "$ZONE_ETC/public-url"
# The zone's microVM broker (fork/ultra/vm/broker.py, root's, beside the supervisor its VMs mount, the client the server
# runs for an agent a route sends there, git's remote helper and unroute.py: vm/install.sh, which refuses any of them
# changed since its last install) and its socket and service, installed and not enabled: the owner enables
# invz-<zone>-vm.socket once a project's agents can run in a VM. The projects folder it serves is the zone's user's own,
# made as that user, so root never writes into the zone's home.
runuser -u "$ZONE_USER" -- mkdir -p -m 750 "/home/$ZONE_USER/projects"
runuser -u "$ZONE_USER" -- mkdir -p -m 750 "/home/$ZONE_USER/projects/.worktrees"
# The zone's git, in its terminals and agents and the workflows', takes no bare repository it isn't named (--git-dir,
# GIT_DIR), as T3's own git doesn't: one a VM left in a project, which unroute.py refuses too, would have git run in it
# read its config (fork/adr/0006). Its user's own config, written as that user.
runuser -u "$ZONE_USER" -- git -C / config --file "/home/$ZONE_USER/.gitconfig" safe.bareRepository explicit
# A filter, diff or merge driver in the git config the zone's user reads is what an attribute a VM chose would have the
# host's git run, once its project is unrouted: unroute.py refuses while one is defined (fork/adr/0007). Said, here.
drivers=$(runuser -u "$ZONE_USER" -- env -i HOME="/home/$ZONE_USER" PATH=/usr/bin:/bin git -C / config --list \
  --name-only --includes 2> /dev/null | grep -E '^(filter\..*\.(clean|smudge|process)|diff\..*\.(command|textconv)|merge\..*\.driver)$' || true)
[ -z "$drivers" ] || echo "warning: $ZONE_USER's git config defines ${drivers//$'\n'/, }: unroute.py refuses while it does" >&2
bash "$HERE/vm/install.sh"
for unit in vm.socket vm@.service vm.slice; do
  sed -e "s#@ZONE@#$INVAPP_ZONE#g" "$HERE/vm/invz-$unit" > "/etc/systemd/system/.invz-$INVAPP_ZONE-$unit"
  mv "/etc/systemd/system/.invz-$INVAPP_ZONE-$unit" "/etc/systemd/system/invz-$INVAPP_ZONE-$unit"
done
systemctl daemon-reload

cat > "/usr/local/bin/.invapp-$INVAPP_ZONE" <<CMD
#!/bin/sh
# Zone $INVAPP_ZONE's command, as its user whoever asks. Root's own file: nothing of the zone's runs as root.
BIN="$ZONE_BASE/node/bin/node $ZONE_BASE/current/apps/server/dist/bin.mjs"
INVAPP_PUBLIC_URL=\$(cat $ZONE_ETC/public-url 2>/dev/null)
[ "\$(id -un)" = $ZONE_USER ] && { export INVAPP_PUBLIC_URL; exec \$BIN "\$@"; }
[ "\$(id -u)" = 0 ] || { echo "invapp-$INVAPP_ZONE: as root or as $ZONE_USER" >&2; exit 1; }
cd / && exec runuser -u $ZONE_USER -- env -i HOME=/home/$ZONE_USER USER=$ZONE_USER LOGNAME=$ZONE_USER SHELL=/bin/bash LANG=C.UTF-8 TERM="\${TERM:-dumb}" NODE_DISABLE_COMPILE_CACHE=1 INVAPP_PUBLIC_URL="\$INVAPP_PUBLIC_URL" PATH=/usr/bin:/bin \$BIN "\$@"
CMD
chmod 755 "/usr/local/bin/.invapp-$INVAPP_ZONE"
mv "/usr/local/bin/.invapp-$INVAPP_ZONE" "/usr/local/bin/invapp-$INVAPP_ZONE"
echo "zone $INVAPP_ZONE ready: user $ZONE_USER ($(id -u "$ZONE_USER")), port $INVAPP_PORT, $("$ZONE_BASE/node/bin/node" -v); next: fork/release-ultra.sh"
