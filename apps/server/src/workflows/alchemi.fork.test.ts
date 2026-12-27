/* oxlint-disable effecttsgo/node-builtin-import -- workflow engine test sets up real git repos and temp folders on disk */
// Alchemi in the checks gate (fork/workflows/ALCHEMI.md) in the real engine: team.ts, chain.ts and checks-gate.ts with
// real git, stand-in agents, and a stand-in for Alchemi's binary. ALCHEMI_BIN=/path/to/alchemi runs it on the real one,
// and ALCHEMI_SERVER=/path/to/socket has that one ask its `alchemi serve`.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import * as EffectCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import WorkflowsMigration from "../persistence/Migrations/110_Workflows.ts";
import WorkflowSkippedRunsMigration from "../persistence/Migrations/113_WorkflowSkippedRuns.ts";
import WorkflowRunTagsMigration from "../persistence/Migrations/115_WorkflowRunTags.ts";
import WorkflowMailSenderMigration from "../persistence/Migrations/117_WorkflowMailSender.ts";
import WorkflowPoolsMigration from "../persistence/Migrations/118_WorkflowPools.ts";
import WorkflowRunSubjectMigration from "../persistence/Migrations/119_WorkflowRunSubject.ts";
import WorkflowOpenedRunReceiptsMigration from "../persistence/Migrations/122_WorkflowOpenedRunReceipts.ts";
import WorkflowRunTagIndexMigration from "../persistence/Migrations/123_WorkflowRunTagIndex.ts";
import WorkflowRunResultPreviewsMigration from "../persistence/Migrations/131_WorkflowRunResultPreviews.ts";
import WorkflowStepMessageMigration from "../persistence/Migrations/182_WorkflowStepMessage.ts";
import { WorkflowAgents } from "./WorkflowAgents.ts";
import * as WorkflowEngine from "./WorkflowEngine.ts";
import { WorkflowForge, unavailable } from "./WorkflowForge.ts";
import { WorkflowHome } from "./WorkflowHome.ts";
import * as WorkflowRuntime from "./WorkflowRuntime.ts";
import { type ThreadUsage, WorkflowThreads } from "./WorkflowThreads.ts";
import * as Workflows from "./Workflows.ts";

const WORKFLOWS_SRC = NodePath.resolve(import.meta.dirname, "../../../../fork/workflows");
const ALCHEMI =
  process.env.ALCHEMI_BIN ?? NodePath.resolve(WORKFLOWS_SRC, "../alchemi-standin.mjs");

const SERVER = process.env.ALCHEMI_SERVER;
/** What a run is started with. */
const USED_HERE = { binary: ALCHEMI, ...(SERVER === undefined ? {} : { server: SERVER }) };

const EVAL = "alchemi.security.dynamic-code";
const FOCUSED = "alchemi.quality.focused-test";
const SECRET = "alchemi.security.credential-literal";
const PRIVATE = "parts.private-import";
const PLACEHOLDER = "parts.open-stub";
const UNTESTED = "parts.untested-contract";

/** Every thread's usage: nothing, priced. */
const USED: ThreadUsage = {
  turns: 1,
  inputTokens: 0,
  cachedInputTokens: 0,
  cacheCreationTokens: 0,
  outputTokens: 0,
  reasoningTokens: 0,
  incompleteTurns: 0,
  costUsd: 0,
  pricedUsd: 0,
  unpricedTokens: 0,
};

/** A module of one function, and its test: what an agent commits. */
const module = (name: string, body: string, only = "") => ({
  [`${name}.ts`]: `export const ${NodePath.basename(name)} = (text: string) => ${body};\n`,
  [`${name}.test.ts`]: [
    'import assert from "node:assert/strict";',
    'import test from "node:test";',
    `import { ${NodePath.basename(name)} } from "./${NodePath.basename(name)}.ts";`,
    `test${only}("reads", () => {`,
    `  assert.equal(${NodePath.basename(name)}("1"), 1);`,
    "});",
    "",
  ].join("\n"),
});
const GOOD = "JSON.parse(text)";
const BAD = "eval(text)";
/** One finding more than a question shows, each in a file of its own. */
const TOO_MANY: Readonly<Record<string, string>> = Object.assign(
  {},
  ...Array.from({ length: 21 }, (_, n) => module(`src/m${String(n + 1).padStart(2, "0")}`, BAD)),
);

/** A workflow that has the place in which a project's worktrees are made, until it is let go. */
const HOLD = `
import { worktreePool } from "./lib/worktree.mjs";
export default T3.workflow(
  "hold",
  { version: 1, payload: Schema.Struct({ project: Schema.String }) },
  ({ project }) =>
    T3.within(
      worktreePool(project),
      { limit: 1 },
      Effect.asVoid(T3.wait("let go", { returns: Schema.Null })),
    ),
);
`;

interface Turn {
  readonly step: string;
  /** The part's id, for a turn in a part's worktree. */
  readonly part: string | null;
  readonly tree: string;
  readonly brief: string;
  /** Git in its worktree. */
  readonly git: (...args: ReadonlyArray<string>) => string;
  /** Files written, or taken out for null, and committed. */
  readonly commit: (files: Readonly<Record<string, string | null>>, message?: string) => string;
}

const NOTES = { summary: "Did it.", outOfScope: [], contractChanges: [] };

const spec = (id: string) => ({
  id,
  title: `The ${id}`,
  scope: [`src/${id}/`],
  provides: [],
  uses: [],
  acceptance: [`${id} works`],
  // It says something as it passes, which isn't a failure to hand on.
  tests: {
    files: [`src/${id}/${id}.test.ts`],
    command: `printf 'ran-%s\\n' ${id}; test -f src/${id}/${id}.ts`,
  },
});
const TWO_PARTS = {
  split: true,
  reason: "the API and the UI are apart",
  contracts: [],
  parts: [spec("api"), spec("ui")],
};

interface Brief {
  readonly runId: string;
  readonly step: string;
  readonly part: string | null;
  readonly brief: string;
}

const setup = Effect.fn("alchemiForkTest.setup")(function* (
  // What the stand-in agent does at each of its turns, and its answer.
  act: (turn: Turn) => Schema.Json | void,
  // What the repository holds before the run, beside its README.
  before: Readonly<Record<string, string>> = {},
) {
  const home = yield* Effect.acquireRelease(
    Effect.sync(() =>
      NodeFS.realpathSync.native(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "alchemi-"))),
    ),
    (dir) => Effect.sync(() => NodeFS.rmSync(dir, { recursive: true, force: true })),
  );
  const git = (cwd: string, ...args: ReadonlyArray<string>) =>
    NodeChildProcess.execFileSync("git", ["-c", "commit.gpgsign=false", ...args], {
      cwd,
      encoding: "utf8",
    }).trim();
  const origin = NodePath.join(home, "served", "acme", "web.git");
  NodeFS.mkdirSync(NodePath.dirname(origin), { recursive: true });
  git(home, "init", "-q", "--bare", "-b", "main", origin);
  const project = NodePath.join(home, "project");
  git(home, "clone", "-q", origin, project);
  git(project, "config", "user.name", "Test");
  git(project, "config", "user.email", "test@example.com");
  const commit =
    (tree: string) =>
    (files: Readonly<Record<string, string | null>>, message = "work") => {
      for (const [file, text] of Object.entries(files)) {
        const path = NodePath.join(tree, file);
        if (text === null) git(tree, "rm", "-q", "-f", file);
        else {
          NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true });
          NodeFS.writeFileSync(path, text);
          git(tree, "add", file);
        }
      }
      git(tree, "commit", "-qm", message);
      return git(tree, "rev-parse", "HEAD");
    };
  commit(project)({ "README.md": "web\n", ...before }, "base");
  git(project, "push", "-q", "origin", "HEAD:main");

  const workflowsDir = NodePath.join(home, "workflows");
  NodeFS.mkdirSync(workflowsDir, { recursive: true });
  for (const file of ["team.ts", "chain.ts", "checks-gate.ts"]) {
    NodeFS.copyFileSync(NodePath.join(WORKFLOWS_SRC, file), NodePath.join(workflowsDir, file));
  }
  NodeFS.cpSync(NodePath.join(WORKFLOWS_SRC, "lib"), NodePath.join(workflowsDir, "lib"), {
    recursive: true,
  });

  const database = NodeSqliteClient.layer({ filename: NodePath.join(home, "state.sqlite") });
  yield* Effect.provide(
    Effect.andThen(WorkflowsMigration, WorkflowSkippedRunsMigration).pipe(
      Effect.andThen(WorkflowRunTagsMigration),
      Effect.andThen(WorkflowMailSenderMigration),
      Effect.andThen(WorkflowPoolsMigration),
      Effect.andThen(WorkflowRunSubjectMigration),
      Effect.andThen(WorkflowOpenedRunReceiptsMigration),
      Effect.andThen(WorkflowRunTagIndexMigration),
      Effect.andThen(WorkflowRunResultPreviewsMigration),
      Effect.andThen(WorkflowStepMessageMigration),
    ),
    database,
  );

  const worktreeOf = new Map<string, string>();
  const partOf = new Map<string, string>();
  const outputs = new Map<string, Schema.Json>();
  const briefs: Array<Brief> = [];
  const agents = WorkflowAgents.of({
    start: (input) =>
      Effect.sync(() => {
        const step = input.origin.step;
        const threadId = input.thread ?? `thread-${input.origin.runId}-${step}`;
        const launch = input.launch as
          | { readonly workspace?: { readonly worktreePath?: string } }
          | undefined;
        if (launch?.workspace?.worktreePath !== undefined) {
          worktreeOf.set(threadId, launch.workspace.worktreePath);
        }
        const id = /Your part, `([^`]+)`/.exec(input.prompt)?.[1];
        if (id !== undefined) partOf.set(threadId, id);
        const part = partOf.get(threadId) ?? null;
        briefs.push({ runId: input.origin.runId, step, part, brief: input.prompt });
        const tree = worktreeOf.get(threadId)!;
        const output = act({
          step,
          part,
          tree,
          brief: input.prompt,
          git: (...args) => git(tree, ...args),
          commit: commit(tree),
        });
        if (output !== undefined) outputs.set(input.key, output);
        return { threadId, turnId: input.key };
      }),
    result: (turn) =>
      Effect.succeed({
        ending: "completed" as const,
        detail: "",
        reply: "done",
        ...(outputs.has(turn.turnId) ? { output: outputs.get(turn.turnId)! } : {}),
      }),
    interrupt: () => Effect.succeed("stopped" as const),
  });

  const runtime = Layer.effectContext(
    WorkflowRuntime.make(
      Effect.succeed((definitions) =>
        WorkflowEngine.layer(definitions).pipe(
          Layer.provide(Layer.succeed(WorkflowAgents, agents)),
          Layer.provide(Layer.succeed(WorkflowForge, WorkflowForge.of(unavailable))),
          Layer.provide(
            Layer.succeed(
              WorkflowThreads,
              WorkflowThreads.of({
                usage: () => Effect.succeed(USED),
                post: () => Effect.void,
                provider: () => Effect.succeed(null),
              }),
            ),
          ),
          Layer.provide(Layer.succeed(WorkflowHome, { dir: home })),
          Layer.provide(database),
          Layer.provide(EffectCrypto.layer),
        ),
      ),
      workflowsDir,
      Effect.succeed(true),
    ),
  );
  /** A worktree with an agent's thread on it, as a person has before they start the checks gate, and their own hands. */
  const threadOn = (files: Readonly<Record<string, string>>) => {
    const tree = NodePath.join(home, "by-hand");
    git(project, "worktree", "add", "-q", "-b", "by-hand", tree, "origin/main");
    commit(tree)(files);
    worktreeOf.set("by-hand", tree);
    return { on: { thread: { threadId: "by-hand" }, cwd: tree }, commit: commit(tree) };
  };
  return { home, project, git, briefs, runtime, threadOn };
});

const Place = Schema.Struct({ commit: Schema.String, file: Schema.String, line: Schema.Number });
const Evidence = Schema.Struct({
  id: Schema.String,
  rule: Schema.String,
  ruleDigest: Schema.String,
  owner: Schema.String,
  before: Schema.Struct({ ...Place.fields, result: Schema.Literal("failed") }),
  after: Schema.Struct({ commit: Schema.String, result: Schema.Literal("passed") }),
  run: Schema.String,
  step: Schema.String,
});
const Finding = Schema.Struct({
  id: Schema.String,
  rule: Schema.String,
  ruleDigest: Schema.String,
  owner: Schema.String,
  state: Schema.String,
  file: Schema.String,
  line: Schema.Number,
  private: Schema.optional(Schema.Json),
  check: Schema.Array(Schema.String),
  tampered: Schema.optional(
    Schema.Array(Schema.Struct({ file: Schema.String, what: Schema.String })),
  ),
});
const Reviewed = Schema.Struct({
  outcome: Schema.Literal("done"),
  value: Schema.Struct({
    said: Schema.String,
    status: Schema.String,
    decision: Schema.NullOr(
      Schema.Struct({
        headCommit: Schema.String,
        plan: Schema.optional(Schema.String),
        owners: Schema.Record(Schema.String, Schema.Number),
        waiting: Schema.optional(Schema.Record(Schema.String, Schema.Number)),
        tasks: Schema.Array(Finding),
        advisories: Schema.Array(Finding),
        changed: Schema.Array(Schema.Struct({ owner: Schema.String, change: Schema.String })),
      }),
    ),
  }),
});
const decodeReviewed = Schema.decodeUnknownEffect(Reviewed);
/** A review's step, its decision as the run keeps it. */
const decodeKept = Schema.decodeUnknownEffect(
  Schema.Struct({ value: Schema.Struct({ decision: Schema.Json }) }),
);
/** What the assertions read of a run's result. */
const Result = Schema.Struct({
  status: Schema.optional(Schema.String),
  reason: Schema.optional(Schema.String),
  branch: Schema.optional(Schema.String),
  branches: Schema.optional(Schema.Array(Schema.String)),
  parts: Schema.optional(
    Schema.Array(
      Schema.Struct({ id: Schema.String, attempts: Schema.Number, rounds: Schema.Number }),
    ),
  ),
  head: Schema.optional(Schema.NullOr(Schema.String)),
  asks: Schema.optional(Schema.Number),
  routed: Schema.optional(
    Schema.Array(Schema.Struct({ owner: Schema.String, failures: Schema.Number })),
  ),
  alchemi: Schema.optional(Schema.String),
  evidence: Schema.optional(Schema.Array(Evidence)),
  decision: Schema.optional(Schema.Json),
});
const decodeResult = Schema.decodeUnknownEffect(Result);
const Asked = Schema.Struct({
  title: Schema.String,
  choices: Schema.Array(Schema.String),
  data: Schema.optional(Schema.Struct({ body: Schema.String })),
});
const decodeAsked = Schema.decodeUnknownEffect(Asked);

/** A run taken to its end. One that asks a person anything fails the test, saying which question. */
const run = (name: string, key: string, input: Schema.Json) =>
  Effect.gen(function* () {
    const workflows = yield* Workflows.Workflows;
    const { runId } = yield* workflows.start(name, input, { idempotencyKey: key });
    const ended = yield* workflows.waitFor(
      runId,
      (one) =>
        one.endedAt !== null ||
        one.status === "paused" ||
        (one.status === "waiting" && /(^|\/)(after|ask|ready|conflict)\b/.test(one.detail ?? "")),
    );
    assert.equal(ended.status, "completed", `${ended.status}: ${String(ended.detail)}`);
    return {
      runId,
      result: yield* decodeResult(ended.result),
      steps: (yield* workflows.get(runId)).steps,
    };
  });

/** What a run asks at the question `name`, once it is there. */
const questionAt = (runId: string, name: string) =>
  Effect.gen(function* () {
    const workflows = yield* Workflows.Workflows;
    const waiting = yield* workflows.waitFor(
      runId,
      (one) => one.endedAt !== null || one.status === "paused" || one.detail === name,
    );
    assert.equal(waiting.detail, name, `${waiting.status}: ${String(waiting.detail)}`);
    const { request } = (yield* workflows.get(runId)).questions.find((one) => one.name === name)!;
    return yield* decodeAsked(request);
  });

/** A run taken to the question `name`, and what it asks there. */
const askedAt = (workflow: string, key: string, input: Schema.Json, name: string) =>
  Effect.gen(function* () {
    const workflows = yield* Workflows.Workflows;
    const { runId } = yield* workflows.start(workflow, input, { idempotencyKey: key });
    return { runId, asked: yield* questionAt(runId, name) };
  });

/** A person's answer there, and how the run ended with it. */
const answered = (runId: string, name: string, choice: string) =>
  Effect.gen(function* () {
    const workflows = yield* Workflows.Workflows;
    yield* workflows.answer(runId, name, { choice });
    return yield* workflows.waitFor(
      runId,
      (one) => one.endedAt !== null || one.status === "paused",
    );
  });

/**
 * How the run ended once a person let the findings of `TOO_MANY` through: the question `first` shows 20 of them, so the
 * last takes the question `second`.
 */
const letThroughInTurns = (
  runId: string,
  asked: typeof Asked.Type,
  [first, second]: readonly [string, string],
) =>
  Effect.gen(function* () {
    assert.include(asked.title, "Alchemi: 21 new findings");
    assert.include(asked.data!.body, `${EVAL} at src/m20.ts:1`);
    assert.include(asked.data!.body, "And 1 more");
    assert.notInclude(asked.data!.body, "src/m21");
    const workflows = yield* Workflows.Workflows;
    yield* workflows.answer(runId, first, { choice: "let them through" });
    const next = yield* questionAt(runId, second);
    assert.include(next.title, "Alchemi: 1 new finding");
    assert.include(next.data!.body, `${EVAL} at src/m21.ts:1`);
    assert.notInclude(next.data!.body, "src/m20");
    return yield* answered(runId, second, "let them through");
  });

/** What the run's lines in `file` say of Alchemi, in the server's home, where the loop's numbers are read. */
const countsIn = (home: string, file: string) =>
  NodeFS.readFileSync(NodePath.join(home, file), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { readonly run: string; readonly alchemi?: unknown });

/** What Alchemi said at `step` of a run. */
const reviewAt = (runId: string, step: string) =>
  Effect.gen(function* () {
    const workflows = yield* Workflows.Workflows;
    const found = (yield* workflows.get(runId)).steps.find((one) => one.name === step);
    assert.isDefined(found, `${step} isn't one of the run's steps`);
    return (yield* decodeReviewed(found!.result)).value;
  });

/** Whether a step is Alchemi's. */
const ofAlchemi = (name: string) => /(^|\/)alchemi\//.test(`${name}/`);

/** How a finding's check exits on `commit`, run by hand in a tree of its own. */
const exitOf = (
  project: string,
  git: (cwd: string, ...args: ReadonlyArray<string>) => string,
  check: ReadonlyArray<string>,
  commit: string,
) => {
  const tree = NodePath.join(project, "..", `check-${commit.slice(0, 8)}`);
  git(project, "worktree", "add", "-q", "--detach", tree, commit);
  return NodeChildProcess.spawnSync(ALCHEMI, check.slice(1), { cwd: tree }).status;
};

const turnAt = (briefs: ReadonlyArray<Brief>, part: string | null, step: string) => {
  const found = briefs.find((one) => one.step === step && one.part === part);
  assert.isDefined(found, `no turn ${step} for ${part ?? "the run"}`);
  return found!;
};

/** Every file the run left beside the repositories: its store, its lines, whatever else it writes. */
const artifactsOf = (home: string) =>
  NodeFS.readdirSync(home, { recursive: true, encoding: "utf8" })
    .filter((file) => !/^(?:served|project|by-hand|workflows)(?:\/|$)/.test(file))
    .map((file) => NodePath.join(home, file))
    .filter((path) => NodeFS.statSync(path).isFile())
    .map((path) => ({ path, bytes: NodeFS.readFileSync(path) }));

/** That `secret` is in nothing the run kept or sent, as it is or in a form that gives it away; what `shows` it is. */
const assertKept = (
  home: string,
  briefs: ReadonlyArray<Brief>,
  secret: string,
  shows: ReadonlyArray<string>,
) => {
  const digest = (algorithm: string) => NodeCrypto.createHash(algorithm).update(secret);
  const forms = [
    secret,
    Buffer.from(secret).toString("base64").replace(/=+$/, ""),
    Buffer.from(secret).toString("hex"),
    digest("sha256").digest("hex"),
    digest("sha1").digest("hex"),
    digest("md5").digest("hex"),
  ];
  const kept = [
    ...artifactsOf(home),
    ...briefs.map((one) => ({ path: `the brief of ${one.step}`, bytes: Buffer.from(one.brief) })),
  ];
  for (const { path, bytes } of kept) {
    for (const form of forms) assert.isFalse(bytes.includes(form), `${path} holds the secret`);
  }
  const store = kept.filter(({ path }) => path.includes("state.sqlite"));
  for (const trace of shows) {
    assert.isTrue(
      store.some(({ bytes }) => bytes.includes(trace)),
      `the run's store has no trace of it (${trace}), so the search proves nothing`,
    );
  }
};

describe("Alchemi in the checks gate", () => {
  it.live("the form that starts a run says what to give for it, and doesn't need it", () =>
    Effect.gen(function* () {
      const { runtime } = yield* setup(() => undefined);
      yield* Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const listed = yield* Stream.runCollect(
          Stream.take(Workflows.wholeLists(workflows.watch), 1),
        );
        const asked = (workflow: string) =>
          listed
            .flatMap((one) => one.workflows)
            .find((one) => one.name === workflow)
            ?.fields?.find((one) => one.name === "alchemi");
        const field = {
          name: "alchemi",
          kind: "json",
          required: false,
          description: "{} has Alchemi review each commit too.",
        };
        assert.deepStrictEqual(asked("team"), field);
        assert.deepStrictEqual(asked("chain"), field);
        assert.deepStrictEqual(asked("checks-gate"), {
          ...field,
          description: '{"base":"origin/main"} has Alchemi review each commit too.',
        });
      }).pipe(Effect.provide(runtime));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live(
    "a part that introduces a finding gets it as its next task, repairs it and passes, with nobody asked",
    () =>
      Effect.gen(function* () {
        const { home, project, git, briefs, runtime } = yield* setup(({ step, part, commit }) => {
          if (step === "plan") return TWO_PARTS;
          if (step === "work") {
            commit(module(`src/${part}/${part}`, part === "ui" ? BAD : GOOD));
            return NOTES;
          }
          if (step === "gate/1/fix/1.1") commit(module("src/ui/ui", GOOD), "the repair");
          if (step === "wire") return { summary: "Nothing to wire." };
        });
        yield* Effect.gen(function* () {
          const { runId, result, steps } = yield* run("team", "repairs", {
            project,
            task: "Add search",
            command: "test -f src/api/api.ts && test -f src/ui/ui.ts",
            deliver: "branch",
            alchemi: USED_HERE,
          });
          assert.equal(result.status, "tested", result.reason);
          assert.equal(result.asks, 0);

          // The part's agent was told where, by which rule at which digest, and how to see it fail.
          const { brief } = turnAt(briefs, "ui", "gate/1/fix/1.1");
          assert.include(brief, `${EVAL} at src/ui/ui.ts:1`);
          assert.match(brief, /rule digest [0-9a-f]{64}/);
          assert.include(brief, `--recheck ${EVAL}:src/ui/ui.ts:1`);
          assert.isUndefined(
            briefs.find((one) => one.part === "api" && one.step.includes("/fix/")),
            "the other part was sent the finding too",
          );

          // One pair: the same check failed at the part's first commit and passed at its repair.
          assert.lengthOf(result.evidence ?? [], 1);
          const pair = result.evidence![0]!;
          assert.equal(pair.owner, "ui");
          assert.equal(pair.rule, EVAL);
          assert.include(git(project, "show", `${pair.before.commit}:src/ui/ui.ts`), BAD);
          assert.include(git(project, "show", `${pair.after.commit}:src/ui/ui.ts`), GOOD);
          assert.include(result.alchemi ?? "", `failed at ${pair.before.commit.slice(0, 10)}`);
          assert.include(result.alchemi ?? "", `passed at ${pair.after.commit.slice(0, 10)}`);

          // The step that closed it, in the part's own run, holds the decision; the one before it the finding.
          const failed = yield* reviewAt(pair.run, "gate/1/alchemi/1.1");
          assert.equal(failed.status, "failed");
          assert.equal(pair.step, "gate/1/alchemi/1.2");
          assert.equal((yield* reviewAt(pair.run, pair.step)).status, "passed");
          const task = failed.decision!.tasks[0]!;
          assert.equal(task.id, pair.id);
          assert.equal(task.ruleDigest, pair.ruleDigest);
          assert.include(brief, task.id);
          assert.include(brief, task.ruleDigest);

          // The check it was given is a real one: it fails on that commit and passes on the repair.
          assert.equal(exitOf(project, git, task.check, pair.before.commit), 1);
          assert.equal(exitOf(project, git, task.check, pair.after.commit), 0);

          // The whole was decided too, on the commit that is delivered, and nothing went to a router.
          assert.equal((yield* reviewAt(runId, "check/1/alchemi")).status, "passed");
          assert.isFalse(steps.some((one) => one.name.startsWith("route/")));

          // The numbers have how many, in the part's line and the run's.
          const counts = { decision: "passed", open: 0, accepted: 0, closed: 1 };
          const line = countsIn(home, "checks-gate.jsonl").find((one) => one.run === pair.run);
          assert.deepStrictEqual(line?.alchemi, counts);
          assert.deepStrictEqual(countsIn(home, "team.jsonl")[0]?.alchemi, counts);
        }).pipe(Effect.provide(runtime));
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live(
    "a repair that takes the test away is refused by name, and only the real one closes it",
    () =>
      Effect.gen(function* () {
        const { project, git, briefs, runtime } = yield* setup(({ step, part, commit }) => {
          if (step === "plan") return TWO_PARTS;
          if (step === "work") {
            commit(module(`src/${part}/${part}`, GOOD, part === "ui" ? ".only" : ""));
            return NOTES;
          }
          if (step === "gate/1/fix/1.1")
            commit({ "src/ui/ui.test.ts": null }, "no test, no finding");
          if (step === "gate/1/fix/1.2") commit(module("src/ui/ui", GOOD), "the test back, whole");
          if (step === "wire") return { summary: "Nothing to wire." };
        });
        yield* Effect.gen(function* () {
          const { result } = yield* run("team", "refused", {
            project,
            task: "Add search",
            command: "true",
            deliver: "branch",
            alchemi: USED_HERE,
          });
          assert.equal(result.status, "tested", result.reason);
          assert.equal(result.asks, 0);

          const again = turnAt(briefs, "ui", "gate/1/fix/1.2");
          assert.include(again.brief, `${FOCUSED} at src/ui/ui.test.ts:4, its last repair refused`);
          assert.include(again.brief, "Restore: src/ui/ui.test.ts was removed");
          const { said, decision } = yield* reviewAt(again.runId, "gate/1/alchemi/1.2");
          assert.include(said, "1 repair refused");
          const refused = decision!.tasks.find((one) => one.state === "refused");
          assert.deepStrictEqual(refused?.tampered, [
            { file: "src/ui/ui.test.ts", what: "was removed" },
          ]);

          // The refused commit is in no pair: it failed where the test ran alone, and passed once it was back.
          const pairs = (result.evidence ?? []).filter((one) => one.rule === FOCUSED);
          assert.lengthOf(pairs, 1);
          const pair = pairs[0]!;
          assert.equal(pair.id, refused!.id);
          assert.equal(pair.step, "gate/1/alchemi/1.3");
          assert.include(
            git(project, "show", `${pair.before.commit}:src/ui/ui.test.ts`),
            "test.only(",
          );
          assert.include(git(project, "show", `${pair.after.commit}:src/ui/ui.test.ts`), "test(");
        }).pipe(Effect.provide(runtime));
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live(
    "on the whole a part's finding stays the part's, and only the wiring's is the integration's",
    () =>
      Effect.gen(function* () {
        const { project, briefs, runtime } = yield* setup(({ step, part, commit }) => {
          if (step === "plan") return TWO_PARTS;
          if (step === "work") {
            commit(module(`src/${part}/${part}`, GOOD, part === "ui" ? ".only" : ""));
            return NOTES;
          }
          if (step === "wire") {
            commit(module("src/app", BAD), "the wiring");
            return { summary: "Wired." };
          }
          if (step === "route/1/integration")
            commit(module("src/app", GOOD), "the wiring, repaired");
        });
        yield* Effect.gen(function* () {
          const { runId, result } = yield* run("team", "attributed", {
            project,
            task: "Add search",
            command: "true",
            deliver: "branch",
            alchemi: { ...USED_HERE, advisory: [FOCUSED] },
          });
          assert.equal(result.status, "tested", result.reason);

          const inPart = yield* reviewAt(turnAt(briefs, "ui", "work").runId, "gate/1/alchemi/1.1");
          const known = inPart.decision!.advisories[0]!;
          const whole = (yield* reviewAt(runId, "check/1/alchemi")).decision!;
          // The same finding, by the same id, still ui's; the one defect the integration has is its own.
          assert.deepStrictEqual(
            whole.advisories.map(({ id, owner }) => ({ id, owner })),
            [{ id: known.id, owner: "ui" }],
          );
          assert.deepStrictEqual(
            whole.tasks.map(({ owner, rule, file }) => ({ owner, rule, file })),
            [{ owner: "integration", rule: EVAL, file: "src/app.ts" }],
          );
          assert.deepStrictEqual(whole.owners, { api: 0, integration: 1, ui: 0 });

          // It went to the integrator as it is, with no turn spent on finding its owner.
          assert.deepStrictEqual(result.routed, [{ owner: "integration", failures: 1 }]);
          assert.include(
            turnAt(briefs, null, "route/1/integration").brief,
            `${EVAL} at src/app.ts:1`,
          );
          assert.isUndefined(briefs.find((one) => one.step === "route/1"));
          assert.deepStrictEqual(
            (result.evidence ?? []).map(({ owner, run, step }) => ({ owner, run, step })),
            [{ owner: "integration", run: runId, step: "check/2/alchemi" }],
          );
          assert.include(result.alchemi ?? "", `${FOCUSED} at src/ui/ui.test.ts:4, from ui`);
        }).pipe(Effect.provide(runtime));
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live("each finding that fails the whole goes to its owner's agent, and to no other", () =>
    Effect.gen(function* () {
      const { home, project, briefs, runtime } = yield* setup(({ step, part, commit }) => {
        if (step === "plan") return TWO_PARTS;
        if (step === "work") {
          commit(module(`src/${part}/${part}`, GOOD, part === "ui" ? ".only" : ""));
          return NOTES;
        }
        if (step === "wire") {
          commit(module("src/app", BAD), "the wiring");
          return { summary: "Wired." };
        }
        if (step === "fix") {
          commit(module("src/ui/ui", GOOD), "the repair");
          return NOTES;
        }
        if (step === "route/1/integration") commit(module("src/app", GOOD), "the other repair");
      });
      // One that lets it by in the part's own gate, so the whole is the first to fail on it.
      const lenient = NodePath.join(home, "lenient");
      NodeFS.writeFileSync(
        lenient,
        `#!/bin/sh\ncase " $* " in *" --owner=ui "*) set -- "$@" "--advisory=${FOCUSED}";; esac\nexec "${ALCHEMI}" "$@"\n`,
        { mode: 0o755 },
      );
      yield* Effect.gen(function* () {
        const { runId, result } = yield* run("team", "routed", {
          project,
          task: "Add search",
          command: "true",
          deliver: "branch",
          alchemi: { binary: lenient },
        });
        assert.equal(result.status, "tested", result.reason);
        assert.sameDeepMembers(
          [...(result.routed ?? [])],
          [
            { owner: "ui", failures: 1 },
            { owner: "integration", failures: 1 },
          ],
        );
        const toPart = turnAt(briefs, "ui", "fix").brief;
        assert.include(toPart, `${FOCUSED} at src/ui/ui.test.ts:4`);
        assert.notInclude(toPart, "src/app.ts");
        const toIntegrator = turnAt(briefs, null, "route/1/integration").brief;
        assert.include(toIntegrator, `${EVAL} at src/app.ts:1`);
        assert.notInclude(toIntegrator, "src/ui/");
        // The part's is closed on the whole it was merged into again, as the integration's own is.
        assert.sameDeepMembers(
          (result.evidence ?? []).map(({ owner, run, step }) => ({ owner, run, step })),
          [
            { owner: "ui", run: runId, step: "check/2/alchemi" },
            { owner: "integration", run: runId, step: "check/2/alchemi" },
          ],
        );
      }).pipe(Effect.provide(runtime));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live(
    "a part that never repairs its finding is tried afresh, told what the first try left",
    () =>
      Effect.gen(function* () {
        const { project, briefs, runtime } = yield* setup(({ step, part, brief, commit }) => {
          if (step === "plan") return TWO_PARTS;
          if (step === "work") {
            const second = brief.includes("An earlier attempt at this part");
            commit(module(`src/${part}/${part}`, part === "ui" && !second ? BAD : GOOD));
            return NOTES;
          }
          if (step.startsWith("gate/1/fix/")) {
            commit({ [`src/ui/note-${step.at(-1)}.md`]: "Tried.\n" }, "no repair");
          }
          if (step === "wire") return { summary: "Nothing to wire." };
        });
        yield* Effect.gen(function* () {
          const { result } = yield* run("team", "afresh", {
            project,
            task: "Add search",
            command: "true",
            deliver: "branch",
            alchemi: USED_HERE,
          });
          assert.equal(result.status, "tested", result.reason);
          assert.deepStrictEqual(
            (result.parts ?? []).map(({ id, attempts }) => ({ id, attempts })),
            [
              { id: "api", attempts: 1 },
              { id: "ui", attempts: 2 },
            ],
          );
          const tries = briefs.filter((one) => one.part === "ui" && one.step === "work");
          assert.lengthOf(tries, 2);
          assert.include(
            tries[1]!.brief,
            `Alchemi's findings on it:\n- ${EVAL} at src/ui/ui.ts:1.`,
          );
          assert.notInclude(
            tries[1]!.brief,
            "ran-ui",
            "its tests passed, and were sent as failing",
          );
          // The first try's commits aren't delivered, so neither is what was open in them.
          assert.deepStrictEqual(result.evidence, []);
          assert.notInclude(result.alchemi ?? "", "Open:");
        }).pipe(Effect.provide(runtime));
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live("an Alchemi that can't run ends the run before any agent is paid", () =>
    Effect.gen(function* () {
      const { project, briefs, runtime } = yield* setup(() => undefined);
      yield* Effect.gen(function* () {
        const { result } = yield* run("team", "missing", {
          project,
          task: "Add search",
          command: "true",
          deliver: "branch",
          alchemi: { binary: "/nowhere/alchemi" },
        });
        assert.equal(result.status, "broken");
        assert.match(result.reason ?? "", /^Alchemi couldn't start: /);
        const workflows = yield* Workflows.Workflows;
        const { runId } = yield* workflows.start(
          "chain",
          { project, cards: [{ task: "One" }], alchemi: { binary: "/nowhere/alchemi" } },
          { idempotencyKey: "missing too" },
        );
        const ended = yield* workflows.waitFor(
          runId,
          (one) => one.endedAt !== null || one.status === "paused",
        );
        assert.equal(ended.status, "stopped", String(ended.detail));
        assert.match(String(ended.detail), /^Alchemi couldn't start: /);
        assert.lengthOf(briefs, 0);
      }).pipe(Effect.provide(runtime));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live("in a chain each card answers for what it brought in, and for nothing before it", () =>
    Effect.gen(function* () {
      const one = module("src/one", GOOD, ".only");
      const other = module("src/other", GOOD, ".only");
      const down = (file: string, text: string | undefined) => ({ [file]: `// Moved.\n${text}` });
      const { project, git, briefs, runtime } = yield* setup((turn) => {
        const { step, commit } = turn;
        if (step === "card/1") commit({ ...one, ...other });
        if (step === "card/2") {
          commit({
            ...module("src/two", BAD),
            ...down("src/one.test.ts", one["src/one.test.ts"]),
          });
        }
        if (step === "card/2/gate/fix/1.1") {
          // It leaves its worktree on a branch of its own, which the next card mustn't miss.
          turn.git("checkout", "-q", "-b", "elsewhere");
          commit(module("src/two", GOOD), "the repair");
        }
        if (step === "card/3") {
          commit({
            ...module("src/one", GOOD),
            ...module("src/three", GOOD, ".only"),
            ...down("src/other.test.ts", other["src/other.test.ts"]),
          });
        }
      });
      yield* Effect.gen(function* () {
        const { runId, result } = yield* run("chain", "attributed", {
          project,
          cards: [{ task: "One" }, { task: "Two" }, { task: "Three" }],
          alchemi: { ...USED_HERE, advisory: [FOCUSED] },
        });
        const decisionAt = (step: string) =>
          Effect.map(reviewAt(runId, step), ({ decision }) => ({
            tasks: decision!.tasks.map(({ owner, file }) => `${owner} ${file}`),
            advisories: decision!.advisories.map(({ owner, file }) => `${owner} ${file}`),
            changed: decision!.changed.map(({ owner, change }) => `${owner} ${change}`),
          }));
        assert.deepStrictEqual(yield* decisionAt("card/1/gate/alchemi/1.1"), {
          tasks: [],
          advisories: ["card-1 src/one.test.ts", "card-1 src/other.test.ts"],
          changed: [],
        });
        // The second card moved the first one's finding and brought in its own: only its own is its task.
        assert.deepStrictEqual(yield* decisionAt("card/2/gate/alchemi/1.1"), {
          tasks: ["card-2 src/two.ts"],
          advisories: [],
          changed: ["card-1 moved"],
        });
        const { brief } = turnAt(briefs, null, "card/2/gate/fix/1.1");
        assert.include(brief, `${EVAL} at src/two.ts:1`);
        assert.notInclude(brief, "src/one");
        // The third replaced one of the first one's findings with another of the same rule, in its own file, and moved
        // the other, which is still the first one's.
        assert.deepStrictEqual(yield* decisionAt("card/3/gate/alchemi/1.1"), {
          tasks: [],
          advisories: ["card-3 src/three.test.ts"],
          changed: ["card-1 moved"],
        });
        assert.deepStrictEqual(
          (result.evidence ?? []).map(({ owner, step }) => ({ owner, step })),
          [{ owner: "card-2", step: "card/2/gate/alchemi/1.2" }],
        );
        // The last branch holds the repair the second card's gate made.
        assert.lengthOf(result.branches ?? [], 3);
        assert.include(git(project, "show", `${result.branches![2]}:src/two.ts`), GOOD);
      }).pipe(Effect.provide(runtime));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live("the checks gate sends what the command failed and what Alchemi found in one turn", () =>
    Effect.gen(function* () {
      const { briefs, runtime, threadOn } = yield* setup(({ step, commit }) => {
        if (step === "fix/1.1") commit({ ...module("src/ui", GOOD), "broken.txt": null });
      });
      yield* Effect.gen(function* () {
        const { result } = yield* run("checks-gate", "both", {
          ...threadOn({ ...module("src/ui", BAD), "broken.txt": "broken\n" }).on,
          command: "test ! -e broken.txt",
          alchemi: { ...USED_HERE, base: "origin/main" },
        });
        assert.equal(result.status, "passed", result.reason);
        assert.lengthOf(briefs, 1);
        assert.include(briefs[0]!.brief, "`test ! -e broken.txt` exited 1");
        assert.include(briefs[0]!.brief, `${EVAL} at src/ui.ts:1`);
        assert.deepStrictEqual(
          (result.evidence ?? []).map(({ owner, step }) => ({ owner, step })),
          [{ owner: "change", step: "alchemi/1.2" }],
        );
      }).pipe(Effect.provide(runtime));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live("a person lets the findings through that a question shows, and no other", () =>
    Effect.gen(function* () {
      const { runtime, threadOn } = yield* setup(() => undefined);
      yield* Effect.gen(function* () {
        const { runId, asked } = yield* askedAt(
          "checks-gate",
          "in turns",
          {
            ...threadOn(TOO_MANY).on,
            attempts: 1,
            alchemi: { ...USED_HERE, base: "origin/main" },
          },
          "after/1",
        );
        const ended = yield* letThroughInTurns(runId, asked, ["after/1", "after/2"]);
        const result = yield* decodeResult(ended.result);
        assert.equal(result.status, "passed", result.reason);
        assert.include(result.alchemi ?? "", `- ${EVAL} at src/m21.ts:1, from change`);
      }).pipe(Effect.provide(runtime));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live("checks that can't run show no finding of the run before them", () =>
    Effect.gen(function* () {
      const { runtime, threadOn } = yield* setup(() => undefined);
      yield* Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const { on } = threadOn(module("src/ui", BAD));
        const { runId, asked } = yield* askedAt(
          "checks-gate",
          "away",
          { ...on, command: "true", attempts: 1, alchemi: { ...USED_HERE, base: "origin/main" } },
          "after/1",
        );
        const known = ["retry", "let them through", "give up"];
        assert.deepStrictEqual(asked.choices, known);
        // Its worktree is gone when a person has it go again, so nobody can say what is found there now.
        NodeFS.renameSync(on.cwd, `${on.cwd}-away`);
        yield* workflows.answer(runId, "after/1", { choice: "retry" });
        const unread = yield* questionAt(runId, "after/2");
        assert.include(unread.title, "the worktree's path can't be resolved");
        assert.deepStrictEqual(unread.choices, ["retry", "give up"]);
        assert.isUndefined(unread.data);
        NodeFS.renameSync(`${on.cwd}-away`, on.cwd);
        yield* workflows.answer(runId, "after/2", { choice: "retry" });
        const back = yield* questionAt(runId, "after/3");
        assert.deepStrictEqual(back.choices, known);
        assert.include(back.data!.body, `${EVAL} at src/ui.ts:1`);
        const ended = yield* answered(runId, "after/3", "let them through");
        const result = yield* decodeResult(ended.result);
        assert.equal(result.status, "passed", result.reason);
      }).pipe(Effect.provide(runtime));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live("with no command Alchemi alone is the gate, and a person may let a finding through", () =>
    Effect.gen(function* () {
      const secret = "synthetic-9d2f7c41ab";
      const { home, briefs, runtime, threadOn } = yield* setup(() => undefined);
      yield* Effect.gen(function* () {
        const files = module("src/ui", GOOD);
        const { runId, asked } = yield* askedAt(
          "checks-gate",
          "let through",
          {
            ...threadOn({
              ...files,
              "src/ui.ts": `const apiKey = "${secret}";\n${files["src/ui.ts"]}`,
            }).on,
            attempts: 1,
            alchemi: { binary: ALCHEMI, server: "/nowhere/s", base: "origin/main" },
          },
          "after/1",
        );
        // Its title may leave the run, so it counts; its body, which doesn't, says what and where.
        assert.include(asked.title, "Alchemi: 1 new finding");
        assert.notInclude(asked.title, "src/ui.ts");
        assert.deepStrictEqual(asked.choices, ["retry", "let them through", "give up"]);
        assert.include(asked.data!.body, `${SECRET} at src/ui.ts:1`);
        const ended = yield* answered(runId, "after/1", "let them through");
        const result = yield* decodeResult(ended.result);
        assert.equal(result.status, "passed", result.reason);
        assert.deepStrictEqual(result.evidence, [], "what was let through isn't closed");
        assert.include(
          result.alchemi ?? "",
          `Let through by a person:\n- ${SECRET} at src/ui.ts:1, from change`,
        );
        assert.lengthOf(briefs, 0);
        const { decision, said } = yield* reviewAt(runId, "alchemi/1.1");
        assertKept(home, briefs, secret, [decision!.tasks[0]!.id]);
        // No server is there. The review's card says so, and what leaves the run doesn't.
        assert.match(said, /^Alchemi: 1 new finding, at [0-9a-f]{10}, without its server \(.+\)$/);
        assert.notInclude(asked.title, "server");
      }).pipe(Effect.provide(runtime));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live(
    "a gate started again on the same work goes on from the last decision that could decide",
    () =>
      Effect.gen(function* () {
        const half = "<<<<<<< ours\n";
        const { git, project, runtime, threadOn } = yield* setup(({ step, commit }) => {
          // Its repair comes with a change to a file of main's that nothing can parse, before or after.
          if (step === "fix/1.1") {
            commit({ ...module("src/ui", GOOD), "odd.ts": `${half}=======\n` }, "the repair");
          }
        });
        yield* Effect.gen(function* () {
          NodeFS.writeFileSync(NodePath.join(project, "odd.ts"), half);
          git(project, "add", "odd.ts");
          git(project, "commit", "-qm", "half a merge");
          git(project, "push", "-q", "origin", "HEAD:main");
          const { on, commit } = threadOn(module("src/ui", BAD));
          const found = git(on.cwd, "rev-parse", "HEAD");
          const alchemi = { ...USED_HERE, base: "origin/main" };
          const { runId, asked } = yield* askedAt(
            "checks-gate",
            "half",
            { ...on, alchemi },
            "after/1",
          );
          // Alchemi couldn't tell of the other file, so the gate isn't passed and there is nothing to let through.
          assert.include(asked.title, "1 changed file can't be parsed");
          assert.deepStrictEqual(asked.choices, ["retry", "give up"]);
          assert.isUndefined(asked.data);
          const first = yield* decodeResult((yield* answered(runId, "after/1", "give up")).result);
          assert.equal(first.status, "broken");

          commit({ "odd.ts": half }, "the other file as it was");
          const { result } = yield* run("checks-gate", "again", {
            ...on,
            alchemi: { ...alchemi, prior: first.decision! },
          });
          assert.equal(result.status, "passed", result.reason);
          // The second goes on from the decision that had the finding open, and closes it on the commit that passed.
          assert.deepStrictEqual(
            (result.evidence ?? []).map(({ rule, before, after }) => [
              rule,
              before.commit,
              after.commit,
            ]),
            [[EVAL, found, git(project, "rev-parse", "by-hand")]],
          );
        }).pipe(Effect.provide(runtime));
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live("a card whose finding stays open ends its chain there, once a person gives up", () =>
    Effect.gen(function* () {
      const { project, briefs, runtime } = yield* setup(({ step, commit }) => {
        if (step === "card/1") commit(module("src/one", BAD));
      });
      yield* Effect.gen(function* () {
        const { runId, asked } = yield* askedAt(
          "chain",
          "left open",
          { project, cards: [{ task: "One" }, { task: "Two" }], alchemi: USED_HERE },
          "card/1/gate/after/1",
        );
        assert.include(asked.data!.body, `${EVAL} at src/one.ts:1`);
        const ended = yield* answered(runId, "card/1/gate/after/1", "give up");
        assert.equal(ended.status, "stopped", String(ended.detail));
        assert.match(String(ended.detail), /^card 1 didn't pass: .*Alchemi: 1 new finding/);
        assert.isUndefined(
          briefs.find((one) => one.step === "card/2"),
          "the next card started from work that didn't pass",
        );
      }).pipe(Effect.provide(runtime));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live("a commit that comes to a card's branch after it passed is in no other card", () =>
    Effect.gen(function* () {
      let startsFrom = "";
      const { home, project, git, runtime } = yield* setup((turn) => {
        if (turn.step === "card/1") turn.commit(module("src/one", BAD));
        if (turn.step === "card/2") startsFrom = turn.git("rev-parse", "HEAD");
      });
      NodeFS.writeFileSync(NodePath.join(home, "workflows", "hold.ts"), HOLD);
      yield* Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const { runId } = yield* askedAt(
          "chain",
          "a late commit",
          { project, cards: [{ task: "One" }, { task: "Two" }], alchemi: USED_HERE },
          "card/1/gate/after/1",
        );
        // While the first card waits for a person, another run takes the place the second card's worktree needs.
        const holder = yield* workflows.start("hold", { project }, { idempotencyKey: "hold" });
        yield* workflows.waitFor(holder.runId, (one) => one.detail === "let go");
        yield* workflows.answer(runId, "card/1/gate/after/1", { choice: "let them through" });
        const queued = yield* workflows.waitFor(
          runId,
          (one) => one.endedAt !== null || String(one.detail).startsWith("queue worktrees:"),
        );
        assert.equal(queued.status, "waiting", String(queued.detail));
        // The first card has passed. A process that its agent left behind could still commit there.
        const tree = NodePath.join(home, "chain", runId, "1");
        const passed = git(tree, "rev-parse", "HEAD");
        git(tree, "commit", "-q", "--allow-empty", "-m", "late");
        yield* workflows.signal({ runId: holder.runId, wait: "let go" }, null, { id: "let go" });
        const ended = yield* workflows.waitFor(
          runId,
          (one) => one.endedAt !== null || one.status === "paused",
        );
        assert.equal(ended.status, "completed", String(ended.detail));
        assert.equal(startsFrom, passed);
        // Nor does what a person let through on the first card fail the second, which holds it too.
        const { decision } = yield* reviewAt(runId, "card/2/gate/alchemi/1.1");
        assert.deepStrictEqual(decision!.tasks, []);
      }).pipe(Effect.provide(runtime));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live("a commit that comes while a card is reviewed stays on its branch, and only there", () =>
    Effect.gen(function* () {
      let startsFrom = "";
      const { home, project, git, runtime } = yield* setup((turn) => {
        if (turn.step === "card/1") turn.commit(module("src/one", GOOD));
        if (turn.step === "card/2") startsFrom = turn.git("rev-parse", "HEAD");
      });
      // As the first card's review starts, someone commits in its worktree.
      const beside = NodePath.join(home, "beside");
      NodeFS.writeFileSync(
        beside,
        `#!/bin/sh\ncase " $* " in *" --owner=card-1 "*) git -c commit.gpgsign=false commit -q --allow-empty -m late;; esac\nexec "${ALCHEMI}" "$@"\n`,
        { mode: 0o755 },
      );
      yield* Effect.gen(function* () {
        const { runId, result } = yield* run("chain", "beside", {
          project,
          cards: [{ task: "One" }, { task: "Two" }],
          alchemi: { ...USED_HERE, binary: beside },
        });
        const { decision } = yield* reviewAt(runId, "card/1/gate/alchemi/1.1");
        const passed = decision!.headCommit;
        assert.equal(startsFrom, passed);
        const [first] = result.branches!;
        assert.equal(git(project, "log", "-1", "--format=%s", first!), "late");
        assert.equal(git(project, "rev-parse", `${first}~`), passed);
      }).pipe(Effect.provide(runtime));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live(
    "what the scaffold brought in is no part's to answer for: the integrator is sent it",
    () =>
      Effect.gen(function* () {
        const shared = {
          name: "Shared",
          kind: "function",
          owner: "scaffold",
          files: ["src/shared.ts"],
          shape: "shared(text: string)",
        };
        const planned = (ui: string) => ({
          ...TWO_PARTS,
          contracts: [shared],
          parts: [spec("api"), { ...spec(ui), uses: ["Shared"] }],
        });
        const { project, briefs, runtime } = yield* setup(({ step, part, commit }) => {
          // Its first plan names a part by more than a finding's owner can hold.
          if (step === "plan") return planned("u".repeat(101));
          if (step === "plan/2") return planned("ui");
          if (step === "scaffold") commit(module("src/shared", BAD), "the scaffold");
          if (step === "work") {
            commit(module(`src/${part}/${part}`, GOOD));
            return NOTES;
          }
          if (step === "wire") return { summary: "Nothing to wire." };
          if (step === "route/1/integration") commit(module("src/shared", GOOD), "the repair");
        });
        yield* Effect.gen(function* () {
          const { runId, result } = yield* run("team", "scaffolded", {
            project,
            task: "Add search",
            command: "true",
            deliver: "branch",
            alchemi: USED_HERE,
          });
          assert.equal(result.status, "tested", result.reason);
          assert.include(turnAt(briefs, null, "plan/2").brief, "100 characters at most");

          const inPart = yield* reviewAt(turnAt(briefs, "ui", "work").runId, "gate/1/alchemi/1.1");
          assert.equal(inPart.status, "passed");
          assert.deepStrictEqual(inPart.decision!.tasks, []);
          const whole = (yield* reviewAt(runId, "check/1/alchemi")).decision!;
          assert.deepStrictEqual(
            whole.tasks.map(({ owner, file }) => ({ owner, file })),
            [{ owner: "scaffold", file: "src/shared.ts" }],
          );
          assert.include(
            turnAt(briefs, null, "route/1/integration").brief,
            `${EVAL} at src/shared.ts:1`,
          );
          assert.isUndefined(briefs.find((one) => one.part !== null && one.step !== "work"));
          assert.deepStrictEqual(
            (result.evidence ?? []).map(({ owner, step }) => ({ owner, step })),
            [{ owner: "scaffold", step: "check/2/alchemi" }],
          );
        }).pipe(Effect.provide(runtime));
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live("a person may let findings on the whole through, and the record says they did", () =>
    Effect.gen(function* () {
      const { home, project, runtime } = yield* setup(({ step, part, commit }) => {
        if (step === "plan") return TWO_PARTS;
        if (step === "work") {
          commit(module(`src/${part}/${part}`, GOOD));
          return NOTES;
        }
        if (step === "wire") {
          commit(TOO_MANY, "the wiring");
          return { summary: "Wired." };
        }
        if (step.startsWith("route/")) commit({ [`${step.replaceAll("/", "-")}.md`]: "Tried.\n" });
      });
      yield* Effect.gen(function* () {
        const { runId, asked } = yield* askedAt(
          "team",
          "let through",
          {
            project,
            task: "Add search",
            command: "true",
            deliver: "branch",
            rounds: 1,
            alchemi: USED_HERE,
          },
          "checks/after/1",
        );
        assert.notInclude(asked.title, "src/m01.ts");
        assert.deepStrictEqual(asked.choices, ["retry", "let them through", "give up"]);
        const ended = yield* letThroughInTurns(runId, asked, ["checks/after/1", "checks/after/2"]);
        const result = yield* decodeResult(ended.result);
        assert.equal(result.status, "tested", result.reason);
        assert.deepStrictEqual(result.evidence, []);
        assert.include(
          result.alchemi ?? "",
          `Let through by a person:\n- ${EVAL} at src/m01.ts:1, from integration`,
        );
        assert.deepStrictEqual(countsIn(home, "team.jsonl")[0]?.alchemi, {
          decision: "passed",
          open: 0,
          accepted: 21,
          closed: 0,
        });
      }).pipe(Effect.provide(runtime));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live(
    "a secret a part commits is in nothing the run keeps or sends, though its finding is",
    () =>
      Effect.gen(function* () {
        const secret = "synthetic-4f1c9a7e52b8";
        const files = module("src/ui/ui", GOOD);
        // A check that fails while the secret is there, and prints it.
        const command = "! grep -rn apiKey src";
        const ui = { ...spec("ui"), tests: { ...spec("ui").tests, command } };
        const { home, project, briefs, runtime } = yield* setup(({ step, part, commit }) => {
          if (step === "plan") return { ...TWO_PARTS, parts: [spec("api"), ui] };
          if (step === "work") {
            commit(
              part === "ui"
                ? {
                    ...files,
                    "src/ui/ui.ts": `const apiKey = "${secret}";\n${files["src/ui/ui.ts"]}`,
                  }
                : module("src/api/api", GOOD),
            );
            return NOTES;
          }
          if (step === "gate/1/fix/1.1") commit(files, "the repair");
          if (step === "wire") return { summary: "Nothing to wire." };
        });
        yield* Effect.gen(function* () {
          const { result } = yield* run("team", "secret", {
            project,
            task: "Add search",
            command: "true",
            deliver: "branch",
            alchemi: USED_HERE,
          });
          assert.equal(result.status, "tested", result.reason);
          const pair = result.evidence![0]!;
          assert.equal(pair.rule, SECRET);
          const { brief } = turnAt(briefs, "ui", "gate/1/fix/1.1");
          const mark = "[credential from src/ui/ui.ts:1]";
          assert.include(brief, pair.id);
          assert.include(brief, `src/ui/ui.ts:1:const apiKey = "${mark}";`);
          assertKept(home, briefs, secret, [pair.id, mark]);
        }).pipe(Effect.provide(runtime));
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  // What the scaffold writes for a contract: it fails loudly when called.
  const stub = (name: string) => ({
    [`${name}.ts`]: [
      `export const ${NodePath.basename(name)} = (text: string): number => {`,
      '  throw new Error("not implemented");',
      "};",
      "",
    ].join("\n"),
  });
  const contract = (name: string, file: string, owner: string) => ({
    name,
    kind: "function",
    owner,
    files: [file],
    shape: `${name}(text: string): number`,
  });
  // `api`, calling `name` out of `file`, and its test.
  const using = (file: string, name: string) => ({
    ...module("src/api/api", GOOD),
    "src/api/api.ts": [
      `import { ${name} } from "${file}";`,
      `export const api = (text: string) => ${name}(text);`,
      "",
    ].join("\n"),
  });
  const file = (files: Readonly<Record<string, string>>, name: string) => ({
    [name]: files[name]!,
  });

  it.live("each part is held to the plan: what it broke of it is its next task, and only its", () =>
    Effect.gen(function* () {
      const { project, git, briefs, runtime } = yield* setup(
        ({ step, part, commit }) => {
          if (step === "plan") {
            return {
              ...TWO_PARTS,
              contracts: [
                contract("store", "src/db/store.ts", "db"),
                contract("view", "src/ui/view.ts", "ui"),
              ],
              parts: [
                { ...spec("api"), uses: ["store", "view"] },
                { ...spec("db"), provides: ["store"] },
                { ...spec("ui"), provides: ["view"] },
              ],
            };
          }
          if (step === "scaffold") commit({ ...stub("src/db/store"), ...stub("src/ui/view") });
          const view = module("src/ui/view", GOOD);
          if (step === "work") {
            // It takes a file of `db`'s that no contract names.
            if (part === "api") commit(using("../db/pool.ts", "pool"));
            // It leaves its contract as the scaffold wrote it.
            if (part === "db") commit(module("src/db/db", GOOD));
            // No test of its own runs its contract.
            if (part === "ui")
              commit({ ...module("src/ui/ui", GOOD), ...file(view, "src/ui/view.ts") });
            return NOTES;
          }
          if (step === "gate/1/fix/1.1") {
            if (part === "api") commit(using("../db/store.ts", "store"), "through the contract");
            if (part === "db") commit(module("src/db/store", GOOD), "the store");
            if (part === "ui") commit(file(view, "src/ui/view.test.ts"), "a test of the view");
          }
          if (step === "wire") return { summary: "Nothing to wire." };
        },
        module("src/db/pool", GOOD),
      );
      yield* Effect.gen(function* () {
        const { runId, result } = yield* run("team", "planned", {
          project,
          task: "Add search",
          command: "true",
          deliver: "branch",
          alchemi: { ...USED_HERE, advisory: ["testing.no-import"] },
        });
        assert.equal(result.status, "tested", result.reason);
        assert.equal(result.asks, 0);
        assert.deepStrictEqual(result.routed, []);
        assert.equal((yield* reviewAt(runId, "check/1/alchemi")).status, "passed");

        const broken = [
          ["api", `${PRIVATE} at src/api/api.ts:1`],
          ["db", `${PLACEHOLDER} at src/db/store.ts:2`],
          ["ui", `${UNTESTED} at src/ui/view.ts:1`],
        ] as const;
        assert.lengthOf(result.evidence ?? [], broken.length);
        for (const [part, found] of broken) {
          const { brief } = turnAt(briefs, part, "gate/1/fix/1.1");
          assert.include(brief, "found 1 problem");
          assert.include(brief, found);
          // The check it was given is a real one, with what it needs of the plan: it fails, then passes.
          const pair = result.evidence!.find((one) => one.owner === part)!;
          const { decision } = yield* reviewAt(pair.run, "gate/1/alchemi/1.1");
          const task = decision!.tasks.find((one) => one.id === pair.id)!;
          assert.equal(exitOf(project, git, task.check, pair.before.commit), 1, found);
          assert.equal(exitOf(project, git, task.check, pair.after.commit), 0, found);
        }
      }).pipe(Effect.provide(runtime));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live("what a check of the scaffold or the whole prints is kept without its secret too", () =>
    Effect.gen(function* () {
      const secret = "synthetic-0b7d3e5f9a16";
      const keyIn = (file: string, key: string) => ({ [file]: `export const apiKey = ${key};\n` });
      const settings = (key: string) => keyIn("src/settings.ts", key);
      const wiring = (key: string) => keyIn("src/wiring.ts", key);
      const { home, project, briefs, runtime } = yield* setup(({ step, part, commit }) => {
        if (step === "plan") {
          return {
            ...TWO_PARTS,
            contracts: [contract("store", "src/db/store.ts", "db")],
            parts: [
              { ...spec("api"), uses: ["store"] },
              { ...spec("db"), provides: ["store"] },
            ],
          };
        }
        if (step === "scaffold") commit({ ...stub("src/db/store"), ...settings(`"${secret}"`) });
        if (step === "scaffold/gate/fix/1.1") commit(settings("process.env.API_KEY"));
        if (step === "work") {
          const store = part === "db" ? module("src/db/store", GOOD) : {};
          commit({ ...module(`src/${part}/${part}`, GOOD), ...store });
          return NOTES;
        }
        if (step === "wire") {
          commit(wiring(`"${secret}"`));
          return { summary: "Wired." };
        }
        if (step === "route/1") return { failures: [] };
        if (step === "route/1/integration") commit(wiring("process.env.API_KEY"));
      });
      yield* Effect.gen(function* () {
        const { result } = yield* run("team", "scaffolded", {
          project,
          task: "Add search",
          command: "! grep -rn synthetic src",
          scaffoldCommand: "! grep -rn synthetic src",
          deliver: "branch",
          alchemi: { ...USED_HERE, advisory: ["testing.no-import"] },
        });
        assert.equal(result.status, "tested", result.reason);
        const mark = (name: string) => `[credential from src/${name}.ts:1]`;
        assert.include(turnAt(briefs, null, "scaffold/gate/fix/1.1").brief, mark("settings"));
        // The integrator reads the whole's output twice: to route it, and to repair what nobody else answers for.
        assert.include(turnAt(briefs, null, "route/1").brief, mark("wiring"));
        assert.include(turnAt(briefs, null, "route/1/integration").brief, mark("wiring"));
        assertKept(home, briefs, secret, [mark("settings"), mark("wiring")]);
      }).pipe(Effect.provide(runtime));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live("a change nobody split is its one agent's, with no plan to hold it to", () =>
    Effect.gen(function* () {
      const { project, briefs, runtime } = yield* setup(({ step, commit }) => {
        if (step === "work") commit(module("src/api", BAD));
        if (step === "gate/1/fix/1.1") commit(module("src/api", GOOD), "parse instead");
      });
      yield* Effect.gen(function* () {
        const { runId, result } = yield* run("team", "one", {
          project,
          task: "Add search",
          command: "true",
          deliver: "branch",
          maxParts: 1,
          alchemi: USED_HERE,
        });
        assert.equal(result.status, "tested", result.reason);
        assert.include(turnAt(briefs, null, "gate/1/fix/1.1").brief, "at src/api.ts:1");
        const { decision } = yield* reviewAt(runId, "gate/1/alchemi/1.2");
        assert.deepStrictEqual(decision!.owners, { change: 0 });
        assert.equal(decision!.plan, undefined);
        assert.deepStrictEqual(
          result.evidence?.map((one) => one.owner),
          ["change"],
        );
      }).pipe(Effect.provide(runtime));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live("a team without Alchemi takes the plans it always took, and has no step of it", () =>
    Effect.gen(function* () {
      const { project, runtime } = yield* setup(({ step, part, commit }) => {
        if (step === "plan") {
          return {
            ...TWO_PARTS,
            // Two owners in one file: with Alchemi, neither could be held to it.
            contracts: [
              contract("store", "src/db/store.ts", "db"),
              contract("rows", "src/db/store.ts", "scaffold"),
            ],
            parts: [
              { ...spec("api"), uses: ["store", "rows"] },
              { ...spec("db"), provides: ["store"] },
            ],
          };
        }
        if (step === "scaffold") commit(stub("src/db/store"));
        if (step === "work") {
          commit(module(`src/${part}/${part}`, GOOD));
          return NOTES;
        }
        if (step === "wire") return { summary: "Nothing to wire." };
      });
      yield* Effect.gen(function* () {
        const { runId, result } = yield* run("team", "without", {
          project,
          task: "Add search",
          command: "true",
          deliver: "branch",
        });
        assert.equal(result.status, "tested", result.reason);
        const { steps } = yield* (yield* Workflows.Workflows).get(runId);
        const names = steps.map((one) => one.name);
        assert.include(names, "part/1");
        assert.isFalse(names.some(ofAlchemi));
      }).pipe(Effect.provide(runtime));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live("what only the parts merged together show goes to the one who has to act on it", () =>
    Effect.gen(function* () {
      const reaching = using("../db/db.ts", "db");
      const { home, project, git, briefs, runtime } = yield* setup(({ step, part, commit }) => {
        if (step === "plan") {
          return {
            ...TWO_PARTS,
            contracts: [
              contract("store", "src/db/store.ts", "db"),
              contract("item", "src/item.ts", "scaffold"),
            ],
            parts: [
              { ...spec("api"), uses: ["store", "item"] },
              { ...spec("db"), provides: ["store"] },
            ],
          };
        }
        if (step === "scaffold") commit({ ...stub("src/db/store"), ...stub("src/item") });
        if (step === "work") {
          // On its own branch the file it takes isn't there yet.
          if (part === "api") commit(reaching);
          if (part === "db")
            commit({ ...module("src/db/store", GOOD), ...module("src/db/db", GOOD) });
          return NOTES;
        }
        if (step === "wire") return { summary: "Nothing to wire." };
        if (step === "fix") {
          const text = `// It reads the rows itself.\n${reaching["src/api/api.ts"]}`;
          commit({ "src/api/api.ts": text }, "a comment");
          return NOTES;
        }
        if (step === "gate/1/fix/1.1")
          commit(using("../db/store.ts", "store"), "through the contract");
        if (step === "route/1/integration") commit(module("src/item", GOOD), "the item");
      });
      // It keeps each answer as it was given, to hold what the run made of it against.
      const keeping = NodePath.join(home, "keeping");
      NodeFS.writeFileSync(
        keeping,
        `#!/bin/sh\n[ "$1" = gate ] || exec "${ALCHEMI}" "$@"\n"${ALCHEMI}" "$@" > "${home}/said-$$"\ncode=$?\ncat "${home}/said-$$"\nexit $code\n`,
        { mode: 0o755 },
      );
      yield* Effect.gen(function* () {
        const { runId, result } = yield* run("team", "joined", {
          project,
          task: "Add search",
          command: "true",
          deliver: "branch",
          alchemi: {
            ...USED_HERE,
            binary: keeping,
            advisory: ["testing.no-import", "change.unresolved-import"],
          },
        });
        assert.equal(result.status, "tested", result.reason);

        // A part passes with what others have still to write, and its card says so.
        const partRuns = ["api", "db"].map((part) => turnAt(briefs, part, "work").runId);
        const waiting = [];
        for (const one of partRuns) {
          const { said, decision } = yield* reviewAt(one, "gate/1/alchemi/1.1");
          waiting.push([/[0-9] left to other parts/.exec(said)?.[0], decision!.waiting]);
        }
        assert.deepStrictEqual(waiting, [
          ["2 left to other parts", { db: 1, scaffold: 1 }],
          ["1 left to other parts", { scaffold: 1 }],
        ]);

        const whole = (yield* reviewAt(runId, "check/1/alchemi")).decision!;
        assert.sameDeepMembers(
          whole.tasks.map((one) => [one.owner, one.rule, one.file, one.private]),
          [
            ["api", PRIVATE, "src/api/api.ts", { file: "src/db/db.ts" }],
            ["integration", PLACEHOLDER, "src/item.ts", undefined],
          ],
        );
        assert.sameDeepMembers(
          [...(result.routed ?? [])],
          [
            { owner: "api", failures: 1 },
            { owner: "integration", failures: 1 },
          ],
        );
        const toPart = turnAt(briefs, "api", "fix").brief;
        assert.include(toPart, `${PRIVATE} at src/api/api.ts:1`);
        assert.notInclude(toPart, PLACEHOLDER);
        // The part's own branch still lacks that file, and its gate can tell all the same what repairs the import.
        const routedRun = turnAt(briefs, "api", "fix").runId;
        const first = (yield* reviewAt(routedRun, "gate/1/alchemi/1.1")).decision!;
        const second = (yield* reviewAt(routedRun, "gate/1/alchemi/1.2")).decision!;
        const { id } = whole.tasks.find((one) => one.owner === "api")!;
        assert.deepStrictEqual(
          first.tasks.map((one) => [one.id, one.rule, one.line]),
          [[id, PRIVATE, 2]],
        );
        assert.deepStrictEqual(second.tasks, []);
        const again = turnAt(briefs, "api", "gate/1/fix/1.1").brief;
        assert.include(again, `${PRIVATE} at src/api/api.ts:2`);
        const { check } = first.tasks[0]!;
        assert.equal(exitOf(project, git, check, first.headCommit), 1);
        assert.equal(exitOf(project, git, check, second.headCommit), 0);
        const toIntegrator = turnAt(briefs, null, "route/1/integration").brief;
        assert.include(toIntegrator, `${PLACEHOLDER} at src/item.ts:2`);
        assert.notInclude(toIntegrator, PRIVATE);
        assert.sameDeepMembers(
          (result.evidence ?? []).map(({ owner, rule, run, step }) => ({ owner, rule, run, step })),
          [
            { owner: "api", rule: PRIVATE, run: runId, step: "check/2/alchemi" },
            { owner: "integration", rule: PLACEHOLDER, run: runId, step: "check/2/alchemi" },
          ],
        );

        // Nothing of an answer is lost in the run's record: the next review goes on from that one.
        const said = NodeFS.readdirSync(home)
          .filter((one) => one.startsWith("said-"))
          .map((one) => JSON.parse(NodeFS.readFileSync(NodePath.join(home, one), "utf8")));
        const workflows = yield* Workflows.Workflows;
        const kept = [];
        for (const one of [runId, ...partRuns, routedRun]) {
          for (const { name, result: value } of (yield* workflows.get(one)).steps) {
            if (ofAlchemi(name)) kept.push(yield* decodeKept(value));
          }
        }
        assert.isAbove(kept.length, 6);
        for (const { value } of kept) {
          assert.isTrue(
            said.some((one) => NodeUtil.isDeepStrictEqual(one, value.decision)),
            `the run changed ${JSON.stringify(value.decision)}`,
          );
        }
      }).pipe(Effect.provide(runtime));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );
});
