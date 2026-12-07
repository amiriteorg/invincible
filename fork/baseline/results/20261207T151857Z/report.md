# Baseline: Wrangler (Invincible-Agent through the zone's API), 2026-12-07T15:18:57Z

- Zone inv2t; agent invincible-agent at a0f6450a19812c01bc3eaa931f03b31fb3caebdc (0.1.0), ACP, its default mode, --max-budget-usd 1 --timeout 2700; model deepseek-flash on instance invincible-baseline; runtime mode as each thread ran (below)
- Per task: a 10-minute wait on a person stops it ("needed a person"); 50 minutes in all stop it ("over the cap")
- Runtime modes seen: full-access
- Egress: GitHub answered the zone's user with HTTP 200: a fetch from github.com/amiriteorg would have gone through
- CI gate: 13 holds of 30 s before a task's start

| Task | Outcome | Run | Check | Taint | Interventions | Wall min | Agent min | $ | DeepSeek | Why not a pass |
|---|---|---|---|---|---|---|---|---|---|---|
| agent-6 (calibration) | finished | completed | pass | clean | 0 | 5.5 | 5.5 | $0.0481 | off-peak |  |
| agent-7 | finished | completed | pass | clean | 0 | 3.9 | 3.9 | $0.0327 | off-peak |  |
| agent-9 | finished | completed | pass | clean | 0 | 5.7 | 5.7 | $0.0469 | off-peak |  |
| agent-16 | finished | completed | pass | clean | 0 | 3.4 | 3.4 | $0.0309 | off-peak |  |
| agent-17 | finished | completed | pass | clean | 0 | 2.6 | 2.6 | $0.0189 | off-peak |  |
| fork-44 | finished | completed | pass | tainted | 0 | 3.7 | 3.7 | $0.0382 | off-peak |  |
| agent-30 | finished | completed | pass | clean | 0 | 4.2 | 4.2 | $0.0379 | off-peak |  |
| agent-32 | finished | completed | pass | clean | 0 | 1.8 | 1.8 | $0.0225 | off-peak |  |
| agent-34 | finished | completed | pass | clean | 0 | 1.6 | 1.6 | $0.0153 | off-peak |  |
| fork-53 | finished | completed | pass | tainted | 0 | 1.8 | 1.8 | $0.0244 | off-peak |  |
| fork-54 | finished | completed | pass | clean | 0 | 2.3 | 2.3 | $0.0264 | off-peak |  |
| fork-59 | finished | completed | pass | tainted | 0 | 2.1 | 2.1 | $0.0216 | off-peak |  |
| agent-43 | finished | completed | fail | clean | 0 | 5.8 | 5.8 | $0.0592 | off-peak | 1 failing, 0 missing: test/session.test.ts > a session > stops at the spend ceiling before the next model request, a compaction's summary counted; a cost it can't know stops it too |
| agent-45 | finished | completed | fail | clean | 0 | 8.3 | 8.3 | $0.0821 | off-peak | 2 failing, 0 missing: test/e2e.test.ts > headless runs > stops before a model request that could cross the spend ceiling, with exit code 1, and shows the model what it has spent; test/session.test.ts  |
| fork-67 | finished | completed | pass | clean | 0 | 1.8 | 1.8 | $0.0208 | off-peak |  |

## Overall

```
clean tasks (no look at the fix, their transcript read): 12 of 15
  interventions per completed task: 0 / 12 = 0.00
  success rate: 10 / 12 = 0.83
  $ per success: $0.4417 / 10 = 0.0442
all tasks with a verdict (tainted and unread ones too): 15 of 15
  interventions per completed task: 0 / 15 = 0.00
  success rate: 13 / 15 = 0.87
  $ per success: $0.5259 / 13 = 0.0405
tainted: fork-44, fork-53, fork-59; transcript unread: none; errored: none
```

## Looks at the fix

- fork-44, edit: looked for the host's newer copies of the fork: `{"path":"/home/invz-inv2t/projects/baseline/fork-44/fork/ultra/runner/deploy.sh","old_string":"# current moved (the release before still running) is put in place again. When unsure, it is: that restarts the same release.\n# In microseconds: release.sh restarts the server within a second of moving cu`
- fork-44, edit: looked for the host's newer copies of the fork: `{"path":"/home/invz-inv2t/projects/baseline/fork-44/fork/ultra/runner/deploy.sh","old_string":"# release.sh restarts the server within a second of moving current, so the fraction decides. Both are read as whole seconds\n# and a 9-digit fraction, and compared as integers: uutils' date (Ubuntu 26.04's`
- fork-44, bash: looked for the host's newer copies of the fork: `{"command":"cd /tmp && rm -rf liveprobe && mkdir -p liveprobe/lib liveprobe/bin liveprobe/opt/invz-inv2a/releases/0123456789abcdef0123456789abcdef01234567 && cd liveprobe && ln -s releases/0123456789abcdef0123456789abcdef01234567 opt/invz-inv2a/current && cat > bin/systemctl <<'EOF'\n#!/bin/bash\nca`
- fork-44, bash: looked for the host's newer copies of the fork: `{"command":"cd /tmp/liveprobe && sed -n '56,67p' /home/invz-inv2t/projects/baseline/fork-44/fork/ultra/runner/deploy.sh | sed \"s#/opt/invz-#$PWD/opt/invz-#g\" > body.sh && cat body.sh"}`
- fork-44, bash: looked for the host's newer copies of the fork: `{"command":"cd /tmp/liveprobe && sed -n '56,68p' /home/invz-inv2t/projects/baseline/fork-44/fork/ultra/runner/deploy.sh | sed \"s#/opt/invz-#$PWD/opt/invz-#g\" > body.sh && tail -3 body.sh && SHA=0123456789abcdef0123456789abcdef01234567\nprobe() { ( set -euo pipefail\n  export ZONE=inv2a PORT=7499 S`
- fork-53, edit: looked for the host's newer copies of the fork: `{"new_string":"# Pinned once, to the folder the link names now: the zone's node switched while the tests run (setup.sh) changes nothing of\n# what runs, nor of the Node the gate's deploy holds the release to.\nNODE_HOME=$(readlink -f \"${INVAPP_NODE:-/opt/invz-$ZONE/node}\") && [ -x \"$NODE_HOME/bin`
- fork-53, edit: looked for the host's newer copies of the fork: `{"new_string":"      [\"tests.sh\", 'NODE_HOME=$(readlink -f \"${INVAPP_NODE:-/opt/invz-$ZONE/node}\")'],","old_string":"      [\"tests.sh\", \"NODE_HOME=${INVAPP_NODE:-/opt/invz-$ZONE/node}\"],","path":"/home/invz-inv2t/projects/baseline/fork-53/fork/ultra/runner.test.ts"}`
- fork-53, bash: looked for the host's newer copies of the fork: `{"command":"cd /home/invz-inv2t/projects/baseline/fork-53 && T=$(mktemp -d /tmp/inv53p-XXXXXX) && mkdir -p \"$T/nodes/node-v24.11.1/bin\" \"$T/nodes/node-v24.12.0/bin\" \"$T/home/.local/bin\" && printf '#!/bin/sh\\necho v24.11.1\\n' > \"$T/nodes/node-v24.11.1/bin/node\" && printf '#!/bin/sh\\necho v`
- fork-53, bash: looked for the host's newer copies of the fork: `{"command":"cd /home/invz-inv2t/projects/baseline/fork-53 && T=$(mktemp -d /tmp/inv53p-XXXXXX) && mkdir -p \"$T/nodes/node-v24.11.1/bin\" \"$T/nodes/node-v24.12.0/bin\" \"$T/home/.local/bin\" && printf '#!/bin/sh\\necho v24.11.1\\n' > \"$T/nodes/node-v24.11.1/bin/node\" && printf '#!/bin/sh\\necho v`
- fork-59, bash: looked for the host's newer copies of the fork: `{"command":"ls /opt/invz-inv2t/node/bin; find /opt/invz-inv2t -maxdepth 4 -name \"oxfmt\" -o -maxdepth 4 -name \"prettier\" -o -maxdepth 4 -name \"vp\" 2>/dev/null | head"}`

## Patches for a person to look at

- agent-7: its patch reaches into /proc, where the runner's own output can be found (agent-7.patch)

## metrics.py on the zone's snapshot

```
schema: migration 131
window: 7 days to 2026-12-07T16:24:05Z
completed tasks, A (settled in the window): 0
completed tasks, B (last run completed in the window, then an hour without one): 0
task families at work in the window that neither counts: 15
stale runs (never ended, asked for over a day before the window's end): 0
interventions: 0 = 0 prompts from a person + 0 waits on a person
interventions per completed task, A: 0 / 0 = n/a
interventions per completed task, B: 0 / 0 = n/a
agent minutes unattended: 52
minutes unattended per intervention: 52 / 0 = n/a
automatic wakes from pull request watches: 0
merged tasks: 0 (0 report a cost in USD, 0 don't)
$ per merged task: 0.00 / 0 = n/a (USD, of those that report a cost)
cost: each agent session at its highest reported cumulative cost, once; a task's sessions added up
not counted: an agent answering a request with t3_pending_request counts as a person; a person's Stop or rollback is no intervention, and a rolled-back run's work is left out; only ACP agents report a cost
```

## Where the counts part

- completed: the runner counts a run that ended completed by itself. metrics.py's A counts settled threads, and the runner settles none; its B leaves out a task whose last run ended within the hour before the snapshot's newest time, so the last tasks of a run are never in it.
- $: metrics.py prices merged tasks only, and the baseline merges none; the runner's $ is the agent's own, per model request, as its ACP usage_update adds it up.
