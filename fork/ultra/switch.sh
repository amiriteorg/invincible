# switch.sh: sourced after zone.sh by release.sh (as root, on the zone's machine): what puts a release of a zone live.
#   switch_to <sha> [--no-start]  the database's snapshot under the live release, then current -> releases/<sha>, the server
#                                 restarted and answering; one that doesn't answer goes back to the release before
#   snapshot <live-sha>           SQLite's online backup of the database, as the zone's user (who alone can read it), checked
#                                 whole by nobody (PRAGMA integrity_check), kept root's (0600) as
#                                 $ZONE_BACKUPS/<sha12>-<utc>.sqlite; the 5 newest stay. A zone with a live release and no
#                                 database is refused: only a zone's first release has none to keep
#   prune                         after a release answers: current and the 2 others placed most recently stay, the rest go
# Each placing of a release (current moved to it) is a line of the zone's history ($ZONE_BASE/history: "<utc> placed <sha>"),
# which says what was placed when; a folder's time doesn't (tar sets it). Written ahead: history.pending goes down before
# current moves and comes off once the line is in; a placing whose line may be missing leaves history.incomplete, which
# stays till a person repairs the history and removes it. fork/ultra/userdata.py, root's copy in $INVZ_LIB, does the
# database's part.

snapshot() {
  local live=$1 db=$ZONE_DATA/statev2.sqlite file said threads migration
  if [ ! -e "$db" ]; then
    echo "${live:0:12} is live in zone $INVAPP_ZONE, but there is no database at $db: a person looks" >&2
    return 1
  fi
  [ -f "$INVZ_LIB/userdata.py" ] || { echo "no $INVZ_LIB/userdata.py: fork/ultra/setup.sh installs it" >&2; return 1; }
  mkdir -p "$ZONE_BACKUPS" && chmod 700 "$ZONE_BACKUPS"
  file=$ZONE_BACKUPS/${live:0:12}-$(date -u +%Y%m%dT%H%M%SZ).sqlite
  # Read by the zone's user and written here by root; parsed by nobody, with no network, never by root.
  if ! (cd / && umask 077 && runuser -u "$ZONE_USER" -- env -i PATH=/usr/bin:/bin LANG=C.UTF-8 \
    python3 -I "$INVZ_LIB/userdata.py" snapshot "$db" > "$file.new"); then
    rm -f "$file.new"
    echo "the database under ${live:0:12} couldn't be snapshotted" >&2
    return 1
  fi
  if ! said=$(systemd-run --quiet --pipe --wait --collect -p DynamicUser=yes -p PrivateNetwork=yes -p ProtectSystem=strict \
    -p ProtectHome=yes -p NoNewPrivileges=yes -p RuntimeMaxSec=600 python3 -I "$INVZ_LIB/userdata.py" check < "$file.new"); then
    rm -f "$file.new"
    echo "the snapshot of the database under ${live:0:12} isn't whole: ${said:-no answer}" >&2
    return 1
  fi
  # In an || list (switch_to's), errexit is off here: each step that can fail says so.
  mv "$file.new" "$file" || { rm -f "$file.new"; echo "the snapshot couldn't be kept as $file" >&2; return 1; }
  read -r _ threads migration <<< "$said"
  echo "the database under ${live:0:12} snapshotted, whole ($threads threads, migration $migration): $file"
  # shellcheck disable=SC2012
  ls -1t "$ZONE_BACKUPS" | grep -E '^[0-9a-f]{12}-[0-9]{8}T[0-9]{6}Z\.sqlite$' | tail -n +6 |
    while IFS= read -r old; do rm -f "$ZONE_BACKUPS/$old"; done
}

# The history may miss a placing: its history.pending becomes history.incomplete, unless that is there already (it stays).
history_gap() {
  [ -e "$ZONE_BASE/history.incomplete" ] || mv -f "$ZONE_BASE/history.pending" "$ZONE_BASE/history.incomplete"
}

point() {
  local history=$ZONE_BASE/history
  # A history missing a placing would let prune take a release placed since for an old one: the mark goes down before current
  # moves, or current stays, and a mark a placing cut short left behind (its line maybe never written) is kept as a gap.
  [ ! -e "$history.pending" ] || history_gap || {
    echo "current not moved: zone $INVAPP_ZONE's history.pending, from a placing cut short, can't be kept" >&2
    return 1
  }
  : > "$history.pending" || { echo "current not moved: zone $INVAPP_ZONE's history can't be marked first" >&2; return 1; }
  ln -sfnT "releases/$1" "$ZONE_BASE/.current" && mv -T "$ZONE_BASE/.current" "$ZONE_BASE/current" ||
    { rm -f "$history.pending"; return 1; }
  # Each release's last placing alone, then the last 100: releases placed back and forth never push an older one out.
  if printf '%s placed %s\n' "$(date -u +%Y%m%dT%H%M%SZ)" "$1" >> "$history" &&
    awk '{line[NR] = $0; sha[NR] = $3; last[$3] = NR} END {for (i = 1; i <= NR; i++) if (last[sha[i]] == i) print line[i]}' \
      "$history" | tail -n 100 > "$history.new" && mv "$history.new" "$history"; then
    rm -f "$history.pending"
  else
    history_gap || true
    echo "zone $INVAPP_ZONE's history couldn't be written ($history): nothing is pruned till it's repaired" >&2
  fi
  # Current has moved, whatever became of its line: a mark left standing stops prune.
  return 0
}

# The unit the release brings (staged under the zone's lock by deploy.sh or release-ultra.sh, in the session that releases
# it) goes in once its gate has passed. The one it replaces is kept beside it till the release answers; one kept there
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

# The releases placed before, most recently placed first, each once, current and folders gone left out (the history); then
# any the history doesn't name (placed before it began), newest folder first.
placed() {
  local current=$1 history=$ZONE_BASE/history one
  {
    [ ! -f "$history" ] || awk '$2 == "placed" {line[++n] = $3} END {for (i = n; i > 0; i--) print line[i]}' "$history"
    # shellcheck disable=SC2012
    ls -1t "$ZONE_BASE/releases" | grep -E '^[0-9a-f]{40}$' || true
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
  # awk reads to the end where head would stop early: under pipefail its SIGPIPE would end the release.
  keep=" $current $(placed "$current" | awk 'NR <= 2' | tr '\n' ' ') "
  # shellcheck disable=SC2012
  for one in $(ls -1 "$ZONE_BASE/releases" | grep -E '^[0-9a-f]{40}$'); do
    case "$keep" in *" $one "*) continue ;; esac
    rm -rf "${ZONE_BASE:?}/releases/$one" && echo "pruned release ${one:0:12}"
  done
  # A staging folder a release cut short left (release.sh holds the zone's lock, so none is in use now).
  find "$ZONE_BASE/releases" -mindepth 1 -maxdepth 1 -name '.new-*' -exec rm -rf {} + 2> /dev/null || true
}

switch_to() {
  local sha=$1 old t0
  old=$(readlink "$ZONE_BASE/current" 2> /dev/null | sed -n 's#^releases/##p' || true)
  [ -f "$ZONE_UNIT_STAGED" ] || { echo "no release of $sha: no unit staged for it ($ZONE_UNIT_STAGED)" >&2; return 1; }
  # The database as the live release has it, before current moves and the new release can migrate it.
  if [ -n "$old" ] && [ "$old" != "$sha" ]; then
    snapshot "$old" || {
      # Refused: the unit it brought never goes in, and the live one runs on as it was.
      rm -f "$ZONE_UNIT_STAGED"
      echo "no release of $sha: no snapshot of the database to go back to" >&2
      return 1
    }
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
    rm -f "$ZONE_UNIT_STAGED.before"
    echo "$sha answers, $(((${EPOCHREALTIME//[!0-9]/} - t0) / 1000)) ms after the restart began"
    prune
  else
    echo "$sha doesn't answer" >&2
    # The unit before goes back whatever the release: the one that doesn't answer may be the unit's doing.
    unit_back || echo "the unit before couldn't be put back" >&2
    if [ -n "$old" ] && [ "$old" != "$sha" ]; then
      if point "$old"; then
        systemctl restart "$ZONE_UNIT"
        answers && echo "back on $old" >&2
      else
        echo "current couldn't go back to $old: a person looks" >&2
      fi
    elif [ -n "$old" ]; then
      echo "$sha was live before too: the unit before is back in place, and it isn't restarted again; a person looks" >&2
    fi
    return 1
  fi
}
