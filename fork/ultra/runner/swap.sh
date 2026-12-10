# shellcheck shell=bash
# swap.sh: sourced by fork/ultra/runner/setup.sh (as root): how the runner's files change under it. Nothing is stopped until
# every new file is staged and checked; the runner stops only when no deploy, rollback or job of its runs, with every zone's
# release lock held; the files go in one by one, each by a rename, the ones before kept; and if anything fails after the
# stop, the ones before go back and the runner restarts on them, never on a partial set.
#   hold_zone_locks <zones> <dir>   each zone's release lock (<dir>/invz-<zone>.lock, zone.sh's ZONE_LOCK, which invz-deploy
#                                   and invz-rollback take), held to the end; refuses where one is held
#   refuse_busy <user>              refuses while an invz-deploy-* or invz-rollback-* unit, or a job of <user>'s runner, runs
#   stage <mode> <dest>             stdin, staged in $STAGE as what goes to <dest>; `staged <dest>` names the staged file
#   check_staged <guard> <nft> <sudoers>
#                                   the staged egress rule through the staged guard's --validate, the staged sudo rule
#                                   through visudo -c, and bash -n on each staged script
#   back_up                         what each <dest> is now, kept in $STAGE/before (or that it isn't there)
#   switch_runner <unit> [<check>…] the unit stopped, the staged files in place, the units reloaded, the unit enabled and
#                                   restarted, up 2 seconds later, then each check; if any of that fails or the script is
#                                   ended, the files before go back and the unit restarts on them (returns 1). Where not
#                                   every one can go back, the unit stays stopped on the partial set, and KEEP_STAGE=1
#                                   tells setup.sh to keep $STAGE: $STAGE/restore.sh puts every file before back

hold_zone_locks() {
  local zones=$1 dir=$2 zone lock fd
  [ -f "$zones" ] || return 0
  # A last line with no newline after it is a zone too (sudoers.sh reads it so).
  while read -r zone _ || [ -n "${zone:-}" ]; do
    [[ ${zone:-} =~ ^[a-z0-9]{2,12}$ ]] || continue
    lock=$dir/invz-$zone.lock
    { (umask 077 && : >> "$lock") && chmod 600 "$lock" && exec {fd}> "$lock"; } || return 1
    flock -n "$fd" || {
      echo "zone $zone's release lock is held (a deploy or a rollback): again when it's done" >&2
      return 1
    }
  done < "$zones"
}

refuse_busy() {
  local user=$1 units
  units=$(systemctl list-units --plain --no-legend --state=active,activating,deactivating,reloading \
    'invz-deploy-*' 'invz-rollback-*') || {
    echo "systemd's units can't be listed: nothing changes" >&2
    return 1
  }
  units=$(awk 'NF {print $1}' <<< "$units" | paste -sd ' ' -)
  [ -z "$units" ] || { echo "a deploy or rollback runs ($units): again when it's done" >&2; return 1; }
  if pgrep -u "$user" -x Runner.Worker > /dev/null; then
    echo "a gate's job runs (Runner.Worker): again when it's done" >&2
    return 1
  fi
}

stage() {
  local n
  n=$(($(wc -l < "$STAGE/plan")))
  cat > "$STAGE/$n" && chmod "$1" "$STAGE/$n" && printf '%s %s\n' "$n" "$2" >> "$STAGE/plan"
}

staged() { awk -v dest="$1" -v dir="$STAGE" '$2 == dest {print dir "/" $1; exit}' "$STAGE/plan"; }

check_staged() {
  local guard nft sudoers n dest
  guard=$(staged "$1") nft=$(staged "$2") sudoers=$(staged "$3")
  [ -n "$guard" ] && [ -n "$nft" ] && [ -n "$sudoers" ] || { echo "not staged: $1, $2 or $3" >&2; return 1; }
  bash "$guard" --validate "$nft" > /dev/null || { echo "the staged egress rule is refused: nothing changes" >&2; return 1; }
  visudo -cqf "$sudoers" || { echo "the staged sudo rule doesn't check (visudo -c): nothing changes" >&2; return 1; }
  while read -r n dest; do
    case "$dest" in *.sh) ;; *) head -n 1 "$STAGE/$n" | grep -q '^#!.*bash' || continue ;; esac
    bash -n "$STAGE/$n" || { echo "$dest as staged doesn't parse (bash -n): nothing changes" >&2; return 1; }
  done < "$STAGE/plan"
}

back_up() {
  local n dest
  mkdir -p "$STAGE/before" || return 1
  while read -r n dest; do
    if [ -e "$dest" ]; then cp -p "$dest" "$STAGE/before/$n" || return 1; else : > "$STAGE/before/$n.none" || return 1; fi
  done < "$STAGE/plan"
  write_restore
}

# Each by a rename beside it: a script running from the file before (bash reads as it goes) keeps reading that one.
put_in_place() {
  local n dest
  while read -r n dest; do
    { cp -p "$STAGE/$n" "$dest.invz-new" && mv -f "$dest.invz-new" "$dest"; } || return 1
  done < "$STAGE/plan"
}

# restore.sh: put_back's work as a person runs it, written before anything is swapped. It goes through every file and
# fails loudly, naming each one that didn't go back: a partial restore never reads as done.
write_restore() {
  local n dest
  {
    echo "#!/usr/bin/env bash"
    echo "# Puts back the runner's files as they were before setup.sh (fork/ultra/runner/swap.sh)."
    echo "failed=()"
    while read -r n dest; do
      if [ -e "$STAGE/before/$n" ]; then
        printf 'cp -p %q %q && mv -f %q %q || failed+=(%q)\n' "$STAGE/before/$n" "$dest.invz-new" "$dest.invz-new" "$dest" "$dest"
      else
        printf 'rm -f %q || failed+=(%q)\n' "$dest" "$dest"
      fi
    done < "$STAGE/plan"
    # shellcheck disable=SC2016 # written for restore.sh to expand, not here
    printf '%s\n' \
      'if [ ${#failed[@]} -gt 0 ]; then' \
      '  printf "not put back: %s\n" "${failed[@]}" >&2' \
      '  echo "the runner'"'"'s files are still a partial set: put those back, then run this again" >&2' \
      '  exit 1' \
      'fi' \
      'echo "every file before is back: systemctl daemon-reload, then start the runner"'
  } > "$STAGE/restore.sh"
}

put_back() {
  local n dest rc=0
  while read -r n dest; do
    if [ -e "$STAGE/before/$n" ]; then
      { cp -p "$STAGE/before/$n" "$dest.invz-new" && mv -f "$dest.invz-new" "$dest"; } || rc=1
    elif [ -e "$STAGE/before/$n.none" ]; then
      rm -f "$dest" || rc=1
    fi
    rm -f "$dest.invz-new"
  done < "$STAGE/plan"
  return "$rc"
}

up() { sleep 2 && systemctl is-active --quiet "$1"; }

switch_back() {
  local unit=$1
  # Kept from here until every file before is back: a signal mid-recovery ends this script (its handlers cleared below),
  # and setup.sh's exit must leave the stage, and its way back, for a person.
  # shellcheck disable=SC2034 # read by setup.sh's EXIT trap, which keeps $STAGE for the person
  KEEP_STAGE=1
  trap - INT TERM HUP
  echo "the runner's new files didn't come up: the files before go back, and $unit restarts on them" >&2
  # Stopped before any file changes, so nothing runs on a set changing under it; not stopped, nothing is touched.
  if ! systemctl stop "$unit"; then
    echo "$unit couldn't be stopped: files left unchanged; stage kept at $STAGE" >&2
    return 1
  fi
  # A partial set (some files new, some before) is never started: stopped, it alerts within 10 minutes (runner-health.sh).
  if ! put_back; then
    echo "the runner is stopped on a partial set; a person restores from $STAGE/before (bash $STAGE/restore.sh puts every file before back)" >&2
    return 1
  fi
  # shellcheck disable=SC2034 # every file is back: setup.sh's exit may clear the stage
  KEEP_STAGE=
  if systemctl daemon-reload && systemctl restart "$unit" && up "$unit"; then
    echo "$unit runs again, on the files before" >&2
  else
    echo "$unit didn't come back on the files before either: a person looks" >&2
  fi
}

switch_runner() {
  local unit=$1
  shift
  trap 'switch_back "$unit"; exit 1' INT TERM HUP
  if systemctl is-active --quiet "$unit"; then
    systemctl stop "$unit" || { trap - INT TERM HUP; return 1; }
  fi
  local check ok=1
  put_in_place && systemctl daemon-reload && systemctl enable --quiet "$unit" && systemctl restart "$unit" && up "$unit" || ok=
  if [ -n "$ok" ]; then for check in "$@"; do "$check" || { ok=; break; }; done; fi
  if [ -z "$ok" ]; then
    switch_back "$unit"
    return 1
  fi
  trap - INT TERM HUP
}
