/* oxlint-disable effecttsgo/node-builtin-import -- workflow engine test sets up real git repos and temp folders on disk */
// Alchemi in the checks gate (fork/workflows/ALCHEMI.md) in the real engine: chain.ts and checks-gate.ts with real git,
// stand-in agents, and a stand-in for Alchemi's binary. ALCHEMI_BIN=/path/to/alchemi runs it on the real one.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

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

const EVAL = "alchemi.security.dynamic-code";
const FOCUSED = "alchemi.quality.focused-test";
const SECRET = "alchemi.security.credential-literal";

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

interface Turn {
  readonly step: string;
  readonly tree: string;
  readonly brief: string;
  /** Git in its worktree. */
  readonly git: (...args: ReadonlyArray<string>) => string;
  /** Files written, or taken out for null, and committed. */
  readonly commit: (files: Readonly<Record<string, string | null>>, message?: string) => string;
}

interface Brief {
  readonly runId: string;
  readonly step: string;
  readonly brief: string;
}

const setup = Effect.fn("alchemiForkTest.setup")(function* (
  // What the stand-in agent does at each of its turns, and its answer.
  act: (turn: Turn) => Schema.Json | void,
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
  commit(project)({ "README.md": "web\n" }, "base");
  git(project, "push", "-q", "origin", "HEAD:main");

  const workflowsDir = NodePath.join(home, "workflows");
  NodeFS.mkdirSync(workflowsDir, { recursive: true });
  for (const file of ["chain.ts", "checks-gate.ts"]) {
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
    ),
    database,
  );

  const worktreeOf = new Map<string, string>();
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
        briefs.push({ runId: input.origin.runId, step, brief: input.prompt });
        const tree = worktreeOf.get(threadId)!;
        const output = act({
          step,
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
  file: Schema.String,
  line: Schema.Number,
});
const Reviewed = Schema.Struct({
  outcome: Schema.Literal("done"),
  value: Schema.Struct({
    status: Schema.String,
    decision: Schema.NullOr(
      Schema.Struct({
        tasks: Schema.Array(Finding),
        advisories: Schema.Array(Finding),
        changed: Schema.Array(Schema.Struct({ owner: Schema.String, change: Schema.String })),
      }),
    ),
  }),
});
const decodeReviewed = Schema.decodeUnknownEffect(Reviewed);
/** What the assertions read of a run's result. */
const Result = Schema.Struct({
  status: Schema.optional(Schema.String),
  reason: Schema.optional(Schema.String),
  branches: Schema.optional(Schema.Array(Schema.String)),
  head: Schema.optional(Schema.NullOr(Schema.String)),
  alchemi: Schema.optional(Schema.String),
  evidence: Schema.optional(Schema.Array(Evidence)),
  decision: Schema.optional(Schema.Json),
});
const decodeResult = Schema.decodeUnknownEffect(Result);
const decodeAsked = Schema.decodeUnknownEffect(
  Schema.Struct({
    title: Schema.String,
    choices: Schema.Array(Schema.String),
    data: Schema.optional(Schema.Struct({ body: Schema.String })),
  }),
);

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
    };
  });

/** A run taken to the question `name`, and what it asks there. */
const askedAt = (workflow: string, key: string, input: Schema.Json, name: string) =>
  Effect.gen(function* () {
    const workflows = yield* Workflows.Workflows;
    const { runId } = yield* workflows.start(workflow, input, { idempotencyKey: key });
    const waiting = yield* workflows.waitFor(
      runId,
      (one) => one.endedAt !== null || one.status === "paused" || one.detail === name,
    );
    assert.equal(waiting.detail, name, `${waiting.status}: ${String(waiting.detail)}`);
    const { request } = (yield* workflows.get(runId)).questions.find((one) => one.name === name)!;
    return { runId, asked: yield* decodeAsked(request) };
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

/** What Alchemi said at `step` of a run. */
const reviewAt = (runId: string, step: string) =>
  Effect.gen(function* () {
    const workflows = yield* Workflows.Workflows;
    const found = (yield* workflows.get(runId)).steps.find((one) => one.name === step);
    assert.isDefined(found, `${step} isn't one of the run's steps`);
    return (yield* decodeReviewed(found!.result)).value;
  });

const turnAt = (briefs: ReadonlyArray<Brief>, step: string) => {
  const found = briefs.find((one) => one.step === step);
  assert.isDefined(found, `no turn ${step}`);
  return found!;
};

/** Every file the run left beside the repositories: its store, its lines, whatever else it writes. */
const artifactsOf = (home: string) =>
  NodeFS.readdirSync(home, { recursive: true, encoding: "utf8" })
    .filter((file) => !/^(?:served|project|by-hand|workflows)(?:\/|$)/.test(file))
    .map((file) => NodePath.join(home, file))
    .filter((path) => NodeFS.statSync(path).isFile())
    .map((path) => ({ path, bytes: NodeFS.readFileSync(path) }));

/** That `secret` is in nothing the run kept or sent, as it is or in a form that gives it away; the finding is. */
const assertKept = (
  home: string,
  briefs: ReadonlyArray<Brief>,
  secret: string,
  finding: { readonly id: string },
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
  const holding = kept.filter(({ bytes }) => bytes.includes(finding.id)).map(({ path }) => path);
  assert.isTrue(
    holding.some((path) => path.includes("state.sqlite")),
    "the run's store has no trace of the finding, so the search proves nothing",
  );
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
        assert.deepStrictEqual(asked("chain"), field);
        assert.deepStrictEqual(asked("checks-gate"), {
          ...field,
          description: '{"base":"origin/main"} has Alchemi review each commit too.',
        });
      }).pipe(Effect.provide(runtime));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live("an Alchemi that can't run ends the run before any agent is paid", () =>
    Effect.gen(function* () {
      const { project, briefs, runtime } = yield* setup(() => undefined);
      yield* Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const { runId } = yield* workflows.start(
          "chain",
          { project, cards: [{ task: "One" }], alchemi: { binary: "/nowhere/alchemi" } },
          { idempotencyKey: "missing" },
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
          alchemi: { binary: ALCHEMI, advisory: [FOCUSED] },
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
        const { brief } = turnAt(briefs, "card/2/gate/fix/1.1");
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
          alchemi: { binary: ALCHEMI, base: "origin/main" },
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
            alchemi: { binary: ALCHEMI, base: "origin/main" },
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
        const { decision } = yield* reviewAt(runId, "alchemi/1.1");
        assertKept(home, briefs, secret, decision!.tasks[0]!);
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
          const alchemi = { binary: ALCHEMI, base: "origin/main" };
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
          { project, cards: [{ task: "One" }, { task: "Two" }], alchemi: { binary: ALCHEMI } },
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
});
