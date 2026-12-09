#!/usr/bin/env bash
# fresh-trial.sh: the team benchmark's fresh zone tried on the test zone before its first batch (fork/baseline/TEAM-BENCH.md,
# "A run"), as root on Ultra by a person who has read this version: from a root-owned copy of its commit, `bash
# fork/baseline/fresh-trial.sh`, in a quiet window, on the zone as `zone.sh walls --harness team --budget 5` left it: up,
# inside the team's walls. It starts nothing: a stopped zone, or walls last checked for another harness, it refuses
# before anything moves, and it leaves the zone as it found it. run.mjs fresh-trial stops the zone, renames its data
# (~/.invincible-app) and IA's sessions folder aside into <out>/zone-before (root's, 700), starts it fresh (walls'
# settings alone, no run, empty sessions, the team workflow where the release has it) and looks; then it keeps the fresh
# state in <out>/trial-fresh, puts the zone's own data back by rename and starts it again: the very folders it had (their
# inodes) and its runs. Then, where the zone's release has the team workflow (#99), the dry run: team-1's
# three arms through the real workflow engine, each on a fresh zone, with an agent that spends nothing
# (fork/baseline/fake-agent.mjs), to a record per arm and a report row each in <out>/dry-run, the zone's own data back
# after it. Each check is said; it exits 0 when all held. It writes nothing outside the zone's home but <out> and the
# runner's work folder (the check's packages).
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
[ "$(id -u)" = 0 ] || { echo "as root" >&2; exit 1; }
if pgrep -x Runner.Worker > /dev/null; then echo "a CI job runs: again in a quiet window" >&2; exit 1; fi
NODE_HOME=$(readlink -f /opt/invz-inv2t/node)
[ -x "$NODE_HOME/bin/node" ] || { echo "no zone Node at /opt/invz-inv2t/node" >&2; exit 1; }
systemctl is-active --quiet invz-inv2t.service \
  || { echo "the zone is stopped: zone.sh walls --harness team --budget 5 first, which starts it inside its walls" >&2; exit 1; }
grep -qx 'harness team' /etc/invz-inv2t/baseline/walls.ok 2> /dev/null \
  || { echo "walls weren't last checked for the team: zone.sh walls --harness team --budget 5 first" >&2; exit 1; }
WORK=/var/lib/invz-baseline
[ ! -e "$WORK/zone-aside" ] \
  || { echo "a team batch's zone data is aside already: its batch, or zone.sh teardown, puts it back first" >&2; exit 1; }
[ "$(systemctl is-active invz-baseline.service 2> /dev/null || true)" = inactive ] \
  || { echo "invz-baseline.service is already running: wait for it or zone.sh teardown first" >&2; exit 1; }
OUT=$WORK/fresh-trial/$(date -u +%Y%m%dT%H%M%SZ)
install -d -m 700 "$WORK/fresh-trial" "$OUT"
echo "== the fresh zone tried, into $OUT"
# As the runner's unit (zone.sh run's own), so the dry run's bound task units (BindsTo=invz-baseline.service) exercise the
# real lifecycle: same environment, waits for its exit, and holds the runner's lock (flock -o keeps it from what the trial
# starts).
systemd-run --unit=invz-baseline --wait --pipe --collect --quiet -E HOME=/root -E BASELINE_WORK="$WORK" -- \
  flock -o -w 60 /run/invz-baseline.lock "$NODE_HOME/bin/node" "$HERE/run.mjs" fresh-trial "$OUT" \
  || { echo "== the trial didn't hold: its lines above; the zone's data, if aside, in $OUT/zone-before" >&2; exit 1; }
echo "== held: the zone's own data is back; the fresh zone's state is in $OUT/trial-fresh"
