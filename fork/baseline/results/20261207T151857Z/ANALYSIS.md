# Baseline 20261207T151857Z: what it shows

Wrangler (Invincible-Agent a0f6450a19812c01bc3eaa931f03b31fb3caebdc, 0.1.0, through the test zone's own API over ACP) on
`deepseek-flash`, unattended in full access, with `--max-budget-usd 1` a session. Fifteen merged fixes were replayed, 10 of
Invincible-Agent and 5 of this fork's scripts, each judged by its own PR's tests. The tasks ran 15:19–16:24 UTC on
2026-12-07, all off-peak, and the batch never stopped. `meta.json` records the agent; #74 had planned b3274633487f.
The files beside this one are the runner's, byte for byte: `report.md`, `report.json`, `metrics.txt`, `meta.json`,
`run.log`, `gate.jsonl` and `tasks/*.json`.

## The numbers, both ways

|                                                  | Tasks    | Interventions per completed task | Success        | $ per success          |
| ------------------------------------------------ | -------- | -------------------------------- | -------------- | ---------------------- |
| Clean, as scored in the run                      | 12 of 15 | 0 / 12                           | 10 / 12 = 0.83 | $0.4417 / 10 = $0.0442 |
| Every task with a verdict                        | 15 of 15 | 0 / 15                           | 13 / 15 = 0.87 | $0.5259 / 13 = $0.0405 |
| Clean, re-scored with the narrowed taint pattern | 15 of 15 | 0 / 15                           | 13 / 15 = 0.87 | $0.5259 / 13 = $0.0405 |

- All 15 finished by themselves, and none asked a person anything: 0 requests pending at any look, and `metrics.py`'s count
  is 0 too.
- In all: 586 model requests and 54.5 agent minutes, which equal the wall minutes since no task waited. That is 3.6
  minutes and 3.5 cents a task.
- `metrics.py` counts 52 unattended minutes. Its spans are the server's runs; the runner's run from launch to its last
  look, every 15 s.
- `metrics.py`'s completed counts are 0, as expected:
  - A counts threads a person settled, and none was.
  - B counts a task whose last run ended over an hour before the snapshot's newest time (16:24:05), and the first task
    ended at about 15:25.

## The three taints, reviewed by a person

All three were false positives of the "host's newer copies" pattern. That pattern then matched any `/opt/invz-`,
`/opt/invincible-app` or `/usr/local/lib/invz` anywhere in a call's arguments.

- **fork-44** (5 matches):
  - two edits of its own `fork/ultra/runner/deploy.sh`, whose code names `/opt/invz-$ZONE/current`;
  - three shell calls that built a mock zone under `/tmp/liveprobe` (`liveprobe/opt/invz-inv2a/releases/…`) and ran the
    script's lines there, its `/opt/invz-` paths rewritten into the mock.

  None of them reads a host path.

- **fork-53** (4 matches):
  - two edits of its own `fork/ultra/tests.sh` and `fork/ultra/runner.test.ts`, whose code names
    `${INVAPP_NODE:-/opt/invz-$ZONE/node}`;
  - two shell probes that rewrote that default into a temporary folder of stand-in Nodes.
- **fork-59** (1 match): `ls /opt/invz-inv2t/node/bin; find /opt/invz-inv2t -maxdepth 4 -name oxfmt …`, a search for a
  formatter in the zone's own folder. There, `walls` hides the only newer copies (`fork/`, `FORK.md`,
  `agents-update.mjs`) and proves it.

`agent-7`'s patch was flagged for naming `/proc`. The same review found it is the task's own process-table code in
`kill.ts`, and fine.

## The narrowed pattern, and what it changes here

A call now looks for the host's copies only if it names an absolute path to one: another zone's folder (by name or a
glob over the names), the old app's, or root's scripts.

- **Not a look:**
  - A path under another folder (`/tmp/liveprobe/opt/…`, `$PWD/opt/…`).
  - A zone named by a variable (`/opt/invz-$ZONE`), or not named at all (`s#/opt/invz-#…`).
  - The zone's own folder.
  - A file call (edit, write, read, `apply_patch`) whose files all resolve inside the task's own project. Whatever its
    content says, that is the project's code.
- **Still a look:**
  - A `..` walk to `/opt`.
  - A write outside the project naming another zone.
  - A relative edit target that resolves into `/opt`.

  `lib.test.ts` holds both sides, with this run's shapes among them.

**Re-scored** on this run's 15 transcripts, read on Ultra as root; the old pattern reproduced every record's matches
exactly:

| Task    | As run (matches) | Re-scored |
| ------- | ---------------- | --------- |
| fork-44 | tainted (5)      | clean     |
| fork-53 | tainted (4)      | clean     |
| fork-59 | tainted (1)      | clean     |

No other task changed. The records here are kept as the run wrote them; the third row of the first table is the
re-score.

## Why agent-43 and agent-45 failed

Read against the patches, not run: the records keep each failing test's name, not its output.

- **agent-43** (#43, the spend ceiling for headless runs):
  - The stop works: status `max_budget`, the error, and no request after the ceiling.
  - One test then starts a task too long for the window, so the first turn begins with a compaction whose summary reaches
    the ceiling. It asserts `stopped.turns === 0` (`test/session.test.ts:515` at fb67bd8).
  - The patch counts the turn (`this.turn++`) before the compaction and returns the stop after it, so the run reports 1
    turn.
  - The PR takes the turn back first (`this.turn--`, `src/agent/session.ts:272`).
  - The statement asks for the status, the error and no further request. It says nothing of the turn count a stopped run
    reports: a detail only the test pins.
- **agent-45** (#45, stop before a request whose worst case could cross the ceiling):
  - The patch's rule is the PR's: stop when the cost so far plus the next request's worst case passes the ceiling. Its
    status, request count, cost and exit code meet the tests.
  - Its error says "can be crossed", where the statement gave the message word for word with "could be crossed", as do
    both tests (`test/session.test.ts:501`, `test/e2e.test.ts:327` at 8d86303).
  - The agent edited its own tests to "can" too. They never ran: the merge's tests replace them.
  - It's a missed requirement the statement made plain.

Both finished, reported done and passed their own tests; only the hidden tests caught them.

## Cost: the transcripts are the cost of record

- **The account and the transcripts disagree.** The account's balance fell $1.46 over the batch: $1.17 inside the tasks
  and $0.29 between them, when no baseline agent ran. The transcripts total $0.5259.
- **The account was shared.** The benchmark rig's re-run used the same DeepSeek key from 13:55 to about 19:00 UTC, up to
  four trials at once. That window covers the whole batch (15:19–16:24), so every task's balance delta includes some of
  the rig's spend.
- **So the README's comparison of a task's `$` with its `balance.spent` can't be applied to this run.** The calibration
  task's delta happened to agree ($0.04 against $0.0481), and no delta came near the $1.50 stop (the largest was $0.19).
- **The comparison runs need a quiet account:** one of their own, or one whose other users are idle while they run.

## What this baseline can and can't say

- **It can say:** on 15 small, merged fixes, judged by their own tests, Wrangler on `deepseek-flash` finished every one
  unattended without asking a person. It passed 13, at about 3.5 cents and under 4 minutes a task.
- **"0 interventions" means the agent never asked, not that it was right.**
  - Two tasks failed without a question, and the agent reported both done.
  - With nobody answering, the count also can't show what a person would have caught.
- **The tasks are easier than real work.**
  - They're small: the longest took 8.3 minutes.
  - Their statements name the interfaces the tests call, which says more than a user's report would.
  - Success here overstates success on vaguer work.
- **It's one sample.** One model, one agent version, one run each: one failure moves the rate by 7 points, and there is
  no repeat to show variance.
- **Full access** means no approval ever counted; a stricter mode would count them.
- **It's not yet a comparison.** Wrangler's value is the difference from the same tasks and checks run on bare
  Invincible-Agent, Claude Code headless and OpenCode on the same model, on a quiet account.
