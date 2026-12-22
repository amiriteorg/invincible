// From a spec to a verified branch, or a pull request (CREW.md): an agent plans it as cards with acceptance criteria, a
// person approves the plan, one agent a card builds it, and an agent that built none of it verifies every criterion.
//   invapp workflow start spec --key <key> --input '{"project":"/…","spec":"…","command":"vp run check"}'
import * as NodePath from "node:path";

import {
  committed,
  Criterion,
  finishWork,
  Lines,
  makeTree,
  Model,
  Project,
  putBack,
  seatIn,
  Text,
  tidyUp,
  Work,
} from "./lib/crew.ts";
import { branchName } from "./lib/loop.mjs";
import {
  planProblems,
  planText,
  specBody,
  specCardBrief,
  specPlanBrief,
  specReplanBrief,
  specReviseBrief,
  specTask,
  specTitle,
} from "./lib/spec.mjs";

const { workflow, agent, ask, stop, title } = T3;

// Each description is what the Start run form says under the field.
const SpecPayload = Schema.Struct({
  project: Project.annotate({
    description: "The repository to work in. Its remote is origin.",
  }),
  spec: Text.annotate({
    description: "What to build: the spec itself, the path of its file, or a link to its issue.",
  }),
  command: Schema.optional(
    Text.annotate({
      description:
        "The repository's own checks, run before each verification. A pull request needs them.",
    }),
  ),
  approve: Schema.optional(
    Schema.Boolean.annotate({ description: "Whether you approve the plan first. Yes by default." }),
  ),
  deliver: Schema.optional(
    Schema.Literals(["branch", "pr"]).annotate({
      description:
        "A local branch by default. Choose pr to open a pull request once every criterion is met.",
    }),
  ),
  planner: Schema.optional(Model.annotate({ description: "Plans the work." })),
  builder: Schema.optional(Model.annotate({ description: "Builds each card." })),
  verifier: Schema.optional(
    Model.annotate({
      description: "Checks every criterion. Best from another vendor than the builder.",
    }),
  ),
  rounds: Schema.optional(
    Schema.Number.check(
      Schema.isInt(),
      Schema.isGreaterThanOrEqualTo(0),
      Schema.isLessThan(6),
    ).annotate({
      description: "How often unmet criteria go back to the agent, 0 to 5. 2 by default.",
    }),
  ),
  base: Schema.optional(
    Schema.String.annotate({ description: "The branch to start from. main by default." }),
  ),
  branchPrefix: Schema.optional(
    Schema.String.annotate({ description: "How the new branch's name starts. spec by default." }),
  ),
});

const Plan = Schema.Struct({
  title: Text,
  summary: Text,
  criteria: Schema.Array(Criterion),
  cards: Schema.Array(Schema.Struct({ title: Text, task: Text, criteria: Lines })),
  assumptions: Lines,
  leftOut: Lines,
});

// Beside the workflows folder, not in it: a change there reloads them.
const HOME = NodePath.join(import.meta.dirname, "..");
const treeOf = (payload: typeof SpecPayload.Type, runId: string) => ({
  project: payload.project,
  path: NodePath.join(HOME, "spec", runId),
  branch: branchName(payload.branchPrefix ?? "spec", runId),
  base: payload.base ?? "main",
});

export default workflow(
  "spec",
  {
    version: 1,
    payload: SpecPayload,
    returns: Work,
    asks: {
      plan: "Plans to approve",
      checks: "Checks that failed or couldn't run",
      merge: "Pull requests ready to merge",
    },
    onEnd: (payload, end) => tidyUp(treeOf(payload, end.id), end.outcome),
  },
  Effect.fn(function* (payload, run) {
    yield* title(specTitle(payload.spec));
    if (payload.deliver === "pr" && payload.command === undefined) {
      return yield* stop('deliver "pr" needs `command`, the repository\'s own checks');
    }
    const tree = treeOf(payload, run.id);
    const start = yield* makeTree(tree);

    const planned = yield* agent("plan", {
      ...seatIn(tree, "Plan", payload.planner),
      brief: specPlanBrief({ spec: payload.spec }),
      returns: Plan,
      timeout: "1 hour",
    });
    yield* putBack("plan/tree", tree, start);
    let plan = planned.value;
    // Asked of the planner again, in its own thread: once for a plan that doesn't hold together, else for a person.
    const again = Effect.fn(function* (name: string, brief: string) {
      const { value } = yield* agent(name, {
        thread: planned.thread,
        brief,
        returns: Plan,
        timeout: "1 hour",
      });
      yield* putBack(`${name}/tree`, tree, start);
      return value;
    });
    for (let n = 1; ; n += 1) {
      if (planProblems(plan).length > 0) {
        plan = yield* again(`plan/${n}/fix`, specReplanBrief({ problems: planProblems(plan) }));
        const left = planProblems(plan);
        if (left.length > 0) return yield* stop(`the plan can't be built: ${left.join("; ")}`);
      }
      yield* title(specTitle(payload.spec, plan));
      if (payload.approve === false) break;
      const answer = yield* ask(`approve/${n}`, {
        kind: "plan",
        title: `Build this plan? ${plan.title}, ${plan.cards.length} card${plan.cards.length === 1 ? "" : "s"}`,
        choices: [
          { value: "build" },
          { value: "change it", description: "Say what to change", requireReason: true },
          { value: "stop" },
        ],
        data: { body: planText(plan), plan },
        timeout: "7 days",
      });
      if (Option.isNone(answer)) return yield* stop("nobody approved the plan in 7 days");
      if (answer.value.choice === "build") break;
      if (answer.value.choice === "stop") return yield* stop("the plan wasn't approved");
      plan = yield* again(
        `plan/${n}/change`,
        specReviseBrief({ reason: answer.value.reason ?? "" }),
      );
    }

    let head = start;
    let thread = planned.thread;
    for (const [index, card] of plan.cards.entries()) {
      const n = index + 1;
      const built = yield* agent(`card/${n}`, {
        ...seatIn(tree, `${n}. ${card.title}`, payload.builder),
        brief: specCardBrief({ plan, n, branch: tree.branch }),
        timeout: "4 hours",
      });
      thread = built.thread;
      head = yield* committed(`card/${n}`, tree, thread);
    }
    return yield* finishWork(tree, run, {
      task: specTask(payload.spec, plan),
      criteria: plan.criteria,
      start,
      head,
      thread,
      verifier: payload.verifier,
      command: payload.command,
      rounds: payload.rounds ?? 2,
      deliver: payload.deliver ?? "branch",
      body: (criteria) => specBody(plan, criteria),
    });
  }),
);
