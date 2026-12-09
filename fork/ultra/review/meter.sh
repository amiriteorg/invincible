#!/usr/bin/env bash
# meter.sh: the App Review's metering proxy, invmeter-review, and its run. As root on Ultra, after agent.sh, with the
# review's DeepSeek key in /root/invz-review/deepseek (README.md): `bash fork/ultra/review/meter.sh`.
#
# Invincible-Agent's metering proxy (bench/meter/proxy.ts), put in as its install-ultra.sh puts in the rig's, under
# names of its own, so the rig's instance and its keys never serve the review:
# - its three files fetched at vars.sh's METER_COMMIT and checked against their sums there before anything is
#   installed; they and a copy of the zone's Node go into /opt/invmeter-review, root's (the proxy checks so as it
#   starts: hardened);
# - its user, invmeter-review, owning only what systemd gives the service: /run/invmeter-review and
#   /var/lib/invmeter-review;
# - its config, root's (/etc/invmeter-review/meter.json, 0640 root:invmeter-review): port 8788 on loopback, DeepSeek
#   alone (deepseek-flash) with the review's key, and a day cap of $2 over everything it serves;
# - invmeter-review.service: the key by LoadCredential from root's file, never copied; the rig's sandbox, and no private,
#   Tailscale, link-local or ULA address; the zone's connections land on its listener alone (invz-review-meter-lo.nft);
# - the run's opener, meter-run.mjs, root's, with invz-inv2r-meter-run.service and its timer. After each start of the
#   proxy, which ends every open run, and every 10 minutes, it opens the review's run where none is: $20 less what the
#   review has spent, at most $2 a UTC day, DeepSeek only. Its token goes to /etc/invz-inv2r/meter-token (0640
#   root:invz-inv2r), which the zone's agent reads at each model request.
# It (re)starts the proxy and checks the run's token is there. Run again, it restarts the proxy: the open run ends, and
# one opens at once with what is left: of the review's $20, and of the UTC day's $2 (the proxy counts what the run's name
# spent that day). Only a day spent past its cap holds the run back, till 00:00 UTC.
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=fork/ultra/review/vars.sh
. "$HERE/vars.sh"
[ "$(id -u)" = 0 ] || { echo "as root" >&2; exit 1; }
id "$REVIEW_USER" > /dev/null 2>&1 || { echo "no $REVIEW_USER: setup.sh first (README.md)" >&2; exit 1; }
[ "$(cat "$REVIEW_ETC/meter-port" 2> /dev/null)" = "$METER_PORT" ] \
  || { echo "the zone's egress doesn't let port $METER_PORT through: setup.sh with INVAPP_METER_PORT=$METER_PORT" >&2; exit 1; }
# The key: root's alone. It isn't read here; the proxy checks its form as it starts, and never prints it.
[ -f "$DEEPSEEK_KEY_FILE" ] && [ "$(stat -c '%U %a' "$DEEPSEEK_KEY_FILE")" = "root 600" ] \
  || { echo "$DEEPSEEK_KEY_FILE: the review's DeepSeek key, root's alone (0600), from the owner's side" >&2; exit 1; }
NODE=$(realpath -e "$REVIEW_BASE/node/bin/node" 2> /dev/null || true)
[ -x "$NODE" ] || { echo "no Node at $REVIEW_BASE/node: setup.sh first" >&2; exit 1; }
GID=$(getent group "$REVIEW_USER" | cut -d: -f3)
[[ $GID =~ ^[0-9]+$ ]] || { echo "no group $REVIEW_USER" >&2; exit 1; }
[[ $METER_COMMIT =~ ^[0-9a-f]{40}$ ]] || { echo "vars.sh's METER_COMMIT isn't a commit" >&2; exit 1; }

# The proxy's code at the pinned commit, each file checked against its sum before anything of it is installed.
umask 022
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
while read -r _ file; do
  mkdir -p "$tmp/$(dirname "$file")"
  curl -fsS --max-time 60 -o "$tmp/$file" \
    "https://raw.githubusercontent.com/amiriteorg/invincible-agent/$METER_COMMIT/$file"
done <<< "$METER_SUMS"
(cd "$tmp" && sha256sum --check --quiet <<< "$METER_SUMS") \
  || { echo "the proxy's files don't match their sums: nothing installed" >&2; exit 1; }

id -u invmeter-review > /dev/null 2>&1 \
  || useradd --system --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin invmeter-review
OPT=/opt/invmeter-review
install -d -o root -g root -m 0755 "$OPT" "$OPT/bin" "$OPT/app" "$OPT/app/bench" "$OPT/app/bench/meter" "$OPT/app/src" \
  "$OPT/app/src/providers"
install -o root -g root -m 0755 "$NODE" "$OPT/bin/node"
while read -r _ file; do install -o root -g root -m 0644 "$tmp/$file" "$OPT/app/$file"; done <<< "$METER_SUMS"
(cd "$OPT/app" && sha256sum --check --quiet <<< "$METER_SUMS")
printf '{"type": "module"}\n' > "$OPT/app/package.json"
chmod 0644 "$OPT/app/package.json"
printf '%s\n' "$METER_COMMIT" > "$OPT/COMMIT"
chmod 0644 "$OPT/COMMIT"
install -o root -g root -m 0644 "$HERE/meter-run.mjs" "$OPT/meter-run.mjs"

# Its config, root's: invmeter-review reads it and can change nothing in it.
install -d -o root -g invmeter-review -m 0750 /etc/invmeter-review
config=$(mktemp /etc/invmeter-review/.meter.json.XXXXXX)
cat > "$config" << CONFIG
{
  "listen": ["127.0.0.1:$METER_PORT"],
  "control": "/run/invmeter-review/control.sock",
  "stateDir": "/var/lib/invmeter-review",
  "dayCapUsd": $METER_DAY_USD,
  "maxInFlight": 8,
  "hardened": true,
  "upstreams": {
    "deepseek": {"baseUrl": "https://api.deepseek.com", "format": "openai", "credential": "deepseek", "models": ["deepseek-flash"], "imageTokens": 0}
  }
}
CONFIG
chown root:invmeter-review "$config"
chmod 0640 "$config"
mv -f "$config" /etc/invmeter-review/meter.json

# Where the zone's connections to it may land: on its own unit's listener alone (invz-review-meter-lo.nft), by the mark the
# zone's egress rule gives them (fork/ultra/zone.sh's meter_mark: 0x7b and the zone's uid). Checked by the guard here; the
# proxy's unit loads it at each start, when the cgroup it names is there (so nft itself can't check it now).
METER_MARK=$(printf '0x7b%06x' "$(id -u "$REVIEW_USER")")
sed -e "s#@ZONE@#$REVIEW_ZONE#g" -e "s#@METERMARK@#$METER_MARK#g" "$HERE/invz-review-meter-lo.nft" > "$REVIEW_ETC/.meter-lo.nft"
/usr/local/sbin/invz-nft-load --validate "$REVIEW_ETC/.meter-lo.nft"
mv -f "$REVIEW_ETC/.meter-lo.nft" "$REVIEW_ETC/meter-lo.nft"

# The units, from their files here, filled in.
RUN_UNIT=invz-$REVIEW_ZONE-meter-run
for pair in invmeter-review.service:invmeter-review.service "invz-review-meter-run.service:$RUN_UNIT.service" \
  "invz-review-meter-run.timer:$RUN_UNIT.timer"; do
  sed -e "s#@ZONE@#$REVIEW_ZONE#g" -e "s#@KEY@#$DEEPSEEK_KEY_FILE#g" -e "s#@GID@#$GID#g" -e "s#@RUN@#$METER_RUN#g" \
    -e "s#@TOTAL@#$METER_TOTAL_USD#g" -e "s#@DAY@#$METER_DAY_USD#g" "$HERE/${pair%%:*}" > "/etc/systemd/system/.${pair#*:}"
  chmod 644 "/etc/systemd/system/.${pair#*:}"
  mv -f "/etc/systemd/system/.${pair#*:}" "/etc/systemd/system/${pair#*:}"
done
systemctl daemon-reload
systemctl enable invmeter-review.service "$RUN_UNIT.timer"
systemctl restart invmeter-review.service
systemctl start "$RUN_UNIT.timer"
# The proxy's start pulls in the opener; this waits for it, or runs it again (an open run is left as it is).
systemctl start "$RUN_UNIT.service" \
  || { echo "the run didn't open: journalctl -u invmeter-review -u $RUN_UNIT.service" >&2; exit 1; }
[ -s "$METER_TOKEN" ] || { echo "no run token in $METER_TOKEN: journalctl -u $RUN_UNIT.service" >&2; exit 1; }
echo "the review's proxy runs on 127.0.0.1:$METER_PORT, its run open; next: extras.sh (README.md)"
