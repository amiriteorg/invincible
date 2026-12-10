#!/bin/sh
# The team benchmark's Invincible-Agent, as the test zone's provider instance invincible-baseline starts it for the team
# harness (fork/baseline/zone.sh fills @ZONE@, @AGENT@ and @BUDGET@ and installs this root's): ACP on DeepSeek's OpenAI
# endpoint through the metering proxy (ADR-team-benchmark.md, decision 4) with deepseek-flash, the run's budget a session
# and T (90 minutes) a prompt, and each process's transcript in a file of its own. No provider key: the run's meter token,
# which the runner writes before each run, read from its file at each request.
set -eu
# The sessions the agent keeps, each with its working folder, and a transcript of this process's own (the agent opens its
# file anew): the runner finds a task's entries by both (fork/baseline/run.mjs taskTranscript).
export INVINCIBLE_AGENT_SESSIONS=/home/invz-@ZONE@/baseline/sessions
# The hide's wrappers first (fork/baseline/hide/): IA's shell and search run as `bash` and `rg` from the PATH, each under a
# Landlock ruleset that hides the installed agent and its cache. Walls removes them where its check doesn't say HIDDEN.
export PATH="/etc/invz-@ZONE@/baseline-hide:$PATH"
# IA's file tools (read, its grep fallback, glob) refuse a path outside the copy unless the client allows it, and the
# zone's server allows every read: behind the relay (fork/baseline/hide/acp-outside.mjs) those requests are refused before
# they reach it. Walls removes the relay, with the wrappers, where its check doesn't say both hold.
node=/opt/invz-@ZONE@/node/bin/node
relay=/etc/invz-@ZONE@/baseline-hide/acp-outside.mjs
if [ -f "$relay" ]; then set -- "$node" "$relay" "$node"; else set -- "$node"; fi
exec "$@" "@AGENT@/node_modules/invincible-agent/dist/cli.js" acp \
  --provider openai --base-url http://127.0.0.1:38787/deepseek --model deepseek-flash --api-key-file /home/invz-@ZONE@/baseline/meter-token \
  --max-budget-usd @BUDGET@ --timeout 5400 --transcript "/home/invz-@ZONE@/baseline/transcripts/$$-$(date +%s%N).jsonl"
