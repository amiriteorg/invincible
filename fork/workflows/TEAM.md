# The team workflow: one task, several agents, one tested result

The team workflow splits one task across 2 to 5 agents working in parallel, each in its own worktree. It merges their
work into one branch, tests that branch whole, and delivers it as one pull request.

On a task one agent can hold, one agent does as well alone. In the 7 December baseline, Wrangler with IA passed 13 of 15
tasks, bare IA 14 and Claude Code 14. The team is for tasks that split: what it adds is the planning, the integration
and testing the whole. It is built from the PR loop (`pr-loop.ts`), the checks gate (`lib/gate.mjs`) and the worktree
lib (`lib/worktree.mjs`), and runs in the workflow engine as they do: `team.ts`, `lib/team-part.ts` and
`lib/team.mjs`.

## The run

```
plan ─► scaffold ─► parts, in parallel ─► integrate ─► test and route ─► review (optional) ─► deliver
```

A person starts one as they start the PR loop, with a full-access session and a new key:

```
invapp workflow start team --key <key> --input '{"project":"/…","task":"…","command":"vp run check"}'
```

- `project`, `task`, `command`, `base`, `branchPrefix` and `timeoutMinutes`, as the PR loop takes them. `command` is the
  whole suite: the integrated result is tested whole, not part by part.
- `agents`: the parts' agents, a list of `{ instanceId, model, options? }` as `agent` takes them. Part _i_ gets the
  _i_-th, going round the list, so a list of several mixes agents. Any of the zone's providers may be used but Codex,
  which the workflow refuses.
  - **Left out,** it is the zone's default, which the zone's setup writes to the workflows store (`team/agents`). Until
    the measurement says otherwise, that is IA, then Claude Code, where the zone has both.
  - **With no default set,** every part has the project's default agent.
- `planner`, `integrator` and `reviewer`: their agents. Each is the project's default when left out.
- `alchemi`: has Alchemi review the commits of each part and of the whole beside their checks, and sends each finding to
  the part that brought it in ([ALCHEMI.md](ALCHEMI.md)). `{}` turns it on with its defaults; left out, it doesn't run.
- `maxParts` (1 to 5, default 4), `rounds` (1 to 5, default 3), `review` (default off) and `budget`
  (`{ totalUsd?, partUsd? }`). With `maxParts: 1`, there's no planner: the run is one part. Less than 1 is refused, and
  so is a `totalUsd` or `partUsd` of $0 or less, or that isn't a finite number (JSON's `1e999` is one), or a `partUsd`
  under $0.01, which no part could open a thread on.
  - **`totalUsd` is $5 when left out.** Split as "Spend" says, that gives the default 4 parts and the integrator about
    $1 each, a bot's task cap (BOTS.md). `"none"` runs with no run budget. Under a run budget, parts on agents with no
    spend ceiling go one at a time ("Spend"), so a run that wants those at once says `"totalUsd": "none"`.
  - `partUsd` left out is no part budget of its own: each part has its share of the run's.
- Two settings the measurement uses: `integration` (`"agent"`, or `"merge"` for a plain `git merge`) and `deliver`
  (`"pr"`, or `"branch"` to end at the tested branch). A plain merge takes `deliver: "branch"` only: it has nobody to
  open a pull request.

### 1. Plan

The integration worktree is made first, from `origin/<base>`, on the branch the pull request will have,
`<prefix>/<run>`. The planner reads the task and the repository there and changes nothing. The workflow checks the tree
afterwards, still clean and at the base, and refuses a plan that was made by editing. The plan the planner returns
(`returns`) holds:

- `split`, and its `reason`;
- `contracts`: what the parts share, such as a type, an API, a schema, a command's output or a file format. Each has a
  name, its files, a summary of its shape, and its owner: the scaffold, or one part.
- `parts`: each has an id (letters, digits and `-`, as the run's step names carry it), a title and a scope: the files
  and folders it may change, new ones included. It also lists the contracts it provides and uses, its acceptance
  criteria, and its tests: test files, and a command that runs them alone where the repository has one.

`lib/team.mjs` checks the plan mechanically:

- there are 2 to `maxParts` parts;
- their scopes share no file: neither a file of the base's tree they match, nor a new file they name, and no scope's
  folder lies inside another's, where both could make the same new file;
- every part's id is letters, digits and `-`, and not `scaffold` or `integration`;
- every part has an acceptance criterion and a test;
- every contract has one owner, and a part uses it that doesn't own it.

With `alchemi`, it also has to be a plan that Alchemi can hold the parts to ([ALCHEMI.md](ALCHEMI.md)):

- an id has 100 characters at most, as a finding names a part by it;
- each file a contract names is a path from the repository's root, and no two owners share one;
- no path holds a backslash, a colon or a control character.

A plan that fails goes back to the planner once, with the reasons. If it fails again, the run goes on as one part.

**When it is one part.** The planner is told to split only when all four of these hold, and to name the one that
doesn't:

1. the parts' files don't overlap;
2. what they share can be fixed up front, as contracts;
3. each part can be tested alone, against the contracts;
4. the task is big enough for parallel work to pay for the planning and the integration. The brief's rule of thumb is
   more than one agent's sitting.

One part runs the PR loop's steps through its libraries: the work brief, the gate and the delivery, with the first of
`agents`, in the integration worktree. With `maxParts: 1`, the run starts there, with no planner, and its spend
checks, rounds, record and delivery are the same.

### 2. Scaffold

The scaffold runs only when the plan has contracts. An agent (the integrator's) writes them as code in the integration
worktree and commits: types, interfaces, schemas, and stubs that fail loudly when called, nothing else. Given a
`scaffoldCommand` (a typecheck, say), the gate checks the scaffold. The whole suite isn't expected to pass on stubs.
Every part branches from the scaffold's commit, so all of them code against the same contracts. With no contracts there
is no scaffold, and the parts branch from the base's commit the integration worktree was made at. Either one is the
parts' base.

### 3. Parts

Each part is a child run of `team-part`, started with `invoke`, and all start at once, so each is listed and resumed on
its own. A part's run:

- makes its worktree, `<T3 home>/team/<run>/part-<i>-<n>`, on `<prefix>/<run>-part-<i>-<n>`, from the parts' base.
  `<n>` is the attempt, 1 or 2, so a retry never meets the first attempt's worktree or branch;
- runs its agent with the part's brief:
  - it carries the task for context, the part's scope, the contracts it provides and uses, and its acceptance criteria
    and tests;
  - the agent may change only the contracts this part owns;
  - it commits and doesn't push;
  - a change it needs outside its scope, or to a contract it doesn't own, it doesn't make: it writes it in its notes.
- runs the gate on the part's own tests, when the plan names a command for them, and has Alchemi review its commits,
  when the run has it. The gate's fix loop wakes the part's own thread. A part asks no person about its checks: when the
  fix attempts are spent, it ends failed with its failing output, and the team's fresh retry takes over.
- reads its tree after the gate's fixes, and sends each problem back to the agent once:
  - changes it left uncommitted, which its head doesn't hold, to commit; a tree still dirty ends the part failed;
  - files changed outside its scope, to undo; any still changed are then recorded for the integrator.

  Whenever the head has moved since its tests ran, for whatever reason, they run again, so the head a part returns is
  always one its checks saw. Every routed fix (step 5) is checked the same way.

- returns its branch, the head its checks saw, its thread, its notes, its usage and its state.

A part that ends failed or broken gets one fresh retry: a new child run on the next agent in `agents` (the same one if
it is the only one), under its own names, from the parts' base, with the failed attempt's notes and failing output as
context. A first attempt a budget stopped gets that retry too, when it fails once it has gone on. A second failure
ends the run, without integrating: every part is needed. Both attempts are in the run's record and the pull request's
body.

### 4. Integrate

In the integration worktree, the parts' branches are merged one at a time, in the plan's order, with
`git merge --no-ff`, one step each.

- **A merge step that runs again** goes on if it finds its part already merged (its head is an ancestor). If it finds a
  merge left half done, it aborts it and starts again.
- **A merge that conflicts** stops for the integrator to resolve, and its part, files and hunks are recorded. The next
  merge waits until it is resolved.
- **Wiring.** Then the integrator, in a thread of its own, wires the parts together: calls, registrations,
  configuration, documentation, and the stubs the parts implemented. It is told the task, the plan, each part's notes
  and the out-of-scope requests, and it commits.
- **After each of the integrator's turns** (the scaffold, a conflict, the wiring, a fix), its tree is read: changes it
  left uncommitted go back to it once to be committed, and left again, they end the run failed. A turn told to change
  nothing, the routing's or the review's, is put back at the head it was given.
- **The branch holds what was checked.** A turn may leave a worktree detached, or on a branch of its own: after each
  one, the run's branch (a part's, in its worktree) is put back on the head the turn left, and a turn told to change
  nothing is put back on the branch too. Before "tested" is decided, and before a pull request is opened or pushed,
  the run's branch is put at the commit the checks passed, and must hold it.
- **The integration's head keeps every part.** Before each check and before delivery, it must still hold the parts'
  base, every part merged into it, and the integrator's own commits (the wiring, its fixes across parts): an
  integrator's reset could drop one, and its tests with it. A part dropped is merged again, once; the base or the
  integrator's own work dropped, or a part dropped twice, ends the run failed. The delivery's gate runs fix turns of
  its own, so its passing head is checked the same way: a part dropped there is merged again and the gate runs again,
  once.

With `integration: "merge"`, there is no integrator: a conflict ends the run as failed, nothing is wired, and the
checks run once, with nobody to route a failure to.

### 5. Test and route

The gate checks the integrated head with `command`, under its usual lock, but without its own fix loop and its question:
the team's rounds take their place. A failure is routed:

1. the integrator reads the failing output, fenced as data, against the plan, and returns each failure's owner. That is
   a part, for a failure inside the part's scope or in a contract it provides, or the integration, for one across parts;
2. each owning part's thread is woken in its own worktree with its failures, in a run of `team-part` of its own
   (`part/<i>/fix/<round>`), fixes them and commits; its scope is checked again, and the part is merged again;
3. the integrator fixes the cross-cutting ones in the integration worktree. A routing that names no owner drops no
   failure: the integration takes it, with the checks' output;
4. then the gate runs again.

With `alchemi`, Alchemi reviews the same head in the same round. Each finding names its owner, so it needs no routing:
it goes to that part with the part's failures, or to the integrator when the scaffold, the wiring or a merge brought it
in. A part's finding isn't counted as the integration's. A round where only findings failed skips step 1.

Checks that pass on a tree holding changes, or whose commit moved, go back to the integrator to clean up, as the gate
sends them, not to routing.

This runs for up to `rounds` rounds. A clean-up, or fixes routed, in the last round get one more round, once, so that
nobody is asked about checks that never ran on them; the review's fixes always do.

- **Checks that still fail** become a question to a person, as the gate asks (kind `checks`): retry, for another
  `rounds`, or give up. Giving up ends the run failed, and its branches stay. When only findings are left, a third answer
  lets them through.
- **Checks that can't run at all** (a missing command, a timeout) ask at once, since no change to the code fixes them.
- **A conflict** the integrator can't resolve in `rounds` asks too (kind `conflict`).

### 6. Review (optional)

With `review: true`, a fresh thread, ideally on another provider, reads the task, the plan and the combined diff
(`<base>...<head>`). It returns its findings, with the blocking ones apart. Its worktree is put back at the tested head
after its turn. Blocking findings are routed as failures are, and the gate always runs once more on their fixes, past
the last round if need be, before anyone is asked. Review is off by default until the measurement shows whether it
pays.

### 7. Deliver

With `deliver: "pr"`, the run uses the PR loop's delivery, moved from `pr-loop.ts` into `lib/deliver.mjs` with its step
names unchanged.

- **The pull request:** the workflow pushes the integration branch at the head the checks passed, never forced, and the
  integrator opens the pull request from it. CI and review rounds follow, each change the checks pass pushed by the
  workflow too, never by an agent, then the question that hands it to a person to merge (kind `merge`).
- **Its body** is the workflow's, built from the run's record:
  - the task;
  - the parts, each with its scope, agent, state, rounds and cost, and the attempt that failed where one was retried;
  - the contracts;
  - the integration notes: the conflicts and how they were resolved, and the wiring;
  - the checks, round by round;
  - the review's findings;
  - the total cost.

With `deliver: "branch"`, the run ends at the tested branch.

Every run adds a line to `<T3 home>/team.jsonl`:

- its parts: agent, state, attempts, rounds and cost;
- the plan's quality:
  - whether it split, and its parts and contracts;
  - the scope violations;
  - the conflicts;
  - the failures routed, by owner;
  - the rounds used.

  A bad split shows up here as conflicts and failures across parts.

- its questions, cost, wall time and outcome;
- with `alchemi`, its last decision on the whole, and how many findings are open, let through and closed.

`<T3 home>` is the home the server was configured with, which the workflows folder needn't be in (`T3CODE_WORKFLOWS`):
the engine gives a run's body that home as `run.home`. Its checks' lines go there too (`checks-gate.jsonl`, as the
PR loop's do, beside its `pr-loop.jsonl`). A line is written once: a record step run again after a restart finds its
line already there, a run's by `run` and a gate's by its `key` (the run and the gate's step), and writes no second one.
A line that can't be written, as on a full disk, leaves how the run ended as it was, but says so: its result's
`warnings` and its title read `measurement row not written: <reason>`.

## The data between the steps

All of it is journaled, each with its `Schema`:

- **Plan:** `{ split, reason, contracts: [{ name, kind, files, shape, owner }], parts: [{ id, title, scope, provides,
  uses, acceptance, tests: { files, command? } }] }`.
- **Part:** `{ id, state, branch, head, thread, agent, notes: { summary, outOfScope, contractChanges }, outside,
  usage, failing, reason, alchemi? }`. Its state is `done`, `failed`, `broken`, or `stopped` when a person gave up at a
  spend question. The team's record keeps each part's rounds and, for a part retried, the attempt that failed.
- **Merge:** `{ part, head, conflicted: [file], resolved }`.
- **Routing:** `{ failures: [{ owner, summary, files }] }`.
- **Verdict:** the gate's `ChecksResult`.
- **Decision:** Alchemi's, in a step of its own after each run of the checks, when the run has it.
- **Result:** `{ status, pr, branch, head, split, parts: [{ id, state, attempts, rounds, agent, cost }], rounds, asks,
  conflicts, routed: [{ owner, failures }], scopeViolations, cost, reason, warnings, alchemi?, evidence? }`. Its status
  is `ready` (a pull request handed over), `tested` (the branch, with `deliver: "branch"`), `failed`, `broken` or
  `closed`.

## Visibility, questions and spend

- **The view.** The team run's title names its phase and its cost so far. Each part's run is listed under a title of its
  own, such as `Team part 2/4: <title> · <agent> · $0.41`, renamed after each turn, and its state is that run's. Each
  agent's thread opens from its step, as in any workflow.
- **Questions** come only where bounds run out:
  - checks still failing after their rounds, or findings still open;
  - checks, or Alchemi, that can't run;
  - a conflict not resolved;
  - a budget spent;
  - a stall;
  - the hand-over to merge.

  A part asks no one. When its own checks' fix attempts are spent, it ends failed and the team's fresh retry takes
  over; a second failure ends the run. When a budget is reached before one of its turns, it ends `stopped`, its branch
  and thread kept, and the team asks; when it stalls, it ends `stalled` the same way.

  Push tells the phone of `checks` and `merge`; `conflict`, `spend` and `stall` join them.

- **Spend.** Before every turn it starts, the workflow adds up what each part and the whole run have spent, and doesn't
  start a turn past a budget. Instead it asks (kind `spend`) whether to add to the budget or give up.
  - The run's threads are listed in the workflow store under the run (`team/<run>/threads/`), each once its first turn
    has ended, and every check adds up all of them, so a part counts its siblings' too.
  - Only the team asks. Before a turn of its own, a reached run budget asks, and adding raises it by what it was at the
    start. A part that a budget stops ends `stopped`; once the parts have ended, the team asks once for all the stopped
    ones, with each one's spend against its budget ("Stopped on a budget: …"), the run's first when it is spent too.
    Adding gives each its budget from the split again, and the run's budget as much in all, the sum the question says. The stopped parts go on: on their own
    threads where they had one, a routed fix given its failures again, as it may have stopped before its turn, and one
    stopped at its own tests' fix given their output; from their start where they had none, with a retry's context.
    Giving up ends the run failed.
  - Every question counts in the run's `asks`: the team's own, its gate's and its delivery's, the spend ones among
    them.
  - A turn already running isn't stopped by a check between turns: its timeout bounds it, and on a thread with a
    ceiling, the ceiling.
  - **Ceilings.** Under a budget, a thread whose agent is marked `ceiling: true` (on `agents`, `planner`, `integrator`
    or `reviewer`: Claude, or invincible-agent through ACP) starts with a spend ceiling, which its turns can't spend
    past while they run.
    - **Each party has a budget, fixed at the split.** Once the plan is taken, what the run's budget leaves after the
      planner is split evenly among the parts, the integrator and the reviewer (when the run reviews); a part's is no
      more than `partUsd`. With `"totalUsd": "none"` and a `partUsd`, each part has that. The run's budget is checked first, as the planner
      may have spent it, and the split reads the budget as it stands, with what a person added. A split that gives a
      party $0 starts no part on it, as its thread couldn't open and adding its share again would add nothing: the team
      asks once whether to add what the run's budget was at the start, saying so, and splits again; giving up ends the
      run. The planner, before the split, has the run's whole budget.
      A thread's ceiling is what its party's budget leaves when the thread starts, all the party's threads' spend taken
      off, so a part's retry or new thread can't take a sibling's money; and no more than what the run's budget leaves,
      as a part on an unmarked agent can spend past its own. Nothing is held or given back between parties: what one
      doesn't spend stays its own. A party whose spend includes usage that can't be priced or read has it taken as
      everything it had before a person last added: its new threads share what that add gave, less each thread's priced
      rise since (one thread's fall doesn't offset another's), and before an add none opens, so the person sees the
      unknown spend in the question first. A thread that could be read at the add, or opened since, and can't be is
      taken as having spent all the add gave.
    - Under a run budget, the parts go at once only when every part agent is marked. Otherwise they go one at a time,
      and so do their resumes, routed fixes and retries; the result's `spendNotes` says why ("parts ran one at a time:
      <agent> has no spend ceiling"). Parts on the project's default agent count as unmarked.
    - It travels as a model option, `spendCeilingUsd`, set as the thread starts: in USD as a string, as an option's
      value is a string or a boolean. Only marked agents get it, as Cursor passes every option to its SDK.
      ClaudeAdapterV2 makes it the SDK's `maxBudgetUsd`, and provider-acp sends it with each prompt in
      invincible-agent's `_meta["invincible-agent/maxBudgetUsd"]`. No other adapter reads it.
    - A turn on such a thread isn't tried again when it dies (`retry: false`). A new thread would start its ceiling
      afresh, and so might the same one: Claude's count starts with each query, and the adapter opens a new query once
      one has ended, as after a budget stop (inferred, not tested).
    - A part whose turn fails on such a thread stops, its worktree kept. Spend can't tell invincible-agent's ceiling stop
      from a crash: it ends short of the ceiling, starting no request that could cross it. Telling them apart by the
      failure's code would need one more upstream file. The team asks once for such parts, with each one's spend
      against its budget ("Stopped at a spend ceiling, or a turn failed: …"). Adding gives each its budget from the
      split again, and the run's budget as much in all; each part goes on in a new thread of its worktree, and stays
      due one until a new thread opens. A crash costs a question, never money spent unasked.
    - An answer to add is applied once: the write that raises a budget names its step, and a step run again after a
      restart finds its name there and raises nothing.
    - A team turn that fails on such a thread (the planner's, the integrator's, the reviewer's, the delivery's) ends
      the run as that turn's failure always has.
    - **Trade-offs.** Budgets are fixed at the split, so money a party leaves unspent isn't anyone else's: a part that
      needs more asks for it even while a sibling has some left. Claude stops after the request that crosses its
      ceiling, so it can spend up to one request past it; `spendNotes` says by how much ("part-1-1 spent $0.02 past its
      ceiling of $0.31"). Claude's count also starts again with a new query, as after a server restart.
  - Spend is read with `threads.usage(thread)` in a step. It sums the tokens the server keeps for each of the
    thread's turns, and prices them, by the model each turn reports, with the rate table the server's usage page uses.
    No provider records a cost in the thread itself.
  - **List price:** a cost is at list price, or the settings' override where one is set. An override applies only
    when it names the model a turn reports: `threads.usage` doesn't follow the settings' model mappings, as the Usage
    page does. A fixed override can't express an off-peak discount such as DeepSeek's, so at list price a cost may be
    up to 2× what's charged off-peak: an overestimate, the safe side for a budget. The benchmark's dollar totals come
    from the account's balance, not from here.
  - **Unpriced usage:** some tokens can't be priced. Examples are a model the table doesn't list, or tokens a turn
    reports without a model, such as a subagent's (`otherUsage`). They are counted as tokens and marked unpriced, and
    the spend bound doesn't cover them. A part with any unpriced usage shows its cost as unpriced, never as $0, in its
    title, the run's record and the pull request.

- **Stalls.** After the spend, before every turn, the workflow looks at the worker's worktree: a worker that has gone 3
  turns in a row without progress, or a run past its time (`capMinutes`, 240 from its start), stalls. `capMinutes` is
  taken in whole minutes, 1 to 1440 (24 hours), and a value outside that range is held to its nearer end. The time is
  checked before each turn, so a turn already running when it passes finishes first, bounded by its own timeout, and
  the question comes before the next turn.
  - **Progress** is judged on the whole git tree: a commit whose tree the worker hasn't had before, or a change in
    what its checks fail (their exit, or the CI checks failing). Restoring one file while changing another makes a new
    tree, so it's progress; returning to any earlier tree isn't. A check that now passes is progress, and a check's
    first reading isn't.
  - **The workers:** each part, counted across its runs on one attempt (its routed fixes and resumes), while a retry
    starts afresh; and the team's own turns, the planner's, integrator's and reviewer's, counted on the integration.
  - **One question a run** (kind `stall`), with where each worker stands (why, before which turn, its commit, what
    fails) and what the run has cost. A part that stalls ends `stalled`, and once the parts have ended the team asks
    for all of them. Going on starts the run's time again and the stalled workers' counts from none, and stalled parts
    go on, on their own threads, told where they stood. Giving up, no answer, or a second stall ends the run failed.
  - **The PR loop** (`pr-loop.ts`) has the same breaker for its agent, and asks the same way.
  - A person's retry of checks or of a conflict counts nothing as progress: an agent that still makes none stalls.
  - **Upgrading:** the breaker's steps came with `team` 2, `team-part` 3 and `pr-loop` 2, the ceilings with `team`
    3 and `team-part` 4, the default run budget with `team` 4, and the workflow's own pushes (`push`, `push/<n>`) with
    `team` 5 and `pr-loop` 3. A run of an earlier version still going when they're installed doesn't resume, and when they come with a restart (a deploy) its cleanup doesn't
    run either: a server's first load has no list of unfinished runs, so it installs only the new versions, and the
    run's worktrees, and a team's entries in the workflow store, stay until they're removed by hand. End or cancel
    team and PR-loop runs, and let their cleanup finish, before deploying them.

## Crash-safety and isolation

- **Every effect is a step or an agent**, named for its part and round (`part/2/fix/1`), so a restart replays to where
  it was. The git steps can run again safely:
  - a worktree that exists is reused when it is the repository's, on its branch, at its base or past it and clean,
    and refused otherwise;
  - a merge already done is skipped;
  - a merge left half done is aborted and done again.
- **Each part has its own worktree and branch**, and the integration has one more, made one at a time per project in
  the shared `worktrees:<project>` pool (`worktreePool`) alongside the PR loop and the bots. They live under
  `<T3 home>/team/<run>/` and go when the run ends (`onEnd`); the branches stay. Cancelling the run cancels its parts.
  Cleanup never fails the run: what it can't remove, it names in the server's log, and the store's entries go
  whatever.
- **Checks** keep the gate's lock per worktree, and a pool (`team-checks`, 2) bounds how many suites run at once on the
  zone. A cancel frees both places, the worktree's lock and the pool's, before the cancelled command has exited. For that
  long, a run started at once on the same worktree can overlap it, and the zone can run more suites than the pool's
  bound. Each team run checks in worktrees of its own, which keeps the first out of its path.

## What is reused, and what is new

- **Reused:**
  - the worktree lib, given a commit as the base beside a branch;
  - the checks' run, classification and certification, and the gate, with an entry that runs the checks once, without
    its fix loop and its question;
  - the PR loop's briefs, branch names and pull-request checks (`lib/loop.mjs`), and its delivery (into
    `lib/deliver.mjs`);
  - the engine's `invoke`, `agent`, `ask` and `within`.
- **New:**
  - `team.ts` and `lib/team-part.ts`;
  - `lib/team.mjs`, the logic `node --test` reaches: the plan's checks, the scopes, the routing, the budgets, the
    briefs and the pull request's body;
  - `lib/spend.mjs`, the spend checks, and a hook before each turn in the gate and the delivery that runs them;
  - `lib/stall.mjs` and `lib/breaker.mjs`, the stall breaker, which the PR loop shares, on the same hook;
  - the engine's thread-usage read;
  - push's three question kinds.

## Limits

- **A task splits only by files.** Work that changes the same files everywhere, or whose shared shape can't be fixed
  before it is written, runs as one part and gains nothing.
- **Contracts are fixed before the parts start.** A part that needs one changed says so, and the integrator changes it;
  the other parts aren't told while they run.
- **Routing a failure is the integrator's judgment.** Only the next run of the checks tests it.
- **A part's test command is the planner's,** and runs as the server's user, as the agents' work does. The integrated
  head is checked with the operator's `command`, so a part's own tests can't pass the team's gate alone.
- **A checks timeout asks a person at once,** as the gate does: checks that can't finish are broken, not routed,
  even when the code is the cause (a test that hangs).
- **Parts aren't isolated from each other:** their worktrees are of one repository, under one user, so a part could
  reach another's. Scopes, checked after each turn, are the guard, not the file system.
- **After the pull request opens,** CI and review fixes are the integrator's, in the integration worktree, as the PR
  loop's agent makes them; they aren't routed to the parts.
- **N agents, a planner and an integrator cost more than one agent.** The measurement decides where that pays.
- **Spend binds between turns, inside one only on a thread with a ceiling, and only where turns can be priced.** A part
  whose model the rate table doesn't list, or whose provider reports no tokens, is bounded by its time. A stall binds between turns too: a turn
  running past the run's time ends at its own timeout.
- **Codex is kept out by its instance's id, at best effort:** an instance whose id starts with `codex` is refused, since
  a workflow can't read an instance's driver; one named otherwise isn't caught, so zones that don't enable Codex are
  the real bound.
- **Any run may continue any thread:** the engine checks no thread's owner, which a routed fix relies on to continue a
  part's thread from a run of its own. Restricting that is the engine's to decide, not the team's.
- **One repository and one base.** All the agents run on the zone, so its machine bounds N.
- **A base rewritten under a run fails it loudly.** If `<base>` is force-pushed while a run works, even a one-part run,
  its head no longer holds the base it started from, and it ends failed ("the integration dropped the parts' base")
  rather than delivering on a history that changed under it.

## Measuring it

The measurement uses tasks the team is for. Each combines 3 or 4 related merged pull requests from the owner's
repositories into one feature, replayed from the parent of the first, as the baseline replays one (`fork/baseline/`):

- the statement names the interfaces their tests call, but not the code;
- nothing of the later history is in reach;
- the hidden check is the union of their tests, run walled on the result.

Three arms run on the same model and the same total budget:

- **A**, the team with N agents (`integration: "agent"`, `deliver: "branch"`);
- **B**, one agent on the whole task (the baseline's runner, with the PR loop's brief);
- **C**, N agents and a plain `git merge`, nothing integrated (`integration: "merge"`, `deliver: "branch"`).

For each arm:

- the hidden check's pass rate on the combined result;
- wall time;
- cost, counting every agent's, the planner's and the integrator's;
- interventions;
- conflicts resolved;
- for A and C, the plan's quality, from `team.jsonl`.

The run's line in `team.jsonl` holds what the harness needs from the workflow. The cost of record is the agents' own, as
in the baseline.
