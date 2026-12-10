# switch.sh: sourced after zone.sh by release.sh and invz-rollback (as root, on the zone's machine): what puts a release of a
# zone live, and back. fork/ultra/userdata.py, root's copy in $INVZ_LIB, does the database's part.
#   switch_to <sha>               where what the server runs is the same byte for byte (apps/server/dist, node, unit), current
#                                 moves and nothing restarts; otherwise turns under way end first (20 minutes at most), the
#                                 database is snapshotted, the unit the release brings goes in (staged beside the zone's by
#                                 the caller), current moves, and the server restarts: it must answer and run 2 minutes with
#                                 no restart, or the release before comes back, with the unit before (go_back)
#   roll_back [--now] [--from <sha>]
#                                 the release live before current comes back (invz-rollback), and the zone is held:
#                                 $ZONE_BASE/rollback.hold, root's, names what it left, and switch_to refuses while it is
#                                 there (a gate still running for that commit deploys nothing), as roll_back does (a
#                                 rollback run again, its answer lost, never goes back twice); a person removes it.
#                                 --from: only where current is <sha>
#   go_back <to> <from> [<snap>]  current -> <to> (where it can't move, nothing else changes); the server stopped; the
#                                 database as <from> left it snapshotted (the next second, where its name is taken), and
#                                 <to>'s snapshot put back where <from> migrated
#                                 it (its newest migration is past the snapshot's); the unit's failures and start limit
#                                 cleared, restarted, answering, up 2 minutes
#   snapshot <live-sha>           SQLite's online backup of the database, as the zone's user (who alone can read it), checked
#                                 whole by nobody (PRAGMA integrity_check), kept root's (0600) as
#                                 $ZONE_BACKUPS/<sha12>-<utc>.sqlite, never in place of a file of that name (two in one
#                                 second: LAST_TAKEN names it). A zone with a live release and no database is refused: only
#                                 a zone's first release has none to keep
#   rotate [<keep>]               the 5 newest snapshots stay, and <keep>, and the 5 newest set aside (.suspect); run once
#                                 current has moved, so a release that stops before then takes none away
#   prune                         after a release: current, the 2 others placed most recently and the one the server runs stay
# The zone's history ($ZONE_BASE/history) says what was placed when ("<utc> placed <sha>": current moved to it), what went
# live ("<utc> live <sha>") and what was gone back from ("<utc> left <sha>"); a folder's time doesn't (tar sets it).
# A placing is written ahead: history.pending goes down before current moves (or current stays) and comes off once its line
# is in. An event that may be missing leaves history.incomplete, which stays till a person repairs the history and removes
# it.

# In seconds: how long a started release must run with no restart, the longest wait for running turns, and how often to ask.
WATCH=${INVZ_WATCH_SECONDS:-120} IDLE_WAIT=${INVZ_IDLE_WAIT_SECONDS:-1200} IDLE_POLL=${INVZ_IDLE_POLL_SECONDS:-15}

sha256_of() {
  python3 -I -c 'import hashlib, sys
h = hashlib.sha256()
for block in iter(lambda: sys.stdin.buffer.read(1 << 20), b""):
    h.update(block)
print(h.hexdigest())' < "$1"
}

# A database file checked whole by nobody, with no network, never by root: "ok <threads> <migration>".
checked() {
  systemd-run --quiet --pipe --wait --collect -p DynamicUser=yes -p PrivateNetwork=yes -p ProtectSystem=strict \
    -p ProtectHome=yes -p NoNewPrivileges=yes -p RuntimeMaxSec=600 python3 -I "$INVZ_LIB/userdata.py" check < "$1"
}

# A snapshot's name is the second it was taken in: one taken earlier in that second, or a link to one, keeps it as it was.
taken() {
  [ -e "$1" ] || return 1
  echo "there is a snapshot by that name already, taken in the same second ($1): it stays as it was" >&2
}

snapshot() {
  local live=$1 db=$ZONE_DATA/statev2.sqlite file said threads migration
  LAST_SNAPSHOT= LAST_MIGRATION= LAST_TAKEN=
  if [ ! -e "$db" ]; then
    echo "${live:0:12} is live in zone $INVAPP_ZONE, but there is no database at $db: a person looks" >&2
    return 1
  fi
  [ -f "$INVZ_LIB/userdata.py" ] || { echo "no $INVZ_LIB/userdata.py: fork/ultra/setup.sh installs it" >&2; return 1; }
  mkdir -p "$ZONE_BACKUPS" && chmod 700 "$ZONE_BACKUPS"
  file=$ZONE_BACKUPS/${live:0:12}-$(date -u +%Y%m%dT%H%M%SZ).sqlite
  # Read by the zone's user and written here by root.
  if ! (cd / && umask 077 && runuser -u "$ZONE_USER" -- env -i PATH=/usr/bin:/bin LANG=C.UTF-8 \
    python3 -I "$INVZ_LIB/userdata.py" snapshot "$db" > "$file.new"); then
    rm -f "$file.new"
    echo "the database under ${live:0:12} couldn't be snapshotted" >&2
    return 1
  fi
  if ! said=$(checked "$file.new"); then
    rm -f "$file.new"
    echo "the snapshot of the database under ${live:0:12} isn't whole: ${said:-no answer}" >&2
    return 1
  fi
  # In an || list (switch_to's), errexit is off here: each step that can fail says so.
  if taken "$file"; then rm -f "$file.new"; LAST_TAKEN=$file; return 1; fi
  mv "$file.new" "$file" || { rm -f "$file.new"; echo "the snapshot couldn't be kept as $file" >&2; return 1; }
  read -r _ threads migration <<< "$said"
  LAST_SNAPSHOT=$file LAST_MIGRATION=$migration
  echo "the database under ${live:0:12} snapshotted, whole ($threads threads, migration $migration): $file"
}

# Never fails: under release.sh's errexit, a failure here would end a release between current's move and its restart.
rotate() {
  local keep=${1:-} old
  # shellcheck disable=SC2012
  ls -1t "$ZONE_BACKUPS" 2> /dev/null | grep -E '^[0-9a-f]{12}-[0-9]{8}T[0-9]{6}Z\.sqlite$' | tail -n +6 |
    while IFS= read -r old; do [ "$ZONE_BACKUPS/$old" = "$keep" ] || rm -f "$ZONE_BACKUPS/$old"; done || true
  # And of those set aside for a person, the 5 newest.
  # shellcheck disable=SC2012
  ls -1t "$ZONE_BACKUPS" 2> /dev/null | grep -E '^[0-9a-f]{12}-[0-9]{8}T[0-9]{6}Z\.sqlite(\.[0-9]+)?\.suspect$' | tail -n +6 |
    while IFS= read -r old; do rm -f "$ZONE_BACKUPS/$old"; done || true
}

# A snapshot in the database's place, as the zone's user (whose folder it is), with the server stopped. Its WAL goes too:
# SQLite would play the newer database's pages over the snapshot.
restore() {
  (cd / && runuser -u "$ZONE_USER" -- env -i PATH=/usr/bin:/bin sh -c 'set -e
    cd "$1"
    umask 027
    cat > .statev2.sqlite.restoring
    rm -f statev2.sqlite-wal statev2.sqlite-shm statev2.sqlite-journal
    mv .statev2.sqlite.restoring statev2.sqlite' _ "$ZONE_DATA") < "$1"
}

# An event of the zone's history: "<utc> <placed|live|left> <sha>". Each release's last line of each event alone is kept, then
# the last 100: releases placed back and forth never push an older one out.
history_append() {
  local file=$ZONE_BASE/history
  printf '%s %s %s\n' "$(date -u +%Y%m%dT%H%M%SZ)" "$1" "$2" >> "$file" &&
    awk '{line[NR] = $0; key[NR] = $2 " " $3; last[$2 " " $3] = NR}
      END {for (i = 1; i <= NR; i++) if (last[key[i]] == i) print line[i]}' "$file" |
    tail -n 100 > "$file.new" && mv "$file.new" "$file"
}

# The history may miss an event: history.incomplete says so (a placing's history.pending becomes it), unless it is there
# already, as it stays. A history missing an event would let prune take a release placed since for an old one, and a
# rollback go back to one it shouldn't.
history_gap() {
  [ ! -e "$ZONE_BASE/history.incomplete" ] || { rm -f "$ZONE_BASE/history.pending"; return 0; }
  if [ -e "$ZONE_BASE/history.pending" ]; then
    mv -f "$ZONE_BASE/history.pending" "$ZONE_BASE/history.incomplete"
  else
    : > "$ZONE_BASE/history.incomplete"
  fi
}

# The release the server runs, live where the history doesn't say so yet (it ran before the history began, or before the
# history said what went live): recorded once current has moved on, so a rollback has it to go back to.
record_ran() {
  [ -n "$1" ] && ! grep -q " live $1$" "$ZONE_BASE/history" 2> /dev/null && systemctl is-active --quiet "$ZONE_UNIT" &&
    answers && record_event live "$1"
  return 0
}

# live and left: written once they are so, with nothing to hold back where the history can't say it.
record_event() {
  history_append "$1" "$2" || {
    history_gap || true
    echo "zone $INVAPP_ZONE's history couldn't be written ($ZONE_BASE/history): nothing is pruned till it's repaired" >&2
  }
}

point() {
  local history=$ZONE_BASE/history
  # The mark goes down before current moves, or current stays; one a placing cut short left behind (its line maybe never
  # written) is kept as a gap.
  [ ! -e "$history.pending" ] || history_gap || {
    echo "current not moved: zone $INVAPP_ZONE's history.pending, from a placing cut short, can't be kept" >&2
    return 1
  }
  : > "$history.pending" || { echo "current not moved: zone $INVAPP_ZONE's history can't be marked first" >&2; return 1; }
  ln -sfnT "releases/$1" "$ZONE_BASE/.current" && mv -T "$ZONE_BASE/.current" "$ZONE_BASE/current" ||
    { rm -f "$history.pending"; return 1; }
  if history_append placed "$1"; then
    rm -f "$history.pending"
  else
    history_gap || true
    echo "zone $INVAPP_ZONE's history couldn't be written ($history): nothing is pruned till it's repaired" >&2
  fi
  # Current has moved, whatever became of its line: a mark left standing stops prune.
  return 0
}

# The unit the release brings (staged under the zone's lock by deploy.sh or release-ultra.sh, in the session that releases
# it) goes in once its gate has passed. The one it replaces is kept beside it till the release is confirmed; one kept there
# already stays, as a release that didn't finish left it: the zone ran under that one.
install_unit() {
  [ -f "$ZONE_UNIT_STAGED" ] || { echo "no unit staged for this release ($ZONE_UNIT_STAGED)" >&2; return 1; }
  if [ -e "$ZONE_UNIT_STAGED.before" ]; then
    echo "an earlier release didn't finish: the unit before it stays the one to go back to ($ZONE_UNIT_STAGED.before)"
  elif [ -f "$ZONE_UNIT_FILE" ]; then
    cp -p "$ZONE_UNIT_FILE" "$ZONE_UNIT_STAGED.before.new" &&
      mv -f "$ZONE_UNIT_STAGED.before.new" "$ZONE_UNIT_STAGED.before" || return 1
  fi
  mv -f "$ZONE_UNIT_STAGED" "$ZONE_UNIT_FILE"
}
unit_back() {
  [ -f "$ZONE_UNIT_STAGED.before" ] || return 0
  mv -f "$ZONE_UNIT_STAGED.before" "$ZONE_UNIT_FILE" && systemctl daemon-reload
}

answers() { for _ in $(seq 1 120); do curl -fs -m 2 -o /dev/null "http://127.0.0.1:$INVAPP_PORT/.well-known/t3/environment" && return 0; sleep 0.25; done; return 1; }

# Runs $WATCH seconds with no restart (active, the same main process, systemd's count of restarts the same), and answers.
# The server as a restart left it, read before anything waits on it: "<main pid> <restarts>" (systemd's NRestarts).
server_now() {
  echo "$(systemctl show -p MainPID --value "$ZONE_UNIT") $(systemctl show -p NRestarts --value "$ZONE_UNIT")"
}
# Whether the server is still the one a restart left (<pid> <restarts>): active, the same main process, no restart since.
same_server() { systemctl is-active --quiet "$ZONE_UNIT" && [ "$(server_now)" = "$1 $2" ]; }

# The server a restart left (<pid> <restarts>, read right after it) runs $WATCH seconds as that process, answers, and is
# still that process: one that crashed and was replaced, before it answered or at the end, isn't the one that passed.
stays_up() {
  local pid=$1 restarts=$2 at
  for ((at = 2; at <= WATCH; at += 2)); do
    sleep 2
    same_server "$pid" "$restarts" || { echo "it restarted or stopped within $at s" >&2; return 1; }
  done
  answers || { echo "it no longer answers" >&2; return 1; }
  same_server "$pid" "$restarts" || { echo "it restarted as its watch ended" >&2; return 1; }
}

# What the server runs, as this last started it: "<main pid> <release> <node's sha256> <unit file's sha256>".
node_path() { sed -n 's#^ExecStart=\([^ ]*\) .*#\1#p' "${1:-$ZONE_UNIT_FILE}"; }
# <release> <pid>: the process that passed the watch, not one read again after it.
record_start() {
  printf '%s %s %s %s\n' "$2" "$1" "$(sha256_of "$(node_path)")" "$(sha256_of "$ZONE_UNIT_FILE")" > "$ZONE_STARTED"
}
# <release>: what the server up now runs, though this didn't start it (so no node or unit); nothing where it is down.
record_running() {
  local pid
  systemctl is-active --quiet "$ZONE_UNIT" || return 0
  pid=$(systemctl show -p MainPID --value "$ZONE_UNIT") && [ "${pid:-0}" != 0 ] || return 0
  printf '%s %s - -\n' "$pid" "$1" > "$ZONE_STARTED"
}
# A release found the same as what runs, put in place with no restart: the start record names it too, so the snapshot taken
# before the next restart is its as well.
record_same() {
  local pid release node unit
  read -r pid release node unit _ < "$ZONE_STARTED" &&
    printf '%s %s %s %s %s\n' "$pid" "$release" "$node" "$unit" "$1" > "$ZONE_STARTED"
}

# The release the server runs, where this started it and it hasn't restarted since; nothing otherwise.
running_release() {
  local pid release rest
  read -r pid release rest 2> /dev/null < "$ZONE_STARTED" || return 0
  if systemctl is-active --quiet "$ZONE_UNIT" && [ "$(systemctl show -p MainPID --value "$ZONE_UNIT")" = "$pid" ]; then
    echo "$release"
  fi
}

# Whether a restart onto <sha> would run what runs now: the server up as this started it, on the same node and unit file
# (the one the release brings, staged, or else the one in place), from a release whose apps/server/dist is <sha>'s byte for
# byte.
unchanged() {
  local sha=$1 pid release node unit file=$ZONE_UNIT_FILE
  [ ! -f "$ZONE_UNIT_STAGED" ] || file=$ZONE_UNIT_STAGED
  read -r pid release node unit _ 2> /dev/null < "$ZONE_STARTED" || return 1
  [ -n "$unit" ] && [ "$(running_release)" = "$release" ] || return 1
  [ "$(sha256_of "$(node_path "$file")")" = "$node" ] && [ "$(sha256_of "$file")" = "$unit" ] || return 1
  diff -rq "$ZONE_BASE/releases/$release/apps/server/dist" "$ZONE_BASE/releases/$sha/apps/server/dist" > /dev/null 2>&1 ||
    return 1
  # And what it loads from outside dist, a native module among them (@ff-labs/fff-node): the lockfile names each version
  # and its patch. Two releases that have none are alike in it.
  local a=$ZONE_BASE/releases/$release/pnpm-lock.yaml b=$ZONE_BASE/releases/$sha/pnpm-lock.yaml
  if [ -e "$a" ] || [ -e "$b" ]; then cmp -s "$a" "$b"; fi
}

# Until none of the zone's threads runs a turn (queued, starting, running, or waiting on its user), by the zone's own API:
# the shell its clients load, read with a session its command issues for orchestration:read and revokes (userdata.py
# running). At most $IDLE_WAIT seconds, said each minute; where it can't be told (the server down, say), no wait.
wait_idle() {
  local start=$SECONDS waited=0 said=-60 out busy= left rc
  while :; do
    # Each ask within what is left of the wait (one cut short tells nothing, and isn't waited for), timed by the clock;
    # none once its time is up.
    waited=$((SECONDS - start)) left=$((IDLE_WAIT - waited))
    if [ -n "$busy" ] && [ "$left" -le 0 ]; then
      echo "$busy threads still run after $waited s: restarting anyway" >&2
      return 0
    fi
    out=$(timeout "$((left > 1 ? left : 1))" python3 -I "$INVZ_LIB/userdata.py" running "invapp-$INVAPP_ZONE" \
      "$INVAPP_PORT" 2>&1) && rc=0 || rc=$?
    if [ "$rc" != 0 ]; then
      # An ask the wait's end cut short (timeout's 124), after one that found threads running: they run still, as known.
      if [ "$rc" = 124 ] && [ -n "$busy" ]; then
        echo "$busy threads still run after $((SECONDS - start)) s: restarting anyway" >&2
      else
        echo "whether a thread runs can't be told (${out##*$'\n'}): no wait"
      fi
      return 0
    fi
    busy=${out##*$'\n'} waited=$((SECONDS - start))
    if [ "$busy" = 0 ]; then
      [ "$waited" = 0 ] || echo "no thread runs now, after $waited s"
      return 0
    fi
    if [ "$waited" -ge "$IDLE_WAIT" ]; then
      echo "$busy threads still run after $waited s: restarting anyway" >&2
      return 0
    fi
    if [ $((waited - said)) -ge 60 ]; then
      echo "$busy threads run: waiting for their turns to end ($waited s of $IDLE_WAIT at most)"
      said=$waited
    fi
    left=$((IDLE_WAIT - waited))
    sleep "$((IDLE_POLL < left ? IDLE_POLL : left))"
  done
}

# Releases other than <current> still in place, each once, most recent first: for "placed", by the history's placings, then
# any it doesn't name, newest folder first; for "live", those the history says went live and weren't gone back from since.
history_of() {
  local event=$1 current=$2 file=$ZONE_BASE/history one
  {
    [ ! -f "$file" ] || awk -v event="$event" '
      {if ($2 == "live") state[$3] = "live"; if ($2 == "left") state[$3] = "left"}
      $2 == event {line[++n] = $3}
      END {for (i = n; i > 0; i--) if (event != "live" || state[line[i]] == "live") print line[i]}' "$file"
    # shellcheck disable=SC2012
    [ "$event" != placed ] || ls -1t "$ZONE_BASE/releases" | grep -E '^[0-9a-f]{40}$' || true
  } | awk -v current="$current" 'NF && $0 != current && !seen[$0]++' | while IFS= read -r one; do
    if [ -d "$ZONE_BASE/releases/$one" ]; then echo "$one"; fi
  done
}

prune() {
  local current keep one
  current=$(readlink "$ZONE_BASE/current" 2> /dev/null | sed -n 's#^releases/\([0-9a-f]\{40\}\)$#\1#p' || true)
  [ -n "$current" ] || { echo "current isn't a release this reads: nothing pruned" >&2; return 0; }
  for one in "$ZONE_BASE/history.incomplete" "$ZONE_BASE/history.pending"; do
    [ ! -e "$one" ] || {
      echo "nothing pruned: zone $INVAPP_ZONE's history missed a placing ($one); a person repairs $ZONE_BASE/history" \
        "and removes the mark" >&2
      return 0
    }
  done
  # awk reads to the end where head would stop early: under pipefail its SIGPIPE would end the release. The release the
  # server runs (one that changed nothing wasn't restarted onto) stays too.
  keep=" $current $(running_release) $(history_of placed "$current" | awk 'NR <= 2' | tr '\n' ' ') "
  # shellcheck disable=SC2012
  for one in $(ls -1 "$ZONE_BASE/releases" | grep -E '^[0-9a-f]{40}$'); do
    case "$keep" in *" $one "*) continue ;; esac
    rm -rf "${ZONE_BASE:?}/releases/$one" && echo "pruned release ${one:0:12}"
  done
  # A staging folder a release cut short left (release.sh holds the zone's lock, so none is in use now).
  find "$ZONE_BASE/releases" -mindepth 1 -maxdepth 1 -name '.new-*' -exec rm -rf {} + 2> /dev/null || true
}

go_back() {
  local to=$1 from=$2 kept=${3:-} before= now= whole=1
  echo "${to:0:12} goes back in place of ${from:0:12}" >&2
  systemctl stop "$ZONE_UNIT" || true
  # Nothing moves under a server that may still write: stopped is inactive (or failed), with no main process.
  case "$(systemctl is-active "$ZONE_UNIT" 2> /dev/null || true)" in
    inactive | failed) [ "$(systemctl show -p MainPID --value "$ZONE_UNIT")" = 0 ] ;;
    *) false ;;
  esac || {
    echo "the server didn't stop: nothing goes back, the database and current are as they were; a person looks" >&2
    return 1
  }
  point "$to" || {
    echo "current couldn't move back to ${to:0:12}: ${from:0:12} starts again; a person looks" >&2
    systemctl start "$ZONE_UNIT" || true
    return 1
  }
  record_event left "$from"
  if [ -e "$ZONE_DATA/statev2.sqlite" ]; then
    # Kept as <from> left it, beside the others: nothing written under it is lost. The server is stopped and current has
    # moved, so a name taken already (two in one second) doesn't stop this: the next second's, once.
    if snapshot "$from" || { [ -n "$LAST_TAKEN" ] && sleep 1 && snapshot "$from"; }; then
      rotate "$kept"
      now=$LAST_MIGRATION
      [ -z "$kept" ] || before=$(checked "$kept" | awk '{print $3}') || before=
      if [[ $now =~ ^[0-9]+$ && $before =~ ^[0-9]+$ ]] && [ "$now" -gt "$before" ]; then
        if restore "$kept"; then
          echo "${from:0:12} migrated the database ($before to $now): ${to:0:12}'s snapshot is back in its place ($kept)," \
            "and what ${from:0:12} wrote is kept ($LAST_SNAPSHOT)" >&2
        else
          echo "${to:0:12}'s snapshot couldn't be put back: the database stays as ${from:0:12} left it; a person looks" >&2
          whole=
        fi
      elif [[ $now =~ ^[0-9]+$ && $before =~ ^[0-9]+$ ]]; then
        echo "the database wasn't migrated (migration $now, as ${to:0:12}'s snapshot has it): it stays, with what" \
          "${from:0:12} wrote" >&2
      else
        echo "whether ${from:0:12} migrated the database can't be told (${kept:-no snapshot under ${to:0:12}}):" \
          "it stays as it is; a person looks" >&2
        whole=
      fi
    else
      echo "the database as ${from:0:12} left it couldn't be snapshotted, so it stays as it is; a person looks" >&2
      whole=
    fi
  fi
  # A release that crash-looped may have spent the unit's start limit (StartLimitBurst), which refuses every start after.
  systemctl reset-failed "$ZONE_UNIT" || true
  local started=
  if systemctl restart "$ZONE_UNIT" && started=$(server_now) && answers && same_server $started && stays_up $started; then
    record_start "$to" "${started%% *}"
    record_event live "$to"
    echo "back on ${to:0:12}: it answers, and ran $WATCH s with no restart" >&2
    [ -n "$whole" ]
  else
    echo "${to:0:12} doesn't stay up either: a person looks" >&2
    return 1
  fi
}

roll_back() {
  local now= from= current previous kept
  while [ $# -gt 0 ]; do
    case "$1" in
      "") ;;
      --now) now=--now ;;
      --from)
        [ -n "${2:-}" ] || { echo "--from: a release's sha after it" >&2; return 2; }
        from=$2 && shift
        ;;
      *) echo "roll_back [--now] [--from <sha>]" >&2; return 2 ;;
    esac
    shift
  done
  [ -z "$from" ] || [[ $from =~ ^[0-9a-f]{40}$ ]] || { echo "--from: not a commit id: $from" >&2; return 2; }
  if [ -e "$ZONE_BASE/rollback.hold" ]; then
    echo "nothing goes back: zone $INVAPP_ZONE was already rolled back from" \
      "$(awk '{print $3; exit}' "$ZONE_BASE/rollback.hold" 2> /dev/null); a person removes $ZONE_BASE/rollback.hold first" >&2
    return 1
  fi
  current=$(readlink "$ZONE_BASE/current" 2> /dev/null | sed -n 's#^releases/\([0-9a-f]\{40\}\)$#\1#p' || true)
  [ -n "$current" ] || { echo "current isn't a release this reads: nothing goes back" >&2; return 1; }
  [ -z "$from" ] || [ "$from" = "$current" ] ||
    { echo "nothing goes back: current is ${current:0:12}, not ${from:0:12} (--from)" >&2; return 1; }
  # A rollback brings no unit: one a release cut short left staged goes.
  rm -f "$ZONE_UNIT_STAGED"
  # A history that may miss an event (a left line among them) could send it back to a release it shouldn't.
  for one in "$ZONE_BASE/history.incomplete" "$ZONE_BASE/history.pending"; do
    [ ! -e "$one" ] || {
      echo "nothing goes back: zone $INVAPP_ZONE's history may miss an event ($one); a person repairs it first" >&2
      return 1
    }
  done
  # Only the release the history says was live before this one: never one placed or staged alone, nor one that failed or
  # was gone back from. A history that says nothing went live yet began before it said so (a zone that ran #33's switch,
  # or none): the release placed before this one, by its placings, then by folder time, that was live.
  previous=$(history_of live "$current" | awk 'NR == 1')
  if [ -z "$previous" ] && ! grep -q '^[^ ]* live ' "$ZONE_BASE/history" 2> /dev/null; then
    # Of those, one that was live when another went in after it: a snapshot was taken under it then. One that failed, or a
    # candidate staged and never placed, has none; one the history says was gone back from is never taken.
    previous=$(history_of placed "$current" | while IFS= read -r one; do
      ! grep -q " left $one$" "$ZONE_BASE/history" 2> /dev/null || continue
      # shellcheck disable=SC2012
      if ls -1 "$ZONE_BACKUPS" 2> /dev/null | grep -qE "^${one:0:12}-[0-9]{8}T[0-9]{6}Z\.sqlite$"; then echo "$one"; fi
    done | awk 'NR == 1')
    [ -z "$previous" ] ||
      echo "the zone's history says nothing went live yet: going back to the release placed before, ${previous:0:12}"
  fi
  [ -n "$previous" ] || {
    echo "no release was live before ${current:0:12}, by the zone's history: nothing goes back; a person decides" >&2
    return 1
  }
  # shellcheck disable=SC2012
  kept=$(ls -1t "$ZONE_BACKUPS" 2> /dev/null | grep -E "^${previous:0:12}-[0-9]{8}T[0-9]{6}Z\.sqlite$" | awk 'NR == 1' || true)
  if [ -z "$kept" ] && [ -e "$ZONE_DATA/statev2.sqlite" ]; then
    echo "no snapshot of the database under ${previous:0:12} to put back or compare: nothing goes back; a person decides" >&2
    return 1
  fi
  # Going back ends every thread's turn: those under way end first (bounded, as a release waits), unless it is --now.
  if [ "$now" = --now ]; then echo "--now: going back at once, with any turn under way"; else wait_idle; fi
  go_back "$previous" "$current" "${kept:+$ZONE_BACKUPS/$kept}" || return
  # Held, so a gate still running for the commit gone back from can't put it live again; written whole, root's.
  printf '%s left %s for %s\n' "$(date -u +%Y%m%dT%H%M%SZ)" "$current" "$previous" > "$ZONE_BASE/rollback.hold.new" &&
    chmod 600 "$ZONE_BASE/rollback.hold.new" && mv -f "$ZONE_BASE/rollback.hold.new" "$ZONE_BASE/rollback.hold" || {
    echo "gone back to ${previous:0:12}, but the zone couldn't be held ($ZONE_BASE/rollback.hold): a person holds it" >&2
    return 1
  }
  echo "zone $INVAPP_ZONE is held: no release goes live until a person removes $ZONE_BASE/rollback.hold"
}

# <current's release>: the release the server runs. The one this last started, while its process runs; else current's. Since
# #33 current moves only with a restart (there is no --no-start), or with none onto the same server, and systemd starts the
# server again from current. Unless a placing was cut short (its mark is still there): what runs isn't known then.
release_running() {
  local runs one
  runs=$(running_release)
  if [ -z "$runs" ] && [ -n "$1" ]; then
    for one in "$ZONE_BASE/history.incomplete" "$ZONE_BASE/history.pending"; do
      [ ! -e "$one" ] || { echo "nothing says which release runs, and the history may miss an event ($one)" >&2; return 1; }
    done
    # Not one placed that never passed its watch (no live after its placing) where the history records what went live: a
    # switch cut short once current moved, and systemd started it since. One the history never placed goes on.
    if grep -q '^[^ ]* live ' "$ZONE_BASE/history" 2> /dev/null && awk -v r="$1" '$3 == r && $2 == "placed" {p = NR}
      $3 == r && $2 == "live" {l = NR} END {exit !(p && l < p)}' "$ZONE_BASE/history"; then
      echo "current's release never passed its watch: a person decides" >&2
      return 1
    fi
    runs=$1
    # Recorded before current can move: a switch cut short after it moves, before its restart, leaves the next one knowing
    # that this release still runs.
    record_running "$runs" || { echo "which release runs couldn't be recorded first ($ZONE_STARTED)" >&2; return 1; }
  fi
  printf '%s\n' "$runs"
}

# The snapshot a release took and its alias, where the release stopped before current moved and the release that runs may
# have changed while it was taken (another one's writes may be in it): out of what a rollback or the rotation takes, and
# kept for a person.
set_aside() {
  local one to n
  for one in "$@"; do
    [ -n "$one" ] && [ -e "$one" ] || continue
    # Never in place of one set aside before by that name (a refusal in the same second): the next free number.
    to=$one.suspect n=1
    while [ -e "$to" ]; do
      n=$((n + 1))
      to=$one.$n.suspect
    done
    if mv "$one" "$to"; then
      echo "set aside, for a person: $to" >&2
    elif rm -f "$one"; then
      echo "couldn't set $one aside; removed it" >&2
    else
      echo "couldn't set $one aside, nor remove it: a person removes it before any rollback" >&2
    fi
  done
}

# still_runs <sha> <current's release> <runs> [<snapshot> <alias>]: asked again after the snapshot, just before current
# moves. A server systemd started meanwhile, from current, gets its record now. One of another release than the
# snapshot's (<runs>), or one this can't name, stops the release before anything moves, its snapshot set aside: the way
# back is always the snapshot's release.
still_runs() {
  local sha=$1 old=$2 runs=$3 now
  shift 3
  now=$(release_running "$old") || {
    rm -f "$ZONE_UNIT_STAGED"
    echo "no release of $sha: a person decides" >&2
    set_aside "$@"
    return 1
  }
  [ "$now" = "$runs" ] || {
    rm -f "$ZONE_UNIT_STAGED"
    echo "no release of $sha: the release that runs changed during the snapshot (${runs:0:12} to ${now:0:12}); nothing" \
      "moved, and the next release tries again" >&2
    set_aside "$@"
    return 1
  }
}

switch_to() {
  local sha=$1 old runs kept= alias= t0
  if [ -e "$ZONE_BASE/rollback.hold" ]; then
    rm -f "$ZONE_UNIT_STAGED"
    echo "no release of $sha: zone $INVAPP_ZONE was rolled back from $(awk '{print $3; exit}' "$ZONE_BASE/rollback.hold" 2> /dev/null):" \
      "no release goes live until a person removes $ZONE_BASE/rollback.hold" >&2
    return 1
  fi
  old=$(readlink "$ZONE_BASE/current" 2> /dev/null | sed -n 's#^releases/##p' || true)
  [ -f "$ZONE_UNIT_STAGED" ] || { echo "no release of $sha: no unit staged for it ($ZONE_UNIT_STAGED)" >&2; return 1; }
  [ $# = 1 ] || { echo "switch_to <sha>" >&2; return 2; }
  runs=$(release_running "$old") || {
    rm -f "$ZONE_UNIT_STAGED"
    echo "no release of $sha: a person decides" >&2
    return 1
  }
  if [ -n "$old" ] && unchanged "$sha"; then
    # Current moves only over a snapshot of the database, as on a restart, unless the release is the one that runs. The
    # snapshot is the skipped release's too, the same server: a rollback to it finds one.
    if [ "$runs" != "$sha" ]; then
      snapshot "$runs" || {
        rm -f "$ZONE_UNIT_STAGED"
        echo "no release of $sha: no snapshot of the database to go back to" >&2
        return 1
      }
      kept=$LAST_SNAPSHOT alias=$ZONE_BACKUPS/${sha:0:12}-${LAST_SNAPSHOT##*/*-}
      if ! taken "$alias" && ln -f "$kept" "$alias"; then
        echo "it is ${sha:0:12}'s too, the same server: $alias"
      else
        rm -f "$ZONE_UNIT_STAGED"
        echo "no release of $sha: the snapshot couldn't be kept under its name too, for a rollback to it" >&2
        # Stopped before still_runs could vouch for it: another release's writes may be in it.
        set_aside "$kept"
        return 1
      fi
    else
      echo "${sha:0:12} is the release the server runs: no snapshot is needed"
    fi
    # One systemd started during the snapshot, from current, may not be the same server: asked again, as on a restart.
    still_runs "$sha" "$old" "$runs" "$kept" "$alias" || return 1
    install_unit || { echo "no release of $sha: its unit couldn't be put in place" >&2; return 1; }
    point "$sha" || {
      unit_back || echo "the unit before couldn't be put back" >&2
      echo "no release of $sha: current couldn't be moved to it" >&2
      return 1
    }
    rotate
    systemctl daemon-reload
    rm -f "$ZONE_UNIT_STAGED.before"
    record_ran "$runs"
    record_same "$sha"
    record_event live "$sha"
    echo "$sha in place: what the server runs is the same byte for byte (apps/server/dist, its node, its unit), so it isn't restarted"
    prune
    return 0
  fi
  # A restart ends every thread's turn: those under way end first. A server systemd started again meanwhile runs current's.
  wait_idle
  runs=$(release_running "$old") || {
    rm -f "$ZONE_UNIT_STAGED"
    echo "no release of $sha: a person decides" >&2
    return 1
  }
  # The database as the release the server runs has it, before the new one can migrate it.
  local same=
  [ ! -f "$ZONE_STARTED" ] || read -r _ _ _ _ same 2> /dev/null < "$ZONE_STARTED" || same=
  if [ -n "$runs" ] && [ "$runs" != "$sha" ]; then
    snapshot "$runs" || {
      # Refused: the unit it brought never goes in, and the live one runs on as it was.
      rm -f "$ZONE_UNIT_STAGED"
      echo "no release of $sha: no snapshot of the database to go back to" >&2
      return 1
    }
    kept=$LAST_SNAPSHOT
    # Current names a release put in place the same as this one, its restart skipped: the snapshot is its too.
    if [ -n "$same" ] && [ "$same" = "$old" ] && [ "$old" != "$runs" ]; then
      alias=$ZONE_BACKUPS/${old:0:12}-${kept##*/*-}
      if ! taken "$alias" && ln -f "$kept" "$alias"; then
        echo "it is ${old:0:12}'s too, the same server: $alias"
      else
        rm -f "$ZONE_UNIT_STAGED"
        echo "no release of $sha: the snapshot couldn't be kept under ${old:0:12}'s name too, for a rollback to it" >&2
        # Stopped before still_runs could vouch for it: another release's writes may be in it.
        set_aside "$kept"
        return 1
      fi
    fi
  fi
  still_runs "$sha" "$old" "$runs" "$kept" "$alias" || return 1
  install_unit || { echo "no release of $sha: its unit couldn't be put in place" >&2; return 1; }
  point "$sha" || {
    unit_back || echo "the unit before couldn't be put back" >&2
    echo "no release of $sha: current couldn't be moved to it" >&2
    return 1
  }
  rotate "$kept"
  [ "$runs" = "$sha" ] || record_ran "$runs"
  t0=${EPOCHREALTIME//[!0-9]/}
  systemctl daemon-reload
  systemctl enable --quiet "$ZONE_UNIT"
  local started=
  if systemctl restart "$ZONE_UNIT" && started=$(server_now) && answers && same_server $started; then
    echo "$sha answers, $(((${EPOCHREALTIME//[!0-9]/} - t0) / 1000)) ms after the restart began; watching it $WATCH s"
    if stays_up $started; then
      rm -f "$ZONE_UNIT_STAGED.before"
      record_start "$sha" "${started%% *}"
      record_event live "$sha"
      echo "$sha ran $WATCH s with no restart"
      prune
      return 0
    fi
  fi
  echo "$sha doesn't stay up" >&2
  # The unit before goes back whatever the release: the one that doesn't stay up may be the unit's doing.
  unit_back || echo "the unit before couldn't be put back" >&2
  if [ -n "$runs" ] && [ "$runs" != "$sha" ]; then
    go_back "$runs" "$sha" "$kept" || true
  elif [ -n "$runs" ]; then
    # The release that ran before: it starts again under the unit before, and must answer. This release failed all the same.
    systemctl reset-failed "$ZONE_UNIT" || true
    if systemctl restart "$ZONE_UNIT" && answers; then
      echo "${sha:0:12} runs again under the unit before, and answers; the release failed all the same" >&2
    else
      echo "${sha:0:12} doesn't answer under the unit before either: a person looks" >&2
    fi
  fi
  return 1
}
