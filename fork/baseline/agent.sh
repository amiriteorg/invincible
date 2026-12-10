#!/bin/sh
# The baseline's Invincible-Agent, as the test zone's provider instance invincible-baseline starts it (fork/baseline/zone.sh
# fills @ZONE@ and @AGENT@ and installs this root's, beside the zone's other files): ACP on DeepSeek's OpenAI endpoint with
# deepseek-flash (the TB2 comparison's), the agent's default mode, a $1 ceiling a session and 45 minutes a prompt (the
# team harness's: its run's budget and 90 minutes, render_launcher), and each process's transcript in a file of its own.
# The key comes from the zone unit's credential (LoadCredential in zone.sh's drop-in), never from an argument: the agent
# keeps it from the commands it runs.
set -eu
DEEPSEEK_API_KEY=$(cat "/run/credentials/invz-@ZONE@.service/deepseek")
export DEEPSEEK_API_KEY
# The sessions the agent keeps, each with its working folder, and a transcript of this process's own (the agent opens its
# file anew): the runner finds a task's entries by both (fork/baseline/run.mjs taskTranscript).
export INVINCIBLE_AGENT_SESSIONS=/home/invz-@ZONE@/baseline/sessions
exec /opt/invz-@ZONE@/node/bin/node "@AGENT@/node_modules/invincible-agent/dist/cli.js" acp \
  --provider openai --base-url https://api.deepseek.com --model deepseek-flash --api-key-env DEEPSEEK_API_KEY \
  --max-budget-usd 1 --timeout 2700 --transcript "/home/invz-@ZONE@/baseline/transcripts/$$-$(date +%s%N).jsonl"
