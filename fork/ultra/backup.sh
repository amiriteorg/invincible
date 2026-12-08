#!/usr/bin/env bash
# backup.sh run|drill: a zone's data offsite, as root, by the zone's units (fork/ultra/invz-backup.service daily, and
# invz-backup-drill.service after it), INVAPP_ZONE and INVAPP_PORT naming the zone (fork/ultra/zone.sh). The bucket's key and
# the recipient come as the unit's credentials (systemd's LoadCredential): r2 (AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY,
# R2_ENDPOINT, R2_BUCKET) and recipient (an age public key; its identity is kept off this machine).
#   run    the database (SQLite's online backup, checked whole), settings.json and secrets/, packed by the zone's user
#          (fork/ultra/userdata.py pack), encrypted to the recipient as they stream (age), and put in the bucket under a key of
#          its own, invz-<zone>/YYYY/MM/DD/userdata-<utc>.tar.gz.age, with its sha256. Never a delete or an overwrite: the
#          bucket's lock keeps every object 30 days, and its lifecycle rule ends it after 90.
#   drill  the zone's newest object comes back whole: listed, one this machine put (its key and sha256 in offsite.log), at
#          most 36 hours old, downloaded, its size and sha256 what was put, an age file to an X25519 recipient. Opening it
#          takes the identity: fork/ultra/userdata.py verify, elsewhere.
#   list   the zone's objects in the bucket, a key and a size a line, for a teardown to say what is left there; nothing is
#          deleted (deleting is a root step of its own).
# A zone whose data stays on this machine (root's $ZONE_ETC/offsite-off, the review zone's) is neither backed up nor drilled,
# and a run under way when the marker is placed puts nothing it took after.
# The bucket's key never reaches an argument list or the log: curl reads it on its stdin (-K -). No request waits on the
# bucket for more than 10 minutes (--max-time), and a backup waits for a release going in 25 at most: its unit's 60 hold both.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "as root" >&2; exit 1; }
# shellcheck source=fork/ultra/zone.sh
[ -n "${ZONE_BASE:-}" ] || . "$(dirname "$0")/zone.sh"
MODE=${1:-}
case "$MODE" in run | drill | list) ;; *) echo "usage: backup.sh run|drill|list" >&2; exit 2 ;; esac
offsite_off() { # <what is left undone>
  [ -e "$ZONE_ETC/offsite-off" ] || return 1
  echo "zone $INVAPP_ZONE keeps its data on this machine ($ZONE_ETC/offsite-off): $1"
}
if [ "$MODE" != list ] && offsite_off "no $MODE"; then exit 0; fi
CREDS=${CREDENTIALS_DIRECTORY:?no credentials: its unit loads the bucket key and the recipient (LoadCredential=)}
PREFIX=invz-$INVAPP_ZONE
fail() { echo "backup of zone $INVAPP_ZONE: $*" >&2; exit 1; }

R2_KEY= R2_SECRET= R2_ENDPOINT= R2_BUCKET=
while IFS='=' read -r name value || [ -n "$name" ]; do
  value=${value%$'\r'} && value=${value#[\"\']} && value=${value%[\"\']}
  case $name in
    AWS_ACCESS_KEY_ID) R2_KEY=$value ;;
    AWS_SECRET_ACCESS_KEY) R2_SECRET=$value ;;
    R2_ENDPOINT) R2_ENDPOINT=${value%/} ;;
    R2_BUCKET) R2_BUCKET=$value ;;
  esac
done < "$CREDS/r2"
[[ $R2_KEY =~ ^[A-Za-z0-9]+$ && $R2_SECRET =~ ^[A-Za-z0-9]+$ ]] || fail "the r2 credential's key isn't there, or isn't letters and digits"
[[ $R2_ENDPOINT =~ ^https://[a-z0-9.-]+$ ]] || fail "the r2 credential's R2_ENDPOINT isn't https://<host>"
[[ $R2_BUCKET =~ ^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$ ]] || fail "the r2 credential's R2_BUCKET isn't a bucket's name"

# One request to the bucket, signed by curl (AWS SigV4), within $S3_TIME seconds (120); the status on stdout (000 where
# none came), the body in $S3_BODY.
s3() { # <method> <key or ?query> [curl options]
  local method=$1 path=$2
  shift 2
  printf 'user = "%s:%s"\n' "$R2_KEY" "$R2_SECRET" |
    curl -K - -sS --connect-timeout 20 --max-time "${S3_TIME:-120}" --aws-sigv4 "aws:amz:auto:s3" -X "$method" \
      -o "${S3_BODY:-/dev/null}" -w '%{http_code}' "$@" "$R2_ENDPOINT/$R2_BUCKET/$path"
}
sha256() {
  python3 -I -c 'import hashlib, sys
h = hashlib.sha256()
for block in iter(lambda: sys.stdin.buffer.read(1 << 20), b""):
    h.update(block)
print(h.hexdigest())' < "$1"
}

run() {
  local recipient=$CREDS/recipient live stamp key sum size status
  grep -Eqx 'age1[0-9a-z]{58}' "$recipient" || fail "the recipient credential isn't one age public key"
  # Never while a release goes in: the live release and its database are read under the zone's lock, shared, which a release
  # (release.sh, exclusive) waits for and waits out, and a health check (zone-health.sh, shared too) doesn't.
  exec 9< "$ZONE_LOCK" || fail "no release lock at $ZONE_LOCK (its unit makes one)"
  flock -s -w "${INVZ_LOCK_WAIT_SECONDS:-1500}" 9 ||
    fail "a release held the zone's lock for ${INVZ_LOCK_WAIT_SECONDS:-1500} s: no backup this time"
  # A history that may miss an event (a rollback cut short, say) may name a release the database isn't.
  for mark in "$ZONE_BASE/history.incomplete" "$ZONE_BASE/history.pending"; do
    [ ! -e "$mark" ] || fail "zone $INVAPP_ZONE's history may miss an event ($mark): no backup till a person repairs it"
  done
  # Named for the release the server runs, which wrote the database: switch.sh's start record, while its process is the
  # unit's main one still. Otherwise current names it: systemd started the server again from current, and current moves
  # only with a restart, or onto the same server (a start record says so).
  local pid
  read -r pid live _ 2> /dev/null < "$ZONE_STARTED" || pid= live=
  [ -n "$pid" ] && [ "$pid" = "$(systemctl show -p MainPID --value "$ZONE_UNIT" 2> /dev/null)" ] &&
    [ ${#live} = 40 ] && [ -z "${live//[0-9a-f]/}" ] || live=
  [ -n "$live" ] ||
    live=$(readlink "$ZONE_BASE/current" 2> /dev/null | sed -n 's#^releases/\([0-9a-f]\{40\}\)$#\1#p' || true)
  [ -n "$live" ] || fail "no live release in $ZONE_BASE"
  stamp=$(date -u +%Y%m%dT%H%M%SZ)
  key="$PREFIX/${stamp:0:4}/${stamp:4:2}/${stamp:6:2}/userdata-$stamp.tar.gz.age"
  # A global, for the trap that removes it when the script ends.
  OUT=$(mktemp "$ZONE_BACKUPS/.offsite-XXXXXX")
  trap 'rm -f "$OUT"' EXIT
  # Packed by the zone's user, who alone reads its data, and encrypted as it streams: nothing unencrypted is written.
  (cd / && runuser -u "$ZONE_USER" -- env -i PATH=/usr/bin:/bin LANG=C.UTF-8 \
    python3 -I "$INVZ_LIB/userdata.py" pack "$ZONE_DATA" "$INVAPP_ZONE" "$live") | age -R "$recipient" > "$OUT" ||
    fail "its data couldn't be packed and encrypted"
  # Packed and encrypted to a file of its own: the hashing and the upload, minutes on a slow bucket, need no lock.
  exec 9<&-
  # The marker looked at again once the snapshot is taken: a run that passed the first look before it was placed (it
  # waited on a release, say) may hold what came after it. So what is put was always taken before the marker.
  if offsite_off "placed during this run, its snapshot discarded and nothing put"; then exit 0; fi
  sum=$(sha256 "$OUT")
  size=$(wc -c < "$OUT" | tr -d ' ')
  # The bucket checks the body against its sha256 (x-amz-content-sha256, which the signature covers); the drill reads
  # it back from the object's own metadata.
  status=$(S3_TIME=600 s3 PUT "$key" -T "$OUT" -H "x-amz-content-sha256: $sum" -H "x-amz-meta-sha256: $sum" \
    -H "content-type: application/octet-stream") || true
  [ "$status" = 200 ] || fail "the bucket answered ${status:-nothing} to putting $key"
  printf '%s %s %s %s\n' "$stamp" "$key" "$size" "$sum" >> "$ZONE_BACKUPS/offsite.log"
  echo "put $key: $size bytes, sha256 $sum"
}

# The zone's objects in the bucket, "<key> <size>" a line: one page, which a zone's 90 days of backups fit in. In $TEMP.
objects() {
  local xml=$TEMP/list.xml status
  status=$(S3_BODY=$xml s3 GET "?list-type=2&prefix=$PREFIX%2F&max-keys=1000") || true
  [ "$status" = 200 ] || fail "the bucket answered ${status:-nothing} to listing $PREFIX/"
  python3 -I -c 'import sys, xml.etree.ElementTree as ET
ns = {"s": "http://s3.amazonaws.com/doc/2006-03-01/"}
root = ET.parse(sys.argv[1]).getroot()
if root.findtext("s:IsTruncated", default="false", namespaces=ns) == "true":
    sys.exit("more than a page of objects: one is read")
for one in root.findall("s:Contents", ns):
    print(one.findtext("s:Key", namespaces=ns), one.findtext("s:Size", namespaces=ns))' "$xml" ||
    fail "the bucket's list of $PREFIX/ couldn't be read"
}

list() {
  local found
  TEMP=$(mktemp -d)
  trap 'rm -rf "$TEMP"' EXIT
  found=$(objects)
  if [ -z "$found" ]; then
    echo "zone $INVAPP_ZONE: nothing of it in the bucket"
  else
    echo "zone $INVAPP_ZONE: $(wc -l <<< "$found" | tr -d ' ') object(s) of it in the bucket, none deleted here:"
    printf '%s\n' "$found"
  fi
}

drill() {
  local body headers status list newest key listed stamp ago size sum said logged
  # In a folder of its own, a global for the trap that removes it when the script ends.
  TEMP=$(mktemp -d)
  trap 'rm -rf "$TEMP"' EXIT
  body=$TEMP/object headers=$TEMP/headers
  list=$(objects)
  # The newest is the last by name, which holds its time.
  newest=$(printf '%s\n' "$list" |
    grep -E "^$PREFIX/[0-9]{4}/[0-9]{2}/[0-9]{2}/userdata-[0-9]{8}T[0-9]{6}Z\.tar\.gz\.age [0-9]+$" | LC_ALL=C sort | tail -1 || true)
  [ -n "$newest" ] || fail "no backup of it in the bucket"
  key=${newest% *} listed=${newest##* }
  # Only an object this machine put, as it logged it (its key and sha256), stands for a backup: the newest from anywhere
  # else, or no log to tell by, is a person's to look at.
  [ -f "$ZONE_BACKUPS/offsite.log" ] ||
    fail "no $ZONE_BACKUPS/offsite.log: what this machine put can't be told from anything else in the bucket"
  logged=$(awk -v key="$key" '$2 == key {print $4}' "$ZONE_BACKUPS/offsite.log" | tail -1)
  [ -n "$logged" ] || fail "the newest object in the bucket, $key, isn't one this machine put (offsite.log)"
  stamp=${key##*/userdata-} && stamp=${stamp%.tar.gz.age}
  # Its age compared whole with 36 hours, rounded only to say it (userdata.py age).
  ago=$(python3 -I "$INVZ_LIB/userdata.py" age "$stamp" 36) || fail "its newest backup, $key, is over 36 hours old ($ago)"
  status=$(S3_BODY=$body s3 GET "$key" -D "$headers") || true
  [ "$status" = 200 ] || fail "the bucket answered ${status:-nothing} to getting $key"
  size=$(wc -c < "$body" | tr -d ' ')
  [ "$size" = "$listed" ] || fail "$key came back $size bytes, listed as $listed"
  sum=$(sha256 "$body")
  said=$(tr -d '\r' < "$headers" | awk 'tolower($1) == "x-amz-meta-sha256:" {print $2}' | tail -1)
  [ "$sum" = "$said" ] || fail "$key came back with sha256 $sum, put with ${said:-none}"
  [ "$logged" = "$sum" ] || fail "$key came back with sha256 $sum, put from here with $logged"
  python3 -I -c 'import sys
lines = open(sys.argv[1], "rb").read(65536).split(b"\n")
stanzas = [line for line in lines[1:] if line.startswith(b"-> ")]
whole = lines[0] == b"age-encryption.org/v1" and any(line.startswith(b"--- ") for line in lines[1:])
sys.exit(0 if whole and any(line.startswith(b"-> X25519 ") for line in stanzas) else 1)' "$body" ||
    fail "$key isn't an age file to an X25519 recipient"
  echo "drill: $key, ${ago%% *} h old, $size bytes, sha256 as put ($sum), an age file to an X25519 recipient;" \
    "opening it takes the identity, kept off this machine"
}

"$MODE"
