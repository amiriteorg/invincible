#!/usr/bin/env bash
# meter-route.sh [--rollback] [--yes]: as root on Ultra, once before a team batch's first run through the metering proxy
# (ADR-team-benchmark.md, decision 4). invincible-agent's invmeter moves into a slice of its own, whose cgroup outlives
# the proxy's restarts, so a zone's nft rule can name it (zone.sh walls --harness team writes those rules); and its slots
# grow so one run's agents at once are never refused: 8 a run (arm A's or C's four parts, a rival's subagents), 16 in
# all. Refused while the proxy has an open run, or a benchmark that uses it runs (the TB2 rig, the head-to-head, the
# SWE-bench and trap runs) or a baseline batch does: a restart would end their requests. --rollback puts the proxy back
# in system.slice with its slots as before. A meter reinstall rewrites meter.json, the slots too: run this again after
# one. It then backs up the reinstall's file anew, and --rollback only ever puts the slots back, the rest as it is. Without --yes it changes nothing and prints what it would: the files, the
# slots from and to, the restart. METER_ROUTE_ROOT stands for / in its test.
set -euo pipefail
ROOT=${METER_ROUTE_ROOT:-}
[ -n "$ROOT" ] || [ "$(id -u)" = 0 ] || { echo "as root" >&2; exit 1; }
SYSTEMD=$ROOT/etc/systemd/system
DROPIN=$SYSTEMD/invmeter.service.d/invz-meter-slice.conf
CONFIG=$ROOT/etc/invmeter/meter.json
BACKUP=$CONFIG.before-meter-route
CONTROL=$ROOT/run/invmeter/control.sock
# slice_cgroup <a-b-c.slice>: its cgroup path, as systemd nests a slice under one per dash of its name.
slice_cgroup() {
  local name=${1%.slice} part path="" prefix=""
  for part in ${name//-/ }; do
    prefix=${prefix:+$prefix-}$part
    path=${path:+$path/}$prefix.slice
  done
  printf '%s\n' "$path"
}
CGROUP=$(slice_cgroup invz-meter-proxy.slice)

quiet() {
  local runs
  runs=$(curl -sS --max-time 10 --unix-socket "$CONTROL" http://meter/runs) \
    || { echo "the proxy's control socket doesn't answer ($CONTROL): nothing changed" >&2; exit 1; }
  [ "$(python3 -I -c 'import json, sys; print(len(json.load(sys.stdin).get("runs", [])))' <<< "$runs")" = 0 ] \
    || { echo "the proxy has open runs (GET /runs): again once they've closed" >&2; exit 1; }
  # Each benchmark that opens runs on the proxy, by its driver's process: the TB2 rig (bench/meter.sh, Harbor), the
  # head-to-head and SWE-bench plans, the paid traps; and a baseline batch (its runner's unit).
  local driver
  for driver in 'bench/meter[.]sh' 'harbor[ ]run' 'swebv-heldout[.]sh' 'heldout-donegate[.]sh' 'deepseek-aa[.]sh'; do
    if pgrep -f "$driver" > /dev/null; then echo "a benchmark that uses the proxy runs ($driver): again when it's done" >&2; exit 1; fi
  done
  if systemctl is-active --quiet invz-baseline.service; then echo "a baseline batch runs: again when it's done" >&2; exit 1; fi
}

# answers: the control socket answers within 15 s of a restart, looked at twice a second. systemd counts the proxy started
# before it listens, so a check straight after the restart can meet a socket that isn't there yet.
answers() {
  local look
  for look in $(seq 30); do
    curl -sS --max-time 2 --unix-socket "$CONTROL" http://meter/status > /dev/null 2>&1 && return 0
    sleep 0.5
  done
  return 1
}

slots() {
  python3 -I - "$CONFIG" "$1" "$2" << 'PY'
import json, os, sys
path, every, run = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
config = json.load(open(path))
config["maxInFlight"], config["maxInFlightPerRun"] = every, run
tmp = path + ".new"
with open(tmp, "w") as out:
    json.dump(config, out, indent=2)
    out.write("\n")
st = os.stat(path)
os.chmod(tmp, st.st_mode & 0o777)
if os.geteuid() == 0:
    os.chown(tmp, st.st_uid, st.st_gid)
os.replace(tmp, path)
PY
}

# The slots as meter.json has them, `maxInFlight <n>, maxInFlightPerRun <n>`: the proxy's defaults (8, 4) where unset.
current_slots() {
  python3 -I - "$1" << 'PY'
import json, sys
config = json.load(open(sys.argv[1]))
run = f"{config['maxInFlightPerRun']}" if "maxInFlightPerRun" in config else "4 (the default)"
print(config.get("maxInFlight", 8), run)
PY
}

# Whether meter.json differs from the backup in anything but the slots, which this script sets: a reinstall since
# (invincible-agent's install-ultra.sh rewrites it, the slots too). `differs` or `same`.
beyond_slots() {
  python3 -I - "$1" "$2" << 'PY'
import json, sys
a, b = (json.load(open(path)) for path in sys.argv[1:3])
for config in (a, b):
    config.pop("maxInFlight", None)
    config.pop("maxInFlightPerRun", None)
print("same" if a == b else "differs")
PY
}

# The slots back to the backup's values, the rest of meter.json as it is now: never an older install's config.
slots_back() {
  python3 -I - "$CONFIG" "$BACKUP" << 'PY'
import json, os, sys
path, backup = sys.argv[1:3]
config, before = json.load(open(path)), json.load(open(backup))
for key in ("maxInFlight", "maxInFlightPerRun"):
    if key in before:
        config[key] = before[key]
    else:
        config.pop(key, None)
tmp = path + ".new"
with open(tmp, "w") as out:
    json.dump(config, out, indent=2)
    out.write("\n")
st = os.stat(path)
os.chmod(tmp, st.st_mode & 0o777)
if os.geteuid() == 0:
    os.chown(tmp, st.st_uid, st.st_gid)
os.replace(tmp, path)
PY
}

rollback=no yes=no
for arg in "$@"; do
  case "$arg" in
    --rollback) rollback=yes ;;
    --yes) yes=yes ;;
    *) echo "meter-route.sh [--rollback] [--yes]" >&2; exit 1 ;;
  esac
done
[ -f "$CONFIG" ] || { echo "no $CONFIG: invmeter isn't installed" >&2; exit 1; }
quiet
read -r every run rest <<< "$(current_slots "$CONFIG")"
if [ "$rollback" = yes ]; then
  [ -f "$BACKUP" ] || { echo "no $BACKUP: nothing of meter-route.sh to undo" >&2; exit 1; }
  read -r every0 run0 rest0 <<< "$(current_slots "$BACKUP")"
  changed=""
  [ "$(beyond_slots "$CONFIG" "$BACKUP")" = same ] \
    || changed="meter.json changed since the backup beyond its slots (a reinstall?): only the slots go back, the rest stays
"
  plan="${changed}remove $DROPIN, $SYSTEMD/invz-meter-proxy.slice and $SYSTEMD/invz-meter.slice
meter.json's slots from $BACKUP: maxInFlight $every -> $every0, maxInFlightPerRun $run${rest:+ $rest} -> $run0${rest0:+ $rest0}
systemctl daemon-reload; restart invmeter.service (back in system.slice); stop the two slices"
else
  changed=""
  if [ -f "$BACKUP" ] && [ "$(beyond_slots "$CONFIG" "$BACKUP")" = differs ]; then
    changed="meter.json changed since the backup beyond its slots (a reinstall?): backed up anew, for --rollback
"
  fi
  plan="${changed}write $SYSTEMD/invz-meter.slice and $SYSTEMD/invz-meter-proxy.slice
write $DROPIN: Slice=invz-meter-proxy.slice
meter.json (kept as $BACKUP): maxInFlight $every -> 16, maxInFlightPerRun $run${rest:+ $rest} -> 8
systemctl daemon-reload; restart invmeter.service; check it runs in /$CGROUP and answers"
fi
if [ "$yes" = no ]; then
  printf 'a dry run: nothing changed. With --yes:\n%s\n' "$plan"
  exit 0
fi
printf '%s\n' "$plan"
if [ "$rollback" = yes ]; then
  rm -f "$DROPIN" "$SYSTEMD/invz-meter-proxy.slice" "$SYSTEMD/invz-meter.slice"
  slots_back
  rm -f "$BACKUP"
  systemctl daemon-reload
  systemctl restart invmeter.service
  answers || { echo "invmeter doesn't answer on its control socket after the rollback: see systemctl status invmeter" >&2; exit 1; }
  systemctl stop invz-meter-proxy.slice invz-meter.slice 2> /dev/null || true
  echo "invmeter is back in system.slice, its slots as before. Then, for each team zone: rm /etc/invz-<zone>/baseline/meter.nft and zone.sh walls for its next harness"
  exit 0
fi
if [ ! -f "$BACKUP" ] || [ -n "$changed" ]; then cp -p "$CONFIG" "$BACKUP"; fi
install -d -m 755 "$SYSTEMD/invmeter.service.d"
printf '[Unit]\nDescription=The metering proxy'"'"'s parent slice (fork/baseline/meter-route.sh)\n' > "$SYSTEMD/invz-meter.slice"
printf '[Unit]\nDescription=The metering proxy'"'"'s slice: a zone'"'"'s nft rule names its cgroup (fork/baseline/meter-route.sh)\n' \
  > "$SYSTEMD/invz-meter-proxy.slice"
printf '# fork/baseline/meter-route.sh: a slice whose cgroup outlives the proxy'"'"'s restarts, for the team zones'"'"' rules.\n[Service]\nSlice=invz-meter-proxy.slice\n' \
  > "$DROPIN"
slots 16 8
systemctl daemon-reload
systemctl restart invmeter.service
[ "$(systemctl show -p ControlGroup --value invmeter.service)" = "/$CGROUP/invmeter.service" ] \
  || { echo "invmeter didn't start in its slice: see systemctl status invmeter; --rollback --yes puts it back" >&2; exit 1; }
answers \
  || { echo "invmeter doesn't answer on its control socket after the move: --rollback --yes puts it back" >&2; exit 1; }
echo "invmeter runs in $CGROUP, 16 slots, 8 a run. Next: zone.sh walls --harness team --budget <X>"
