#!/usr/bin/env bash
# seed.sh <scratch-root> <long-turns>: a scratch HOME whose ~/.invincible-app holds one long replayed thread.
set -euo pipefail
ROOT=${1:?seed.sh <scratch-root> [turns]}; TURNS=${2:-40}
CO=$(cd "$(dirname "$0")/../../.." && pwd)
H=$ROOT/home; BASE=$H/.invincible-app; PROJ=$H/project
# Only a root this script made (or none) is replaced: a typo must not empty someone's folder.
if [ -e "$ROOT" ] && [ ! -f "$ROOT/seeded.txt" ]; then echo "seed.sh: $ROOT exists and isn't a seeded root" >&2; exit 2; fi
rm -rf "$ROOT"; mkdir -p "$BASE/userdata" "$PROJ" "$H/bin" "$H/tmp"
NODE=$(command -v node)
printf '#!/bin/sh\necho "no model" >&2; exit 1\n' > "$H/bin/no-model"; chmod +x "$H/bin/no-model"
cat > "$BASE/userdata/settings.json" <<JSON
{"defaultModelSelection":{"instanceId":"devReplay","model":"bench-heavy"},
 "providerInstances":{
  "codex":{"driver":"codex","enabled":false,"config":{"binaryPath":"$H/bin/no-model"}},
  "claudeAgent":{"driver":"claudeAgent","enabled":false},"cursor":{"driver":"cursor","enabled":false},
  "muse":{"driver":"muse","enabled":false},"pi":{"driver":"pi","enabled":false},
  "opencode":{"driver":"opencode","enabled":false},"antigravity":{"driver":"antigravity","enabled":false},
  "devReplay":{"displayName":"Replay (dev)","driver":"acpRegistry","config":{"source":"local","commandPath":"$NODE","commandArgs":["$CO/apps/server/scripts/dev-replay-agent.ts"]}}}}
JSON
( cd "$PROJ" && git -c init.defaultRefFormat=files init -q -b main && echo "# bench" > README.md && git add . && git -c user.email=bench@example.invalid -c user.name=bench commit -qm init )
export HOME=$H TMPDIR=$H/tmp/ PATH=$H/bin:$PATH T3CODE_DEV_SEED=0 T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD=0 OTEL_SDK_DISABLED=true
unset T3CODE_HOME INVAPP_HOME VITE_HTTP_URL VITE_WS_URL
PORT=$(python3 -c 'import socket;s=socket.socket();s.bind(("127.0.0.1",0));print(s.getsockname()[1])')
cd $CO/apps/server
node src/bin.ts serve --base-dir "$BASE" --port $PORT --host 127.0.0.1 >"$ROOT/server.log" 2>&1 &
SPID=$!
trap 'kill $SPID 2>/dev/null; wait $SPID 2>/dev/null' EXIT
for i in $(seq 1 300); do [ -f "$BASE/userdata/server-runtime.json" ] && curl -fs -o /dev/null http://127.0.0.1:$PORT/ && break; sleep 0.5; done
cli() { node src/bin.ts "$@" --base-dir "$BASE"; }
cli project add "$PROJ" >/dev/null
start() { # title model
  local out=""
  for i in $(seq 1 60); do
    out=$(cli thread start "$PROJ" "Start" --title "$1" --provider devReplay --model "$2" --wait --json 2>&1) && break
    echo "$out" | grep -q "not advertised" || { echo "start failed: $out" >&2; exit 1; }
    sleep 2
  done
  echo "$out" | python3 -c 'import sys,json,re; t=sys.stdin.read(); m=re.search(r"\{.*\}", t, re.S); print(json.loads(m.group(0))["threadId"])'
}
LONG=$(start "Bench long" bench-heavy)
for t in $(seq 2 $TURNS); do cli thread send "$LONG" "Turn $t" --wait --json >/dev/null 2>&1 || true; done
for n in a b c; do start "Bench short $n" multi-turn >/dev/null; done
echo "long=$LONG" > "$ROOT/seeded.txt"
cli thread show "$LONG" --messages 0 --json | head -c 400; echo
