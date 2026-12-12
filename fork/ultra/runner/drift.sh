#!/usr/bin/env bash
# drift.sh <tree> <zone>: in the deploy job (.github/workflows/ultra.yml), names each of root's copies of the fork's scripts
# on this machine that isn't what <tree> (the commit's gate folder) has. Root runs its copies, which change only by a reviewed
# install, so a merged change not installed yet, or a copy changed by hand, shows here: in the job's log as a warning, and in
# its summary. It never fails the job. DRIFT_ROOT stands for / in its test.
set -uo pipefail
TREE=${1:?tree} ZONE=${2:?zone} ROOT=${DRIFT_ROOT:-}
PORT=$(awk -v z="$ZONE" '$1 == z {print $2; exit}' "$ROOT/etc/invz-deploy.zones" 2> /dev/null)
SHORT=$(cut -c1-12 "$TREE/.fork-tree" 2> /dev/null)
# <root's copy> <the commit's file> [filled: a unit, its @ZONE@ and @PORT@ filled in as setup.sh does]; @ZONE@ in a copy's
# path is the zone's.
COPIES="/usr/local/sbin/invz-deploy fork/ultra/runner/deploy.sh
/usr/local/sbin/invz-rollback fork/ultra/runner/rollback.sh
/usr/local/sbin/invz-nft-load fork/ultra/nft-load.sh
/etc/invci/job-started.sh fork/ultra/runner/job-started.sh
/usr/local/lib/invz/runner-health.sh fork/ultra/runner/runner-health.sh
/etc/systemd/system/invz-runner-health.service fork/ultra/runner/invz-runner-health.service
/etc/systemd/system/invz-runner-health.timer fork/ultra/runner/invz-runner-health.timer
/usr/local/lib/invz/zone.sh fork/ultra/zone.sh
/usr/local/lib/invz/switch.sh fork/ultra/switch.sh
/usr/local/lib/invz/release.sh fork/ultra/release.sh
/usr/local/lib/invz/userdata.py fork/ultra/userdata.py
/usr/local/lib/invz/metrics.py fork/ultra/metrics.py
/usr/local/lib/invz/backup.sh fork/ultra/backup.sh
/usr/local/lib/invz/gate.sh fork/ultra/gate.sh
/usr/local/lib/invz/invz.service fork/ultra/invz.service
/usr/local/lib/invz/zone-health.sh fork/ultra/zone-health.sh
/opt/invz-@ZONE@/agents-update.mjs fork/ultra/agents-update.mjs
/usr/local/lib/invz/vm/broker.py fork/ultra/vm/broker.py
/usr/local/lib/invz/vm/sv.py fork/ultra/vm/sv.py
/usr/local/lib/invz/vm/client.py fork/ultra/vm/client.py
/usr/local/lib/invz/vm/git-remote-invz fork/ultra/vm/git-remote-invz
/usr/local/lib/invz/vm/unroute.py fork/ultra/vm/unroute.py
/etc/systemd/system/invz-@ZONE@-egress.service fork/ultra/invz-egress.service filled
/etc/systemd/system/invz-@ZONE@-agents.service fork/ultra/invz-agents.service filled
/etc/systemd/system/invz-@ZONE@-agents.timer fork/ultra/invz-agents.timer filled
/etc/systemd/system/invz-@ZONE@-health.service fork/ultra/invz-health.service filled
/etc/systemd/system/invz-@ZONE@-health.timer fork/ultra/invz-health.timer filled
/etc/systemd/system/invz-@ZONE@-backup.service fork/ultra/invz-backup.service filled
/etc/systemd/system/invz-@ZONE@-backup.timer fork/ultra/invz-backup.timer filled
/etc/systemd/system/invz-@ZONE@-backup-drill.service fork/ultra/invz-backup-drill.service filled
/etc/systemd/system/invz-@ZONE@-backup-drill.timer fork/ultra/invz-backup-drill.timer filled
/etc/systemd/system/invz-@ZONE@-vm.socket fork/ultra/vm/invz-vm.socket filled
/etc/systemd/system/invz-@ZONE@-vm@.service fork/ultra/vm/invz-vm@.service filled
/etc/systemd/system/invz-@ZONE@-vm.slice fork/ultra/vm/invz-vm.slice filled"
fill() { sed -e "s#@ZONE@#$ZONE#g" -e "s#@PORT@#$PORT#g"; }
said=0 total=0
while read -r copy file filled; do
  copy=$(printf '%s' "$copy" | fill) total=$((total + 1))
  if [ ! -e "$ROOT$copy" ]; then
    why="isn't there"
  elif ! cmp -s "$ROOT$copy" <(if [ -n "$filled" ]; then fill < "$TREE/$file"; else cat "$TREE/$file"; fi); then
    why="isn't $file as ${SHORT:-this commit} has it"
  else
    continue
  fi
  said=$((said + 1))
  echo "::warning title=Root's copy drifted::$copy $why"
  [ -z "${GITHUB_STEP_SUMMARY:-}" ] || {
    [ "$said" != 1 ] || printf '### Root'"'"'s copies that differ from %s\n\n' "${SHORT:-this commit}"
    printf -- '- `%s` %s\n' "$copy" "$why"
  } >> "$GITHUB_STEP_SUMMARY"
done <<< "$COPIES"
echo "root's copies: $((total - said)) of $total as ${SHORT:-this commit} has them"
exit 0
