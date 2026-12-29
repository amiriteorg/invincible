#!/usr/bin/env bash
# extras.sh: what makes zone inv2r the App Review zone, on top of what setup.sh makes every zone. As root on Ultra, after
# setup.sh (with INVAPP_METER_PORT), home.sh, the zone's first release, agent.sh and meter.sh:
# `bash fork/ultra/review/extras.sh`.
#
# It puts in, and leaves the zone running with:
# - /etc/invz-inv2r/hosts, bound over the zone's /etc/hosts: api.deepseek.com is the metering proxy on loopback, so
#   Invincible-Agent's DeepSeek choices (images, its reasoning profile) hold while its requests go through the proxy;
# - a drop-in on the zone's unit: that hosts file; a zone small beside the rig (4 GiB, two CPUs, a low weight); no new
#   namespaces and no mounts (its one agent, Invincible-Agent, uses no bubblewrap); its home's own file system required
#   (home.sh); and at boot a start after the proxy's run opens;
# - the zone's agents updater paused and its timer off (a fixed zone through review), and its offsite backups off for
#   good (no reviewer's data leaves Ultra): root's $REVIEW_ETC/offsite-off, which setup.sh and backup.sh honour; its
#   health timer stays on, so the owner hears if it goes down;
# - /etc/invz-inv2r/review-agent.sh, root's: the agent's launcher, which gives it the run's token file, never the token;
# - the zone's settings, as its user: the launcher as its one agent, the built-in Codex and Claude off, guest links,
#   workflows and prompt suggestions off (fork/ultra/zone-policy.json's inv2r). Linked servers and the MCP gateway are
#   set off for a release that still has those settings; a newer one takes it from the managed policy alone (README.md).
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=fork/ultra/review/vars.sh
. "$HERE/vars.sh"
[ "$(id -u)" = 0 ] || { echo "as root" >&2; exit 1; }
id "$REVIEW_USER" > /dev/null 2>&1 || { echo "no $REVIEW_USER: setup.sh first (README.md)" >&2; exit 1; }
[ "$(cat "$REVIEW_ETC/meter-port" 2> /dev/null)" = "$METER_PORT" ] \
  || { echo "the zone's egress doesn't let port $METER_PORT through: setup.sh with INVAPP_METER_PORT=$METER_PORT" >&2; exit 1; }
[ -f "/etc/systemd/system/$REVIEW_UNIT" ] || { echo "no $REVIEW_UNIT: the zone's first release first (README.md)" >&2; exit 1; }
# A zone CI deploys to would get each of main's releases mid-review: the review zone is never one.
if awk -v z="$REVIEW_ZONE" '$1 == z {found = 1} END {exit !found}' /etc/invz-deploy.zones 2> /dev/null; then
  echo "$REVIEW_ZONE is in /etc/invz-deploy.zones: CI would deploy main to it mid-review" >&2
  exit 1
fi
agent="$REVIEW_HOME/.local/lib/agents/invincible-agent-${IA_COMMIT:0:12}-review"
[ "$(as_zone cat "$agent/COMMIT" 2> /dev/null)" = "$IA_COMMIT" ] || { echo "no agent at $IA_COMMIT: agent.sh first" >&2; exit 1; }
[ -s "$METER_TOKEN" ] || { echo "no run token in $METER_TOKEN: meter.sh first (README.md)" >&2; exit 1; }
mountpoint -q "$REVIEW_HOME" || { echo "$REVIEW_HOME isn't on its own file system: home.sh first (README.md)" >&2; exit 1; }

# api.deepseek.com is the proxy, on loopback; every other name the zone resolves by DNS, as before.
umask 022
tmp=$(mktemp "$REVIEW_ETC/.hosts.XXXXXX")
printf '%s\n' "127.0.0.1 localhost" "::1 localhost" "127.0.0.1 api.deepseek.com" > "$tmp"
chmod 644 "$tmp"
mv -f "$tmp" "$REVIEW_ETC/hosts"

# The launcher, put in as text with the agent's folder in, never read as a program: the zone's own files can't change it.
tmp=$(mktemp "$REVIEW_ETC/.review-agent.sh.XXXXXX")
cat > "$tmp" << LAUNCHER
#!/bin/sh
# The App Review zone's Invincible-Agent (fork/ultra/review/extras.sh): ACP on DeepSeek's OpenAI endpoint through the zone's
# metering proxy, with deepseek-flash, \$$SESSION_USD a session. The proxy holds the key: the agent gets only the path of
# root's file with the run's token, which it reads at each model request, so a new token reaches a live agent too.
set -eu
# Its key the file's alone: a variable named by an inherited INVINCIBLE_AGENT_API_KEY_ENV would come before it.
unset INVINCIBLE_AGENT_API_KEY_ENV
INVINCIBLE_AGENT_API_KEY_FILE="$METER_TOKEN"
export INVINCIBLE_AGENT_API_KEY_FILE
exec $REVIEW_BASE/node/bin/node "$agent/node_modules/invincible-agent/dist/cli.js" acp \\
  --provider openai --base-url http://api.deepseek.com:$METER_PORT/deepseek --model deepseek-flash \\
  --max-budget-usd $SESSION_USD --timeout 1800
LAUNCHER
chmod 755 "$tmp"
mv -f "$tmp" "$REVIEW_ETC/review-agent.sh"

# The zone's unit, small beside the rig, with the hosts file above.
install -d -m 755 "/etc/systemd/system/$REVIEW_UNIT.d"
tmp=$(mktemp "/etc/systemd/system/$REVIEW_UNIT.d/.review.conf.XXXXXX")
cat > "$tmp" << DROPIN
# The App Review zone (fork/ultra/review/extras.sh): a small zone beside the rig, api.deepseek.com its metering proxy.
# Started with the proxy (at boot), it waits for the run's token, so no agent of its starts on an ended run's. Its home is
# a file system of its own (home.sh): without it the zone doesn't start.
[Unit]
After=invmeter-review.service invz-$REVIEW_ZONE-meter-run.service
RequiresMountsFor=$REVIEW_HOME
[Service]
MemoryMax=4G
CPUQuota=200%
CPUWeight=10
TasksMax=1024
BindReadOnlyPaths=$REVIEW_ETC/hosts:/etc/hosts
# Its one agent, Invincible-Agent, needs no sandbox of bubblewrap's: no namespaces, and the zone unit's @mount taken back.
RestrictNamespaces=yes
SystemCallFilter=~@mount
DROPIN
chmod 644 "$tmp"
mv -f "$tmp" "/etc/systemd/system/$REVIEW_UNIT.d/review.conf"

# A fixed zone through review: its agents updater paused (agents-update.mjs reads this) and its timer off; and nothing of a
# reviewer's offsite: its backups' timers off, and root's marker that keeps them off when setup.sh runs again (backup.sh
# honours it too). Its health timer stays.
touch "$REVIEW_ETC/agents-paused"
install -m 644 /dev/null "$REVIEW_ETC/offsite-off"
systemctl disable --now "invz-$REVIEW_ZONE-agents.timer" "invz-$REVIEW_ZONE-backup.timer" \
  "invz-$REVIEW_ZONE-backup-drill.timer"

# Its settings, as its user, while it's stopped: the server reads them as it starts.
systemctl stop "$REVIEW_UNIT"
as_zone python3 -I - "$REVIEW_HOME/.invincible-app/userdata/settings.json" "$REVIEW_ETC/review-agent.sh" << 'PY'
import json, os, sys
path, launcher = sys.argv[1], sys.argv[2]
settings = json.load(open(path)) if os.path.exists(path) else {}
settings.update({
    "defaultRuntimeMode": "full-access",
    "workflowsEnabled": False,
    "guestSharingEnabled": False,
    "linkedEnvironmentsEnabled": False,
    "promptSuggestionsEnabled": False,
    "mcpGatewayEnabled": False,
})
instances = settings.setdefault("providerInstances", {})
instances["invincible-review"] = {
    "driver": "acpRegistry",
    "displayName": "Invincible-Agent",
    "enabled": True,
    "config": {"source": "local", "commandPath": launcher, "commandArgs": [], "customModels": ["deepseek-flash"]},
}
# The built-in agents a zone has on unless told (Codex, Claude): off, with no sign-in here to use.
for builtin in ("codex", "claudeAgent"):
    instances[builtin] = {**instances.get(builtin, {}), "driver": builtin, "enabled": False}
os.makedirs(os.path.dirname(path), exist_ok=True)
with open(path + ".new", "w") as out:
    json.dump(settings, out, indent=2)
os.replace(path + ".new", path)
PY
# The agent's copies of other commits, which agent.sh leaves so an update cut short before this still starts the one the
# old launcher names: gone, as its user, now that the launcher names this one and the zone is stopped.
as_zone sh -euc 'for other in "$HOME"/.local/lib/agents/invincible-agent-*-review; do [ "$other" = "$1" ] || rm -rf "$other"; done' \
  prune "$agent"
systemctl daemon-reload
systemctl start "$REVIEW_UNIT"
for _ in $(seq 1 60); do
  [ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "http://127.0.0.1:$REVIEW_PORT/.well-known/t3/environment" || true)" = 200 ] && break
  sleep 2
done
[ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "http://127.0.0.1:$REVIEW_PORT/.well-known/t3/environment" || true)" = 200 ] \
  || { echo "the zone doesn't answer on $REVIEW_PORT after its restart: journalctl -u $REVIEW_UNIT" >&2; exit 1; }
echo "zone $REVIEW_ZONE is the review zone, answering on $REVIEW_PORT; next: demo.sh (README.md)"
