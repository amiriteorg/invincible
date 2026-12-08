#!/usr/bin/env bash
# team-validate.sh: the team benchmark's tasks validated (fork/baseline/TEAM-BENCH.md, "Validation"), as root on Ultra by a
# person who has read this version: from a root-owned copy of its commit, `bash fork/baseline/team-validate.sh`. For each
# task of team-manifest.json, run.mjs validate applies its pull requests' changes in order onto its parent in the runner's
# own clone of the repository (referenceOf), refuses a statement holding the reference's code, and runs its hidden check
# walled (WALL: a dynamic user, no network) on the parent and on the reference, three times each: a test counts only where
# its runs agree, a flaky one kept apart. It writes <out>/manifest.json, the manifest as found (each task's lists, flaky
# tests and reference tree, or why it left the set), and <out>/validate.json, for a person to read
# and commit. No zone runs or is touched: it writes the runner's work folder (/var/lib/invz-baseline: clones, packages)
# and its own <out> alone.
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
[ "$(id -u)" = 0 ] || { echo "as root" >&2; exit 1; }
if pgrep -x Runner.Worker > /dev/null; then echo "a CI job runs: again in a quiet window" >&2; exit 1; fi
NODE_HOME=$(readlink -f /opt/invz-inv2t/node)
[ -x "$NODE_HOME/bin/node" ] || { echo "no zone Node at /opt/invz-inv2t/node" >&2; exit 1; }
OUT=/var/lib/invz-baseline/team-validate/$(date -u +%Y%m%dT%H%M%SZ)
install -d -m 700 /var/lib/invz-baseline/team-validate "$OUT"
echo "== validating $HERE/team-manifest.json into $OUT"
if ! "$NODE_HOME/bin/node" "$HERE/run.mjs" validate "$OUT" --manifest "$HERE/team-manifest.json" \
  --node "$NODE_HOME/bin" --write > "$OUT/validate.log" 2>&1; then
  tail -n 20 "$OUT/validate.log" >&2
  echo "== validation stopped before its end: $OUT/validate.log" >&2
  exit 1
fi
# Each task's line: what it fixed and kept, or why it isn't validated (which leaves a group out).
grep -E '^team-[0-9]+: ' "$OUT/validate.log" || true
echo "== the manifest as found: $OUT/manifest.json (findings: $OUT/validate.json, log: $OUT/validate.log)"
