# Research: a contest between two changes

Two candidates change a project, each is measured against the project unchanged, and the result says which is better, or
that neither is. This is being built in steps: the `rival` workflow runs a contest between two patches that ship with the
fork, `dreamstack` runs several in a row, and `dreamstack-nightly` does that every night. No agent takes part yet. The decisions behind it are in
[ADR 8](../adr/0008-research-evidence.md) and [ADR 9](../adr/0009-research-campaigns.md).

## What works today

Measured on 26 Dec 2026 at `584f38404`, on a MacBook (macOS, arm64) with Node 26.14.0, against a server of its own with a
scratch home. Only what a row says was run was run.

| Capability                              | State                    | What was seen                                                                                                                                                               |
| --------------------------------------- | ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Workflows on                            | Works                    | `"workflowsEnabled": true` in the home's `userdata/settings.json`, or Settings                                                                                              |
| A definition in `lib/`                  | Works                    | Registered once with the one that imports it; every import resolved from the workflows folder, with no source checkout there                                                |
| One run for a key                       | Works                    | The same key gave the same run id, a new key a new one. **The same key with other input also gave the first run, without a word**                                           |
| A crash                                 | Works                    | The server was killed while a child run waited. Both runs finished after its restart, and each step had run once                                                            |
| Refusing an unknown field               | Possible, with care      | A plain `Schema.Struct` drops the field in silence. In a scratch definition, a struct that keeps the rest, with a check on it, refused the run and still got its Start form |
| A schedule                              | Works, by its code       | `daily` uses the machine's timezone (Europe/Copenhagen here) and has no setting for another. It skips a time missed by more than 10 minutes. Not run                        |
| Worktrees on this machine               | Works                    | The existing tests, with real git (`worktree.test.ts`, `crew.test.ts`). Edits are apart, the repository is shared                                                           |
| A worker that can't reach the evaluator | **Missing**              | Docker has no daemon here. Kata on Ultra is off (`HOST_HARDENED` is false). `runChecks` runs as the server's user                                                           |
| A clean worker for a rerun              | **Missing**              | As above. A rerun on this machine is a new process and a new copy, not a new machine                                                                                        |
| Spend held before a turn                | Partly, by its code      | A run's spend is read before each turn. Only Claude, and invincible-agent through ACP, can hold a ceiling during one ([TEAM.md](TEAM.md)). No paid turn was run             |
| Spend known afterwards                  | Partly, by its code      | A thread that can't be read, or a model with no price, counts as unpriced, never as free                                                                                    |
| Rivals that share no notes              | **Missing**, by its code | Every thread in a project is given that project's memory, and any of them can add to it (`projectMemory.ts`), so one candidate's note would reach the other                 |

So a request's `mode` takes only `fixture`: patches that ship with the fork, run by the fork's own tool. A mode that runs an agent's
code stays off until a worker that can't reach the evaluator is proven. Nothing else depends on it.

## A request

`lib/research.ts` holds the schema a Start form is made from, `lib/evidence.mjs` the check itself:

```json
{
  "project": "/absolute/path/to/fixture",
  "baseCommit": "0123456789abcdef0123456789abcdef01234567",
  "task": "Reduce query latency while preserving every ordered result.",
  "adapter": "fixture-v1",
  "mode": "fixture",
  "policy": "pilot-v1",
  "seed": 41,
  "candidateCount": 2
}
```

The project must be a repository's own folder under a configured root, and `baseCommit` a full commit id it already
holds. It must be the evaluator's own project too, as its checks run that project's code: for `fixture-v1`, the commit
that `fixture.mjs --out` makes, and for `omnid-v1` see below. A branch, a tag's id, a commit that would have to be fetched, an unknown field and an
evaluator that isn't installed are each refused, with the reason.

Use a new key for a new request: see "One run for a key" above.

## Start one

It's off until you set it up. No release installs `rival.ts`.

1. Copy `fork/workflows/rival.ts` into the `workflows` folder of the server's home. `lib/` is there already.
2. Write `research.json` in that home, which only you may be able to change (`chmod 600`). `roots` are the folders a
   project may be in, `tools` is `fork/research` in a checkout of the fork:

   ```json
   { "roots": ["/Users/me/research"], "tools": "/Users/me/invincible/fork/research" }
   ```

3. Make the project, `node fork/research/fixture.mjs --out /Users/me/research/fixture`, and start a run with the path and
   commit it prints, in the Workflows view or with `invapp workflow start rival --key <key> --input '<request>'`. The
   view's form lists only projects the app has: run `invapp project add /Users/me/research/fixture` first, or paste the
   request under **Edit as JSON**.

A request it can't take ends the run at once, with the reason. Otherwise each candidate gets a worktree and a branch of
its own from `baseCommit`, and must leave a commit there, with nothing uncommitted, in plain files the adapter lets it
change. One that doesn't, or whose turn failed, is out with its reason and is never run. The other is still judged.

The evaluator is a process of its own, with copies made from the base and the saved patches. If it crashes, hangs or
gives an answer that doesn't fit, there is no verdict. A contest still going after two hours ends as `timed_out`, and a
restart gives it no more time. It ends that way too when the server was down for so long that a candidate's turn ran out:
that isn't the candidate's failure. One contest goes at a time on a server, and the next waits, as two would slow each other.

The run ends with the winner, whether it stands, the reasons, and `evidence`, the folder its report is in:
`<home>/research/<run id>/`. That stays until you delete it. A cancelled or failed run leaves a report of what it had.
Afterwards the worktrees go, unless one has work nobody committed, and a branch stays only if it has a commit. Nothing is
merged, pushed or opened. The times of `fixture-v1` are made up, as in the command below without `--measured`, so a win there shows
that the contest works, not that a patch is fast.

A server that restarts during a step runs that step again. Cancelling takes a few seconds: what the contest started is
stopped first.

To turn it off, remove `research.json`: a new request then ends at once and says why. To take it out, remove `rival.ts`
too, `dreamstack.ts` and `dreamstack-nightly.ts`. Neither needs a restart, a contest already going finishes, and the reports stay. The server never puts `rival.ts`
back, nor changes your copy, so copy it again after an update.

## How a contest is judged

`lib/rival.mjs` decides, by the policy `pilot-v1`:

1. The baseline must pass its own checks and give every right answer. Otherwise there is no verdict.
2. A candidate that fails the project's checks, changes a file it may not, or gets one answer wrong in one pass is out,
   however fast. An answer is wrong when it is missing, given twice, has another number of results, or differs in its
   first ten, their order included.
3. A round, time or check that is missing for the baseline, or for a candidate still in, means no verdict. So does a
   baseline whose p95 varies by more than 5% over the five rounds.
4. A candidate qualifies by a p95 at least 15% under the baseline's of the same round, in four rounds of five, and a
   peak memory of at most 105% of it in every round.
5. When both qualify, the lower median p95 wins, unless they are within 5% of each other: a tie. When none does, the
   baseline stays.

A win is `provisional` until a fresh run of the same contest agrees. If that run has any other outcome, the result is
`inconclusive`, and both runs are kept. If it couldn't tell, the win stays provisional.

## Run it again

A win is one run's word. `fork/research/rerun.mjs` checks a finished run without a server or a model:

```sh
node fork/research/rerun.mjs --manifest <run>/manifest.json --verify-only   # its files and versions; launches nothing
node fork/research/rerun.mjs --manifest <run>/manifest.json --fresh         # makes the project again and measures it
```

A fresh run gets an id and a folder of its own beside the first, which stays as it was, and names it as its parent. Its
`checked/` holds the first run's report again, with what the two came to together.

| Exit | `outcome`                        | Meaning                                                                          |
| ---- | -------------------------------- | -------------------------------------------------------------------------------- |
| 0    | `verified`, `agrees`             | The files are sound, or the decision came out the same: a win, a tie, a baseline |
| 1    | `disagrees`                      | It came out differently, so there is no winner                                   |
| 2    | `undecided`, `refused`, `failed` | The new run couldn't tell, the input isn't taken, or something broke             |

It says one line of JSON on stdout, and why on stderr. It refuses a run judged by another version of the evaluator, so use
the release that made it. Another machine or Node is only noted, under `drift`: each round is compared with the
baseline's on the same machine.

`--id ID` names the fresh run, so that whoever started it can look for it.

A run's folder can come from anyone, so nothing in it is believed that can be worked out: not the paths it says a patch
changes, and no command or project path in it is used. Only patches that ship with the fixture are run. A manifest that
was rewritten with matching digests still looks sound to `--verify-only`; that takes a fresh run to notice. An exported
copy has no manifest, so it can't be run again.

Replaying a workflow's trace (`invapp workflow replay`) checks its steps and measures nothing. It never makes a win stand.

## Omnid

`omnid-v1` judges two patches to the search of [Omnid](https://github.com/amiriteorg/omnid), a Rust project, at the commit
`189bc9bb`, by real times. It needs a checkout of it under a root, `cargo` where the server finds it, and
`cargo fetch --locked` in that checkout once: it builds offline, from the project's own lockfile. Start one as above, with
`"adapter": "omnid-v1"` and that commit. It takes about ten minutes, half of them the builds.

- **What is asked:** 100 questions of an index of 10,000 made-up pages, of twelve kinds, from outside the process that
  answers. Ten passes warm up, then 100 are timed. The index is built before that.
- **What is right:** what Omnid answered at that commit, kept in `fork/research/omnid/queries.jsonl`. All a reader is shown
  counts, for each of the 20 results: titles, passages and addresses, and the counts, also when nothing is found. `omnid.test.ts` makes the pages again without
  Omnid's code, and checks that each answer holds what was asked for and none is short. It works out the order itself only
  for the four questions where a page's score is its liveness; for the rest it is Omnid's word.
- **What it was shown to catch:** a patch that answers nothing to three words, and one that turns ties round. Both pass
  Omnid's own tests, and both lose.
- **What it was shown to find:** `fewer-stems`, which stems only the words of a page that can be the question's. It won over
  the first of those, and a fresh run agreed: p95 went from 2.07 ms to 1.45 ms, then from 2.07 ms to 1.44 ms. The pages are
  made up, of 64 plain words, so real ones may gain more or less, and a patch that is wrong only for others isn't caught: this
  one was, for letters like "ʀ", until a review found it.
- **Held out:** 30 of the questions are marked so, for an agent that is given the other 70. They are in a public
  repository, so for a live contest they have to be others.

The baseline's p95 may vary by 5% at most. On one MacBook it varied by 13% to 62% in the first four runs, most beside other
work, and by 0.2% to 1.0% in the next five, at night. Its load was no lower then, so why isn't known. A contest that varies too
much is inconclusive, never a win: run it again when that happens.

To run one again by hand, say where the checkout is: `rerun.mjs --manifest … --fresh --project /Users/me/research/omnid`. Only
the base commit is taken from it. A campaign does that by itself.

## Several in a row

A campaign is up to ten contests on one project, one after another. Each win, tie or baseline is run again at once, so by
the end it stands, or it doesn't. Copy `dreamstack.ts` into the `workflows` folder too, beside `rival.ts` or without it, and
start one in the Workflows view or with `invapp workflow start dreamstack --key <key> --input '<request>'`:

```json
{
  "campaign": "first-night",
  "project": "/Users/me/research/fixture",
  "baseCommit": "0123456789abcdef0123456789abcdef01234567",
  "adapter": "fixture-v1",
  "mode": "fixture",
  "policy": "pilot-v1",
  "tasks": [
    {
      "id": "latency",
      "task": "Reduce query latency while preserving every ordered result.",
      "seed": 41
    },
    { "id": "latency-again", "task": "The same, timed in another order.", "seed": 42 }
  ],
  "onFailure": "continue"
}
```

The list of workflows has `dreamstack-contest` too. That is a campaign's own, and refuses anyone else: by hand, start
`rival`.

It has eight hours from its start, and a contest with its fresh run two of them. A restart moves neither. A contest that
couldn't fit in what is left isn't begun. Its result begins with a `summary`, a line a task, and then says of each:

| `state`     | Meaning                                                                                       |
| ----------- | --------------------------------------------------------------------------------------------- |
| `measured`  | The contest finished: see `winner`, `standing` and `reasons`. No winner is a result too       |
| `timed_out` | Its two hours were up. One that was paused, or never answered, is cancelled then              |
| `failed`    | It ended itself, with the reason, as when `research.json` is gone                             |
| `cancelled` | A person ended that contest                                                                   |
| `deferred`  | It never began: no time left, another campaign's contest still open, or `"onFailure": "stop"` |

Only `measured` tasks were measured. After one that failed, was cancelled or ran out of time, `"continue"` goes on to the
next, and `"stop"` defers the rest. `review` says when a person has to look: a fresh run that a restart, a cancel or its
time cut short is never begun a second time by itself. The win stays `provisional`, and you can run `rerun.mjs` as above.

Two campaigns at once take turns, a task each. When one is cancelled, the other waits until its contest has stopped, then
goes on with all its tasks. A campaign that is paused keeps its
place, as its contest may still be going: resume or cancel it, or any other campaign defers all it has left.

Paid work is off: no mode calls a model, so a campaign's `cost` is null. The accounting for it is there and tested. The
most a contest may cost is held before it starts, each thread is counted once, and a cost nobody can tell keeps what was
held and stops more paid work. It needs limits in `research.json`, in the currency's smallest unit, with what a dollar
is worth in 1/10,000. Without them paid work is refused:

```json
{ "budget": { "currency": "EUR", "nightMinor": 500, "monthMinor": 10000, "perUsdBp": 9000 } }
```

A night runs from noon to noon by the server's clock and counts in the month it began in.

## Roles

No agent takes part yet. When one does, it gets one role, for one candidate, in one run. `lib/foundry.mjs` decides which
model gets it, from a list the owner writes:

| Role          | Is given               | Gives back                              | Must be held to                                      |
| ------------- | ---------------------- | --------------------------------------- | ---------------------------------------------------- |
| `planner`     | Task, examples, limits | A hypothesis, its effect, when it fails | Apart from the evaluator, no shared notes, read only |
| `implementer` | Task, one plan, limits | A commit and what its tests said        | The same, but it can change its own checkout         |
| `critic`      | Task, patch, checks    | An input the patch gets wrong           | The same as the planner. It gives no score           |

The evaluator is code, and can't be a role. A role goes to the first model, by its id, that is there, fits the budget and
**can be held to all of it by the server, not only by its instructions**. No agent has been shown to be, so today every role
goes to nobody, with the reason. `HOLDS` in that file is where one is let in, with the run that showed it.

A model asked for by name is replaced only when the request allows that, and the assignment says so. An assignment ends
with its run or its time, and a brief refuses anything of the other candidate's. Nothing starts an agent from it yet.

## Every night

`dreamstack-nightly.ts` starts a campaign at 23:00 by the server's clock and leaves its report in the run's `summary`:
what held up first, then ties, then the rest, how long it took, what it cost, and one thing to do next. It sends nothing
to anyone.

Copy it beside `dreamstack.ts`, which it needs. It starts nothing until you put a campaign in the store, as above and
switched on:

```sh
invapp workflow store set dreamstack/nightly '{ "enabled": true, "timezone": "Europe/Copenhagen", "until": "2027-01-31", "campaign": { … } }'
```

`timezone` is the one you expect the server's clock to be in: on another, nothing starts. `until` is the last night it may
start, so that a campaign you forgot doesn't go on for good. A setup that doesn't fit ends that night's run at once, as
`stopped`, with the reason. With none, or one switched off, the run is `skipped`, which the list leaves out.

- **To turn it off**, set the same with `"enabled": false`. A contest already going finishes, and no other begins. To end
  that one too, cancel the night's run. Another campaign put in its place turns off tonight's in the same way.
- **A campaign has one night a day,** whatever its schedule or tasks are changed to in between. To run it again the same
  night, start `dreamstack` by hand.
- **A server that is down at 23:00** still starts it when it's back within ten minutes. Later than that, the night is
  skipped. One that goes down during the night goes on where it was. The night is over eight hours after 23:00, however
  late it began: what doesn't fit by then is deferred.
- **For another time**, change `T3.daily("23:00")` in your copy.

## Try it

It needs git and Node, and `python3` to read a contestant's memory. Nothing leaves the machine.

```sh
node fork/research/fixture.mjs --out /tmp/fixture                # the project alone, with its path and commit
node fork/research/fixture.mjs --contest /tmp/contest            # real answers, made-up times
node fork/research/fixture.mjs --contest /tmp/timed --measured   # real times, about ten seconds
```

By default A skips queries of several words and B is right. A passes the project's own tests, which ask for one word at a
time, and loses. `--a` and `--b` take `fast-correct`, `skipped-query` or `equal-speed`. The verdict, the measurements and
both patches are in `run/` under the folder you named, with a report: `index.html` opens offline, `summary.md` is short
enough to post.

To give a run to others, copy it out. The copy leaves out threads, keys and anything shaped like a secret, and both
patches unless you add `--patches`:

```sh
node fork/research/fixture.mjs --export /tmp/contest/run --to /tmp/report
```

The report is made again from the run's files as they are now. If one is gone or altered, or the run never finished, it
says so first, backs no verdict, and the command exits 1. Rounds are listed by their p95: each query's own time isn't kept.
A patch is copied as it is, so read it before you share it.

Four measured contests on the MacBook of the table above, at a load of about 5: the baseline's p95 varied by 0.6%, 2.8%
and 3.6% in three, and B won each. It varied by 22% in the first, which was inconclusive. Run again when that happens. The
limit isn't there to be raised.

The fixture runs its own patches as you, with nothing to keep them from the evaluator. Don't put anyone else's in it.
