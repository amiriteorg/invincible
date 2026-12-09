#!/usr/bin/env bash
# tunnel.sh: the App Review zone's tunnel, review.invincible.sh to zone inv2r's server, through Cloudflare. As root on
# Ultra, once the zone answers (extras.sh) and the owner's tunnel token is root's file (vars.sh's TUNNEL_TOKEN_FILE, 0600):
# `bash fork/ultra/review/tunnel.sh`.
#
# - cloudflared at vars.sh's CLOUDFLARED_VERSION, downloaded and checked against CLOUDFLARED_SHA256 before anything runs
#   it, installed root's in /opt/invz-review-tunnel;
# - its own user, invz-review-tunnel (no home, no login; a regular uid, which the nft guard requires);
# - its rule (invz-review-tunnel.nft): out, Cloudflare's tunnel edge on 7844, DNS, and the zone's port on loopback, marked;
#   in, no connection to any socket of its (its metrics listener among them, which cloudflared can't turn off);
# - the zone's rule for what the tunnel carries in (invz-review-tunnel-lo.nft): the marked connections land on the zone's
#   server alone, loaded by the zone's own unit at each start (a drop-in, tunnel.conf) and here at once;
# - its unit (invz-review-tunnel.service), enabled: the token by LoadCredential, never on a command line; started, or
#   restarted where its rule or its unit (cloudflared's version with it) changed;
# - then the hostname asked from here, through Cloudflare and back through the tunnel: it answers, or this says so.
# The tunnel is remotely managed: its one public hostname, review.invincible.sh, routes to http://127.0.0.1:7492 in its
# Cloudflare dashboard, with no Access policy.
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=fork/ultra/review/vars.sh
. "$HERE/vars.sh"
[ "$(id -u)" = 0 ] || { echo "as root" >&2; exit 1; }
[ -f "$TUNNEL_TOKEN_FILE" ] && [ "$(stat -c '%U %a' "$TUNNEL_TOKEN_FILE")" = "root 600" ] \
  || { echo "$TUNNEL_TOKEN_FILE: the tunnel's token, root's alone (0600), from the owner's side" >&2; exit 1; }
[ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "http://127.0.0.1:$REVIEW_PORT/.well-known/t3/environment" || true)" = 200 ] \
  || { echo "zone $REVIEW_ZONE doesn't answer on $REVIEW_PORT: extras.sh first (README.md)" >&2; exit 1; }

# The binary, checked before it is ever run or installed.
binary="$TUNNEL_DIR/cloudflared-$CLOUDFLARED_VERSION"
if [ ! -x "$binary" ]; then
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  curl -fsSL --max-time 300 -o "$tmp/cloudflared" \
    "https://github.com/cloudflare/cloudflared/releases/download/$CLOUDFLARED_VERSION/cloudflared-linux-amd64"
  echo "$CLOUDFLARED_SHA256  $tmp/cloudflared" | sha256sum --check --quiet
  install -d -o root -g root -m 755 "$TUNNEL_DIR"
  install -o root -g root -m 755 "$tmp/cloudflared" "$binary"
fi
echo "$CLOUDFLARED_SHA256  $binary" | sha256sum --check --quiet

# Its user: a regular uid, since the guard loads no rule that matches a system account. Its connections to the zone's
# port carry its own mark, as a zone's do (0x7a and its uid).
id "$TUNNEL_USER" > /dev/null 2>&1 || useradd --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin \
  --user-group --comment "Zone $REVIEW_ZONE's tunnel" "$TUNNEL_USER"
[ "$(id -u "$TUNNEL_USER")" -ge 1000 ] || { echo "$TUNNEL_USER is a system account: the guard won't load its rule" >&2; exit 1; }
TUNNEL_MARK=$(printf '0x7a%06x' "$(id -u "$TUNNEL_USER")")
UNIT_FILE=/etc/systemd/system/$TUNNEL_UNIT
# Its rule and unit as they are: one not there yet (the first install) counts as absent, one that can't be read stops this.
changed() {
  local file
  for file in "$REVIEW_ETC/tunnel.nft" "$UNIT_FILE"; do
    if [ -e "$file" ]; then sha256sum < "$file" || exit 1; else echo "absent $file"; fi
  done | sha256sum
}
before=$(changed)

# Its rule and the zone's, checked by the guard before they take the places their units load them from. Each names a
# unit's cgroup, there only while that unit runs, so nft itself checks them as they load.
fill() {
  sed -e "s#@ZONE@#$REVIEW_ZONE#g" -e "s#@USER@#$TUNNEL_USER#g" -e "s#@PORT@#$REVIEW_PORT#g" \
    -e "s#@TUNNELMARK@#$TUNNEL_MARK#g" "$HERE/$1" > "$REVIEW_ETC/.$2"
  /usr/local/sbin/invz-nft-load --validate "$REVIEW_ETC/.$2"
  mv -f "$REVIEW_ETC/.$2" "$REVIEW_ETC/$2"
}
fill invz-review-tunnel.nft tunnel.nft
fill invz-review-tunnel-lo.nft tunnel-lo.nft
install -d -m 755 "/etc/systemd/system/$REVIEW_UNIT.d"
printf '%s\n' "# What the App Review zone's tunnel carries in lands on this unit's server alone (fork/ultra/review/tunnel.sh)." \
  '[Service]' "ExecStartPre=+/usr/local/sbin/invz-nft-load $REVIEW_ETC/tunnel-lo.nft" \
  > "/etc/systemd/system/$REVIEW_UNIT.d/.tunnel.conf"
chmod 644 "/etc/systemd/system/$REVIEW_UNIT.d/.tunnel.conf"
mv -f "/etc/systemd/system/$REVIEW_UNIT.d/.tunnel.conf" "/etc/systemd/system/$REVIEW_UNIT.d/tunnel.conf"
if systemctl is-active --quiet "$REVIEW_UNIT"; then /usr/local/sbin/invz-nft-load "$REVIEW_ETC/tunnel-lo.nft"; fi

# Its unit, from the template here: started, or restarted where it or its rule changed.
sed -e "s#@ZONE@#$REVIEW_ZONE#g" -e "s#@USER@#$TUNNEL_USER#g" -e "s#@VERSION@#$CLOUDFLARED_VERSION#g" \
  -e "s#@TOKEN@#$TUNNEL_TOKEN_FILE#g" "$HERE/invz-review-tunnel.service" > "/etc/systemd/system/.$TUNNEL_UNIT"
chmod 644 "/etc/systemd/system/.$TUNNEL_UNIT"
mv -f "/etc/systemd/system/.$TUNNEL_UNIT" "$UNIT_FILE"
systemctl daemon-reload
systemctl enable "$TUNNEL_UNIT"
# Assigned first: set -e stops the step where this look fails, which a $(…) inside the test below would hide.
after=$(changed)
if [ "$after" != "$before" ] || ! systemctl is-active --quiet "$TUNNEL_UNIT"; then systemctl restart "$TUNNEL_UNIT"; fi
systemctl is-active --quiet "$TUNNEL_UNIT" || { echo "$TUNNEL_UNIT didn't start: journalctl -u $TUNNEL_UNIT" >&2; exit 1; }

# The hostname from here, out through Cloudflare and back in through the tunnel (a minute at most): its walls let it work.
for _ in $(seq 1 30); do
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "https://$REVIEW_HOST/.well-known/t3/environment" || true)
  [ "$code" = 200 ] && break
  sleep 2
done
[ "$code" = 200 ] || { echo "https://$REVIEW_HOST answered ${code:-nothing}, not 200: journalctl -u $TUNNEL_UNIT" >&2; exit 1; }
echo "the tunnel runs ($TUNNEL_UNIT), and https://$REVIEW_HOST answers through it"
