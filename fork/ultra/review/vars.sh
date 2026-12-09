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
# The run's token, root's, read by the zone's agent at each model request (extras.sh's launcher gives it this path):
# 0640, the zone's group.
METER_TOKEN=$REVIEW_ETC/meter-token
# What the owner's side hands root, through the orchestrator: the review's own DeepSeek key, and the tunnel's token. Each
# is root's alone (0600), and neither is ever printed, nor on a command line.
REVIEW_KEYS=/root/invz-review
DEEPSEEK_KEY_FILE=$REVIEW_KEYS/deepseek
TUNNEL_TOKEN_FILE=$REVIEW_KEYS/tunnel-token
# Invincible-Agent at this commit: the zone's agent (agent.sh). From its #103 on, it reads its key from a file at each
# request (INVINCIBLE_AGENT_API_KEY_FILE), so a new run's token reaches a live agent.
IA_COMMIT=94dc0f758c1faccc9517214da15e45bd6f95411c
IA_REPO=https://github.com/amiriteorg/invincible-agent.git
# The metering proxy's code (meter.sh): Invincible-Agent's at this commit, where a run has a day cap of its own (its #92)
# and reopens after a restart with what is left of its day (its #96), and each of its three files' sha256 there
# (sha256sum --check's form).
METER_COMMIT=db7403e70dbadce422f1beace8ec2726179aa7fc
METER_SUMS="50109d74e90f7ad50dbf2e202c346e551e25a8c8aa95eaba62e981985e38be8b  bench/meter/proxy.ts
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
# The zone's home, a file system of its own at that size (home.sh): what reviewers and the agent write can't fill Ultra's.
# Its mount unit's name is the home's path as systemd escapes it (home.sh checks so).
REVIEW_HOME_SIZE=20G
REVIEW_HOME_IMAGE=/var/lib/invz-review/home.img
REVIEW_HOME_MOUNT='home-invz\x2dinv2r.mount'
# Runs a command as the zone's user, from /, with a clean environment: no config of the zone's own (git's, npm's) is read.
# In a session of its own (setsid), with no terminal of root's to push input into.
as_zone() {
  (cd / && setsid --wait runuser -u "$REVIEW_USER" -- env -i HOME="$REVIEW_HOME" USER="$REVIEW_USER" LANG=C.UTF-8 \
    PATH="$REVIEW_BASE/node/bin:/usr/bin:/bin" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 \
    npm_config_userconfig=/dev/null "$@")
}
