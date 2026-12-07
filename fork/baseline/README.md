# The baseline: interventions per task

How often Wrangler needs a person on a task, and whether its work then passes: T3's server with Invincible-Agent on
DeepSeek's `deepseek-flash` (the TB2 comparison's model), driven through a test zone's own API as the PR loop drives a
thread, on replays of merged fixes of this fork and of Invincible-Agent. Nobody answers anything.

## A task

A merged pull request whose own tests fail before its fix and pass after it (`manifest.json`): its parent commit, a
statement of the problem that names the interfaces its tests call but not the fix, and its hidden check: its test files at
the merge commit, the tests the fix made pass (`failToPass`) and those it kept passing (`passToPass`), as
`run.mjs validate` found them on Ultra. The agent gets the PR loop's own brief around the statement (`workBrief`), on the
branch `baseline/<id>` from `main`, in a copy of the repository at the parent. Tasks run in the order their parents were
committed, the first the calibration.

## What is counted

- **An intervention**, as `fork/ultra/metrics.py` counts one: a prompt a person typed after the thread's first (the runner
  sends none), or a request that waited on a person (an approval or a question, pending). Threads run in full access, the
  owner's default, so T3 answers the agent's permission requests itself; the report names each thread's mode.
- **Stopped**: a wait on a person of 10 minutes ("needed a person"), or 50 minutes in all ("over the cap"; the agent's own
  limit, 45 minutes, comes first). T3's CLI has no stop, and its MCP endpoint takes no CLI-made token for a full-access
  thread, so a stop is the zone's restart by systemd, its agents with it.
- **Completed**: the run ended completed by itself. **A success**: the hidden check passed, every listed test run.
- **$**: the agent's own cost of each model request (its transcript; ACP's `usage_update` adds up the same).
- **Overall**: interventions per completed task, the success rate and $ per success; tainted and errored tasks apart. Then
  `metrics.py` on the zone's snapshot, walled as `switch.sh` runs it, and where its numbers part from the runner's.

## No fix in reach

- The agent's copies (a bare mirror, its remote, and the project) hold the parent's history and nothing after it: cloned
  single-branch without tags from root's full copy (the monorepo at depth 1). Before the agent starts, `git rev-list --all`
  in each must show nothing past the parent, and the merge commit, its tree and each file as the fix left it must be
  missing (`git cat-file -e`); the task errors otherwise.
- The hidden tests never enter the zone. The check runs walled (a dynamic user, no network) from one tar root builds with
  `git archive`: the parent's tree, the agent's change as the zone's user diffs it, and the merge's test files laid over.
  Root never reads the agent's work but as bytes it stores.
- The test zone's unit hides the host's newer copies of the fork from its agents: of `/opt` only its own folder, without
  its release's `fork/`; not `/usr/local/lib/invz`; nothing of the baseline's own. `zone.sh walls` checks this from inside
  the zone's mount namespace.
- Two ways stay open, and are watched instead: the network (the zone's egress reaches GitHub; the report says whether it
  answered) and the installed Invincible-Agent, newer than every task, which runs from its own `dist/` and `README.md`.
  A task whose tool calls fetch from `github.com/amiriteorg` (or `codeload`, `raw.githubusercontent.com`, the API, `gh`),
  read or run the installed agent, or look for the host's copies is tainted, with the calls shown, and counted apart.

## Running it

`zone.sh`, as root on Ultra, a step at a time: `setup`, the release (`fork/release-ultra.sh`, from the workstation),
`agent <commit>`, `key <file>`, `walls`, `run`; then `teardown`, and `purge` when the results are read. Each task's
record, patch and transcript, the snapshot, `metrics.py`'s text and `report.md` stay in
`/var/lib/invz-baseline/runs/<utc>/`.

`run.mjs` is what `zone.sh run` starts:

- `run.mjs validate <out> --write`: each task's hidden check on the parent as it is and with the merge's change, walled as
  a real check is; it prints the tests the fix made pass and those it kept passing, the manifest's lists.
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
