// What the spec, triage and debate workflows share (CREW.md): one worktree a run, turns that must leave it as it was,
// work that must be committed, and a second agent that verifies the work against criteria before it counts as done.
// It uses the globals a workflow file is handed, so only a workflow imports it; crew.mjs holds the logic.
import * as NodeFS from "node:fs";

import { commitBrief, reworkBrief, unmetOf, verifyBrief } from "./crew.mjs";
import { deliver } from "./deliver.mjs";
import { gate } from "./gate.mjs";
import { repositoryOf } from "./loop.mjs";
import { readTree } from "./run-checks.mjs";
import {
  addWorktree,
  attach,
  currentBranch,
  isEmptyBranch,
  isOnOrigin,
  originOf,
  removeEmptyBranch,
  removeWorktree,
  resetTo,
  worktreePool,
} from "./worktree.mjs";

const { step, agent, within } = T3;

export const Text = Schema.String.check(Schema.isPattern(/\S/));
export const Project = Schema.String.check(Schema.isPattern(/^\//));
export const Lines = Schema.Array(Schema.String);
export const Confidence = Schema.Literals(["low", "medium", "high"]);

/** An agent as `agent` takes it; the project's default when left out. */
export const Model = Schema.Struct({
  instanceId: Schema.String,
  model: Schema.String,
  options: Schema.optional(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        value: Schema.Union([Schema.String, Schema.Boolean]),
      }),
    ),
  ),
});
type Model = typeof Model.Type;

export const Criterion = Schema.Struct({ id: Schema.String, text: Schema.String });
type Criterion = typeof Criterion.Type;

export const Checked = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  met: Schema.Boolean,
  evidence: Schema.String,
});

/** How a run that did work ended. `unmet`: a criterion isn't met. `failed`: the checks or the delivery. */
export const Work = Schema.Struct({
  status: Schema.Literals(["done", "unmet", "failed"]),
  reason: Schema.String,
  branch: Schema.String,
  /** The commit the last checks and verification saw. */
  head: Schema.NullOr(Schema.String),
  pr: Schema.NullOr(Schema.String),
  criteria: Schema.Array(Checked),
});

/** The run's one worktree: its agents work there one after another, so each sees the commits before it. */
export interface Tree {
  readonly project: string;
  readonly path: string;
  readonly branch: string;
  readonly base: string;
}

const failing =
  (what: string) =>
  (error: unknown): string =>
    `${what}: ${String(error)}`;

export const modelOf = (model: Model | undefined) => (model === undefined ? {} : { model });

const workspaceOf = (tree: Tree) => ({
  type: "existing_worktree" as const,
  worktreePath: tree.path,
  branch: tree.branch,
});

/** A new thread in the run's worktree. */
export const seatIn = (tree: Tree, title: string, model: Model | undefined) => ({
  project: tree.project,
  workspace: workspaceOf(tree),
  title,
  ...modelOf(model),
});

/** The worktree made, one at a time a project (worktreePool). Its commit, `base`'s. */
export const makeTree = (tree: Tree) =>
  within(
    worktreePool(tree.project),
    { limit: 1 },
    step(
      "worktree",
      { returns: Schema.String },
      Effect.tryPromise({
        try: async () => {
          await addWorktree({ ...tree, track: false });
          const { head } = await readTree(tree.path);
          if (head === null) throw new Error("it has no commit");
          return head;
        },
        catch: failing("the worktree couldn't be made"),
      }),
    ),
  );

/** After a turn that was to change nothing: the worktree back at `commit`. Whether the turn had changed it. */
export const putBack = (name: string, tree: Tree, commit: string) =>
  step(
    name,
    { returns: Schema.Boolean },
    Effect.tryPromise({
      try: async () => {
        const { head, clean } = await readTree(tree.path);
        if (clean && head === commit && (await currentBranch(tree.path)) === tree.branch) {
          return false;
        }
        await resetTo({ path: tree.path, commit, branch: tree.branch });
        return true;
      },
      catch: failing("the worktree couldn't be put back"),
    }),
  );

/**
 * After a turn that did work: the commit it left on the run's branch. Changes left uncommitted go back to the agent
 * once; if some are still there the run pauses, so nothing is verified or delivered that the branch doesn't hold. The
 * step that pauses looks again when it is resumed, so a person who committed or dropped them there can go on.
 */
export const committed = Effect.fn("crew.committed")(function* (
  name: string,
  tree: Tree,
  thread: WorkflowThread,
) {
  const look = Effect.tryPromise({
    try: async () => {
      const { head, clean } = await readTree(tree.path);
      if (head === null) throw new Error("it has no commit");
      await attach({ path: tree.path, branch: tree.branch, commit: head });
      return { head, clean };
    },
    catch: failing("the worktree couldn't be read"),
  });
  const read = (at: string) =>
    step(at, { returns: Schema.Struct({ head: Schema.String, clean: Schema.Boolean }) }, look);
  const first = yield* read(`${name}/tree`);
  if (first.clean) return first.head;
  yield* agent(`${name}/commit`, { thread, brief: commitBrief(), timeout: "1 hour" });
  const second = yield* read(`${name}/committed`);
  if (second.clean) return second.head;
  return yield* step(
    `${name}/uncommitted`,
    { returns: Schema.String },
    Effect.flatMap(look, ({ head, clean }) =>
      clean ? Effect.succeed(head) : Effect.fail("the agent left changes it didn't commit"),
    ),
  );
});

const Verified = Schema.Struct({
  criteria: Schema.Array(
    Schema.Struct({ id: Schema.String, met: Schema.Boolean, evidence: Schema.String }),
  ),
});

const Repository = Schema.Struct({ host: Schema.String, repository: Schema.String });

/**
 * The work on the run's branch taken to done: the repository's checks (`command`, if given) pass, then a fresh agent
 * that didn't write it verifies every criterion. What it finds unmet goes back to the worker, `rounds` times at most.
 * With `deliver: "pr"` the verified commit is then pushed and its pull request opened (lib/deliver.mjs). A change made
 * for its CI or a review is verified the same way before it is pushed.
 */
export const finishWork = Effect.fn("crew.finishWork")(function* (
  tree: Tree,
  run: { readonly id: string; readonly home?: string | undefined },
  input: {
    readonly task: string;
    readonly criteria: ReadonlyArray<Criterion>;
    readonly start: string;
    readonly head: string;
    readonly thread: WorkflowThread;
    readonly verifier: Model | undefined;
    readonly command: string | undefined;
    readonly rounds: number;
    readonly deliver: "branch" | "pr";
    readonly body: (criteria: ReadonlyArray<typeof Checked.Type>) => string;
  },
) {
  const { thread } = input;
  let head = input.head;
  let criteria: ReadonlyArray<typeof Checked.Type> = input.criteria.map((one) => ({
    ...one,
    met: false,
    evidence: "not verified",
  }));
  const end = (status: (typeof Work.Type)["status"], reason: string, pr: string | null = null) => ({
    status,
    reason,
    branch: tree.branch,
    head,
    pr,
    criteria,
  });
  if (head === input.start) return end("failed", "the agents committed nothing");
  const checks = (prefix: string) =>
    input.command === undefined
      ? Effect.succeed(null)
      : Effect.map(
          gate(
            { thread, cwd: tree.path, command: input.command },
            { runId: run.id, home: run.home, prefix },
          ),
          (gated) => gated.verdict,
        );
  /** A fresh agent's word on every criterion at `head`: those it finds unmet. */
  const verify = Effect.fnUntraced(function* (name: string, title: string) {
    const { value } = yield* agent(name, {
      ...seatIn(tree, title, input.verifier),
      brief: verifyBrief({
        task: input.task,
        criteria: input.criteria,
        base: input.start,
        head,
        command: input.command,
      }),
      returns: Verified,
      timeout: "2 hours",
    });
    yield* putBack(`${name}/tree`, tree, head);
    const verified = unmetOf(input.criteria, value.criteria);
    criteria = verified.criteria;
    return verified.unmet;
  });
  for (let round = 1; ; round += 1) {
    const verdict = yield* checks(`checks/${round}/`);
    if (verdict !== null) {
      if (verdict.status !== "passed" || verdict.head === null) {
        return end("failed", `the checks didn't pass: ${verdict.reason}`);
      }
      head = verdict.head;
    }
    const unmet = yield* verify(`verify/${round}`, `Verify, round ${round}`);
    if (unmet.length === 0) break;
    if (round > input.rounds) {
      return end("unmet", `not met after ${round} verifications: ${unmet.join(", ")}`);
    }
    yield* agent(`rework/${round}`, {
      thread,
      brief: reworkBrief({ criteria: criteria.filter((one) => !one.met) }),
      timeout: "4 hours",
    });
    head = yield* committed(`rework/${round}`, tree, thread);
  }
  if (input.deliver === "branch") return end("done", "");
  const origin = yield* step(
    "origin",
    { returns: Repository },
    Effect.tryPromise({
      try: async () => {
        const named = repositoryOf(await originOf(tree.path));
        if (named === null) throw new Error("its address names no repository on a host");
        return named;
      },
      catch: failing("origin can't be read"),
    }),
  );
  let unmet: ReadonlyArray<string> = [];
  const delivered = yield* deliver(
    {
      project: tree.project,
      branch: tree.branch,
      base: tree.base,
      head,
      thread,
      origin,
      reviewWaitMinutes: 10,
      body: input.body(criteria),
    },
    {
      checks: Effect.fnUntraced(function* (n: number) {
        const verdict = yield* checks(`deliver/${n}/`);
        if (verdict === null)
          return { status: "broken", reason: "there are no checks", head: null };
        if (verdict.status !== "passed" || verdict.head === null || verdict.head === head) {
          return verdict;
        }
        head = verdict.head;
        unmet = yield* verify(`deliver/${n}/verify`, `Verify the change, round ${n}`);
        return unmet.length === 0
          ? verdict
          : {
              status: "failed",
              reason: `a change made for its CI or a review left criteria unmet, and wasn't pushed: ${unmet.join(", ")}`,
              head: null,
            };
      }),
    },
  );
  if (unmet.length > 0) return end("unmet", delivered.reason, delivered.pr);
  head = delivered.head;
  return end(delivered.status === "ready" ? "done" : "failed", delivered.reason, delivered.pr);
});

/**
 * For `onEnd`: a worktree with nothing in it goes, and its branch with it. One that holds work stays when the run
 * completed, so its threads keep their files; when the run was stopped only changes nobody committed keep it. Run
 * again after it failed half way, it takes up where it was.
 */
export const tidyUp = (tree: Tree, outcome: string) =>
  Effect.tryPromise({
    try: async () => {
      const { project, path, branch } = tree;
      if (NodeFS.existsSync(path)) {
        if (!(await readTree(path)).clean) return;
        // A branch this run pushed is on origin whole, and is still its work.
        const empty =
          (await isEmptyBranch({ project, branch })) && !(await isOnOrigin({ project, branch }));
        if (outcome === "completed" && !empty) return;
        await removeWorktree({ project, path });
      }
      await removeEmptyBranch({ project, branch });
    },
    catch: String,
  });
