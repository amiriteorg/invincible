# switch.sh: sourced after zone.sh by release.sh and invz-rollback (as root, on the zone's machine): what puts a release of a
# zone live, and back. fork/ultra/userdata.py, root's copy in $INVZ_LIB, does the database's part.
#   switch_to <sha> [--no-start]  where what the server runs is the same byte for byte (apps/server/dist, node, unit), current
#                                 moves and nothing restarts; otherwise turns under way end first (20 minutes at most), the
#                                 database is snapshotted, the unit the release brings goes in (staged beside the zone's by
#                                 the caller), current moves, and the server restarts: it must answer and run 2 minutes with
#                                 no restart, or the release before comes back, with the unit before (go_back)
#   roll_back                     the release live before current comes back (invz-rollback)
#   go_back <to> <from> [<snap>]  current -> <to> (where it can't move, nothing else changes); the server stopped; the
#                                 database as <from> left it snapshotted, and <to>'s snapshot put back where <from> migrated
#                                 it (its newest migration is past the snapshot's); the unit's failures and start limit
#                                 cleared, restarted, answering, up 2 minutes
#   snapshot <live-sha> [<keep>]  SQLite's online backup of the database, as the zone's user (who alone can read it), checked
#                                 whole by nobody (PRAGMA integrity_check), kept root's (0600) as
#                                 $ZONE_BACKUPS/<sha12>-<utc>.sqlite; the 5 newest stay, and <keep>. A zone with a live
#                                 release and no database is refused: only a zone's first release has none to keep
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

snapshot() {
  local live=$1 keep=${2:-} db=$ZONE_DATA/statev2.sqlite file said threads migration
  LAST_SNAPSHOT= LAST_MIGRATION=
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
  mv "$file.new" "$file" || { rm -f "$file.new"; echo "the snapshot couldn't be kept as $file" >&2; return 1; }
  read -r _ threads migration <<< "$said"
  LAST_SNAPSHOT=$file LAST_MIGRATION=$migration
  echo "the database under ${live:0:12} snapshotted, whole ($threads threads, migration $migration): $file"
  # shellcheck disable=SC2012
  ls -1t "$ZONE_BACKUPS" | grep -E '^[0-9a-f]{12}-[0-9]{8}T[0-9]{6}Z\.sqlite$' | tail -n +6 |
    while IFS= read -r old; do [ "$ZONE_BACKUPS/$old" = "$keep" ] || rm -f "$ZONE_BACKUPS/$old"; done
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
  [ ! -e "$ZONE_BASE/history.incomplete" ] || return 0
  if [ -e "$ZONE_BASE/history.pending" ]; then
    mv -f "$ZONE_BASE/history.pending" "$ZONE_BASE/history.incomplete"
  else
    : > "$ZONE_BASE/history.incomplete"
  fi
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
stays_up() {
  local pid restarts at
  pid=$(systemctl show -p MainPID --value "$ZONE_UNIT")
  restarts=$(systemctl show -p NRestarts --value "$ZONE_UNIT")
  for ((at = 2; at <= WATCH; at += 2)); do
    sleep 2
    if ! systemctl is-active --quiet "$ZONE_UNIT" || [ "$(systemctl show -p MainPID --value "$ZONE_UNIT")" != "$pid" ] ||
      [ "$(systemctl show -p NRestarts --value "$ZONE_UNIT")" != "$restarts" ]; then
      echo "it restarted or stopped within $at s" >&2
      return 1
    fi
  done
  answers || { echo "it no longer answers" >&2; return 1; }
}

# What the server runs, as this last started it: "<main pid> <release> <node's sha256> <unit file's sha256>".
node_path() { sed -n 's#^ExecStart=\([^ ]*\) .*#\1#p' "${1:-$ZONE_UNIT_FILE}"; }
record_start() {
  printf '%s %s %s %s\n' "$(systemctl show -p MainPID --value "$ZONE_UNIT")" "$1" "$(sha256_of "$(node_path)")" \
    "$(sha256_of "$ZONE_UNIT_FILE")" > "$ZONE_STARTED"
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
  read -r pid release node unit 2> /dev/null < "$ZONE_STARTED" || return 1
  [ -n "$unit" ] && [ "$(running_release)" = "$release" ] || return 1
  [ "$(sha256_of "$(node_path "$file")")" = "$node" ] && [ "$(sha256_of "$file")" = "$unit" ] || return 1
  diff -rq "$ZONE_BASE/releases/$release/apps/server/dist" "$ZONE_BASE/releases/$sha/apps/server/dist" > /dev/null 2>&1
}

# Until none of the zone's threads runs a turn (queued, starting, running, or waiting on its user), by the zone's own API:
# the shell its clients load, read with a session its command issues for orchestration:read and revokes (userdata.py
# running). At most $IDLE_WAIT seconds, said each minute; where it can't be told (the server down, say), no wait.
wait_idle() {
  local waited=0 said=-60 out busy
  while :; do
    if ! out=$(python3 -I "$INVZ_LIB/userdata.py" running "invapp-$INVAPP_ZONE" "$INVAPP_PORT" 2>&1); then
      echo "whether a thread runs can't be told (${out##*$'\n'}): no wait"
      return 0
    fi
    busy=${out##*$'\n'}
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
    sleep "$IDLE_POLL"
    waited=$((waited + IDLE_POLL))
  done
}

# Releases other than <current> still in place, each once, most recent first: for "placed", by the history's placings, then
# any it doesn't name; for "live", those that went live and weren't gone back from since; for "unnamed", those the history
# doesn't name at all (placed before it began). Those the history doesn't order go newest folder first.
history_of() {
  local event=$1 current=$2 file=$ZONE_BASE/history one
  {
    [ ! -f "$file" ] || [ "$event" = unnamed ] || awk -v event="$event" '
      {if ($2 == "live") state[$3] = "live"; if ($2 == "left") state[$3] = "left"}
      $2 == event {line[++n] = $3}
      END {for (i = n; i > 0; i--) if (event != "live" || state[line[i]] == "live") print line[i]}' "$file"
    # shellcheck disable=SC2012
    [ "$event" = live ] || ls -1t "$ZONE_BASE/releases" | grep -E '^[0-9a-f]{40}$' |
      while IFS= read -r one; do
        if [ "$event" = placed ] || ! grep -q " $one$" "$file" 2> /dev/null; then echo "$one"; fi
      done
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
  # Current first: where it can't move back, nothing else changes.
  point "$to" || { echo "current couldn't move back to ${to:0:12}: ${from:0:12} stays; a person looks" >&2; return 1; }
  systemctl stop "$ZONE_UNIT" || true
  record_event left "$from"
  if [ -e "$ZONE_DATA/statev2.sqlite" ]; then
    # Kept as <from> left it, beside the others: nothing written under it is lost.
    if snapshot "$from" "$kept"; then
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
  if systemctl restart "$ZONE_UNIT" && answers && stays_up; then
    record_start "$to"
    record_event live "$to"
    echo "back on ${to:0:12}: it answers, and ran $WATCH s with no restart" >&2
    [ -n "$whole" ]
  else
    echo "${to:0:12} doesn't stay up either: a person looks" >&2
    return 1
  fi
}

roll_back() {
  local current previous kept
  current=$(readlink "$ZONE_BASE/current" 2> /dev/null | sed -n 's#^releases/\([0-9a-f]\{40\}\)$#\1#p' || true)
  [ -n "$current" ] || { echo "current isn't a release this reads: nothing goes back" >&2; return 1; }
  # A rollback brings no unit: one a release cut short left staged goes.
  rm -f "$ZONE_UNIT_STAGED"
  # The release live before this one; where the history names none, the newest from before the history.
  previous=$(history_of live "$current" | awk 'NR == 1')
  [ -n "$previous" ] || previous=$(history_of unnamed "$current" | awk 'NR == 1')
  [ -n "$previous" ] || { echo "no release was live before ${current:0:12}: nothing to go back to" >&2; return 1; }
  # shellcheck disable=SC2012
  kept=$(ls -1t "$ZONE_BACKUPS" 2> /dev/null | grep -E "^${previous:0:12}-[0-9]{8}T[0-9]{6}Z\.sqlite$" | awk 'NR == 1' || true)
  if [ -z "$kept" ] && [ -e "$ZONE_DATA/statev2.sqlite" ]; then
    echo "no snapshot of the database under ${previous:0:12} to put back or compare: nothing goes back; a person decides" >&2
    return 1
  fi
  go_back "$previous" "$current" "${kept:+$ZONE_BACKUPS/$kept}"
}

switch_to() {
  local sha=$1 old runs kept= t0
  old=$(readlink "$ZONE_BASE/current" 2> /dev/null | sed -n 's#^releases/##p' || true)
  [ -f "$ZONE_UNIT_STAGED" ] || { echo "no release of $sha: no unit staged for it ($ZONE_UNIT_STAGED)" >&2; return 1; }
  if [ "${2:-}" != --no-start ] && [ -n "$old" ] && unchanged "$sha"; then
    install_unit || { echo "no release of $sha: its unit couldn't be put in place" >&2; return 1; }
    point "$sha" || {
      unit_back || echo "the unit before couldn't be put back" >&2
      echo "no release of $sha: current couldn't be moved to it" >&2
      return 1
    }
    systemctl daemon-reload
    rm -f "$ZONE_UNIT_STAGED.before"
    record_event live "$sha"
    echo "$sha in place: what the server runs is the same byte for byte (apps/server/dist, its node, its unit), so it isn't restarted"
    prune
    return 0
  fi
  # A restart ends every thread's turn: those under way end first.
  [ "${2:-}" = --no-start ] || wait_idle
  # The database as the release the server runs has it, before the new one can migrate it: that is the one this last started
  # (a --no-start moves current and leaves it running, writing), or current's where nothing else says.
  runs=$(running_release)
  [ -n "$runs" ] || runs=$old
  if [ -n "$runs" ] && [ "$runs" != "$sha" ]; then
    snapshot "$runs" || {
      # Refused: the unit it brought never goes in, and the live one runs on as it was.
      rm -f "$ZONE_UNIT_STAGED"
      echo "no release of $sha: no snapshot of the database to go back to" >&2
      return 1
    }
    kept=$LAST_SNAPSHOT
  fi
  install_unit || { echo "no release of $sha: its unit couldn't be put in place" >&2; return 1; }
  point "$sha" || {
    unit_back || echo "the unit before couldn't be put back" >&2
    echo "no release of $sha: current couldn't be moved to it" >&2
    return 1
  }
  [ "${2:-}" != --no-start ] || { echo "$sha in place, not started"; return 0; }
  t0=${EPOCHREALTIME//[!0-9]/}
  systemctl daemon-reload
  systemctl enable --quiet "$ZONE_UNIT"
  if systemctl restart "$ZONE_UNIT" && answers; then
    echo "$sha answers, $(((${EPOCHREALTIME//[!0-9]/} - t0) / 1000)) ms after the restart began; watching it $WATCH s"
    if stays_up; then
      rm -f "$ZONE_UNIT_STAGED.before"
      record_start "$sha"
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
    echo "$sha was live before too: the unit before is back in place, and it isn't restarted again; a person looks" >&2
  fi
  return 1
}
