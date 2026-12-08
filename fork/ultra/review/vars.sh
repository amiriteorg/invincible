# shellcheck shell=bash disable=SC2034 # names the steps that source this use
# vars.sh: the App Review zone's names and numbers, sourced by each of its root steps (README.md lists them in order).
# Nothing here runs anything.
REVIEW_ZONE=inv2r
REVIEW_PORT=7492
REVIEW_HOST=review.invincible.sh
REVIEW_USER=invz-$REVIEW_ZONE
REVIEW_ETC=/etc/invz-$REVIEW_ZONE
REVIEW_BASE=/opt/invz-$REVIEW_ZONE
REVIEW_HOME=/home/$REVIEW_USER
REVIEW_UNIT=invz-$REVIEW_ZONE.service
# The metering proxy the zone's agents spend through: its port on loopback (setup.sh's INVAPP_METER_PORT), and the caps.
METER_PORT=8788
METER_DAY_USD=2
METER_TOTAL_USD=20
SESSION_USD=0.25
# The run's token, root's, read by the zone's agent at each start (extras.sh's launcher): 0640, the zone's group.
METER_TOKEN=$REVIEW_ETC/meter-token
# What the owner's side hands root, through the orchestrator: the review's own DeepSeek key, and the tunnel's token. Each
# is root's alone (0600), and neither is ever printed, nor on a command line.
REVIEW_KEYS=/root/invz-review
DEEPSEEK_KEY_FILE=$REVIEW_KEYS/deepseek
TUNNEL_TOKEN_FILE=$REVIEW_KEYS/tunnel-token
# Invincible-Agent at this commit: the zone's agent (agent.sh).
IA_COMMIT=df762119f6e962d58510d8a823d145101f9bd5fc
IA_REPO=https://github.com/amiriteorg/invincible-agent.git
# The metering proxy's code (meter.sh): Invincible-Agent's at this commit, the first with a run's own day cap, and each of
# its three files' sha256 there (sha256sum --check's form).
METER_COMMIT=2af58b594c18c751a88a75eaaa2638e211933801
METER_SUMS="1fdd7589af629afaffe1ba88a25a5703d80846741b9be26152e7c65643ee6035  bench/meter/proxy.ts
03a7b2684913526b7e9bc448af00df3a739bb61b8f8382b987cd7352c621b8a1  src/providers/models.ts
7ee1c6038f2e9784f3f2cc532efefd49d397b86fcffa932f824443ec92db893a  src/providers/credentials.ts"
# The review's one run on it: one token for the whole review, reopened after each start of the proxy (which ends it).
METER_RUN=app-review
# cloudflared, pinned: its release, and the linux-amd64 binary's sha256 as the release's notes and GitHub's digest give it.
CLOUDFLARED_VERSION=2026.12.0
CLOUDFLARED_SHA256=55a73f40dfac9bee4a3bde83d8e8ff9364ba35816c4921adca949dc4fb9ba3ef
TUNNEL_USER=invz-review-tunnel
TUNNEL_DIR=/opt/invz-review-tunnel
TUNNEL_UNIT=invz-$REVIEW_ZONE-tunnel.service
# Runs a command as the zone's user, from /, with a clean environment: no config of the zone's own (git's, npm's) is read.
as_zone() {
  (cd / && runuser -u "$REVIEW_USER" -- env -i HOME="$REVIEW_HOME" USER="$REVIEW_USER" LANG=C.UTF-8 \
    PATH="$REVIEW_BASE/node/bin:/usr/bin:/bin" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 \
    npm_config_userconfig=/dev/null "$@")
}
