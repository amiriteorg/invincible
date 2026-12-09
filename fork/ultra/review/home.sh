#!/usr/bin/env bash
# home.sh: the App Review zone's home on a file system of its own, vars.sh's REVIEW_HOME_SIZE, so what reviewers and the
# agent write can't fill Ultra's disk. As root on Ultra, right after setup.sh made the zone and before its first release
# (README.md): `bash fork/ultra/review/home.sh`.
#
# Ultra's /home is its root file system: ext4 on LVM, with neither the quota nor the project feature (turning one on needs
# the file system unmounted) and no room left in its volume group (vgs, 8 Dec 2026). So the cap is a file:
# - an ext4 image, root's (/var/lib/invz-review/home.img), with no blocks kept back for root, and every block taken up
#   front, so a full disk later can't break the cap: fallocate, then mkfs with nodiscard (a discard punches a file's
#   blocks out again), checked. Ubuntu's weekly fstrim trims what /etc/fstab lists, and this mount isn't there. It's made
#   only where the disk keeps ten times its size free;
# - what the home holds, copied in whole (owners, modes, links) and compared with the original before anything moves;
# - invz-review-home.mount over the zone's home (loop, nodev, nosuid), enabled, which the zone's unit requires (extras.sh);
# - the old folder kept aside till the image is mounted there and is the zone's user's, then removed. A mount that fails
#   puts the old folder back.
# It refuses while the zone or anything of its user runs. Run again with the home on its image, it changes nothing.
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=fork/ultra/review/vars.sh
. "$HERE/vars.sh"
[ "$(id -u)" = 0 ] || { echo "as root" >&2; exit 1; }
id "$REVIEW_USER" > /dev/null 2>&1 || { echo "no $REVIEW_USER: setup.sh first (README.md)" >&2; exit 1; }
[ "$(systemd-escape -p --suffix=mount "$REVIEW_HOME")" = "$REVIEW_HOME_MOUNT" ] \
  || { echo "vars.sh's REVIEW_HOME_MOUNT isn't $REVIEW_HOME's mount unit" >&2; exit 1; }
UNIT=/etc/systemd/system/$REVIEW_HOME_MOUNT
if mountpoint -q "$REVIEW_HOME"; then
  [ "$(findmnt -no SOURCE "$REVIEW_HOME")" = "$(losetup --list --noheadings --output NAME --associated "$REVIEW_HOME_IMAGE" | head -1)" ] \
    || { echo "$REVIEW_HOME is a mount, but not of $REVIEW_HOME_IMAGE: look at it first" >&2; exit 1; }
  systemctl enable "$REVIEW_HOME_MOUNT" > /dev/null
  echo "$REVIEW_HOME is on its image already ($(df -h --output=size "$REVIEW_HOME" | tail -1 | tr -d ' ')); nothing changed"
  exit 0
fi
# Nothing of the zone writes its home while it moves.
if systemctl is-active --quiet "$REVIEW_UNIT" || pgrep -u "$REVIEW_USER" > /dev/null; then
  echo "$REVIEW_UNIT or a process of $REVIEW_USER runs: stop it first, its home moves" >&2
  exit 1
fi
[ ! -e "$REVIEW_HOME_IMAGE" ] || { echo "$REVIEW_HOME_IMAGE is there, not mounted: look at it before this runs again" >&2; exit 1; }
[ ! -e "$REVIEW_HOME.pre-image" ] || { echo "$REVIEW_HOME.pre-image is there: a run before stopped midway" >&2; exit 1; }

umask 077
install -d -o root -g root -m 700 "$(dirname "$REVIEW_HOME_IMAGE")"
size=$((${REVIEW_HOME_SIZE%G} * 1024 * 1024 * 1024))
free=$(df -B1 --output=avail "$(dirname "$REVIEW_HOME_IMAGE")" | tail -1 | tr -d ' ')
[ "$free" -ge $((10 * size)) ] || { echo "$REVIEW_HOME_SIZE would be more than a tenth of the $free bytes free here" >&2; exit 1; }
fallocate -l "$REVIEW_HOME_SIZE" "$REVIEW_HOME_IMAGE.new"
mkfs.ext4 -q -F -m 0 -E nodiscard -L invz-review-home "$REVIEW_HOME_IMAGE.new"
[ $(($(stat -c '%b * %B' "$REVIEW_HOME_IMAGE.new"))) -ge "$size" ] \
  || { rm -f "$REVIEW_HOME_IMAGE.new"; echo "the image's blocks aren't all taken: nothing made" >&2; exit 1; }
mv "$REVIEW_HOME_IMAGE.new" "$REVIEW_HOME_IMAGE"

# The home copied in and compared: names, kinds, owners and modes, then contents (links as links).
copy=$(mktemp -d)
trap 'mountpoint -q "$copy" && umount "$copy"; rmdir "$copy"' EXIT
mount -o loop,nodev,nosuid "$REVIEW_HOME_IMAGE" "$copy"
cp -a "$REVIEW_HOME/." "$copy/"
chown "$REVIEW_USER:$REVIEW_USER" "$copy"
chmod 700 "$copy"
listing() { (cd "$1" && find . -path ./lost+found -prune -o -printf '%p %y %U:%G %m\n' | LC_ALL=C sort); }
diff <(listing "$REVIEW_HOME") <(listing "$copy") > /dev/null \
  || { echo "the copy of $REVIEW_HOME differs in names, owners or modes: nothing moved" >&2; exit 1; }
diff -rq --no-dereference -x lost+found "$REVIEW_HOME" "$copy" > /dev/null \
  || { echo "the copy of $REVIEW_HOME differs in contents: nothing moved" >&2; exit 1; }
umount "$copy"

# The mount unit, from the template here, and the home moved onto it. A mount that fails puts the old folder back.
sed -e "s#@IMAGE@#$REVIEW_HOME_IMAGE#g" -e "s#@HOME@#$REVIEW_HOME#g" "$HERE/invz-review-home.mount" > "$UNIT.new"
chmod 644 "$UNIT.new"
mv -f "$UNIT.new" "$UNIT"
systemctl daemon-reload
mv "$REVIEW_HOME" "$REVIEW_HOME.pre-image"
install -d -o root -g root -m 700 "$REVIEW_HOME"
if ! systemctl enable --now "$REVIEW_HOME_MOUNT" || ! mountpoint -q "$REVIEW_HOME" \
  || [ "$(stat -c '%U %a' "$REVIEW_HOME")" != "$REVIEW_USER 700" ]; then
  systemctl disable --now "$REVIEW_HOME_MOUNT" || true
  rmdir "$REVIEW_HOME" && mv "$REVIEW_HOME.pre-image" "$REVIEW_HOME"
  echo "$REVIEW_HOME_MOUNT didn't mount the image as the zone's home: the old folder is back" >&2
  exit 1
fi
rm -rf "$REVIEW_HOME.pre-image"
echo "$REVIEW_HOME is on its own file system ($REVIEW_HOME_SIZE, $REVIEW_HOME_IMAGE); next: the zone's first release (README.md)"
