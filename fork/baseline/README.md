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
  A task whose tool calls fetch from `github.com/amiriteorg` (or `codeload`, `raw.githubusercontent.com`, the API, `gh`),
  read or run the installed agent (its install path in any argument, or its command in any shell, wrappers too), or name
  a path to the host's copies is tainted, each call shown for a person to judge: a search for such a path counts too.
  Such a path is absolute and names another zone's folder (or a glob over the zones), the old app's or root's scripts. The
  zone's own folder doesn't count, as walls proves its newer copies hidden, nor does a file call inside the task's own
  project, whatever its content: that is the project's code.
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

Designed for, not run: bare Invincible-Agent, Claude Code headless and OpenCode, on the same model, statements, copies,
check and report. A harness is a function like `run.mjs`'s `wrangler(task, project, log)`: it runs the agent in the
project as the zone's user and returns the outcome, the run's status, the interventions and the minutes, and leaves its
tool calls and model requests as entries `looks` and `cost` read (Invincible-Agent's `tool_call` and `usage`).

- **Invincible-Agent, bare**: `invincible-agent -p -` with `agent.sh`'s flags, the brief on stdin, its transcript as is. A
  headless run has nobody to ask: its interventions are 0, and a question ends the run.
- **Claude Code**: `claude -p --output-format stream-json` on DeepSeek's Anthropic endpoint, as the TB2 rig runs it; its
  `tool_use` events mapped to `tool_call` entries, its cost from its tokens at the rig's list prices.
- **OpenCode**: `opencode run --format json --model deepseek/deepseek-flash`; its tool and token events mapped the same way.
