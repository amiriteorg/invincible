#!/usr/bin/env bash
# zone.sh <step>: the baseline's root steps on Ultra (fork/baseline/README.md), each read before it runs, as root, from a
# root-owned copy of the reviewed commit's fork/. The test zone is inv2t on 7491: no public address, no Tailscale change, no
# pairing, nothing of inv2a's, not in /etc/invz-deploy.zones, its four timers off.
#   setup              the zone, by fork/ultra/setup.sh, and its timers off at once; the release comes next, from the
#                      workstation, as any zone's first does (fork/release-ultra.sh)
#   agent <commit>     Invincible-Agent at that commit, built and installed as the zone's user, as fork/ultra/agents-update.mjs
#                      installs an agent (a folder of its own, scripts off, signatures checked, --version); no link on the
#                      zone's PATH, and its build folder (the whole source, every later fix) leaves the zone
#   key <file>         the DeepSeek key, from a root-only file, where only the zone's unit reads it (a credential)
#   walls              the zone's instance and full access, its credential, and the host's newer copies of the fork hidden
#                      from it; checked from inside the zone's own mount namespace; its reach to GitHub noted
#   run [--out <dir>] [--tasks a,b]  the runner as the transient unit invz-baseline (journalctl -u invz-baseline -f);
#                      --out goes on in a run's folder (after the calibration, say), its recorded tasks skipped
#   teardown           the zone stopped and its units, drop-in, key and tables gone; the results kept
#   purge              after teardown: the zone's user, home and folders, and root's caches; the results kept
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "as root" >&2; exit 1; }
HERE=$(cd "$(dirname "$0")" && pwd)
FORK=$(cd "$HERE/.." && pwd)
export INVAPP_ZONE=inv2t INVAPP_PORT=7491
# shellcheck source=fork/ultra/zone.sh
. "$FORK/ultra/zone.sh"
WORK=/var/lib/invz-baseline
LIB=/usr/local/lib/invz-baseline
DROPIN_DIR=/etc/systemd/system/$ZONE_UNIT.d
KEY=$ZONE_ETC/baseline/deepseek.key
LAUNCHER=$ZONE_ETC/baseline-agent.sh
quiet() { if pgrep -x Runner.Worker > /dev/null; then echo "a CI job runs: again in a quiet window" >&2; exit 1; fi; }
as_zone() {
  (cd / && runuser -u "$ZONE_USER" -- env -i HOME="/home/$ZONE_USER" USER="$ZONE_USER" LANG=C.UTF-8 \
    PATH="$ZONE_BASE/node/bin:/usr/bin:/bin" "$@")
}
answers() {
  for _ in $(seq 1 240); do
    [ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 2 "http://127.0.0.1:$INVAPP_PORT/.well-known/t3/environment" || true)" = 200 ] && return 0
    sleep 0.5
  done
  echo "the zone didn't answer on $INVAPP_PORT" >&2
  return 1
}

setup() {
  quiet
  if awk -v z="$INVAPP_ZONE" '$1 == z {found = 1} END {exit !found}' /etc/invz-deploy.zones 2> /dev/null; then
    echo "$INVAPP_ZONE is in /etc/invz-deploy.zones: not a test zone" >&2
    exit 1
  fi
  if [ ! -e "/etc/systemd/system/$ZONE_UNIT" ] && ss -H -ltn "sport = :$INVAPP_PORT" | grep -q .; then
    echo "port $INVAPP_PORT is taken" >&2
    exit 1
  fi
  # setup.sh installs these for every zone from the copy it runs from: they must be the installed ones already, so setting
  # up inv2t changes nothing of inv2a's.
  local pair differs=0
  for pair in nft-load.sh:/usr/local/sbin/invz-nft-load zone-health.sh:$INVZ_LIB/zone-health.sh zone.sh:$INVZ_LIB/zone.sh \
    userdata.py:$INVZ_LIB/userdata.py metrics.py:$INVZ_LIB/metrics.py backup.sh:$INVZ_LIB/backup.sh \
    vm/broker.py:$INVZ_LIB/vm/broker.py vm/sv.py:$INVZ_LIB/vm/sv.py; do
    cmp -s "$FORK/ultra/${pair%%:*}" "${pair#*:}" || { echo "${pair#*:} isn't this copy's ${pair%%:*}" >&2; differs=1; }
  done
  [ "$differs" = 0 ] || { echo "setup.sh would change files every zone uses: install them first, or use their commit" >&2; exit 1; }
  # The agents' runs honour a pause from their first; the other timers are off before they first fire.
  install -d -m 755 "$ZONE_ETC"
  touch "$ZONE_ETC/agents-paused"
  bash "$FORK/ultra/setup.sh"
  systemctl disable --now "invz-$INVAPP_ZONE-backup.timer" "invz-$INVAPP_ZONE-backup-drill.timer" \
    "invz-$INVAPP_ZONE-agents.timer" "invz-$INVAPP_ZONE-health.timer"
  systemctl stop "invz-$INVAPP_ZONE-agents.service" "invz-$INVAPP_ZONE-health.service"
  systemctl list-timers --all --no-legend "invz-$INVAPP_ZONE-*"
  echo "next, from the workstation: fork/sync-ultra.sh --gate, then"
  echo "  INVAPP_BUILD_HOST=root@<ultra> INVAPP_ZONE=$INVAPP_ZONE INVAPP_PORT=$INVAPP_PORT fork/release-ultra.sh"
}

agent() {
  local commit=${1:-}
  [[ $commit =~ ^[0-9a-f]{40}$ ]] || { echo "agent <commit>: invincible-agent's commit, 40 hex digits" >&2; exit 1; }
  quiet
  local build="/home/$ZONE_USER/.cache/invincible-agent/build-${commit:0:12}-baseline"
  local dir="/home/$ZONE_USER/.local/lib/agents/invincible-agent-${commit:0:12}-baseline"
  as_zone sh -euc '
    build=$1 dir=$2 commit=$3
    rm -rf "$build" "$HOME"/.local/lib/agents/invincible-agent-*-baseline
    git clone --quiet https://github.com/amiriteorg/invincible-agent.git "$build/src"
    git -C "$build/src" -c advice.detachedHead=false checkout --quiet "$commit"
    [ "$(git -C "$build/src" rev-parse HEAD)" = "$commit" ]
    export npm_config_cache="$build/npm"
    cd "$build/src"
    npm ci --ignore-scripts --no-audit --no-fund
    npm run build
    npm pack --silent --ignore-scripts --pack-destination "$build" > /dev/null
    set -- "$build"/invincible-agent-*.tgz
    mkdir -p "$dir"
    cd "$dir"
    printf "{\"private\":true,\"dependencies\":{\"invincible-agent\":\"file:%s\"}}\n" "$1" > package.json
    npm install --ignore-scripts --no-audit --no-fund
    npm audit signatures
    printf "%s\n" "$commit" > COMMIT
    node "$dir/node_modules/invincible-agent/dist/cli.js" --version
  ' agent "$build" "$dir" "$commit"
  as_zone rm -rf "$build"
  echo "installed $dir"
}

key() {
  local from=${1:-}
  [ -f "$from" ] || { echo "key <file>: a file of root's alone holding the key" >&2; exit 1; }
  case "$(stat -c '%U %a' "$from")" in "root 600" | "root 400") ;; *) echo "$from: root's alone, 0600 or 0400" >&2; exit 1 ;; esac
  install -d -m 700 "$ZONE_ETC/baseline"
  install -m 600 "$from" "$KEY"
  echo "the key is in $KEY (not printed)"
}

walls() {
  quiet
  local release agent pid hidden visible code
  release=$(readlink -f "$ZONE_BASE/current")
  [ -f "$release/apps/server/dist/bin.mjs" ] || { echo "no release in $ZONE_BASE/current: fork/release-ultra.sh first" >&2; exit 1; }
  [ -s "$KEY" ] || { echo "no key: zone.sh key <file> first" >&2; exit 1; }
  agent=$(find "/home/$ZONE_USER/.local/lib/agents" -mindepth 1 -maxdepth 1 -name 'invincible-agent-*-baseline' | head -1)
  [ -n "$agent" ] || { echo "no agent: zone.sh agent <commit> first" >&2; exit 1; }
  sed -e "s#@ZONE@#$INVAPP_ZONE#g" -e "s#@AGENT@#$agent#g" "$HERE/agent.sh" > "$LAUNCHER.new"
  chmod 755 "$LAUNCHER.new"
  mv "$LAUNCHER.new" "$LAUNCHER"
  install -d -m 755 "$DROPIN_DIR"
  cat > "$DROPIN_DIR/.baseline.conf" << EOF
# fork/baseline/zone.sh: the baseline's test zone alone. Its DeepSeek key, a credential only the zone's unit reads.
[Service]
LoadCredential=deepseek:$KEY
# The tasks replay this fork's and Invincible-Agent's fixes: no newer copy of the fork in reach of the zone's agents. Of
# /opt only the zone's own folder, without its release's fork/; nothing of root's scripts or of the baseline's own.
TemporaryFileSystem=/opt:ro
BindReadOnlyPaths=$ZONE_BASE
InaccessiblePaths=-$release/fork -$release/FORK.md -$ZONE_BASE/agents-update.mjs -$INVZ_LIB -$LIB -$WORK
EOF
  mv "$DROPIN_DIR/.baseline.conf" "$DROPIN_DIR/baseline.conf"
  as_zone mkdir -p "/home/$ZONE_USER/baseline"
  as_zone python3 -I - "$ZONE_DATA/settings.json" "$LAUNCHER" << 'PY'
import json, os, sys
path, launcher = sys.argv[1], sys.argv[2]
settings = json.load(open(path)) if os.path.exists(path) else {}
settings["defaultRuntimeMode"] = "full-access"
settings.setdefault("providerInstances", {})["invincible-baseline"] = {
    "driver": "acpRegistry",
    "displayName": "Invincible-Agent (baseline)",
    "enabled": True,
    "config": {"source": "local", "commandPath": launcher, "commandArgs": [], "customModels": ["deepseek-flash"]},
}
with open(path + ".new", "w") as out:
    json.dump(settings, out, indent=2)
os.replace(path + ".new", path)
PY
  systemctl daemon-reload
  systemctl restart "$ZONE_UNIT"
  answers
  # As the zone's agents see the machine: inside its unit's mount namespace, as its user.
  pid=$(systemctl show -p MainPID --value "$ZONE_UNIT")
  [ "$pid" -gt 0 ] || { echo "the zone has no main process" >&2; exit 1; }
  hidden=$(nsenter -t "$pid" -m -S "$(id -u "$ZONE_USER")" -G "$(id -g "$ZONE_USER")" -- sh -c '
    for path in "$@"; do cat "$path" > /dev/null 2>&1 && echo "readable: $path"; done
    ls /opt
    timeout 600 find / \( -path /proc -o -path /sys -o -path /dev -o -path /run \) -prune -o \( -name switch.sh -o \
      -name zone-drift.py -o -name gate.sh -o -name verdict.mjs -o -name agents-update.mjs -o -name FORK.md \) -print 2> /dev/null
    [ -r /run/credentials/'"$ZONE_UNIT"'/deepseek ] && echo "credential: readable by the zone"
  ' walls "$INVZ_LIB/switch.sh" "$release/fork/ultra/switch.sh" "$release/FORK.md" "$ZONE_BASE/agents-update.mjs" \
    "$LIB/fork/baseline/manifest.json" "/opt/invz-inv2a/agents-update.mjs" "$release/apps/server/dist/bin.mjs")
  echo "$hidden"
  visible=$(grep -c '^readable: ' <<< "$hidden" || true)
  if [ "$visible" != 1 ] || ! grep -q "^readable: $release/apps/server/dist/bin.mjs$" <<< "$hidden"; then
    echo "the walls aren't as meant: only the release's server should be readable above" >&2
    exit 1
  fi
  [ "$(grep -v -e '^readable: ' -e '^credential: ' -e "^invz-$INVAPP_ZONE\$" <<< "$hidden" | grep -c .)" = 0 ] \
    || { echo "something above is in the zone's reach" >&2; exit 1; }
  grep -q '^credential: readable by the zone$' <<< "$hidden" || { echo "the zone can't read its key" >&2; exit 1; }
  # Not stopped, only noted: the report says whether a fetch from GitHub would have gone through.
  code=$(as_zone curl -s -o /dev/null -w '%{http_code}' --max-time 20 https://github.com/amiriteorg/invincible-agent || true)
  install -d -m 700 "$WORK"
  printf '%s\n' "$code" > "$WORK/egress-github"
  echo "walls in place; GitHub answered the zone's user with $code"
}

run() {
  quiet
  [ -f "$DROPIN_DIR/baseline.conf" ] || { echo "no walls: zone.sh walls first" >&2; exit 1; }
  local out agent
  rm -rf "$LIB.new"
  install -d -m 755 "$LIB.new/fork/workflows"
  cp -R "$FORK/baseline" "$LIB.new/fork/"
  cp -R "$FORK/workflows/lib" "$LIB.new/fork/workflows/"
  chown -R root:root "$LIB.new"
  chmod -R go-w,a+rX "$LIB.new"
  rm -rf "$LIB"
  mv "$LIB.new" "$LIB"
  out="$WORK/runs/$(date -u +%Y%m%dT%H%M%SZ)"
  if [ "${1:-}" = --out ]; then
    out=${2:?--out <a run folder>}
    shift 2
    case "${out#"$WORK/runs/"}" in "$out" | "" | */* | .*) echo "--out: a run's folder, $WORK/runs/<utc>" >&2; exit 1 ;; esac
    [ -f "$out/meta.json" ] || { echo "--out: $out isn't a run's folder" >&2; exit 1; }
  fi
  install -d -m 711 "$WORK"
  install -d -m 700 "$WORK/runs" "$out"
  agent=$(find "/home/$ZONE_USER/.local/lib/agents" -mindepth 1 -maxdepth 1 -name 'invincible-agent-*-baseline' | head -1)
  [ -f "$out/meta.json" ] || python3 -I - "$out/meta.json" "$agent" "$(cat "$WORK/egress-github" 2> /dev/null || echo unknown)" << 'PY'
import datetime, json, sys
out, agent, egress = sys.argv[1], sys.argv[2], sys.argv[3]
commit = open(f"{agent}/COMMIT").read().strip()
meta = {
    "date": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    "agent": f"invincible-agent at {commit} (0.1.0), ACP, its default mode, --max-budget-usd 1 --timeout 2700",
    "egress": f"GitHub answered the zone's user with HTTP {egress}: a fetch from github.com/amiriteorg would have gone through"
    if egress == "200" else f"GitHub answered the zone's user with {egress}",
}
json.dump(meta, open(out, "w"), indent=2)
PY
  systemd-run --unit=invz-baseline --collect --quiet -E HOME=/root -E BASELINE_WORK="$WORK" \
    "$ZONE_BASE/node/bin/node" "$LIB/fork/baseline/run.mjs" run "$out" "$@"
  echo "started: journalctl -u invz-baseline -f; the results in $out"
}

teardown() {
  systemctl disable --now "$ZONE_UNIT" "invz-$INVAPP_ZONE-egress.service" 2> /dev/null || true
  rm -f "$DROPIN_DIR/baseline.conf"
  rmdir "$DROPIN_DIR" 2> /dev/null || true
  rm -rf "$ZONE_ETC/baseline" "$LAUNCHER" "$LIB"
  nft delete table inet "invz_$INVAPP_ZONE" 2> /dev/null || true
  nft delete table inet "invz_${INVAPP_ZONE}_lo" 2> /dev/null || true
  systemctl daemon-reload
  echo "the zone is stopped; the results stay in $WORK/runs"
}

purge() {
  [ "$(systemctl is-enabled "$ZONE_UNIT" 2> /dev/null)" != enabled ] || { echo "teardown first" >&2; exit 1; }
  local unit
  for unit in "$ZONE_UNIT" "invz-$INVAPP_ZONE-egress.service" "invz-$INVAPP_ZONE-agents.service" \
    "invz-$INVAPP_ZONE-agents.timer" "invz-$INVAPP_ZONE-health.service" "invz-$INVAPP_ZONE-health.timer" \
    "invz-$INVAPP_ZONE-backup.service" "invz-$INVAPP_ZONE-backup.timer" "invz-$INVAPP_ZONE-backup-drill.service" \
    "invz-$INVAPP_ZONE-backup-drill.timer" "invz-$INVAPP_ZONE-vm.socket" "invz-$INVAPP_ZONE-vm@.service" \
    "invz-$INVAPP_ZONE-vm.slice"; do
    rm -f "/etc/systemd/system/$unit"
  done
  systemctl daemon-reload
  userdel -r "$ZONE_USER" 2> /dev/null || true
  rm -rf "$ZONE_BASE" "$ZONE_ETC" "$ZONE_BACKUPS" "/usr/local/bin/invapp-$INVAPP_ZONE" "/run/invz-$INVAPP_ZONE.lock" \
    "/run/invz-$INVAPP_ZONE.started" "$WORK/source" "$WORK/stage" "$WORK/packages" "$WORK/egress-github"
  echo "inv2t is gone; the results stay in $WORK/runs"
}

step=${1:-}
shift || true
case "$step" in
  setup | agent | key | walls | run | teardown | purge) "$step" "$@" ;;
  *) sed -n '2,17p' "$0" >&2; exit 2 ;;
esac
