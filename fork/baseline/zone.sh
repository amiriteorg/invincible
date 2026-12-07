#!/usr/bin/env bash
# zone.sh <step>: the baseline's root steps on Ultra (fork/baseline/README.md), each read before it runs, as root, from a
# root-owned copy of the reviewed commit's fork/. The test zone is inv2t on 7491: no public address, no Tailscale change, no
# pairing, nothing of inv2a's, not in /etc/invz-deploy.zones, its four timers off.
#   setup              the zone, by fork/ultra/setup.sh, and its timers off at once; the release comes next, from the
#                      workstation, as any zone's first does (fork/release-ultra.sh)
#   agent <commit>     Invincible-Agent at that commit, built and installed as the zone's user, as fork/ultra/agents-update.mjs
#                      installs an agent (a folder of its own, scripts off, signatures checked, --version); no link on the
#                      zone's PATH, and its build folder (the whole source, every later fix) leaves the zone
#   harnesses          the CLIs a comparison runs headless (run.mjs pins: the TB2 rig's), each installed as agent does
#   key <file>         the DeepSeek key, from a root-only file, where only the zone's unit reads it (a credential)
#   walls              the zone's instance and full access, its credential, and the host's newer copies of the fork hidden
#                      from it; checked from inside the zone's own mount namespace; its reach to GitHub noted
#   run [--out <dir>] [--tasks a,b] [--harness <name>]  the runner as the transient unit invz-baseline (journalctl -u
#                      invz-baseline -f); --out goes on in a run's folder, its recorded tasks skipped; --harness wrangler
#                      (the default), invincible-agent, claude-code or opencode
#   teardown           the zone stopped and its units, drop-in, key and tables gone; the results kept
#   purge              after teardown: the zone's user, home and folders, and root's caches; the results kept
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
FORK=$(cd "$HERE/.." && pwd)
export INVAPP_ZONE=inv2t INVAPP_PORT=7491
# shellcheck source=fork/ultra/zone.sh
. "$FORK/ultra/zone.sh"
WORK=/var/lib/invz-baseline
LIB=/usr/local/lib/invz-baseline
DROPIN_DIR=/etc/systemd/system/$ZONE_UNIT.d
KEY=$ZONE_ETC/baseline/deepseek.key
LAUNCHER=$ZONE_ETC/baseline-agent.sh
# What walls checked last, written once every check passed: run starts only on the drop-in, launcher, release and agent
# it names.
WALLS_OK=$ZONE_ETC/baseline/walls.ok
# Written last by a teardown that stopped everything; purge removes nothing without it.
TEARDOWN_OK=$WORK/teardown.ok
# One step at a time, the runner's whole run among them: its unit holds this lock for as long as it runs.
LOCK=/run/invz-baseline.lock
# The slice a headless task's unit runs in (fork/baseline/run.mjs SLICE), its cgroup, and the loopback rule that lets its
# units reach their own listeners as the zone's unit reaches its own: there before the zone starts, which loads the rule.
SLICE=invz-$INVAPP_ZONE-baseline.slice
SLICE_CGROUP=invz.slice/invz-$INVAPP_ZONE.slice/invz-$INVAPP_ZONE-baseline.slice
LOOPBACK_RULE=$ZONE_ETC/baseline/loopback.nft
# What walls runs in the zone's mount namespace, as its user (fork/baseline/probe.sh, the runner's too).
PROBE=$(cat "$HERE/probe.sh")
quiet() { if pgrep -x Runner.Worker > /dev/null; then echo "a CI job runs: again in a quiet window" >&2; exit 1; fi; }
as_zone() {
  (cd / && runuser -u "$ZONE_USER" -- env -i HOME="/home/$ZONE_USER" USER="$ZONE_USER" LANG=C.UTF-8 \
    PATH="$ZONE_BASE/node/bin:/usr/bin:/bin" "$@") 8>&-
}
# The one installed baseline agent, as "<folder> <commit>": exactly one folder invincible-agent-<12 hex>-baseline, its COMMIT
# a full commit beginning with those 12, listed and read as the zone's user (root never follows the zone's paths). Anything
# else is refused, so the path is fixed text and hex alone wherever it goes.
agent_dir() {
  local agents=${1:-/home/$ZONE_USER/.local/lib/agents} found prefix commit
  found=$(as_zone find "$agents" -mindepth 1 -maxdepth 1 -name 'invincible-agent-*-baseline' 2> /dev/null) || true
  if [ "$(grep -c . <<< "$found")" != 1 ] || [[ ! $found =~ ^$agents/invincible-agent-([0-9a-f]{12})-baseline$ ]]; then
    echo "not one installed agent named invincible-agent-<12 hex>-baseline in $agents: ${found:-none}" >&2
    return 1
  fi
  prefix=${BASH_REMATCH[1]}
  commit=$(as_zone cat "$found/COMMIT" 2> /dev/null) || true
  if [[ ! $commit =~ ^[0-9a-f]{40}$ ]] || [ "${commit:0:12}" != "$prefix" ]; then
    echo "$found/COMMIT doesn't name the commit its folder does" >&2
    return 1
  fi
  printf '%s %s\n' "$found" "$commit"
}

# The launcher, fork/baseline/agent.sh with the zone and the agent's folder in: put in as text, never read as a program.
render_launcher() {
  local template
  template=$(< "$HERE/agent.sh")
  template=${template//@ZONE@/"$INVAPP_ZONE"}
  template=${template//@AGENT@/"$1"}
  printf '%s\n' "$template"
}

# The lock, or exit: lock [<seconds to wait>]. A step, or the runner, that holds it is waited for that long, else refused.
# It is held on fd 8, which nothing started as the zone's user gets (8>&-): a process of theirs that outlived the step
# would hold it still.
lock() {
  exec 8>> "$LOCK"
  chmod 600 "$LOCK"
  flock -w "${1:-0}" 8 || { echo "another zone.sh step, or the runner, holds $LOCK" >&2; exit 1; }
}

# The installed agent's files' hash, read as the zone's user by the runner's own code, so walls and the runner agree.
agent_hash() {
  "$ZONE_BASE/node/bin/node" "$HERE/run.mjs" tree-hash "$1" --node "$ZONE_BASE/node/bin" 8>&-
}

# The baseline slice's loopback rule from the zone's own (setup.sh's, in loopback_rule <the zone's loopback.nft>): the
# zone's accept rule as it is, its unit's cgroup swapped for the slice's, put before the zone's reject. Refused where the
# zone's rule isn't there just once.
loopback_rule() {
  local own="socket cgroupv2 level 2 \"system.slice/$ZONE_UNIT\" accept" found
  found=$(grep -F -- "$own" "$1" 2> /dev/null) || true
  if [ "$(grep -c . <<< "$found")" != 1 ] || [[ ! $found =~ ^[[:space:]]*(iifname \"lo\" ct mark 0x[0-9a-f]+ ct state new )$own$ ]]; then
    echo "not the zone's one loopback rule in $1" >&2
    return 1
  fi
  printf '# fork/baseline/zone.sh walls: the loopback rule of the zone (%s), for its baseline slice.\n' "$1"
  printf 'insert rule inet invz_%s_lo in %ssocket cgroupv2 level 3 "%s" accept\n' "$INVAPP_ZONE" "${BASH_REMATCH[1]}" "$SLICE_CGROUP"
}

# Whether what the probe saw is the walls as meant: each path hidden, the server readable, the zone's own folder alone in
# /opt, nothing found elsewhere, the scan whole, the key in reach. The differences go to stderr.
walls_verdict() {
  local seen=$1 server=$2 path expected=()
  shift 2
  expected=("readable: $server" "invz-$INVAPP_ZONE" "credential: readable by the zone")
  for path in "$@"; do expected+=("hidden: $path"); done
  diff <(printf '%s\n' "${expected[@]}" | sort) <(sort <<< "$seen") >&2
}

# What walls checked: the drop-in and launcher as they are, the release it hid, the agent's commit, folder and files'
# hash. walls_state <commit> <release> <folder> <hash>; the runner reads release, folder and agent before each task.
walls_state() {
  printf 'dropin %s\nlauncher %s\nrelease %s\ncommit %s\nfolder %s\nagent %s\n' \
    "$(sha256sum < "$DROPIN_DIR/baseline.conf" | cut -d' ' -f1)" "$(sha256sum < "$LAUNCHER" | cut -d' ' -f1)" "$2" "$1" "$3" "$4"
}

# Nothing of the zone's user runs; anything that does is listed, never killed.
zone_quiet() {
  if pgrep -u "$ZONE_USER" > /dev/null; then
    echo "processes of $ZONE_USER still run:" >&2
    pgrep -l -u "$ZONE_USER" >&2
    return 1
  fi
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
  bash "$FORK/ultra/setup.sh" 8>&-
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
  # The build holds the agent's whole source and history, every later fix: it goes however this ends, and so does a
  # half-made install.
  as_zone sh -euc '
    build=$1 dir=$2 commit=$3
    trap '"'"'said=$?; rm -rf "$build"; [ "$said" = 0 ] || rm -rf "$dir"'"'"' EXIT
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
  [ "$(agent_dir)" = "$dir $commit" ] || { echo "the install isn't the one agent folder it should be" >&2; exit 1; }
  echo "installed $dir"
}

# The CLIs a comparison runs headless, one a line from run.mjs pins (name, package, version, command), each installed as
# the zone's user as agents-update.mjs installs an agent: a folder of its own, scripts off, its signatures checked, then
# its scripts, and its --version must name it. No link on the zone's PATH: the runner takes each by its folder.
harnesses() {
  quiet
  local name pkg version command
  while read -r name pkg version command; do
    as_zone sh -euc '
      name=$1 pkg=$2 version=$3 command=$4
      dir="$HOME/.local/lib/agents/$name-$version-baseline"
      cache="$HOME/.cache/baseline-npm-$name"
      trap '"'"'said=$?; rm -rf "$cache"; [ "$said" = 0 ] || rm -rf "$dir"'"'"' EXIT
      rm -rf "$dir" "$cache"
      mkdir -p "$dir"
      cd "$dir"
      export npm_config_cache="$cache"
      printf "{\"private\":true}\n" > package.json
      npm install --ignore-scripts --no-audit --no-fund --save-exact "$pkg@$version"
      npm audit signatures
      npm rebuild "$pkg"
      answer=$("$dir/node_modules/.bin/$command" --version)
      case "$answer" in *"$version"*) ;; *) echo "$command --version said $answer, not $version" >&2; exit 1 ;; esac
      echo "installed $dir"
    ' harness "$name" "$pkg" "$version" "$command" < /dev/null
  done < <("$ZONE_BASE/node/bin/node" "$HERE/run.mjs" pins)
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
  local release agent commit pid seen code path
  release=$(readlink -f "$ZONE_BASE/current")
  [ -f "$release/apps/server/dist/bin.mjs" ] || { echo "no release in $ZONE_BASE/current: fork/release-ultra.sh first" >&2; exit 1; }
  [ -s "$KEY" ] || { echo "no key: zone.sh key <file> first" >&2; exit 1; }
  read -r agent commit <<< "$(agent_dir)" || { echo "zone.sh agent <commit> first" >&2; exit 1; }
  # Not checked from here on, until every check below has passed; and the zone is live again.
  rm -f "$WALLS_OK" "$TEARDOWN_OK"
  render_launcher "$agent" > "$LAUNCHER.new"
  chmod 755 "$LAUNCHER.new"
  mv "$LAUNCHER.new" "$LAUNCHER"
  # What the drop-in hides is there before the zone starts: systemd hides only what exists then, and the baseline's own
  # folders are filled later, in place. A path missing would fail the zone's start: no "-" on any.
  install -d -m 755 "$LIB"
  install -d -m 711 "$WORK"
  local hide=("$release/fork" "$release/FORK.md" "$ZONE_BASE/agents-update.mjs" "$INVZ_LIB" "$LIB" "$WORK")
  for path in "${hide[@]}"; do [ -e "$path" ] || { echo "nothing to hide at $path: the walls would miss it" >&2; exit 1; }; done
  # A headless task's unit runs in the baseline slice: made before the zone starts, which loads the rule naming its cgroup.
  loopback_rule "$ZONE_ETC/loopback.nft" > "$LOOPBACK_RULE.new" || exit 1
  /usr/local/sbin/invz-nft-load --validate "$LOOPBACK_RULE.new" > /dev/null || exit 1
  mv "$LOOPBACK_RULE.new" "$LOOPBACK_RULE"
  printf '[Unit]\nDescription=Zone %s: its baseline headless tasks (fork/baseline/zone.sh)\n\n[Slice]\n' "$INVAPP_ZONE" \
    > "/etc/systemd/system/$SLICE"
  install -d -m 755 "$DROPIN_DIR"
  cat > "$DROPIN_DIR/.baseline.conf" << DROPIN
# fork/baseline/zone.sh: the baseline's test zone alone. Its DeepSeek key, a credential only the zone's unit reads.
[Unit]
# Its headless tasks' slice, there before the zone starts: the loopback rule below names its cgroup.
Wants=$SLICE
After=$SLICE
[Service]
LoadCredential=deepseek:$KEY
# The tasks replay this fork's and Invincible-Agent's fixes: no newer copy of the fork in reach of the zone's agents. Of
# /opt only the zone's own folder, without its release's fork/; nothing of root's scripts or of the baseline's own.
TemporaryFileSystem=/opt:ro
BindReadOnlyPaths=$ZONE_BASE
InaccessiblePaths=${hide[*]}
# A headless task's unit reaches its own loopback listeners as the zone's unit reaches its own, and no other's.
ExecStartPre=+/usr/local/sbin/invz-nft-load $LOOPBACK_RULE
DROPIN
  mv "$DROPIN_DIR/.baseline.conf" "$DROPIN_DIR/baseline.conf"
  as_zone mkdir -p "/home/$ZONE_USER/baseline/transcripts" "/home/$ZONE_USER/baseline/sessions"
  # Full access; and a restart, the runner's only stop, never takes a run up again.
  as_zone python3 -I - "$ZONE_DATA/settings.json" "$LAUNCHER" << 'PY'
import json, os, sys
path, launcher = sys.argv[1], sys.argv[2]
settings = json.load(open(path)) if os.path.exists(path) else {}
settings["defaultRuntimeMode"] = "full-access"
settings["continueThreadsAfterServerUpdate"] = False
for overrides in settings.get("projectSettingsOverrides", {}).values():
    overrides.pop("continueThreadsAfterServerUpdate", None)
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
  seen=$(nsenter -t "$pid" -m -S "$(id -u "$ZONE_USER")" -G "$(id -g "$ZONE_USER")" -- sh -c "$PROBE" probe / /opt 600 \
    "/run/credentials/$ZONE_UNIT/deepseek" "${hide[@]}" "$release/apps/server/dist/bin.mjs" 8>&-)
  echo "$seen"
  walls_verdict "$seen" "$release/apps/server/dist/bin.mjs" "${hide[@]}" \
    || { echo "the walls aren't as meant: the differences are above" >&2; exit 1; }
  # Not stopped, only noted: the report says whether a fetch from GitHub would have gone through.
  code=$(as_zone curl -s -o /dev/null -w '%{http_code}' --max-time 20 https://github.com/amiriteorg/invincible-agent || true)
  printf '%s\n' "$code" > "$WORK/egress-github"
  # The release hidden is the one read at the start: one switched in since would be another, and unchecked.
  local hash
  hash=$(agent_hash "$agent") || { echo "the agent's files can't be hashed" >&2; exit 1; }
  walls_state "$commit" "$release" "$agent" "$hash" > "$WALLS_OK.new"
  mv "$WALLS_OK.new" "$WALLS_OK"
  echo "walls in place for $commit; GitHub answered the zone's user with $code"
}

run() {
  quiet
  local out agent commit harness=wrangler version="" arg next=""
  # The harness the runner gets, seen here too: the run's folder names it, and goes on only with it.
  for arg in "$@"; do
    [ "$next" != harness ] || harness=$arg
    next=$([ "$arg" = --harness ] && echo harness || true)
  done
  case "$harness" in
    wrangler | invincible-agent) ;;
    claude-code | opencode) version=$("$ZONE_BASE/node/bin/node" "$HERE/run.mjs" pins | awk -v h="$harness" '$1 == h {print $3}') ;;
    *) echo "--harness: wrangler, invincible-agent, claude-code or opencode" >&2; exit 1 ;;
  esac
  rm -f "$TEARDOWN_OK"
  read -r agent commit <<< "$(agent_dir)" || { echo "zone.sh agent <commit> first" >&2; exit 1; }
  # Only on what walls checked last, and passed: its drop-in, launcher, release and agent, as they are now.
  [ -f "$DROPIN_DIR/baseline.conf" ] && [ -f "$LAUNCHER" ] && [ -d "$LIB" ] && [ -f "$WALLS_OK" ] \
    && [ "$(walls_state "$commit" "$(readlink -f "$ZONE_BASE/current")" "$agent" "$(agent_hash "$agent")")" = "$(cat "$WALLS_OK")" ] \
    || { echo "the walls weren't checked as they are now (another drop-in, launcher, release or agent): zone.sh walls" >&2; exit 1; }
  # Into $LIB, never in its place: the zone's unit hides the folder it saw at its start, and a new one would be in reach.
  rm -rf "$LIB/fork.new"
  install -d -m 755 "$LIB/fork.new/workflows"
  cp -R "$FORK/baseline" "$LIB/fork.new/"
  cp -R "$FORK/workflows/lib" "$LIB/fork.new/workflows/"
  chown -R root:root "$LIB/fork.new"
  chmod -R go-w,a+rX "$LIB/fork.new"
  rm -rf "$LIB/fork"
  mv "$LIB/fork.new" "$LIB/fork"
  out="$WORK/runs/$(date -u +%Y%m%dT%H%M%SZ)"
  if [ "${1:-}" = --out ]; then
    out=${2:?--out <a run folder>}
    shift 2
    case "${out#"$WORK/runs/"}" in "$out" | "" | */* | .*) echo "--out: a run's folder, $WORK/runs/<utc>" >&2; exit 1 ;; esac
    [ -f "$out/meta.json" ] || { echo "--out: $out isn't a run's folder" >&2; exit 1; }
  fi
  install -d -m 711 "$WORK"
  install -d -m 700 "$WORK/runs" "$out"
  # A run goes on only with the agent it began with: its records name that one.
  if [ -f "$out/meta.json" ]; then
    [ "$(python3 -I -c 'import json, sys; print(json.load(open(sys.argv[1])).get("commit", ""))' "$out/meta.json")" = "$commit" ] \
      || { echo "$out began with another agent than $commit: a new run's folder for this one" >&2; exit 1; }
    [ "$(python3 -I -c 'import json, sys; print(json.load(open(sys.argv[1])).get("harness", "wrangler"))' "$out/meta.json")" = "$harness" ] \
      || { echo "$out began with another harness than $harness: a new run's folder for this one" >&2; exit 1; }
  fi
  [ -f "$out/meta.json" ] || python3 -I - "$out/meta.json" "$commit" "$(cat "$WORK/egress-github" 2> /dev/null || echo unknown)" \
    "$harness" "$version" << 'PY'
import datetime, json, sys
out, commit, egress, harness, version = sys.argv[1:6]
agents = {
    "wrangler": f"invincible-agent at {commit} (0.1.0), ACP, its default mode, --max-budget-usd 1 --timeout 2700",
    "invincible-agent": f"invincible-agent at {commit} (0.1.0), headless (-p -), --max-budget-usd 1 --timeout 2700",
    "claude-code": f"Claude Code {version}, headless (--print), on DeepSeek's Anthropic endpoint",
    "opencode": f"OpenCode {version}, headless (run --auto), its own DeepSeek provider",
}
meta = {
    "date": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    "commit": commit,
    "harness": harness,
    "agent": agents[harness],
    "egress": f"GitHub answered the zone's user with HTTP {egress}: a fetch from github.com/amiriteorg would have gone through"
    if egress == "200" else f"GitHub answered the zone's user with {egress}",
}
json.dump(meta, open(out, "w"), indent=2)
PY
  # The runner's unit takes the lock as this step lets it go, and holds it while it runs: no step changes the zone under a
  # batch. flock holds it alone (-o): nothing the runner starts keeps it past the unit.
  systemd-run --unit=invz-baseline --collect --quiet -E HOME=/root -E BASELINE_WORK="$WORK" \
    flock -o -w 60 "$LOCK" "$ZONE_BASE/node/bin/node" "$LIB/fork/baseline/run.mjs" run "$out" "$@"
  echo "started: journalctl -u invz-baseline -f; the results in $out"
}

teardown() {
  local unit state
  rm -f "$TEARDOWN_OK"
  # The runner first, then the zone: systemctl stop waits for each. The egress rules stay until nothing of the zone's user
  # runs, so nothing it started reaches past them.
  if [ "$(systemctl is-active invz-baseline.service 2> /dev/null || true)" != inactive ]; then
    systemctl stop invz-baseline.service
  fi
  # The runner held the lock; with it stopped, this step takes it, waiting for one still running.
  lock 60
  systemctl disable --now "$ZONE_UNIT"
  for unit in invz-baseline.service "$ZONE_UNIT"; do
    state=$(systemctl is-active "$unit" 2> /dev/null || true)
    case "$state" in inactive | failed) ;; *) echo "$unit is $state: nothing is removed" >&2; exit 1 ;; esac
  done
  zone_quiet || { echo "nothing is removed" >&2; exit 1; }
  systemctl disable --now "invz-$INVAPP_ZONE-egress.service"
  state=$(systemctl is-active "invz-$INVAPP_ZONE-egress.service" 2> /dev/null || true)
  case "$state" in inactive | failed) ;; *) echo "the egress unit is $state: nothing else is removed" >&2; exit 1 ;; esac
  rm -f "$DROPIN_DIR/baseline.conf"
  rmdir "$DROPIN_DIR" 2> /dev/null || true
  systemctl stop "$SLICE" 2> /dev/null || true
  rm -f "/etc/systemd/system/$SLICE"
  rm -rf "$ZONE_ETC/baseline" "$LAUNCHER" "$LIB"
  nft delete table inet "invz_$INVAPP_ZONE" 2> /dev/null || true
  nft delete table inet "invz_${INVAPP_ZONE}_lo" 2> /dev/null || true
  systemctl daemon-reload
  install -d -m 711 "$WORK"
  date -u +%Y-%m-%dT%H:%M:%SZ > "$TEARDOWN_OK"
  echo "the runner and the zone are stopped; the results stay in $WORK/runs"
}

purge() {
  [ -f "$TEARDOWN_OK" ] || { echo "no teardown that finished: zone.sh teardown first" >&2; exit 1; }
  [ "$(systemctl is-enabled "$ZONE_UNIT" 2> /dev/null)" != enabled ] || { echo "the zone is enabled again: teardown first" >&2; exit 1; }
  zone_quiet || { echo "nothing is removed" >&2; exit 1; }
  local unit
  for unit in "$ZONE_UNIT" "invz-$INVAPP_ZONE-egress.service" "invz-$INVAPP_ZONE-agents.service" \
    "invz-$INVAPP_ZONE-agents.timer" "invz-$INVAPP_ZONE-health.service" "invz-$INVAPP_ZONE-health.timer" \
    "invz-$INVAPP_ZONE-backup.service" "invz-$INVAPP_ZONE-backup.timer" "invz-$INVAPP_ZONE-backup-drill.service" \
    "invz-$INVAPP_ZONE-backup-drill.timer" "invz-$INVAPP_ZONE-vm.socket" "invz-$INVAPP_ZONE-vm@.service" \
    "invz-$INVAPP_ZONE-vm.slice" "$SLICE"; do
    rm -f "/etc/systemd/system/$unit"
  done
  systemctl daemon-reload
  if id "$ZONE_USER" > /dev/null 2>&1; then
    userdel -r "$ZONE_USER" || { echo "userdel $ZONE_USER failed: its user and home are still there, and nothing more is removed" >&2; exit 1; }
  fi
  rm -rf "$ZONE_BASE" "$ZONE_ETC" "$ZONE_BACKUPS" "/usr/local/bin/invapp-$INVAPP_ZONE" "/run/invz-$INVAPP_ZONE.lock" \
    "/run/invz-$INVAPP_ZONE.started" "$WORK/source" "$WORK/stage" "$WORK/packages" "$WORK/egress-github" "$TEARDOWN_OK"
  echo "inv2t is gone; the results stay in $WORK/runs"
}

main() {
  [ "$(id -u)" = 0 ] || { echo "as root" >&2; exit 1; }
  local step=${1:-}
  shift || true
  case "$step" in
    # teardown stops the runner, which holds the lock, before it takes the lock itself.
    teardown) teardown ;;
    setup | agent | harnesses | key | walls | run | purge)
      lock
      "$step" "$@"
      ;;
    *) sed -n '2,18p' "$0" >&2; exit 2 ;;
  esac
}

# Sourced (fork/baseline/zone.test.ts), it only defines its steps and the parts they share.
[ "${BASH_SOURCE[0]}" != "$0" ] || main "$@"
