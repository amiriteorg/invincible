#!/usr/bin/env bash
# Makes Ultra's GitHub Actions runner for amiriteorg/invincible, as root, once (and again after a change):
# - its user invci: no docker, a group of its own, and two sudo commands, the zone's deploy and its rollback
#   (/usr/local/sbin/invz-deploy, invz-rollback);
# - the runner, actions/runner checked by its sum, in /home/invci/runner, registered to amiriteorg's runner group "invincible"
#   (amiriteorg/invincible alone) with the label invincible-ultra;
# - its unit, root's own (svc.sh's, never run as root: the runner's folder is its user's), with a drop-in: the egress rule
#   (egress.nft) loaded before every start with the unit's cgroup and the job-started hook (job-started.sh), at systemd's
#   default CPU and IO weight and nice, as the machine's other runners' CPU;
# - the deploy: root's copies of fork/ultra's zone.sh, switch.sh, release.sh, userdata.py, gate.sh and invz.service in
#   /usr/local/lib/invz (and metrics.py, beside userdata.py), and the zones it may deploy to (/etc/invz-deploy.zones: inv2a 7490).
# Nothing of another runner, zone or the old fork's live server is touched. The registration token is read from stdin and is
# given to the runner's configuration in its environment, never as an argument; it is never printed or written down.
# usage: gh api -X POST orgs/amiriteorg/actions/runners/registration-token --jq .token | ssh root@<host> bash <copy>/setup.sh
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "as root" >&2; exit 1; }
HERE=$(cd "$(dirname "$0")" && pwd)
ULTRA=$(dirname "$HERE")
U=invci NAME=invincible-ultra VERSION=2.338.2 SUM=baebf204307bac6193480852732f0aba2ae97b6c5597c244f4d5558390147c40
UNIT=actions.runner.amiriteorg.$NAME.service R=/home/$U/runner
# The runner stops here and starts again at the end, ending whatever it runs (its drop-in's KillMode=mixed): never under a
# job of its own (this runner's workers alone; another runner's job doesn't hold root up). Idle, then stopped at once, so no
# job is admitted while this installs. One admitted in the moment between the two is lost and runs again; a deploy or
# rollback it started runs in a unit of its own (deploy.sh, rollback.sh), so it's never cut in half.
if pgrep -u "$U" -x Runner.Worker > /dev/null; then echo "a gate's job runs (Runner.Worker): again when it's done" >&2; exit 1; fi
if systemctl is-active --quiet "$UNIT"; then systemctl stop "$UNIT"; fi

id "$U" > /dev/null 2>&1 || useradd --create-home --shell /bin/bash --user-group --comment "Invincible CI runner" "$U"
[ "$(id -Gn "$U")" = "$U" ] || { echo "$U is in another group: $(id -Gn "$U")" >&2; exit 1; }
chmod 700 "/home/$U"
install -d -o "$U" -g "$U" -m 700 "/home/$U/gates"

install -d -m 755 "/etc/$U" /usr/local/lib/invz
install -m 755 "$HERE/job-started.sh" "/etc/$U/job-started.sh"
# One command a line: under set -e a failure inside an && chain doesn't stop the script.
sed -e "s#@UNIT@#$UNIT#g" "$HERE/egress.nft" > "/etc/$U/.egress.nft"
chmod 644 "/etc/$U/.egress.nft"
mv "/etc/$U/.egress.nft" "/etc/$U/egress.nft"
# Its rules load through the guard alone (fork/ultra/nft-load.sh): none may match root, a system account, nothing or a slice.
install -m 755 "$ULTRA/nft-load.sh" /usr/local/sbin/invz-nft-load
/usr/local/sbin/invz-nft-load --validate "/etc/$U/egress.nft"
for f in zone.sh switch.sh release.sh userdata.py metrics.py gate.sh invz.service; do install -m 644 "$ULTRA/$f" "/usr/local/lib/invz/$f"; done
install -m 755 "$HERE/deploy.sh" /usr/local/sbin/invz-deploy
install -m 755 "$HERE/rollback.sh" /usr/local/sbin/invz-rollback
[ -e /etc/invz-deploy.zones ] || printf 'inv2a 7490\n' > /etc/invz-deploy.zones
# Each zone's deploy and rollback, its arguments pinned (fork/ultra/runner/sudoers.sh): no other zone, no other command.
bash "$HERE/sudoers.sh" "$U" /etc/invz-deploy.zones > /etc/sudoers.d/.invci
chmod 440 /etc/sudoers.d/.invci
visudo -cqf /etc/sudoers.d/.invci
mv /etc/sudoers.d/.invci /etc/sudoers.d/invci

if [ ! -e "$R/.runner" ]; then
  IFS= read -r TOKEN || true
  [ -n "${TOKEN:-}" ] || { echo "no registration token on stdin" >&2; exit 1; }
  # A token goes only to a runner unpacked anew from the release checked by its sum, never to one already there (its user
  # could have changed it).
  if systemctl is-active --quiet "$UNIT"; then systemctl stop "$UNIT"; fi
  if pgrep -u "$U" > /dev/null; then echo "processes of $U still run (pgrep -u $U): stop them first" >&2; exit 1; fi
  rm -rf "$R"
  T=$(mktemp -d)
  trap 'rm -rf "$T"' EXIT
  curl -fsSL -o "$T/runner.tgz" "https://github.com/actions/runner/releases/download/v$VERSION/actions-runner-linux-x64-$VERSION.tar.gz"
  echo "$SUM  $T/runner.tgz" | sha256sum --check --quiet
  install -d -o "$U" -g "$U" -m 700 "$R"
  runuser -u "$U" -- tar -xzf - -C "$R" < "$T/runner.tgz"
  # In the environment (runuser keeps it, and sets HOME), so no process's arguments ever hold it.
  (cd "$R" && ACTIONS_RUNNER_INPUT_TOKEN="$TOKEN" runuser -u "$U" -- ./config.sh --unattended --url https://github.com/amiriteorg \
    --runnergroup invincible --name "$NAME" --labels invincible-ultra --work _work --replace > /dev/null)
  unset TOKEN
fi
# The unit is root's own, as svc.sh would write it: root runs nothing in the runner's folder, which its user can change.
[ -x "$R/runsvc.sh" ] || runuser -u "$U" -- cp "$R/bin/runsvc.sh" "$R/runsvc.sh"
cat > "/etc/systemd/system/.$UNIT" << UNITFILE
[Unit]
Description=GitHub Actions Runner (amiriteorg.$NAME)
After=network-online.target

[Service]
ExecStart=$R/runsvc.sh
User=$U
WorkingDirectory=$R
KillMode=process
KillSignal=SIGTERM
TimeoutStopSec=5min

[Install]
WantedBy=multi-user.target
UNITFILE
mv "/etc/systemd/system/.$UNIT" "/etc/systemd/system/$UNIT"
install -d -m 755 "/etc/systemd/system/$UNIT.d"
cat > "/etc/systemd/system/$UNIT.d/invincible.conf" << CONF
# Root's own (fork/ultra/runner/setup.sh): never without its egress rule, whose input chain names this unit's cgroup.
[Service]
ExecStartPre=+/usr/local/sbin/invz-nft-load /etc/$U/egress.nft
Environment=ACTIONS_RUNNER_HOOK_JOB_STARTED=/etc/$U/job-started.sh
# A job's process the OOM killer takes leaves the runner running (systemd's default stops the whole unit), and a runner
# that fails comes back: on 10 Dec it stayed down six hours after an OOM kill, and every gate queued.
OOMPolicy=continue
Restart=on-failure
RestartSec=30s
# A stop or a restart leaves nothing of an instance (svc.sh's KillMode=process leaves a dead job's processes, holding
# ports and CPU into the next gate): the runner gets SIGTERM, what's left SIGKILL. No live job is lost by it: this script
# refuses while one runs, and a restart comes after the runner itself died, its job with it.
KillMode=mixed
CONF
# The runner's health (runner-health.sh): a runner down more than 10 minutes alerts the owner.
install -m 755 "$HERE/runner-health.sh" /usr/local/lib/invz/runner-health.sh
for f in invz-runner-health.service invz-runner-health.timer; do install -m 644 "$HERE/$f" "/etc/systemd/system/$f"; done
systemctl daemon-reload
systemctl enable --now --quiet invz-runner-health.timer
systemctl enable --quiet "$UNIT"
systemctl restart "$UNIT"
sleep 2
systemctl is-active --quiet "$UNIT"
nft list table inet "$U" > /dev/null
echo "runner $NAME ready: user $U ($(id -u "$U")), unit $UNIT, egress table inet $U"
