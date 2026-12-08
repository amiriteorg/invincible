#!/usr/bin/env bash
# pair.sh [count]: one-time pairing codes for App Review's devices, each lasting 30 days, labelled app-review-<n>, with the
# review hostname in their links. As root on Ultra, once the tunnel answers from outside (tunnel.sh): `bash
# fork/ultra/review/pair.sh 4`, for an iPhone, an iPad and a retry each. What it prints goes into App Store Connect's review
# notes with https://review.invincible.sh, and nowhere else.
#
# A code pairs one device and is spent. A paired device stays signed in: its session renews within a 30-day window. Codes
# not used are listed, and revoked, in the app's Settings, Sharing & access, or with `invapp-inv2r auth pairing`; teardown
# (teardown.sh) takes the whole zone, codes and sessions with it.
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=fork/ultra/review/vars.sh
. "$HERE/vars.sh"
[ "$(id -u)" = 0 ] || { echo "as root" >&2; exit 1; }
count=${1:-4}
case "$count" in [1-9]) ;; *) echo "pair.sh [count]: 1 to 9 codes, not $count" >&2; exit 1 ;; esac
[ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "https://$REVIEW_HOST/.well-known/t3/environment" || true)" = 200 ] \
  || { echo "https://$REVIEW_HOST doesn't answer from here: tunnel.sh, and the tunnel's hostname, first" >&2; exit 1; }
for n in $(seq 1 "$count"); do
  setsid --wait "/usr/local/bin/invapp-$REVIEW_ZONE" auth pairing create --ttl 30d --label "app-review-$n" --base-url "https://$REVIEW_HOST"
done
