# switch.sh: sourced after zone.sh by release.sh (as root, on the zone's machine): what puts a release of a zone live.
#   switch_to <sha> [--no-start]  the database's snapshot under the live release, then current -> releases/<sha>, the server
#                                 restarted and answering; one that doesn't answer goes back to the release before
#   snapshot <live-sha>           SQLite's online backup of the database, as the zone's user (who alone can read it), checked
#                                 whole by nobody (PRAGMA integrity_check), kept root's (0600) as
#                                 $ZONE_BACKUPS/<sha12>-<utc>.sqlite; the 5 newest stay
#   prune                         after a release answers: current and the 2 put in place before it stay, the rest go
# fork/ultra/userdata.py, root's copy in $INVZ_LIB, does the database's part.

snapshot() {
  local live=$1 db=$ZONE_DATA/statev2.sqlite file said threads migration
  if [ ! -e "$db" ]; then
    echo "no database in $ZONE_DATA yet: nothing to snapshot"
    return 0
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
  mv "$file.new" "$file"
  read -r _ threads migration <<< "$said"
  echo "the database under ${live:0:12} snapshotted, whole ($threads threads, migration $migration): $file"
  # shellcheck disable=SC2012
  ls -1t "$ZONE_BACKUPS" | grep -E '^[0-9a-f]{12}-[0-9]{8}T[0-9]{6}Z\.sqlite$' | tail -n +6 |
    while IFS= read -r old; do rm -f "$ZONE_BACKUPS/$old"; done
}

point() { ln -sfnT "releases/$1" "$ZONE_BASE/.current" && mv -T "$ZONE_BASE/.current" "$ZONE_BASE/current"; }

answers() { for _ in $(seq 1 120); do curl -fs -m 2 -o /dev/null "http://127.0.0.1:$INVAPP_PORT/.well-known/t3/environment" && return 0; sleep 0.25; done; return 1; }

# Releases by when each was put in place (its folder's time: release.sh never touches one after), newest first.
releases_by_age() {
  # shellcheck disable=SC2012
  ls -1t "$ZONE_BASE/releases" | grep -E '^[0-9a-f]{40}$' || true
}

prune() {
  local current one seen= kept=0
  current=$(readlink "$ZONE_BASE/current" 2> /dev/null | sed -n 's#^releases/\([0-9a-f]\{40\}\)$#\1#p' || true)
  [ -n "$current" ] || { echo "current isn't a release this reads: nothing pruned" >&2; return 0; }
  for one in $(releases_by_age); do
    if [ "$one" = "$current" ]; then
      seen=1
    elif [ -n "$seen" ] && [ "$kept" -lt 2 ]; then
      kept=$((kept + 1))
    else
      rm -rf "${ZONE_BASE:?}/releases/$one" && echo "pruned release ${one:0:12}"
    fi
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
