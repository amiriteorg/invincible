// From a report of something broken to its cause, and a tested fix when a person asks for one (CREW.md). A second agent
// tries to disprove the cause before anyone sees it, and verifies the fix's test fails without the fix.
//   invapp workflow start triage --key <key> --input '{"project":"/…","report":"TypeError: … at …"}'
import * as NodePath from "node:path";

import {
  committed,
  Confidence,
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
  challengeBrief,
  findingsText,
  FIX_CRITERIA,
  investigateBrief,
  reinvestigateBrief,
  triageBody,
  triageFixBrief,
  triageTask,
  triageTitle,
} from "./lib/triage.mjs";

const { workflow, agent, ask, title } = T3;

const TriagePayload = Schema.Struct({
  /** The repository's root folder, a project of this server; its remote is `origin`. */
  project: Project,
  /** What is broken: an alert, a stack trace, a log, a person's words. */
  report: Text,
  /** The repository's own checks, run on a fix. A pull request needs them. */
  command: Schema.optional(Text),
  /** `ask`, the default, asks a person whether to fix it; `never` ends with the cause; `always` doesn't ask. */
  fix: Schema.optional(Schema.Literals(["ask", "never", "always"])),
  base: Schema.optional(Schema.String),
  branchPrefix: Schema.optional(Schema.String),
  deliver: Schema.optional(Schema.Literals(["branch", "pr"])),
  investigator: Schema.optional(Model),
  /** Best another vendor's than the investigator. */
  verifier: Schema.optional(Model),
});

const Findings = Schema.Struct({
  reproduced: Schema.Boolean,
  how: Schema.String,
  cause: Text,
  evidence: Lines,
  since: Schema.String,
  severity: Schema.Literals(["critical", "high", "medium", "low"]),
  confidence: Confidence,
  fix: Schema.String,
  workaround: Schema.String,
});

const TriageResult = Schema.Struct({
  findings: Findings,
  /** Whether the second agent failed to disprove the cause, and what it tried or found. */
  challenge: Schema.Struct({ holds: Schema.Boolean, why: Schema.String }),
  work: Schema.NullOr(Work),
});

const HOME = NodePath.join(import.meta.dirname, "..");
const treeOf = (payload: typeof TriagePayload.Type, runId: string) => ({
  project: payload.project,
  path: NodePath.join(HOME, "triage", runId),
  branch: branchName(payload.branchPrefix ?? "triage", runId),
  base: payload.base ?? "main",
});

export default workflow(
  "triage",
  {
    version: 1,
    payload: TriagePayload,
    returns: TriageResult,
    asks: {
      fix: "Causes found, to fix or not",
      checks: "Checks that failed or couldn't run",
      merge: "Pull requests ready to merge",
    },
    onEnd: (payload, end) => tidyUp(treeOf(payload, end.id), end.outcome),
  },
  Effect.fn(function* (payload, run) {
    yield* title(triageTitle(payload.report));
    if (payload.deliver === "pr" && payload.command === undefined) {
      return yield* T3.stop('deliver "pr" needs `command`, the repository\'s own checks');
    }
    const tree = treeOf(payload, run.id);
    const start = yield* makeTree(tree);
    const { report } = payload;

    const investigated = yield* agent("investigate", {
      ...seatIn(tree, "Investigate", payload.investigator),
      brief: investigateBrief({ report }),
      returns: Findings,
      timeout: "2 hours",
    });
    yield* putBack("investigate/tree", tree, start);
    let findings = investigated.value;
    const challenge = Effect.fn(function* (n: number) {
      const { value } = yield* agent(`challenge/${n}`, {
        ...seatIn(tree, `Challenge the cause, ${n}`, payload.verifier),
        brief: challengeBrief({ report, findings }),
        returns: Schema.Struct({ holds: Schema.Boolean, why: Schema.String }),
        timeout: "1 hour",
      });
      yield* putBack(`challenge/${n}/tree`, tree, start);
      return value;
    });
    let challenged = yield* challenge(1);
    if (!challenged.holds) {
      const again = yield* agent("investigate/again", {
        thread: investigated.thread,
        brief: reinvestigateBrief({ why: challenged.why }),
        returns: Findings,
        timeout: "2 hours",
      });
      yield* putBack("investigate/again/tree", tree, start);
      findings = again.value;
      challenged = yield* challenge(2);
    }
    yield* title(triageTitle(report, findings.severity));

    const found = { findings, challenge: challenged, work: null };
    const fix = payload.fix ?? "ask";
    if (fix === "never") return found;
    if (fix === "ask") {
      const answer = yield* ask("fix-it", {
        kind: "fix",
        title: `${challenged.holds ? "Cause found" : "Cause in doubt"} (${findings.severity}, ${findings.confidence} confidence). Fix it?`,
        choices: [{ value: "fix" }, { value: "leave it" }],
        data: { body: findingsText(findings, challenged), findings },
        timeout: "7 days",
      });
      if (Option.isNone(answer) || answer.value.choice !== "fix") return found;
    }

    const { thread } = investigated;
    yield* agent("fix", {
      thread,
      brief: triageFixBrief({ findings, branch: tree.branch }),
      timeout: "4 hours",
    });
    const head = yield* committed("fix", tree, thread);
    const work = yield* finishWork(tree, run, {
      task: triageTask(report, findings),
      criteria: FIX_CRITERIA,
      start,
      head,
      thread,
      verifier: payload.verifier,
      command: payload.command,
      rounds: 2,
      deliver: payload.deliver ?? "branch",
      body: (criteria) => triageBody(findings, criteria),
    });
    return { ...found, work };
  }),
);
