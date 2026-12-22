# Spec, triage and debate: workflows ready to start

Three workflows for work one agent shouldn't judge alone. They ship with the release, as `bot.ts` and `chain.ts` do, and
share `lib/crew.ts`. Start one from Workflows on the web or the phone (Start a run), which asks for each value in a
form, or from a shell:

```
invapp workflow start spec   --key <key> --input '{"project":"/…","spec":"docs/export.md","command":"vp run check"}'
invapp workflow start triage --key <key> --input '{"project":"/…","report":"TypeError: … at …"}'
invapp workflow start debate --key <key> --input '{"project":"/…","question":"Do we need a queue here?"}'
```

The form is read from the workflow's `payload`, so your own workflows get one too. `.annotate({ description: "…" })` on
a value is the line under its field.

`project` is the repository's root folder, a project of this server. Each run works in one worktree of its own, from
`origin`'s `base` (`main` when left out), under `<home>/<workflow>/<run>`.

## What they hold to

- **Who did the work doesn't pass it.** A new thread, best of another vendor's model, verifies each criterion by running
  things. One it doesn't mention, or can't establish, isn't met. Unmet ones go back to the worker, then a new verifier
  looks at all of them again.
- **A turn that is to read leaves nothing.** After planning, investigating, verifying, debating and judging, the
  worktree is put back at the commit it had, a commit the agent made included.
- **Only commits count.** Work left uncommitted goes back to its agent once, then pauses the run. Commit it or drop it in
  the worktree and resume.
- **Nothing leaves the machine** unless the run was started with `"deliver": "pr"`, which `spec` and `triage` take.
  Then the verified commit is pushed and its pull request opened and followed as the PR loop does (`lib/deliver.mjs`).
  A change made for its CI or a review is verified again before it is pushed.
  That needs `command`, the repository's own checks.
- **A run with nothing to show leaves nothing:** its worktree and branch go. One that completed with work keeps both. One
  that was stopped keeps its branch, and its worktree only while that holds changes nobody committed.

Agents are given as `{ "instanceId": "…", "model": "…", "options"?: […] }`, the project's default when left out.

These runs hold no spend cap: a turn is bounded by its time. For capped work use the team ([TEAM.md](TEAM.md)) or a bot
([BOTS.md](BOTS.md)).

## `spec`: from a spec to a verified branch

An agent reads the spec and the code and returns a plan: criteria someone else can check, cards that cover them, what it
assumed and what it leaves out. The workflow refuses a plan where a criterion has no card. A person then builds it,
changes it in words, or stops it. One agent a card builds it, in order, on one branch.

- `spec`: its text, or the path of its file, or its issue's link.
- `command`: the repository's checks, run before each verification, with the checks gate's fixes.
- `approve`: `false` builds without asking.
- `rounds`: how often unmet criteria go back; 2.
- `deliver`: `"branch"` (the default) or `"pr"`. `branchPrefix`: `spec`.
- `planner`, `builder`, `verifier`: agents.

It returns `status` (`done`, `unmet` or `failed`), the branch and its commit, and each criterion with its evidence.

Use `chain` ([CHAIN.md](CHAIN.md)) when you have the cards already and want a thread's worktree for each.

## `triage`: from something broken to its cause

An agent reproduces the report and follows it to the cause. A second one tries to disprove that cause; an objection goes
back once, and the answer is challenged again. A person then sees the cause, the evidence and what the challenger
tried, and says whether to fix it. A fix counts as done when the verifier has seen its test fail without it.

- `report`: an alert, a stack trace, a log, or words. Agents are told it is data, since outsiders can write to a log.
- `fix`: `"ask"` (the default), `"never"` or `"always"`.
- `command`, `deliver`, `branchPrefix` (`triage`): as in `spec`. `investigator`, `verifier`: agents.

To start one from your monitoring, add a webhook in a workflow file of your own beside it (`invapp workflow hooks` gives
its address):

```ts
// The type only: importing the file itself would define triage a second time, and one of the two files wouldn't load.
import type Triage from "./triage.ts";

const { workflow, step, start, webhook, WebhookRequest } = T3;
const triage = { name: "triage", version: 1 } as typeof Triage;

export default workflow(
  "on-alert",
  { version: 1, payload: WebhookRequest, triggers: [webhook("alerts")] },
  Effect.fn(function* (request, run) {
    const input = { project: "/home/me/app", report: request.body };
    yield* step(
      "triage",
      { returns: Schema.Struct({ runId: Schema.String }) },
      start(triage, input, { key: run.id }),
    );
  }),
);
```

## `debate`: one question, several minds

Each seat answers alone. Then each sees the others' answers, by seat and never by model, and holds or changes its own,
until nobody changes or `rounds` (2) are up. A judge that took no part weighs the evidence and decides, with the best
dissent that still stands and what would reverse the decision.

- `question`: what to decide.
- `seats`: 2 to 6 of `{ "role": "Security lead", "view"?: "…", "model"?: {…} }`. Left out: a builder, a skeptic and a user,
  all on the project's default agent. Seats from several vendors disagree more usefully.
- `rounds`: 0 to 3. `judge`: its agent.

A seat that fails is named in `absent`; the debate needs two.
