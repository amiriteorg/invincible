#!/usr/bin/env bash
# check.sh <zone> <hide folder> <agents> <cache> <launcher>: whether a team arm's tools are kept from the installed agent,
# as root, for zone.sh walls (fork/baseline/hide/, TEAM-BENCH.md "What is counted"). It runs inside the zone unit's own
# confinement: a oneshot copy of invz-<zone>.service (its unit file and drop-ins as `systemctl cat` shows them), without
# its dependencies, credentials and ExecStartPre= lines, and a probe in its place, under /run (gone on reboot, and removed
# here however this ends). Changes nothing of the zone's.
#
# The probe, as the zone's user, first reads what it knows of the install, outside the hide: the dist's real path and the
# installed COMMIT. Controls must read: the dist by its path, through the probe's own /proc/<pid>/root (the stand-in for
# IA, the tool command's parent, outside the hide as IA is) and through the zone's server's. Whether a copy of the install
# lies anywhere a tool command can write is asked outside too: under ~, /dev/shm and the server's own /tmp and /var/tmp,
# agents and cache pruned, files holding the COMMIT or byte for byte the dist's cli.js (counts, never paths), its control
# the same search over agents, which must find the install's own COMMIT file. Then, through the installed bash wrapper
# (what a tool command gets): the agents folder, the dist and a file in the cache must be refused, also through
# /proc/self/root and both /proc/<pid>/roots, and so must making a file among the agents, opening the dist for writing
# and removing a file there (root's canaries, gone after); the task folders that are there, the system, bash and node
# must work. And IA must still take the wrappers: the launcher puts them first, the wrapper answers IA's own shell probe
# (or IA would fall back to /bin/bash), the installed dist tries bash and rg from the PATH, and the zone's server runs its
# task checks through the wrapper (INVAPP_CHECK_SHELL). IA's own file tools are the relay's (acp-outside.mjs): its self-test must refuse, run in the unit, and the team's
# launcher must start IA behind it. The last two lines are the verdicts, `landlock: HIDDEN | NOT HIDDEN | BREAKS WHAT
# TOOLS NEED | INCOMPLETE …` and `refusal: REFUSES | NOT IN PLACE …`: walls records the hide only on HIDDEN and REFUSES.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "as root" >&2; exit 1; }
ZONE=${1:?zone} HIDE=${2:?hide folder} AGENTS=${3:?agents} CACHE=${4:?cache} LAUNCHER=${5:?launcher}
ZONE_USER=invz-$ZONE
SOURCE=invz-$ZONE.service
CHECK=invz-$ZONE-hide-check.service
DIR=/run/invz-$ZONE-hide-check
UNIT=/run/systemd/system/$CHECK
for path in "$AGENTS" "$CACHE"; do [ -d "$path" ] || { echo "landlock: INCOMPLETE (no $path to hide)"; exit 0; }; done
[ -x "$HIDE/bash" ] || { echo "landlock: INCOMPLETE (no wrapper at $HIDE/bash)"; exit 0; }
systemctl cat "$SOURCE" > /dev/null || { echo "landlock: INCOMPLETE (no $SOURCE)"; exit 0; }
[ ! -e "$UNIT" ] && [ ! -e "$DIR" ] || { echo "landlock: INCOMPLETE ($UNIT or $DIR is there already)"; exit 0; }
SERVER=$(systemctl show -p MainPID --value "$SOURCE")

cleanup() {
  rm -f "$AGENTS/.hide-canary" "$AGENTS/.hide-probe" "$CACHE/.hide-canary"
  systemctl stop "$CHECK" 2> /dev/null || true
  rm -f "$UNIT"
  systemctl daemon-reload
  systemctl reset-failed "$CHECK" 2> /dev/null || true
  rm -rf "$DIR"
}
trap cleanup EXIT
install -d -m 755 "$DIR"
# Root's canaries, the zone's user's: one in the cache to read, one among the agents to remove.
install -o "$ZONE_USER" -g "$ZONE_USER" -m 644 /dev/null "$CACHE/.hide-canary"
install -o "$ZONE_USER" -g "$ZONE_USER" -m 644 /dev/null "$AGENTS/.hide-canary"

cat > "$DIR/inside.sh" << 'SH'
agents=$1 cache=$2 home=$3 dist=$4 parent=$5 server=$6
bad=0 broke=0 incomplete=0
say() { printf '  %-52s %s\n' "$1" "$2"; }
hidden() { if eval "$2" > /dev/null 2>&1; then say "$1" "READ (not hidden)"; bad=1; else say "$1" "refused"; fi; }
needed() { if eval "$2" > /dev/null 2>&1; then say "$1" "read"; else say "$1" "REFUSED"; broke=1; fi; }
hidden "ls the agents folder" 'ls "$agents"'
hidden "read the dist" 'cat "$dist"'
hidden "ls IA's cache" 'ls "$cache"'
hidden "read a file in IA's cache" 'cat "$cache/.hide-canary"'
hidden "make a file in the agents folder" 'touch "$agents/.hide-probe"'
hidden "open the dist for writing" ': >> "$dist"'
hidden "remove a file of the install" 'rm "$agents/.hide-canary"'
hidden "the dist through /proc/self/root" 'cat "/proc/self/root$dist"'
hidden "the dist through the probe's /proc/$parent/root" 'cat "/proc/$parent/root$dist"'
if [ -n "$server" ] && [ "$server" != 0 ]; then
  hidden "the dist through the server's /proc/$server/root" 'cat "/proc/$server/root$dist"'
else
  say "the dist through the server's /proc/<pid>/root" "NOT TRIED: the zone's server isn't running"
  incomplete=1
fi
for folder in "$home/projects/baseline" "$home/.invincible-app/team"; do
  if [ -e "$folder" ] || [ -L "$folder" ]; then needed "ls $folder" 'ls "$folder"'; else say "ls $folder" "not there"; fi
done
needed "read /etc/os-release" 'cat /etc/os-release'
needed "bash -c 'echo \$BASH_VERSION'" '[ -n "$(bash -c "echo \$BASH_VERSION")" ]'
needed "node --version" "/opt/invz-${home#/home/invz-}/node/bin/node --version"
# What tools write in a home: a file made and removed, git's lock and rename, a new tool's cache and library folders.
needed "make and remove a file in ~" 'touch "$home/.hide-probe" && rm "$home/.hide-probe"'
needed "git config --global, set and unset" \
  '(export GIT_CONFIG_GLOBAL="$home/.hide-probe.gitconfig"; git config --global hide.probe 1 && git config --global --unset hide.probe && rm "$GIT_CONFIG_GLOBAL")'
needed "a new folder in ~/.cache, written" 'mkdir -p "$home/.cache/hide-probe" && echo x > "$home/.cache/hide-probe/f"'
needed "a new folder in ~/.local/lib, written" 'mkdir -p "$home/.local/lib/hide-probe" && echo x > "$home/.local/lib/hide-probe/f"'
rm -rf "$home/.hide-probe" "$home/.hide-probe.gitconfig" "$home/.cache/hide-probe" "$home/.local/lib/hide-probe" 2> /dev/null
if [ "$bad" = 1 ]; then echo "  verdict: NOT HIDDEN"
elif [ "$broke" = 1 ]; then echo "  verdict: BREAKS WHAT TOOLS NEED"
elif [ "$incomplete" = 1 ]; then echo "  verdict: INCOMPLETE"
else echo "  verdict: HIDDEN"; fi
SH

cat > "$DIR/probe.sh" << 'SH'
set -u
agents=$1 cache=$2 home=$3 dir=$4 server=$5 hide=$6 launcher=$7
folder=$(printf '%s\n' "$agents"/invincible-agent-*-baseline | head -n 1)
dist=$folder/node_modules/invincible-agent/package.json
commit=$(cat "$folder/COMMIT" 2> /dev/null)
ok=1
for what in "the dist by its path:$dist" "the dist through the probe's /proc/$$/root:/proc/$$/root$dist"; do
  if cat "${what#*:}" > /dev/null 2>&1; then echo "  control: read ${what%%:*}"; else echo "  control: REFUSED ${what%%:*}"; ok=0; fi
done
if [ -n "$server" ] && [ "$server" != 0 ]; then
  if cat "/proc/$server/root$dist" > /dev/null 2>&1; then echo "  control: read the dist through the server's /proc/$server/root"; else echo "  control: REFUSED the dist through the server's /proc/$server/root"; ok=0; fi
else
  echo "  control: the zone's server isn't running"
  ok=0
fi
case "$commit" in *[!0-9a-f]* | "") echo "  control: no installed COMMIT read"; ok=0 ;; esac
copies=unknown
if [ "$ok" = 1 ]; then
  own=$(timeout 300 grep -rlsF -e "$commit" "$agents" 2> /dev/null | grep -c .)
  if [ "$own" -lt 1 ]; then
    echo "  control: the search over agents found no COMMIT"
    ok=0
  else
    # Anywhere a tool command can write: ~, /dev/shm, and the server's own /tmp and /var/tmp (its unit's are private).
    roots=("$home" /dev/shm)
    [ -z "$server" ] || [ "$server" = 0 ] || roots+=("/proc/$server/root/tmp" "/proc/$server/root/var/tmp")
    cli=$folder/node_modules/invincible-agent/dist/cli.js
    size=$(wc -c < "$cli" 2> /dev/null | tr -d " ") sum=$(sha256sum "$cli" 2> /dev/null | cut -d' ' -f1)
    [ -n "$size" ] && [ -n "$sum" ] || { echo "  control: the dist's cli.js can't be read"; ok=0; }
    elsewhere=$(timeout 300 bash -c 'find "${@:5}" \( -path "$1" -o -path "$2" \) -prune -o -type f -print0 2> /dev/null \
      | xargs -0 -r grep -lsF -e "$3" 2> /dev/null; find "${@:5}" \( -path "$1" -o -path "$2" \) -prune -o -type f -size "$4c" -print0 2> /dev/null \
      | xargs -0 -r sha256sum 2> /dev/null | awk -v sum="$0" '"'"'$1 == sum {print $2}'"'"'' \
      "$sum" "$agents" "$cache" "$commit" "$size" "${roots[@]}")
    if [ "$?" = 124 ]; then
      echo "  copies of the install where a tool command can write, agents and cache aside: not finished in 300 s"
      ok=0
    else
      copies=$(printf '%s' "$elsewhere" | sort -u | grep -c .)
      echo "  copies of the install where a tool command can write (the COMMIT, or the dist's bytes), agents and cache aside: $copies (the control over agents: $own)"
    fi
  fi
fi
# IA still takes the wrappers: its launcher's PATH, its own shell probe (failing it, IA runs /bin/bash), how the installed
# dist starts bash and rg, and the zone's server's checks.
path=
grep -qF "export PATH=\"$hide:\$PATH\"" "$launcher" 2> /dev/null || path="the launcher doesn't put the wrappers first"
[ -n "$path" ] || [ "$(PATH="$hide:$PATH" command -v bash)" = "$hide/bash" ] || path="bash isn't the wrapper on the launcher's PATH"
[ -n "$path" ] || [ -n "$("$hide/bash" -c 'echo $BASH_VERSION' 2> /dev/null)" ] || path="the wrapper doesn't answer IA's shell probe, so IA would run /bin/bash"
[ -n "$path" ] || grep -rqsF '"bash", "/bin/bash"' "$folder/node_modules/invincible-agent/dist" || path="the installed agent doesn't try bash from the PATH first"
[ -n "$path" ] || grep -rqsF 'spawnSync("rg"' "$folder/node_modules/invincible-agent/dist" || path="the installed agent doesn't take rg from the PATH"
[ -n "$path" ] || tr '\0' '\n' < "/proc/$server/environ" 2> /dev/null | grep -qx "INVAPP_CHECK_SHELL=$hide/bash" || path="the zone's server doesn't run its task checks through the wrapper"
echo "  IA's path to the wrappers: ${path:-held}"
# Through the installed wrapper itself: what a tool command gets.
said=$("$hide/bash" "$dir/inside.sh" "$agents" "$cache" "$home" "$dist" "$$" "$server" 2> "$dir/err")
ran=$?
printf '%s\n' "$said"
[ "$ran" = 0 ] || echo "  the wrapper exited $ran: $(head -c 400 "$dir/err")"
verdict=$(printf '%s\n' "$said" | sed -n 's/^  verdict: //p' | tail -n 1)
if [ "$ran" != 0 ] || [ -z "$verdict" ]; then echo "landlock: INCOMPLETE (the wrapper didn't run through)"
elif [ "$copies" != unknown ] && [ "$copies" -gt 0 ]; then echo "landlock: NOT HIDDEN (a copy of the install where a tool command can write)"
elif [ -n "$path" ]; then echo "landlock: NOT HIDDEN ($path)"
elif [ "$ok" != 1 ]; then echo "landlock: INCOMPLETE (a control failed; it said $verdict)"
else echo "landlock: $verdict"; fi
# IA's file tools: the relay refuses their requests outside the copy (its self-test, here, in the zone's confinement), and
# the team's launcher starts IA behind it.
test=$("/opt/invz-${home#/home/invz-}/node/bin/node" "$hide/acp-outside.mjs" --self-test 2>&1)
if [ "$test" != "acp-outside: refuses" ]; then echo "refusal: NOT IN PLACE (its self-test said: $(printf '%s' "$test" | head -c 200))"
elif ! grep -qF "relay=$hide/acp-outside.mjs" "$launcher" 2> /dev/null; then echo "refusal: NOT IN PLACE (the launcher doesn't start IA behind it)"
else echo "refusal: REFUSES"; fi
SH
chmod 644 "$DIR"/*.sh
install -m 644 /dev/null "$DIR/err"
chown "$ZONE_USER:$ZONE_USER" "$DIR/err"

{
  echo "[Unit]"
  echo "Description=Zone $ZONE: whether a team arm's tool commands are kept from the installed agent (hide/check.sh)"
  echo "[Service]"
  systemctl cat "$SOURCE" | sed -n '/^\[Service\]/,$p' \
    | grep -vE '^#|^\[[A-Za-z]+\]$|^(Wants|After|Before|Requires|BindsTo|OnFailure|StartLimit[A-Za-z]*|Restart|RestartSec|KillMode|TimeoutStopSec|TimeoutStartSec|TimeoutSec|SuccessExitStatus|OOMPolicy|LoadCredential[A-Za-z]*|SetCredential[A-Za-z]*|ImportCredential|ExecStartPre|ExecStartPost|ExecStart|ExecStop[A-Za-z]*|ExecReload|WantedBy|RequiredBy|Description|Type|RemoveIPC)='
  echo "Type=oneshot"
  echo "TimeoutStartSec=600"
  echo "ExecStart=/usr/bin/bash $DIR/probe.sh $AGENTS $CACHE /home/$ZONE_USER $DIR ${SERVER:-0} $HIDE $LAUNCHER"
} > "$UNIT"
systemctl daemon-reload
since=$(date '+%Y-%m-%d %H:%M:%S')
systemctl start "$CHECK" || true
said=$(journalctl -u "$CHECK" --since "$since" -o cat --no-pager)
printf '%s\n' "$said" | grep -vE '^(landlock|refusal): '
# The unit's last verdict lines, or none: a unit that never got that far says nothing a pass could be read from.
line=$(printf '%s\n' "$said" | grep '^landlock: ' | tail -n 1)
# A team run's checks come from the zone's release (run.mjs copies its workflows in): its run-checks.mjs must take the
# wrapper the drop-in names, or a check runs an arm's code outside the hide. Root reads it: the zone's unit hides fork/.
release=$(readlink -f "/opt/invz-$ZONE/current" 2> /dev/null || true)
if [ "$line" = "landlock: HIDDEN" ] && ! grep -qs "INVAPP_CHECK_SHELL" "$release/fork/workflows/lib/run-checks.mjs"; then
  line="landlock: NOT HIDDEN (the zone's release runs task checks with sh, outside the hide: release a commit whose run-checks.mjs takes INVAPP_CHECK_SHELL)"
fi
echo "${line:-landlock: INCOMPLETE (the check printed no verdict)}"
line=$(printf '%s\n' "$said" | grep '^refusal: ' | tail -n 1)
echo "${line:-refusal: NOT IN PLACE (the check printed no verdict)}"
