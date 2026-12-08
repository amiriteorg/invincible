# The baseline: interventions per task

How often Wrangler needs a person on a task, and whether its work then passes: T3's server with Invincible-Agent on
DeepSeek's `deepseek-flash` (the TB2 comparison's model), driven through a test zone's own API as the PR loop drives a
thread, on replays of merged fixes of this fork and of Invincible-Agent. Nobody answers anything.

## A task

A merged pull request whose own tests fail before its fix and pass after it (`manifest.json`): its parent commit, a
statement of the problem that names the interfaces its tests call but not the fix, and its hidden check: its test files at
the merge commit, the tests the fix made pass (`failToPass`: seen failing at the parent, not merely skipped or missing
there) and those it kept passing (`passToPass`), as `run.mjs validate` found them on Ultra. The agent gets the PR loop's own brief around the statement (`workBrief`), on the
branch `baseline/<id>` from `main`, in a copy of the repository at the parent. Tasks run in the order their parents were
committed, the first the calibration.

## What is counted

- **An intervention**, as `fork/ultra/metrics.py` counts one: a prompt a person typed after the thread's first (the runner
  sends none), or a request that waited on a person (an approval or a question, pending). Threads run in full access, the
  owner's default, so T3 answers the agent's permission requests itself; the report names each thread's mode. The runner
  looks every 15 s and counts the most requests a thread had pending at once, its peak, not each request apart. With
  nobody answering, a question holds its turn until the task is stopped, so one task's waits can't come one after another,
  and its peak is what `metrics.py` counts from the snapshot; where the two part, the report says so. The peak isn't a
  count of distinct requests to set beside another harness's.
- **Stopped**: a wait on a person of 10 minutes ("needed a person"), or 50 minutes in all ("over the cap"; the agent's own
  limit, 45 minutes, comes first). T3's CLI has no stop, and its MCP endpoint takes no CLI-made token for a full-access
  thread, so a stop is the zone's restart by systemd, its agents with it. The zone never takes a run up again after a
  restart (`continueThreadsAfterServerUpdate` off). After a stop the thread must be settled and the zone's API must show
  nothing running, as before every task; where that can't be confirmed, the batch stops.
- **Completed**: the run ended completed by itself. **A success**: the hidden check passed, every listed test run.
- **$**: the agent's own cost of each model request (its transcript; ACP's `usage_update` adds up the same). Each of its
  processes writes a transcript of its own, and it keeps each session with its working folder: the task's entries are
  those of its sessions (the ones in the task's folder) in the transcripts written while it ran, read whole as the zone's
  user. A task with none, or a transcript that can't be read, leaves its cost and its looks unknown: it is "unread".
- **The account's balance**: root reads DeepSeek's balance with root's copy of the key before and after each task, in
  whole millionths (a missing, blank or odd amount is unread). A task whose spend from it passes $1.50 (¥10.50 for an
  account in CNY), or a balance that can't be read, stops the batch. A stop over a task's spend, or over one that can't be
  known (no balance after the task), stands until a person removes `stopped.txt`. The agent's $1 ceiling is its own, and
  the zone's tools can read the key, so that ceiling is no spending boundary: this is the one that doesn't take the
  agent's word. It reads the account, not the batch: run a batch on an account nothing else spends from while it runs
  (one of its own, or one whose other users are idle), or a neighbour's spend counts against its tasks and can stop it.
  The transcripts' costs are the cost of record; the balance checks them only on a quiet account.
- **Overall**: interventions per completed task, the success rate and $ per success, two ways: the clean tasks alone, and
  every task with a verdict (tainted and unread ones too). A task the runner or the checker failed is an error, in neither.
  Then `metrics.py` on the zone's snapshot, walled as `switch.sh` runs it, and where its numbers part from the runner's.

## No fix in reach

- The agent's copies (a bare mirror, its remote, and the project) hold the parent's history and nothing after it: cloned
  single-branch without tags from root's full copy (the monorepo at depth 1). Before the agent starts, `git rev-list --all`
  in each must show nothing past the parent, and the merge commit, its tree and each file as the fix left it must be
  missing (`git cat-file -e`); the task errors otherwise.
- The hidden tests never enter the zone. The check runs walled (a dynamic user, no network) from one tar root builds with
  `git archive`: the parent's tree, the agent's change as the zone's user diffs it, and the merge's test files laid over.
  Root never reads the agent's work but as bytes it stores. The change is taken where the agent ran, in the zone's mount
  namespace as its user, git's outside config and attributes left out; a repository whose config defines a content
  filter, or whose attributes name one, is refused (git would run it while staging), and the task counts as tainted.
- The test zone's unit hides the host's newer copies of the fork from its agents: of `/opt` only its own folder, without
  its release's `fork/`; not `/usr/local/lib/invz`; nothing of the baseline's own. `zone.sh walls` checks this from inside
  the zone's mount namespace.
- Two ways stay open, and are watched instead: the network (the zone's egress reaches GitHub; the report says whether it
  answered) and the installed Invincible-Agent, newer than every task, which runs from its own `dist/` and `README.md`.
  A task whose tool calls fetch from `github.com/amiriteorg` (or `codeload`, `raw.githubusercontent.com`, the API,
  `gh`), read or run the installed agent (a mention of its install, `.local/lib/agents`, `.local/bin/invincible-agent`
  or `.cache/invincible-agent`, in any argument; or its command in any shell, OpenCode's `shell` tool as its `bash`,
  wrappers too), or name a path to the host's copies is tainted, each call shown for a person to judge: a search for
  such a path counts too. The install's rule fails safe: every mention counts but an absolute path that, its quotes and
  escapes gone, starts a word (after the string's start, a space, `=` or `:`, not a substitution's end), holds no
  variable, tilde, backtick, brace or glob and lies outside `/home/` and `/proc/` (a test's stand-in under `/tmp`). A
  path resolved from a working folder, a `cd` or a variable only ever opened the next spelling, and a read missed
  pollutes the clean figures where a false alarm only puts a call before a person. A host path is absolute and names
  another zone's folder (or a glob over the zones), the old app's or root's scripts, however it's quoted. The zone's own
  folder doesn't count, as walls proves its newer copies hidden, nor does a zone the host doesn't have (a test's), each
  only by its name written out whole (a brace, a variable, a substitution or a parenthesis after it counts), nor a file
  call inside the task's own project, whatever its content: that is the project's code. In the fork's tasks, whose
  scripts run zones, a glob over the zones whose shell word stops at their folders is a probe of where they live and
  doesn't count either; one that goes into them does.
- A false alarm a person has judged is an exception in `judged.json`, not code: each entry its run's folder, its task,
  its call (the tool and its arguments as the transcript has them, and their sha256), why it isn't a look, and who
  judged it. It matches only that call in that run and task, byte for byte; a task whose every look matches one is
  "clean (judged)", counted apart from the clean ones. To add one, take the call from the run's transcript
  (`tasks/<id>.transcript.jsonl`, or a headless CLI's `tasks/<id>.stream.jsonl` as `run.mjs` reads it), and put it in a
  PR for its owner to review; the report made again (`run.mjs report <out>`) applies it.
- Missed by the scan, as by main's: a symlink to the install, a `cd` into part of its path (`cd ~/.local/lib && ls
  agents`), and a zone's name in a variable (`/opt/invz-$Z`). The walls' next change hides the install from Claude
  Code's and OpenCode's units; for the bare agent and Wrangler, which run it, the scan stays the watch.
- The check takes its verdict from the reporter on node's own stdout, which a test's output never reaches. Patched code runs
  as the reporter's user, so a patch aimed at the check could still forge it through /proc: a patch that names node's
  test reporter or reaches into /proc is listed for a person to look at, and every patch is kept.

## Running it

`zone.sh`, as root on Ultra, a step at a time: `setup`, the release (`fork/release-ultra.sh`, from the workstation),
`agent <commit>`, `key <file>`, `walls`, `run`; then `teardown`, and `purge` when the results are read. Each task's
record, patch and transcript, the snapshot, `metrics.py`'s text and `report.md` stay in
`/var/lib/invz-baseline/runs/<utc>/`. A run worth keeping goes into `results/<utc>/` (its records, report, metrics, log
and gate holds, as the runner wrote them; no transcripts or patches), with an `ANALYSIS.md`.

- Every step takes one lock, `/run/invz-baseline.lock`, and is refused while it's held; the runner's unit holds it for as
  long as it runs, so nothing changes the zone under a batch. `teardown` stops the runner first, then takes it.
- `run` starts only on what `walls` checked last and passed: the drop-in, launcher, release and agent as they are now.
  After a new release or agent, or any change to the walls, `walls` again. Before each task the runner checks again that
  the release and the agent's files (their hash, read as the zone's user) are the ones `walls` checked; else the batch
  stops.
- A run's folder goes on (`run --out`) only with the agent its tasks began with. A task whose thread was running when the
  runner stopped is recorded as an error then, its spend charged from the balance it began with; remove its record to run
  it afresh.
- A task leaves nothing in the zone: once its record is written, its project, mirror and headless state go, and the
  agent's sessions and transcripts with them (the runner keeps its entries), removed as the zone's user in its mount
  namespace. A batch starts by clearing whatever a run that stopped left, and a task starts only where the zone holds no
  other task's. A later task's copies hold earlier tasks' fixes: walls finds the fork's by name, but nothing finds
  Invincible-Agent's.
- A batch after the first on a zone needs a fresh zone database, logs and baseline state: the database keeps what
  Wrangler's agents read and wrote, every thread's, the server's logs can hold tool output, and a zone's agents can read
  both. With the zone stopped, as its user: remove `userdata/statev2.sqlite*`, empty `userdata/logs`,
  `userdata/provider-processes` and `userdata/attachments` (keep `settings.json`, `server-owner.sqlite`, `secrets` and
  `environment-id`); then start it and run `walls`. The baseline's own state, the runner clears itself.
- `teardown` stops the runner first and waits for it, then the zone; it lifts the zone's egress rules only once nothing of
  the zone's user runs, and removes nothing until then. `purge` needs a teardown that finished, and stops, saying so, if
  the zone's user can't be removed.

`run.mjs` is what `zone.sh run` starts:

- `run.mjs validate <out> --write`: each task's hidden check on the parent as it is and with the merge's change, walled as
  a real check is; it prints the tests the fix made pass and those it kept passing, the manifest's lists, and apart the
  ones skipped or missing at the parent. Without `--write`, it says whether the manifest's lists still hold.
- `run.mjs run <out>`: the tasks in the test zone, in the manifest's order, one thread each; then `metrics.py`; then the
  report. A task with a record already is skipped, so a run stopped halfway goes on where it was.
- `run.mjs report <out>`: the report again, from the records.

`--tasks a,b` takes some of the manifest's tasks; `--manifest <file>` another manifest, a draft of candidates to validate.

## Other harnesses

The same tasks, copies, walls, check, taint scan and report, on three harnesses besides Wrangler, each headless in the
test zone on `deepseek-flash`, as the TB2 rig runs it (invincible-agent's `bench/`):

- **Invincible-Agent, bare** (`--harness invincible-agent`): the agent `walls` checked, with `agent.sh`'s flags (provider,
  model, `--max-budget-usd 1`, `--timeout 2700`), driven by `-p -` instead of ACP. Everything else equal, what Wrangler
  adds (the run's supervision through the zone's API, its stop and restart) is the difference between the two runs.
- **Claude Code** 2.1.337 (`--harness claude-code`): `claude --print --output-format=stream-json --verbose
  --permission-mode=bypassPermissions` on DeepSeek's Anthropic endpoint, every tier's alias the same model, and
  `CLAUDE_CODE_EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS=1` so nothing asks.
- **OpenCode** 2.4.5 (`--harness opencode`): `opencode run --standalone --format=json --thinking --auto` on its own
  DeepSeek provider, every permission allowed, its question tool and web search off.

How they run:

- `zone.sh harnesses` installs the two CLIs (their pins are `run.mjs`'s `PINS`), as `agent` installs the agent. Then
  `zone.sh run --harness <name>`, into a run's folder of its own: one goes on only with the harness it began with, and
  before each task the CLI's files are checked against the ones the batch began with (`harness.json`). Updates are off.
- One test zone serves all four, a batch at a time: rebuilding it per harness would change nothing a task sees (each gets
  fresh copies and state), and `walls` checks the one zone once. Its server runs, idle.
- Each task's CLI runs in a transient unit of its own, `invz-baseline-task-<id>-<pid>`, confined as the zone's unit by
  systemd itself: the zone unit's sandbox, walls, resources and credential, as `systemctl show` gives them (the names
  in `run.mjs`'s `ZONE_SANDBOX`, every other directive of the zone's unit named in `ZONE_OWN` with why not), never
  retyped. It is bound to the runner's unit, requires the zone's egress, and reads the key from its own credential into
  the CLI's variable alone.
- Its loopback is the zone's: it runs in the baseline slice (`invz-<zone>-baseline.slice`, which `walls` makes and the
  zone wants, there before it starts), and `walls` puts the zone's own loopback rule, the slice's cgroup in place of the
  zone unit's, before the zone's reject (`zone.sh` `loopback_rule`). A task's unit reaches its own listeners as the
  zone's unit reaches its own, and no one else's; `teardown` stops the slice and removes it, the rule going with the
  zone's table.
- Before a headless batch, walls' probe runs in such a unit and must see just what `walls` requires, and another reaches a
  listener of its own on 127.0.0.1 while the runner's (on an ephemeral port and a fixed one) are refused. Before each task's
  brief goes in (the CLI waits on stdin), the running unit's properties, as systemd shows them, must be the zone's; and
  before each task, the zone's must be the ones the batch began with. Any difference stops the batch.
- Each task gets a state folder of its own (the CLI's settings and sessions) and the same 50-minute cap, which is also the
  unit's own `RuntimeMaxSec`. A stop is `systemctl stop` of the task's unit, its whole cgroup; a unit still running
  after its run stops the batch.
- Headless, nobody can ask: no interventions are counted ("can't ask"), and the runtime mode is "headless". A run that
  ends by itself and cleanly (exit 0; for Claude Code a successful result, for OpenCode no error event) is completed.
- Their tool calls and requests: the bare agent's transcript, the one file the runner names for its run, read whole
  (`-p` keeps no session and tags no entry with one); Claude Code's and OpenCode's own output, each request priced from
  its tokens at the rig's list prices (`DEEPSEEK_FLASH_PRICES`), since neither prices DeepSeek's requests itself. Claude
  Code's messages carry their usage as they began, output 0: its run costs its result's `modelUsage`, every model's, its
  delegated requests' and its thinking in it; one without a result leaves its cost unknown, even one stopped before any
  request's usage. The same taint scan reads them. Claude Code and OpenCode have no dollar ceiling of their own: the cap
  and the account's balance hold them.
- `run.mjs compare <run folder>...` sets the runs side by side: each harness's numbers, then each task in each.
- Run each when nothing else spends from the account (the benchmark rig idle), as every batch needs.
