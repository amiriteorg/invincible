# Alchemi beside the checks: a finding goes back to whoever brought it in

[Alchemi](https://github.com/amiriteorg/alchemi) reviews commits by static rules, on this machine. It needs no account,
key or model, and sends no source anywhere. A workflow started with `alchemi` has it review each commit its checks run
on, and both have to pass. Only a team's scaffold is [reviewed later](#limits), with the parts' work. A new finding
fails the gate and goes to the agent whose commits brought it in, as its next task. It closes only when the same check
passes on a later commit.

It is the same program CI runs, started as `alchemi gate`. Its own guide is `docs/gate.md` in its repository.

## Turning it on

`checks-gate`, `pr-loop`, `team` and `chain` take `alchemi`. Left out, a run has no step of it and goes as it always
did.

```
invapp workflow start team --key <key> --input '{"project":"/…","task":"…","command":"vp run check","alchemi":{}}'
invapp workflow start chain --key <key> --input '{"project":"/…","cards":[{"task":"…"},{"task":"…"}],"alchemi":{}}'
invapp workflow start checks-gate --key <key> --input '{"thread":{"threadId":"…"},"cwd":"/…","alchemi":{"base":"origin/main"}}'
```

`{}` takes every default:

| Value            | What it does                                                                                                  |
| ---------------- | ------------------------------------------------------------------------------------------------------------- |
| `binary`         | A name on the server's `PATH`, or an absolute path; `alchemi`. One inside the worktree is refused.            |
| `exclude`        | Files and folders it leaves out, such as vendored code.                                                       |
| `advisory`       | Rules it reports without failing, such as `testing.no-import`, which fails a new module that no test imports. |
| `protect`        | Files and folders no repair may change, such as acceptance tests. The base has to have each.                  |
| `accept`         | Findings let through, by id.                                                                                  |
| `largeSnapshot`  | `true` for a repository past 64 MiB of source.                                                                |
| `server`         | The absolute path of an `alchemi serve`'s socket, for reviews to [share the base](#sharing-the-base).         |
| `timeoutMinutes` | How long one review may take, 1 to 60; 10.                                                                    |

These are the operator's, and no agent sets them. The rules are the ones committed at the base, so the work can't loosen
them either.

`checks-gate` takes three more:

- `base`, which it needs: the branch or commit the work started from.
- `owner`: the name its findings carry; `change` when left out.
- `prior`: the `decision` of an earlier run on the same work, for this one to go on from.

It can leave `command` out. Alchemi alone is the gate then, and changes left uncommitted still fail it.

## How a gate goes

1. The command runs, as it always did. The secrets in the work's files are [taken out of its output](#secrets-in-the-output).
2. Alchemi reviews the commit the command saw, in a step of its own (`alchemi/<round>.<attempt>`, or `alchemi` where the
   caller has the rounds). The step's card opens with the decision.
3. When both pass, so does the gate. Otherwise one brief holds what the command failed and what Alchemi found, and goes
   to the thread that did the work.

| Decision | What it means                                                                                     | What follows                                           |
| -------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `passed` | No new finding in the files it reads. Those the base already had never count.                     | The gate passes, if the command did.                   |
| `failed` | A new finding, or a repair it refused.                                                            | The agent is sent it.                                  |
| `broken` | It can't tell: it didn't start, ran past its time, or can't parse a changed file before or after. | A person is asked, as when a command can't run at all. |

An answer for other commits, or one that doesn't match its exit, is `broken` too. An answer that can't be read is never
a pass.

Before the first agent of a `pr-loop`, `team` or `chain`, the step `alchemi/ready` has it review the base alone. A
missing or older `alchemi`, a setting it refuses or a repository past its size ends the run there, before an agent is
paid.

### Sharing the base

Each review reads the whole base first, which is most of its time in a large repository. One `alchemi serve` keeps it
for all of them, so a team's parts don't each pay for it:

```
alchemi serve --socket "$HOME/.alchemi/base/socket"
invapp workflow start team --key <key> --input '{…,"alchemi":{"server":"/Users/me/.alchemi/base/socket"}}'
```

It is the operator's to start, as the server's user: no workflow starts or stops one. `alchemi/ready` is the review that
has it read the base. A decision is the same with it and without. When none listens there, or it is another version, a
review reads the base itself, and its step's card says why.

### What the agent is sent

For each finding: its rule and the rule's digest, its file and line, what the rule saw, what to do, the files to start
with, those that depend on them, and the command that shows it. That command fails now and has to pass on the repair's
commit. A brief lists up to 20, and the others come once those are repaired. The agent needn't have Alchemi, as the gate
runs each check again after its turn.

### What closes a finding

Alchemi reads both commits again. A finding closes when its check failed on the first and passes on the second, and
never because an agent says so. The pair is kept, with the run and the step whose decision shows it.

A repair that only makes the finding go away is refused. The finding comes back with what to restore, by file and line:

- a test deleted, skipped or loosened, or its data or settings changed, when the finding is about a test;
- code moved to where Alchemi can't read it;
- its settings, or a file under `protect`, changed to anything but what the base has.

### Secrets in the output

A finding about a credential names its file, line and rule, never the value. A test can still print it, and the end of
the command's output goes into the run's record and to the agent. So `alchemi redact` reads that output first, on every
run of the command, and of `scaffoldCommand`:

```
src/ui/ui.ts:1:const apiKey = "[credential from src/ui/ui.ts:1]";
```

It knows the values its credential rule reports in the scripts the work changed, committed or not, also when a test
runner cut one short. When it can't read them all, none of the output is kept, and the brief says why.

Of a long output only the last 64 KiB are kept, without the line the cut went through, as part of a secret could be left
in it. When they are all one line, none of it is kept.

### When the attempts are spent

A part of a team ends failed, and its fresh attempt is told where the findings were. Any other gate asks a person, as it
does for a command that still fails, with up to 20 findings in the question's body. When nothing but findings failed,
there is one more answer: **let them through**. It covers the findings the question shows. Any others stay open, go
through another round and come in the next question. The run's record keeps each as let through by a person.

The question's title can go on to a push notification, so it names no finding. It holds counts or, when Alchemi couldn't
decide, its reason in one line, which can name a file. What a pull request says of the checks holds counts alone.

## Who is sent what

Every review of a run is measured from the commit the run started at and goes on from the decision before, so a finding
keeps its id. The run tells Alchemi which commits are whose, and Alchemi says who brought a finding in.

| Work                              | Who answers                                                                                               |
| --------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `checks-gate`                     | `owner`.                                                                                                  |
| `pr-loop`, and a `team` not split | `change`: its one agent.                                                                                  |
| `team`, a part on its own branch  | The part, by its id. What the scaffold brought in isn't the part's.                                       |
| `team`, the parts merged          | Each part for what its commits brought in. The scaffold's and the wiring's go to the integrator.          |
| `chain`                           | `card-<n>`. What an earlier card brought in stays that card's: moved or edited, it doesn't fail this one. |

- **A team** routes a finding to the owner it names, with no turn of the integrator's to decide that. The part repairs
  it in its own worktree, its command and Alchemi run there again, and it is merged again. When the part had repaired it
  and the merged branch has it back, it is the integrator's. Once the team delivers, a finding goes to the thread that
  makes the delivery's changes, whoever it names.
- **The base branch's own later commits** aren't the run's: what a delivery takes in from it fails nothing.
- **A chain** starts a card only from a commit that passed. With `stack: false`, each card is measured from its own
  start.

### What holds a team to its plan

A team that is split hands Alchemi its plan too: who writes which files, and which tests are whose. None of the plan's
prose goes along. Three more rules hold the parts to it:

| Rule                      | What fails                                                                                                                                                 | Who is sent it                                                                                           |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `parts.private-import`    | An import of another part's file that no contract names. What the scaffold wrote is open to every part, and so is a file that others imported at the base. | The part that wrote the import.                                                                          |
| `parts.open-stub`         | Code that still says it isn't implemented, as the scaffold's stubs do.                                                                                     | The part that has to write that file. For one no part has to write, the integrator, once all are merged. |
| `parts.untested-contract` | A contract that no test of its own part runs, or that each one replaces with a stand-in.                                                                   | The part that owns it.                                                                                   |

- **What others have still to write fails nobody.** A part passes with it, and its card says how much is left to other
  parts.
- **The whole can show more than the parts did.** An import of a file that is only on another part's branch leads
  nowhere until both are merged. It goes to its part then, as every finding on the whole does. It closes once the part
  no longer has that import, and not because the part's own branch lacks the file.
- **Each rule can be wrong.** Alchemi publishes how often each was, on projects it wasn't tuned on (`docs/arena.md` in
  its repository). `"advisory": ["parts.open-stub"]` has one report without failing.
- **A file can stay private after the run.** `alchemi rules boundary` makes a rule of the repository from the findings a
  person picks.

## What the run keeps

- **On the run's card:** `alchemi`, the outcome as text. It has the last decision on each part, card or whole, with its
  commit and how many of the changed files it read, then what closed, what is open, what a person let through and what
  is advisory.
- **In its result:** `evidence`, a pair for each finding closed: where its check failed (commit, file and line), where
  it passed, and the run and step to open. A finding that came back has none. `checks-gate` also returns `decision`, to
  give a later run as `prior`.
- **In its steps:** each decision whole.
- **In `checks-gate.jsonl` and `team.jsonl`:** `alchemi`, with the last decision and how many findings are open, let
  through and closed.

None of these holds a value from the source, and [what a command printed](#secrets-in-the-output) is kept without the
credentials Alchemi knows.

## Limits

- **It reads the code and runs none of it.** How the code behaves is for `command` to show.
- **A pass covers the files it reads.** The outcome says how many of the changed ones that was.
- **A team's scaffold is first reviewed once the parts are merged.** Its stubs aren't implemented and no test imports
  them yet, which is what two of the rules fail. Until then its only gate is `scaffoldCommand`.
- **A repaired secret is still in the branch's history.** The finding closes when the code no longer has it, so rotate
  it.
- **Only what its rule reports leaves the output:** string literals of JavaScript and TypeScript under a name such as
  `apiKey`. A secret in Python, in a file the work didn't change or in another encoding stays in it, and what an agent
  writes in its own thread is not cleaned.
- **`prior` belongs to one base.** Work that moved to another base starts without it.
- **A project routed to its microVM is refused,** as its checks are, until they run in the VM
  ([ADR 5](../adr/0005-vm-route.md)). There, a person or an agent can already have Alchemi run the project's code, where
  root allows for it (`scratch` in [`vm.conf`](../ultra/vm/vm.conf.example)).
- **It holds against what an agent commits, not against its account.** An agent runs as the server's user, so it could
  reach a binary, a socket or a record outside its worktree.
- **Bots, `spec`, `triage` and `debate` don't take it.** `spec` and `triage` run their checks through the same gate, so
  they could.
