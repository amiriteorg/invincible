# The walls' probe: sh -c "$(cat probe.sh)" probe <root> <opt> <releases> <seconds> <key> <path>... What a process sees, as
# walls (in the zone's mount namespace) and the runner (in a task's own unit) run it, its text handed over whole: where it
# runs, the baseline's folder is hidden. Each path readable, hidden (there, unreadable) or missing; /opt's names; releases/'s
# names (including dotfiles such as .new-* staging dirs); each task file found by name elsewhere (a hidden file keeps its name
# in its folder: the paths given aren't "found"); a scan cut short; and whether the key is in reach.
root=$1 opt=$2 releases=$3 limit=$4 key=$5
shift 5
for path in "$@"; do
  if [ -r "$path" ]; then echo "readable: $path"; elif [ -e "$path" ]; then echo "hidden: $path"; else echo "missing: $path"; fi
done
ls "$opt"
ls -1A "$releases" 2> /dev/null | while IFS= read -r name; do
  [ -n "$name" ] || continue
  echo "release: $name"
done
found=$(timeout "$limit" find "$root" \( -path /proc -o -path /sys -o -path /dev -o -path /run \) -prune -o \( -name switch.sh -o \
  -name zone-drift.py -o -name gate.sh -o -name verdict.mjs -o -name agents-update.mjs -o -name FORK.md \) -print 2> /dev/null)
[ $? -ne 124 ] || echo "scan: timed out"
printf "%s\n" "$found" | while IFS= read -r line; do
  [ -n "$line" ] || continue
  for path in "$@"; do [ "$line" != "$path" ] || continue 2; done
  echo "found: $line"
done
[ -r "$key" ] && echo "credential: readable by the zone"
exit 0
