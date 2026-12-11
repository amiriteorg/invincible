#!/usr/bin/env bash
# server-prof.sh <outdir> <idle-seconds>: the checkout's server, from source, on a copy of the pristine home,
# under --cpu-prof from start through <idle-seconds> after it records its runtime state; then SIGINT.
set -u
OUT=$1; IDLE=${2:-30}; B=$(cd "$(dirname "$0")" && pwd); CO=$(cd "$B/../../.." && pwd)
if [ -e "$OUT" ] && [ ! -f "$OUT/times.txt" ]; then echo "server-prof.sh: $OUT exists and isn't an earlier run" >&2; exit 2; fi
rm -rf "$OUT"; mkdir -p "$OUT/prof"; cp -cR "${PRISTINE:?PRISTINE names a seeded home, see README.md}" "$OUT/home"; H=$OUT/home; BASE=$H/.invincible-app
rm -f "$BASE/userdata/server-runtime.json"
mkdir -p "$H/tmp"
PORT=$(python3 -c 'import socket;s=socket.socket();s.bind(("127.0.0.1",0));print(s.getsockname()[1])')
cd $CO/apps/server
T0=$(python3 -c 'import time;print(int(time.time()*1000))')
env -i HOME=$H USER=$USER PATH=$H/bin:/usr/bin:/bin:/usr/sbin:/sbin TMPDIR=$H/tmp/ T3CODE_DEV_SEED=0 T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD=0 OTEL_SDK_DISABLED=true \
  $(command -v node) --cpu-prof --cpu-prof-dir="$OUT/prof" --cpu-prof-interval 500 src/bin.ts serve --base-dir "$BASE" --port $PORT --host 127.0.0.1 >"$OUT/server.log" 2>&1 &
PID=$!
until [ -f "$BASE/userdata/server-runtime.json" ]; do sleep 0.05; kill -0 $PID 2>/dev/null || break; done
T1=$(python3 -c 'import time;print(int(time.time()*1000))')
echo "t0=$T0 ready=$T1 readyMs=$((T1-T0))" > "$OUT/times.txt"
sleep "$IDLE"
T2=$(python3 -c 'import time;print(int(time.time()*1000))'); echo "idleFrom=$T1 idleTo=$T2" >> "$OUT/times.txt"
kill -INT $PID; wait $PID
ls "$OUT/prof"
