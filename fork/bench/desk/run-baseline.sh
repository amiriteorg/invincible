#!/usr/bin/env bash
# run-baseline.sh <outdir> <runs> [app]: per round, a fresh copy of the pristine home launched twice (first launch, relaunch).
set -u
OUT=${1:?run-baseline.sh <outdir> <runs> [app]}; N=${2:?runs}
export BENCH_APP=${3:-${BENCH_APP:-/Applications/Invincible Desk.app/Contents/MacOS/Invincible}}
B=$(cd "$(dirname "$0")" && pwd)
# A new folder only, so its results are this run's alone and the homes it removes are copies it made.
if [ -e "$OUT" ]; then echo "run-baseline.sh: $OUT exists; name a new folder" >&2; exit 2; fi
mkdir -p "$OUT"; OUT=$(cd "$OUT" && pwd)
for i in $(seq 1 $N); do
  H=$OUT/home-$i; cp -cR "${PRISTINE:?PRISTINE names a seeded home, see README.md}" "$H" || exit 1
  echo "round $i load: $(sysctl -n vm.loadavg)" >> "$OUT/load.txt"
  node "$B/measure.mjs" "$H" 9340 "first-$i" "$OUT/first-$i.json" >> "$OUT/log.txt" 2>&1 ||
    { echo "run-baseline.sh: first-$i failed; see $OUT/log.txt" >&2; exit 1; }
  sleep 3
  node "$B/measure.mjs" "$H" 9341 "relaunch-$i" "$OUT/relaunch-$i.json" >> "$OUT/log.txt" 2>&1 ||
    { echo "run-baseline.sh: relaunch-$i failed; see $OUT/log.txt" >&2; exit 1; }
  rm -rf "$H"; sleep 3
done
echo done >> "$OUT/log.txt"
