# switch.sh: sourced after zone.sh by release.sh (as root, on the zone's machine): what puts a release of a zone live.
#   switch_to <sha> [--no-start]  the database's snapshot under the live release, then current -> releases/<sha>, the server
#                                 restarted and answering; one that doesn't answer goes back to the release before
#   snapshot <live-sha>           SQLite's online backup of the database, as the zone's user (who alone can read it), checked
#                                 whole by nobody (PRAGMA integrity_check), kept root's (0600) as
#                                 $ZONE_BACKUPS/<sha12>-<utc>.sqlite; the 5 newest stay. A zone with a live release and no
#                                 database is refused: only a zone's first release has none to keep
#   prune                         after a release answers: current and the 2 others placed most recently stay, the rest go
# Each placing of a release (current moved to it) is a line of the zone's history ($ZONE_BASE/history: "<utc> placed <sha>"),
# which says what was placed when; a folder's time doesn't (tar sets it). fork/ultra/userdata.py, root's copy in $INVZ_LIB,
# does the database's part.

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

point() {
  local history=$ZONE_BASE/history
  ln -sfnT "releases/$1" "$ZONE_BASE/.current" && mv -T "$ZONE_BASE/.current" "$ZONE_BASE/current" || return 1
  # Each release's last placing alone, then the last 100: releases placed back and forth never push an older one out.
  { printf '%s placed %s\n' "$(date -u +%Y%m%dT%H%M%SZ)" "$1" >> "$history" &&
    awk '{line[NR] = $0; sha[NR] = $3; last[$3] = NR} END {for (i = 1; i <= NR; i++) if (last[sha[i]] == i) print line[i]}' \
      "$history" | tail -n 100 > "$history.new" && mv "$history.new" "$history"; } || {
    # A history missing a placing would let prune take a release placed since for an old one: none is pruned till a person
    # repairs it and removes the mark.
    : > "$history.incomplete"
    echo "zone $INVAPP_ZONE's history couldn't be written ($history): nothing is pruned till it's repaired" >&2
  }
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
  if [ -e "$ZONE_BASE/history.incomplete" ]; then
    echo "nothing pruned: zone $INVAPP_ZONE's history missed a placing ($ZONE_BASE/history.incomplete); a person repairs" \
      "$ZONE_BASE/history and removes the mark" >&2
    return 0
  fi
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
  # The database as the live release has it, before current moves and the new release can migrate it.
  if [ -n "$old" ] && [ "$old" != "$sha" ]; then
    snapshot "$old" || { echo "no release of $sha: no snapshot of the database to go back to" >&2; return 1; }
  fi
  point "$sha"
  [ "${2:-}" != --no-start ] || { echo "$sha in place, not started"; return 0; }
  t0=${EPOCHREALTIME//[!0-9]/}
  systemctl daemon-reload
  systemctl enable --quiet "$ZONE_UNIT"
  if systemctl restart "$ZONE_UNIT" && answers; then
    echo "$sha answers, $(((${EPOCHREALTIME//[!0-9]/} - t0) / 1000)) ms after the restart began"
    prune
  else
    echo "$sha doesn't answer" >&2
    if [ -n "$old" ] && [ "$old" != "$sha" ]; then
      point "$old"
      systemctl restart "$ZONE_UNIT"
      answers && echo "back on $old" >&2
    fi
    return 1
  fi
}
