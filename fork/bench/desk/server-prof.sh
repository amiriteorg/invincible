#!/usr/bin/env bash
# server-prof.sh <outdir> <idle-seconds>: the checkout's server, from source, on a copy of the pristine home,
# under --cpu-prof from start through <idle-seconds> after it records its runtime state; then SIGINT.
set -u
OUT=${1:?server-prof.sh <outdir> [idle-seconds]}; IDLE=${2:-30}; B=$(cd "$(dirname "$0")" && pwd); CO=$(cd "$B/../../.." && pwd)
# A new folder only: nothing that exists is ever replaced or removed.
if [ -e "$OUT" ]; then echo "server-prof.sh: $OUT exists; name a new folder" >&2; exit 2; fi
mkdir -p "$OUT/prof"; OUT=$(cd "$OUT" && pwd)
cp -cR "${PRISTINE:?PRISTINE names a seeded home, see README.md}" "$OUT/home" || exit 1; H=$OUT/home; BASE=$H/.invincible-app
rm -f "$BASE/userdata/server-runtime.json"
mkdir -p "$H/tmp"
PORT=$(python3 -c 'import socket;s=socket.socket();s.bind(("127.0.0.1",0));print(s.getsockname()[1])')
cd $CO/apps/server
T0=$(python3 -c 'import time;print(int(time.time()*1000))')
env -i "HOME=$H" "USER=$USER" "PATH=$H/bin:/usr/bin:/bin:/usr/sbin:/sbin" "TMPDIR=$H/tmp/" T3CODE_DEV_SEED=0 T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD=0 OTEL_SDK_DISABLED=true \
  "$(command -v node)" --cpu-prof --cpu-prof-dir="$OUT/prof" --cpu-prof-interval 500 src/bin.ts serve --base-dir "$BASE" --port $PORT --host 127.0.0.1 >"$OUT/server.log" 2>&1 &
PID=$!
# However this script ends, its server doesn't outlive it.
trap 'kill -INT $PID 2>/dev/null; wait $PID 2>/dev/null' EXIT
until [ -f "$BASE/userdata/server-runtime.json" ]; do sleep 0.05; kill -0 $PID 2>/dev/null || break; done
if [ ! -f "$BASE/userdata/server-runtime.json" ]; then echo "server-prof.sh: the server exited before it was ready; see $OUT/server.log" >&2; exit 1; fi
T1=$(python3 -c 'import time;print(int(time.time()*1000))')
echo "t0=$T0 ready=$T1 readyMs=$((T1-T0))" > "$OUT/times.txt"
sleep "$IDLE"
T2=$(python3 -c 'import time;print(int(time.time()*1000))'); echo "idleFrom=$T1 idleTo=$T2" >> "$OUT/times.txt"
kill -INT $PID; wait $PID; trap - EXIT
ls "$OUT/prof"
