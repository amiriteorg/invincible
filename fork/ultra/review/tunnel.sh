#!/usr/bin/env bash
# tunnel.sh: the App Review zone's tunnel, review.invincible.sh to zone inv2r's server, through Cloudflare. As root on
# Ultra, once the zone answers (extras.sh) and the owner's tunnel token is root's file (vars.sh's TUNNEL_TOKEN_FILE, 0600):
# `bash fork/ultra/review/tunnel.sh`.
#
# - cloudflared at vars.sh's CLOUDFLARED_VERSION, downloaded and checked against CLOUDFLARED_SHA256 before anything runs
#   it, installed root's in /opt/invz-review-tunnel;
# - its own user, invz-review-tunnel (no home, no login; a regular uid, which the nft guard requires);
# - its egress (invz-review-tunnel.nft): Cloudflare's edge, the zone's port on loopback, DNS; nothing else of loopback or of
#   a private network, whatever the tunnel's dashboard config names;
# - its unit (invz-review-tunnel.service), enabled and started: the token by LoadCredential, never on a command line.
# The tunnel is remotely managed: its one public hostname, review.invincible.sh, routes to http://127.0.0.1:7492 in its
# Cloudflare dashboard, with no Access policy. No port opens on Ultra.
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

# Its user: a regular uid, since the guard loads no rule that matches a system account.
id "$TUNNEL_USER" > /dev/null 2>&1 || useradd --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin \
  --user-group --comment "Zone $REVIEW_ZONE's tunnel" "$TUNNEL_USER"
[ "$(id -u "$TUNNEL_USER")" -ge 1000 ] || { echo "$TUNNEL_USER is a system account: the guard won't load its rule" >&2; exit 1; }

# Its egress, checked by the guard and by nft before it takes the place of the rule its unit loads.
sed -e "s#@ZONE@#$REVIEW_ZONE#g" -e "s#@USER@#$TUNNEL_USER#g" -e "s#@PORT@#$REVIEW_PORT#g" \
  "$HERE/invz-review-tunnel.nft" > "$REVIEW_ETC/.tunnel.nft"
/usr/local/sbin/invz-nft-load --validate "$REVIEW_ETC/.tunnel.nft"
nft -c -f "$REVIEW_ETC/.tunnel.nft"
mv -f "$REVIEW_ETC/.tunnel.nft" "$REVIEW_ETC/tunnel.nft"

# Its unit, from the template here.
sed -e "s#@ZONE@#$REVIEW_ZONE#g" -e "s#@USER@#$TUNNEL_USER#g" -e "s#@VERSION@#$CLOUDFLARED_VERSION#g" \
  -e "s#@TOKEN@#$TUNNEL_TOKEN_FILE#g" "$HERE/invz-review-tunnel.service" > "/etc/systemd/system/.$TUNNEL_UNIT"
chmod 644 "/etc/systemd/system/.$TUNNEL_UNIT"
mv -f "/etc/systemd/system/.$TUNNEL_UNIT" "/etc/systemd/system/$TUNNEL_UNIT"
systemctl daemon-reload
systemctl enable --now "$TUNNEL_UNIT"
systemctl is-active --quiet "$TUNNEL_UNIT" || { echo "$TUNNEL_UNIT didn't start: journalctl -u $TUNNEL_UNIT" >&2; exit 1; }
echo "the tunnel runs ($TUNNEL_UNIT); from outside: curl -s https://$REVIEW_HOST/.well-known/t3/environment"
