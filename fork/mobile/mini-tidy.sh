#!/usr/bin/env bash
# Removes a release's copy on the mini and what it built, unless a build of it still runs there: mini-build.sh, or any
# process of this user working in the copy (a build's children outlive it when it is killed). Runs on the mini, sent by
# fork/mobile/release.sh over ssh's stdin. usage: mini-tidy.sh <copy>
set -euo pipefail
COPY=${1:-}
[[ $COPY =~ ^phone-[0-9a-f]{12}-[0-9]{12}$ ]] || { echo "not a copy's name: $COPY" >&2; exit 1; }
W=$HOME/work/invapp-desk.noindex
# Every working folder of this user's processes, read whole before it is searched.
cwds=$(lsof -a -u "$(id -un)" -d cwd -Fn 2> /dev/null || true)
if pgrep -f "[m]ini-build.sh $COPY " > /dev/null || grep -qxE "n$W/$COPY(/.*)?" <<< "$cwds"; then
  echo "a build of $COPY still runs on the mini: its copy stays" >&2
  exit 1
fi
rm -rf "$W/$COPY" "$W/out/$COPY.xcarchive" "$W/out/$COPY-arm64-unsigned.apk"
