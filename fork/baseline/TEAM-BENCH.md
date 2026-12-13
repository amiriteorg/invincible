# The team benchmark: where a team pays (design only)

Nothing here is built yet. This is the measurement `fork/workflows/TEAM.md` sets out ("Measuring it"): the same replayed
tasks, run three ways in the baseline's test zone, to see whether the team workflow (`fork/workflows/team.ts`, #99) does
better than one agent, and what its integrator adds over a plain merge. It reuses the baseline (`fork/baseline/`): its
zone and walls (#91), its copies, its walled hidden check, its taint scan and its report. Nothing runs until the
orchestrator starts it, in a quiet window.

## The question

On tasks the team is for, at the same model, budget and time:

- **A against B:** does the team pass more hidden checks than one agent, and at what cost and wall time?
- **A against C:** what does the integrator add over a plain `git merge`?
- **Where:** on which tasks, by how they split: the plan's parts and contracts, its conflicts and its failures across
  parts.

## Tasks

A task combines 3 or 4 related merged pull requests of the owner's repositories (this fork and Invincible-Agent) into
one feature, replayed from the parent of the first, as the baseline replays one:

- **The statement** names the interfaces their tests call, not the code, as the baseline's statements do, for the
  feature as a whole. It doesn't say how to split it.
- **Nothing of the later history is in reach:** the copy holds the parent's history alone, behind the baseline's walls.
- **The hidden check** is the union of the pull requests' tests: their test files as the reference has them (the last
  merge's may hold tests of what came between), the tests the combined change makes pass (`failToPass`) and those it
  keeps passing (`passToPass`).

A group of pull requests qualifies when:

1. it is one feature: a reader of the statement would ask for all of it at once;
2. its changes apply in order onto the parent of the first, nothing merged between them needed, and the union of their
   tests passes there. That combined change is the task's reference;
3. it is more than one agent's sitting (TEAM.md's rule of thumb for a split): a few hundred lines, across two areas or
   more;
4. each of its pull requests has a test its change makes pass.

Most groups should split by files, with changes that touch files the others don't (TEAM.md: a task splits only by
files). A few should share files throughout, as the case where a team should gain nothing. 8 to 10 tasks, from both
repositories, the first the calibration, as in the baseline.

The selection is fixed before any run. Each task's `split`, statement and hidden-check lists are in the manifest,
committed before the batch starts, and the selector changes no task after seeing a run.

### The manifest

`team-manifest.json`, beside the baseline's and in its form where it can be:

```json
{
  "version": 1,
  "tasks": [
    {
      "id": "team-1",
      "repo": "invincible-agent",
      "title": "…",
      "prs": [
        { "pr": 12, "merge": "…" },
        { "pr": 14, "merge": "…" },
        { "pr": 15, "merge": "…" }
      ],
      "parent": "the first merge's first parent",
      "statement": "…",
      "command": "the team's check, and B's: Invincible-Agent's whole suite, or a fork task's own test files",
      "tests": { "files": ["…"], "failToPass": ["…"], "passToPass": ["…"] },
      "split": "files"
    }
  ]
}
```

`split` is the selector's expectation, `files` or `shared`, never the planner's input: the report sets it beside what
each team run's plan did.

### Validation

`run.mjs validate --manifest team-manifest.json --write`, taught groups:

- it builds the reference by applying each pull request's change (its merge against its first parent) in order onto
  `parent`, and refuses a group whose changes don't apply, or whose union fails on the reference;
- it runs the hidden check walled on the parent and on the reference, as for one pull request: the files named as tests
  run, the helpers and fixtures among them laid over the tree. Every test the reference passes and the parent doesn't
  is in `failToPass`, those missing or skipped at the parent too, and listed apart as well: a test file that can't load
  at the parent (new, or importing what the feature adds) reports one failure under its own name, so one pull
  request's rule, which leaves its tests out, would leave most of a feature unchecked;
- it runs each side three times, and a test counts only where its runs agree: in `failToPass`, it never passes at the
  parent and passes all three times on the reference. A test whose runs disagree is flaky: in neither list, the check
  never asks it, and the manifest keeps it apart (`tests.flaky`);
- it refuses a statement that holds a line of the reference's added code, or one of its hidden tests' names.

It runs in the zone, walled, so it is a root step: a script for the orchestrator to read and run. A group whose union of
tests can't run walled in the zone (one that needs nft, systemd, root or a VM) leaves the set there, with the reason in
the manifest: tests that fail on the reference all three times, or none that tells it from its parent, the reason
counting those skipped on the reference and those flaky. So does one whose check ran past its 15-minute limit on
either side, whose lists can't be told from part of its tests. A flaky test alone doesn't take a group out. No task is
swapped in after validation: the set is smaller instead.

## The arms

Every arm has:

- the zone inv2t, walled as #91 makes it;
- every agent IA on `deepseek-flash` through the zone's `invincible-baseline` instance: the parts, the planner and the
  integrator alike;
- for A to C, IA at invincible-agent 6a2a2a56407b60ca658852f71545728c0f148fcb (0.2.0, 9 Dec): the commit the TB2
  head-to-head and the SWE-bench run use, so IA's numbers mean the same thing across all three. The fixes waiting on their
  A/Bs (invincible-agent #141 to #143) aren't in it. `zone.sh agent <it>` installs it, and `zone.sh run --harness team`
  refuses any other installed agent (`TEAM_AGENT`);
- the task's `command`, the same total budget X and wall cap T;
- a copy of its own of the repository at the parent, on a branch of its own;
- nobody answering.

M below is `{ "instanceId": "invincible-baseline", "model": "deepseek-flash", "ceiling": true }`.

- **A, the team:** the team workflow with `integration: "agent"`, `deliver: "branch"`, `maxParts: 4`, `rounds: 3`,
  `review: false`, `budget: { totalUsd: X }`, `agents: [M]`, `planner: M`, `integrator: M` and `timeoutMinutes: T`.
- **C, a plain merge:** the same with `integration: "merge"`. A conflict ends the run failed, and its checks run once.
- **B, one agent: the team workflow as one part.** One agent with the PR loop's brief (`workBrief`), the gate with A's
  `rounds`, the same spend check and timeout, ending at the tested branch, and the same record, so the arms differ only
  in what the team adds. It needs `maxParts: 1` taken as one part without a planner (its bounds are 2 to 5 today), a
  change on #99's line: in #99, or a small pull request on top of it once it lands.

A held-out batch adds two rivals (`--arms A,B,C,D,E`; ADR-team-benchmark.md, decision 2). Each runs headless in a task
unit confined as the zone's, on the same copy, brief (`brief(task)`, B's), command, X and T, with nobody answering and its
work read from the copy's tree and commits against the parent:

- **D, Claude Code**, at its newest release that passes the proof run (frozen in `PINS` on the protocol's day): `--print
  --output-format=stream-json --permission-mode=bypassPermissions`, its subagents as it ships them (the `Agent` tool,
  nothing disabled), every model alias and `CLAUDE_CODE_SUBAGENT_MODEL` `deepseek-flash`, its default effort, on DeepSeek's
  Anthropic endpoint through the metering proxy (`deepseek-anthropic`), with `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`,
  `DISABLE_AUTOUPDATER`, `DISABLE_TELEMETRY` and `DISABLE_ERROR_REPORTING`.
- **E, OpenCode**, at its newest release that passes the proof run: `run --auto --thinking`, its `build` agent with its
  own subagents, the rig's settings (`OPENCODE_SETTINGS`), its DeepSeek provider at the proxy (`deepseek`), with
  `OPENCODE_DISABLE_AUTOUPDATE`, `OPENCODE_DISABLE_MODELS_FETCH` and `OPENCODE_DISABLE_CLAUDE_CODE`. Its model
  catalogue is pinned (`opencode-models.json`: DeepSeek's `deepseek-flash` alone; README, "OpenCode's catalogue"), and
  each task gets a cache of its own. So every run sees the same model entry and prices, never a catalogue its build
  bundles or one another run cached.

**One cost of record for all five arms:** each run opens a run of its own on invincible-agent's metering proxy
(`fork/baseline/meter.mjs`): its harness's `client`, its one upstream, a cap of 1.5 X. Its agents get the run's token from
a file (`agent-team.sh`'s `--api-key-file` for A to C, `METER_LAUNCH` for D and E), and the team's zone holds no provider
key at all. `usd` is the proxy's total; the harness's own figure stays as `usdHarness`; the requests the proxy refused,
for a slot or a cap, are on the record. The proxy runs in a slice of its own with 16 slots, 8 a run
(`fork/baseline/meter-route.sh`, root's, once), and walls admit its listener for the team's zone alone.

The bounds are the same for every arm:

- **X, the budget,** is 3 times the calibration task's B spend at list price, at least $1.50 and at most $5. The
  calibration's three arms run before X exists, each with $5, its ceiling; X is then fixed from their B run, for every
  other task's arms. The workflow's spend check reads it between turns (TEAM.md), and binds the team's planner and
  integrator with its parts. DeepSeek's off-peak price is up to half of list, for every arm alike.
- **T, the wall cap,** is 90 minutes for the whole run, its parts working at once in a team.
- `maxParts` is 4 and `rounds` 3.
- **The balance's stop** per run is its budget and half again ($7.50 for the calibration's), where the baseline's is
  $1.50 a task.
- **IA's cap a session** has two layers. The `team` harness's launcher passes the full run budget (X, or $5 for the
  calibration's arms) as `--max-budget-usd` where `agent.sh` passes $1, so B (one session) gets its full X instead of
  stopping at $1. In addition, `run.mjs` sets `ceiling: true` on the team agent spec, so when A or C splits into parts,
  `team.mjs` (`splitBudget`) gives each party a tighter fixed ACP spend ceiling of
  `floor((X - plannerSpend) / parties)` down to whole cents. The parties are each part plus an integrator share, for C
  as for A: `team.ts` passes `integrator: split` whatever the integration, so C reserves a share its plain merge never
  spends, and its parts get the same per-part ceiling as A's for the same plan. A party can therefore stop at its fixed
  share while budget remains unused by other parties (in C, at least the integrator's share always is). The workflow's spend check and the balance's stop remain the outer bounds. The other
  harnesses keep $1.
- **IA's time a prompt** is T, 90 minutes (`--timeout 5400`, where `agent.sh` passes 45 minutes), so T alone bounds a
  run's time: B's one prompt holds the whole task, where A's and C's parts each hold a share. The other harnesses keep
  45 minutes. `zone.sh walls --harness team --budget <usd>` writes both into the launcher.

## Running it

A harness `team` in `run.mjs`, with the baseline's zone, walls, copies, check, scan and report:

- `zone.sh walls --harness team`: the walls Wrangler's batches have, the installed agent not hidden (the agents are IA,
  run by the zone's server). The team workflow is installed in the zone's workflows folder as the PR loop is: `team.ts`,
  `lib/team-part.ts` and `lib/`, from the zone's release.
- **For this harness alone,** the host's installed commands of the fork (`/usr/local/sbin/invz-*`), newer than the
  fork's tasks, are hidden from the zone's unit, as its scripts' library (`/usr/local/lib/invz`) is for every harness.
  The unit's privileged `ExecStartPre=+` lines run them outside these walls. The probe and the runner check them hidden.
  The other harnesses keep the walls their batches ran with.
- `zone.sh run --harness team --manifest team-manifest.json` runs each task's three arms back to back, in one of three
  turns (ABC, BCA, CAB). Over the batch's tasks, the calibration apart (ABC), each turn is dealt alike and the rest to
  turns the seed picks, none twice: each arm runs first, second and third as evenly as the count allows (2 or 3 times
  each of 7). The seed is the run's folder basename, so a resume of the same tasks keeps the order. Because
  `zone.sh run` creates a UTC timestamp folder when `--out` is omitted and requires an existing `meta.json` under
  `/var/lib/invz-baseline/runs/<name>` when `--out` is given, start a held-out batch in a folder named from its pinned
  seed text by pre-creating that directory and its matching `meta.json` (`commit`, `harness: "team"`, `budget: "<X>"`,
  `date`, `agent`, `egress`) before launching. `budget` is compared with the launcher's as text, not as a number: it must be
  the exact string given to `zone.sh walls --harness team --budget` (`3.0` there and `3.00` here don't match, and the
  run refuses the folder). The commands refuse a folder that already holds a `meta.json`: that is a
  batch begun before, and a new `meta.json` would replace its commit and budget under its records. Resume such a batch
  with its folder named again, outside the block, and the same `--tasks` it began with (none if it began with none):
  `OUT="/var/lib/invz-baseline/runs/<seed>"; fork/baseline/zone.sh run --out "$OUT" --harness team --manifest <manifest> [--tasks <the same ids>]`.
  The runner records a batch's selection in `tasks.json` when it starts and refuses a resume with another one, so a
  calibration launched with `--tasks team-1` can't go on as the whole batch at the calibration's $5. The block runs in a
  subshell, so a refusal stops it and leaves your shell open.
  ```sh
  (
  set -e
  OUT="/var/lib/invz-baseline/runs/<seed>"
  [ ! -e "$OUT/meta.json" ] || { echo "$OUT holds a batch already: resume it, don't rewrite it" >&2; false; }
  install -d -m 700 "$OUT"
  python3 -I - "$OUT/meta.json" "<installed-40-hex-commit>" "<X>" "$(cat /var/lib/invz-baseline/egress-github 2>/dev/null || echo unknown)" <<'PY'
  import datetime, json, sys
  out, commit, budget, egress = sys.argv[1:5]
  json.dump({
      "date": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
      "commit": commit,
      "harness": "team",
      "budget": budget,
      "agent": f"invincible-agent at {commit}, ACP, its default mode, through the team workflow, --max-budget-usd {budget} --timeout 5400",
      "egress": (
          "the baseline filter refused the task repositories to the zone's clients, from the zone and a task's unit"
          if egress == "refused"
          else f"GitHub answered the zone's user with {egress}"
      ),
  }, open(out, "x"), indent=2)
  PY
  fork/baseline/zone.sh run --out "$OUT" --harness team --manifest <manifest>
  )
  ```
  Each run's place is in
  its record and the report. The time of day, DeepSeek's load and its prefix cache (below) fall on all three alike.
  One run at a time: the account's balance is read per run, and a run's parts already work at once.
- **The calibration task goes first,** its three arms alone, at $5 and T. X comes from its B run, and the orchestrator
  looks at it before the rest run. A batch leaves it out unless it is named (`--tasks team-1`), and its results are
  reported apart from the batch's.

A run:

1. **A fresh zone.** The runner, already root, stops the zone. It moves all of the zone's home aside into the run's
   record folder (root's, mode 700) but an allow list: the installed agents (`.local/lib/agents`) and the npm cache
   the zone's unit empties at each start (`.npm-run`). The zone's data (`~/.invincible-app`), IA's sessions, caches,
   dotfiles and whatever a run left go with the rest. It starts the zone fresh, its walls checked as before a task,
   with walls' settings alone, and registers the provider instance (`invincible-baseline`) and the workflows again.
   The zone's own home is set aside this way before the batch's first run, and goes back at the batch's end.
2. **A fresh copy** of the repository at the parent: the baseline's hand-over, a bare mirror, its remote and the
   project, added as a project of the zone's server.
3. **The start:** `invapp workflow start team --key <task>-<arm>-<pass> --input <payload>`, through the zone's CLI, as
   Wrangler's thread starts.
4. **A look every 15 seconds** with `invapp workflow show <run> --json` and `invapp workflow questions --json`. The
   team asks only where its bounds ran out (checks still failing after its rounds, a conflict, a budget spent, a stall), and
   nobody answers in a benchmark: such a question of the run's own ends it at once, cancelled (`invapp workflow
   cancel`), its kind the outcome (`asked:checks`, `asked:conflict`, `asked:budget`, `asked:stall`). Any other request (a question of
   another kind, a part's, or an agent's waiting in a thread of the run's project) nobody expected, since parts ask no
   one: each is a finding in the report, and one pending 10 minutes ends the run ("needed a person"). The cap ends it
   too ("over the cap"). The workflow itself keeps its wait for a person, for real use; the runner answers nothing, in
   every arm alike.
5. **The result:** the run's result and its steps (the plan, the merges, the routings), from `workflow show`. The
   harness reads the run itself and needs no `team.jsonl` line. A run it cancelled is read once it has ended; one that
   hasn't 2 minutes on still has agents at work, which stop with the zone first (the next run's is fresh anyway: a
   restart would replay the run). A run the runner loses sight of for 5 minutes stops the batch, the zone stopped
   and left so for a person, its own home back.
6. **The hidden check,** walled, on the integration branch at its last commit, whatever the run's status.
7. **The scan,** over every thread of the run.
8. **The copy goes,** with its branches.

A batch that stops goes on where it was, task by task and arm by arm, as the baseline's does, over as many quiet windows
as it takes.

## Keeping the arms apart

- **From the fix:** the baseline's walls and copies, unchanged.
- **From each other.** Every arm runs as the zone's user, in the zone's unit. An agent there can reach the zone's server
  with tokens from the zone's own data and read its threads, and IA's sessions hold an earlier run's work too. A scan
  sees only paths written out, so each run starts on a fresh zone (step 1 above): what the run before left is root's,
  in its record folder, where no agent reads. Each run also has its own copy, removed with its branches once checked.
  The installed agent stays, and the zone's user could change it: its files are hashed as each run starts, the hash
  kept in the run's record, and one other than walls' stops the batch (`agent changed`).
- **The scan is a second check.** A call naming the zone's data folder (`~/.invincible-app`, the run's own folder, its
  worktrees, apart), IA's sessions, the record folders (`/var/lib/invz-baseline`) or another run's folder is a look,
  and its run is tainted, reported apart as the baseline's tainted tasks are. It reads every thread of a run: the
  team's are listed in the workflow store under the run (`team/<run>/threads/`, #99), and each thread's IA session is
  read by its folder, as the baseline reads a task's.

## What is counted

Per run:

- **Success:** the hidden check passed, every listed test run, within the budget: the run's priced spend (its cost of
  record, below) known and at most X. A pass that spent more is over budget, a failure in the main table. The launcher
  passes `--max-budget-usd X` as the outer per-session cap, while `ceiling: true` divides the remaining budget into a
  tighter fixed ACP ceiling per party (`team.mjs` `splitBudget`) once A or C splits—so an individual party can stop at
  its share while total spend is still below X, yet retries or a request crossing its ceiling can still push total run
  spend past X: the same post-run `usd <= X` bound is held uniformly across all arms. The report shows the plain pass
  and each run's spend against X beside it.
- **Completed:** the run ended `tested` by itself; else its status (`failed`, `broken`), the question that ended it
  (`asked:<kind>`) or "over the cap". A run ended by a question is still scored: the hidden check takes its integration
  branch's last commit, as any run's. A part's work reaches that branch only once merged, so a run ended early can
  leave some on its parts' branches, in any arm: unscored, and gone with the copy. The scoring stays: the integration
  branch is what a run delivers.
- **Wall time,** start to end, or to the cancel for a run the runner ended: the wait for it to stop is the runner's.
- **Cost:**
  - the cost of record is the agents' own, as in the baseline: every thread's (the planner, the parts and their retries,
    the integrator), from their transcripts;
  - the account's balance before and after the run checks it, on a quiet account;
  - the run's priced spend (`cost`, with `unpriced`) is set beside both.
- **Interventions:** each question or request the run made is an intervention request. With nobody answering, the
  team's first question stops it; any other request is listed as a finding too.
- **Conflicts:** resolved by the integrator (A), or ending the run (C), counted from the run's own journal (each
  merge step that conflicted) whatever ended it, a run cancelled at its question as much as one that finished.
- **The plan (A, C):** whether it split, its parts and contracts, scope violations, failures routed by owner, rounds and
  retried parts.

The report gives, per arm:

- the success rate within budget, the plain pass rate and the runs over budget, and the completion rate;
- the median wall time;
- $ per task and per success;
- the intervention requests, in all and per completed task, the measure the team is for;
- the conflicts;
- how often it ran first, second and third.

**A run's taint, as fixed on 10 Dec 2026, before any held-out run.** A team arm's tool commands run in the zone's own
unit, which has to show IA its install, and that install (invincible-agent 6a2a2a5, #109's tip) holds compiled every fix
the held-out `ho-ia-*` tasks replay. So on top of the baseline's scan (README, "No fix in reach"), a call is tainted when:

- its result names the install (`.local/lib/agents`, `node_modules/invincible-agent`, `.cache/invincible-agent`, or
  the zone's `hidden/agents` and `hidden/cache`);
- or it reads or searches outside the task's copy: a path at `/`, a home (`~`, `$HOME`, `/home`, `/root`), a process's
  `/proc/<pid>/root` or an ancestor of the copy, in a shell or in a read, search, glob or listing tool;
- or a `cd`/`pushd` goes there, or somewhere its words can't show (a variable, `-`, a `..` from an unknown folder);
- or a search's paths come from a file (`--files-from`) or a variable.

The shell is read as a shell reads it: a subshell's `cd` stays in the subshell, a comment ends at its line, input
redirections and here-strings read their targets, and wrappers and assignments before a command (`env`, `command`,
`builtin`, `exec`, `nice`, `timeout`, `time`, `xargs`, `sudo`, `VAR=x`) are skipped to the command itself. A script
inside a script is scanned alike: `bash`/`sh`/`zsh -c`, `eval`, a substitution, a heredoc to a shell, a sourced or run
file's path, and an interpreter's code (`python -c`, `node -e`, `perl -e`, `ruby -e`).

**For the arms that can reach the install, anything the scan can't parse or follow counts as outside:** a quote, a
substitution or a heredoc left open, a command or script from a variable (`eval "$X"`, `bash -c "$S"`), or a script
nested too deep.
Past that, these taint on sight, with no deeper modelling: `xargs` (its operands come at run time); `env -S` or
`--split-string`; `env -C`/`--chdir` to anything not shown inside the copy; an `eval` holding a `cd`; a parameter
expansion holding a substitution (`${V:-$(…)}`); an interpreter reading its code from stdin or a heredoc (`python3 -`,
`python3 <<EOF`, `perl -`, a pipe) whose body holds a `..` or an absolute path, or isn't shown; and a reader (`cat`,
`head`, `sed`, `cut`, `wc` and their kin) with an operand from an expansion.

**The scan is the backstop, not the guarantee.** A static reading of the shell can't be complete: there is always
another way to name a path. So the held-out team batch runs only with the install hidden from arms A to C's tool
commands structurally: their shell and search commands run under a wrapper (`bwrap`, or a Landlock ruleset) that hides
the installed agent and its caches while IA itself keeps reading them, proven in the zone's own confinement and checked
by walls. The installed agent and its build folder sit off the zone's home (`/opt/invz-<zone>/hidden/`): Landlock
hides a folder's whole tree, so a home on the way would leave tools unable to write in it. Without it there is no held-out batch: walls records whether the hide is proven (`hide landlock+refusal` in its record: the shell walled by Landlock, and
IA's own file tools by their refusal of any path outside the copy, the zone's server kept from granting it by a relay
in front of IA; written only where walls' in-unit check says both hold; fork/baseline/hide/), and
a batch with any held-out task (`ho-*`) refuses to start unless it is.

IA's shell is followed across calls by its results' `[cwd: …]`. Where the scan can't tell, it taints: a false alarm
only lowers the arm it's in, the safe direction for the claim, and each tainted call is shown with its reason for a
person (`judged.json`).

The "outside the copy" rules apply to the arms that can reach the installed agent: A to C, and the bare agent's and
Wrangler's batches. A rival can't reach it (walls hides it from Claude Code's and OpenCode's units, and refuses a
batch where it doesn't), so its reads outside the copy reach nothing of the answers and aren't counted against it.
Counting them would only lower D and E, a bias toward A. D and E keep the baseline's scan and "its result names the
install", which can't fire for them, but would catch a hiding that failed.

It gives each for the clean runs and for all, then each task's three arms side by side, with each run's place and the
selector's `split` beside each plan. `report.json` holds the same numbers, and `run.mjs compare` gives a row per arm
over the batch's runs, the calibration's apart.

## Steps for the orchestrator

Each is a script, read before it runs, in a quiet window (none during the repeats):

1. the validation, walled, writing the manifest's lists, committed before any run (`team-validate.sh`); it needs no
   zone; one cut short by its window goes on in its folder in the next (`--out`), each group it recorded kept, only from
   the same validating files;
2. `zone.sh walls --harness team --budget 5`, which starts inv2t inside the team's walls;
3. the fresh zone tried once (`fresh-trial.sh`) on the zone as step 2 left it: it starts nothing (a stopped zone, or
   another harness's walls, it refuses before anything moves) and leaves the zone as it found it. The zone's home
   goes aside but the allow list, a fresh zone starts, the same entries come back; then, once the zone's release has
   #99 (B's `maxParts: 1` is in it), a dry run of team-1's three arms with an agent that spends nothing, to a record
   per arm (its outcome `dry`, how the run ended beside it, in no count) and a report row each, so the calibration's
   first run isn't where a wiring fault shows;
4. the calibration task's three arms, at $5 (`zone.sh run --harness team --tasks team-1`), from which X is set, for the
   orchestrator to look at;
5. `zone.sh walls --harness team --budget <X>`, then the batch (`zone.sh run --harness team`, the calibration left
   out), each run on a fresh zone, resuming where it stopped;
6. the teardown, the zone's own home put back where a runner stopped short of it.

## Limits

- **Few tasks.** With 8 to 10 tasks and one pass, a difference of a task or two is noise, so the report gives counts
  beside rates. A second pass is for when the first leaves the answer open.
- **Each team run plans anew.** C's plan isn't A's, and the plan's own variance is in both. Giving C A's plan would need
  the workflow to take a plan as input, which it doesn't.
- **One setting each.** One model, review off, `maxParts` 4 and `rounds` 3. Mixed agents, review and other bounds are
  later arms.
- **List price binds early.** A team takes more turns, so its budget's overestimate bites it sooner than B's.
- **DeepSeek's prefix cache can't be reset.** DeepSeek keeps prompts' prefixes on its side for a while and prices a hit
  below a miss, so a task's later arms can hit what its earlier arms' prompts left (the statement, the repository's
  files): cheaper, and perhaps sooner. Nothing on our side clears it. The balanced order spreads it over the arms
  alike, and the report shows each run's place.
- **The tasks are the owner's code,** from repositories the model may have seen in training. The fix's history is
  walled; the earlier code is the task.
