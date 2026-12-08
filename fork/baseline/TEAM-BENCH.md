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
- **The hidden check** is the union of the pull requests' tests: their test files at the last one's merge, the tests the
  combined change makes pass (`failToPass`) and those it keeps passing (`passToPass`).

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
      "command": "the repository's whole suite: the team's command, and B's",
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
- it runs the hidden check walled on the parent and on the reference, as for one pull request, and writes `failToPass`
  and `passToPass`; a test missing or skipped at the parent is listed apart;
- it refuses a statement that holds a line of the reference's added code.

It runs in the zone, walled, so it is a root step: a script for the orchestrator to read and run.

## The arms

Every arm has:

- the zone inv2t, walled as #91 makes it;
- every agent IA on `deepseek-flash` through the zone's `invincible-baseline` instance: the parts, the planner and the
  integrator alike;
- the task's `command`, the same total budget X and wall cap T;
- a copy of its own of the repository at the parent, on a branch of its own;
- nobody answering.

M below is `{ "instanceId": "invincible-baseline", "model": "deepseek-flash" }`.

- **A, the team:** the team workflow with `integration: "agent"`, `deliver: "branch"`, `maxParts: 4`, `rounds: 3`,
  `review: false`, `budget: { totalUsd: X }`, `agents: [M]`, `planner: M`, `integrator: M` and `timeoutMinutes: T`.
- **C, a plain merge:** the same with `integration: "merge"`. A conflict ends the run failed, and its checks run once.
- **B, one agent:** two ways to make it, for the orchestrator to choose.
  - **B1 (proposed): the team workflow as one part.** One agent with the PR loop's brief (`workBrief`), the gate with
    A's `rounds`, the same spend check and timeout, ending at the tested branch, and the same record. It needs one
    change in `team.ts`: `maxParts: 1` taken as one part without a planner (its bounds are 2 to 5 today). Then the arms
    differ only in what the team adds.
  - **B2: the baseline's Wrangler path as it is.** One thread with the PR loop's brief, and nothing after its turn. No
    change to the workflow, but B gets no checks and no fix rounds where A's and C's parts do, so A against B would
    count the rounds as the team's.

The budget is the same at list price for all three. The workflow's spend check reads it between turns (TEAM.md), and
binds the team's planner and integrator with its parts. DeepSeek's off-peak price is up to half of list, for every arm
alike. T bounds each run as the baseline's 50 minutes bounds a task. For a team, whose parts work at once, it bounds
the whole run. The balance's stop per run, $1.50 a task in the baseline, rises to X with a margin.

## Running it

A harness `team` in `run.mjs`, with the baseline's zone, walls, copies, check, scan and report:

- `zone.sh walls --harness team`: the walls Wrangler's batches have, the installed agent not hidden (the agents are IA,
  run by the zone's server). The team workflow is installed in the zone's workflows folder as the PR loop is: `team.ts`,
  `lib/team-part.ts` and `lib/`, from the zone's release.
- `zone.sh run --harness team --manifest team-manifest.json` runs each task's three arms back to back. Their order
  rotates across tasks (ABC, BCA, CAB, …), so the time of day and DeepSeek's load fall on all three alike. One run at a
  time: the account's balance is read per run, and a run's parts already work at once.

A run:

1. **A fresh copy** of the repository at the parent: the baseline's hand-over, a bare mirror, its remote and the
   project, added as a project of the zone's server.
2. **The start:** `invapp workflow start team --key <task>-<arm>-<pass> --input <payload>`, through the zone's CLI, as
   Wrangler's thread starts.
3. **A look every 15 seconds** with `invapp workflow show <run> --json`. A question pending 10 minutes ("needed a
   person") or the cap ("over the cap") cancels the run (`invapp workflow cancel`). The runner answers nothing.
4. **The result:** the run's result and its steps (the plan, the merges, the routings), from `workflow show`. #99 (at
   4e9b8a3a7c) doesn't write the `team.jsonl` line TEAM.md describes, so the harness reads the run itself.
5. **The hidden check,** walled, on the integration branch at its last commit, whatever the run's status.
6. **The scan,** over every thread of the run.
7. **The copy goes,** with its branches.

A batch that stops goes on where it was, task by task and arm by arm, as the baseline's does, over as many quiet windows
as it takes.

## Keeping the arms apart

- **From the fix:** the baseline's walls and copies, unchanged.
- **From each other.** Every arm runs as the zone's user, in the zone's unit, and the zone keeps what an earlier run
  did: every thread in its database (`~/.invincible-app`), and each IA session in the user's home. A later arm on the
  same task could read an earlier arm's work there. So:
  - each run has its own copy, removed with its branches once checked;
  - the scan counts a call naming the zone's data folder, IA's sessions or another run's folder as a look. Such a run is
    tainted, and reported apart, as the baseline's tainted tasks are;
  - the rotating order puts no arm always last.

  A stronger wall would set the zone's data aside between runs, a root step each time, or give each run a zone of its
  own. It's proposed only if the scan finds such reads.

- **The scan reads every thread of a run.** The team's threads are listed in the workflow store under the run
  (`team/<run>/threads/`, #99), and each thread's IA session is read by its folder, as the baseline reads a task's.

## What is counted

Per run:

- **Success:** the hidden check passed, every listed test run.
- **Completed:** the run ended `tested` by itself; else its status (`failed`, `broken`), "needed a person" or "over the
  cap".
- **Wall time,** start to end.
- **Cost:**
  - the cost of record is the agents' own, as in the baseline: every thread's (the planner, the parts and their retries,
    the integrator), from their transcripts;
  - the account's balance before and after the run checks it, on a quiet account;
  - the run's priced spend (`cost`, with `unpriced`) is set beside both.
- **Interventions:** the questions the run asked (`asks`). With nobody answering, the first one stops it.
- **Conflicts:** resolved by the integrator (A), or ending the run (C).
- **The plan (A, C):** whether it split, its parts and contracts, scope violations, failures routed by owner, rounds and
  retried parts.

The report gives, per arm:

- the success rate and the completion rate;
- the median wall time;
- $ per task and per success;
- interventions and conflicts.

It gives each for the clean runs and for all, then each task's three arms side by side, with the selector's `split`
beside each plan.

## Steps for the orchestrator

Each is a script, read before it runs, in a quiet window (none during the repeats):

1. the zone's release with #99 (and B1's change, if chosen), and walls for `team`;
2. the validation, walled, writing the manifest's lists;
3. the batch, which resumes where it stopped;
4. the teardown.

## Limits

- **Few tasks.** With 8 to 10 tasks and one pass, a difference of a task or two is noise, so the report gives counts
  beside rates. A second pass is for when the first leaves the answer open.
- **Each team run plans anew.** C's plan isn't A's, and the plan's own variance is in both. Giving C A's plan would need
  the workflow to take a plan as input, which it doesn't.
- **One setting each.** One model, review off, `maxParts` 4 and `rounds` 3. Mixed agents, review and other bounds are
  later arms.
- **List price binds early.** A team takes more turns, so its budget's overestimate bites it sooner than B's.
- **The tasks are the owner's code,** from repositories the model may have seen in training. The fix's history is
  walled; the earlier code is the task.

## Open for the orchestrator

1. B1 or B2.
2. X and T, and whether `maxParts` 4 and `rounds` 3 hold. The calibration task's spend can set X.
3. Whether the scan is enough between arms, or the zone's data goes aside per run.
4. Whether #99 writes `team.jsonl` after all. The harness reads the run either way.
