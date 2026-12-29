/* oxlint-disable effecttsgo/node-builtin-import -- workflow engine test sets up real git repos on disk */
// fork/workflows/rival.ts, and dreamstack.ts, which runs several, in the real engine, with real git and the fixture's
// evaluator, or one that misbehaves. No agent starts in it, and a test says so.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { readTrace, replay, reportLines } from "../fork/workflowReplay.ts";
import { makeTraces, WorkflowTraces } from "../fork/workflowTrace.ts";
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
import { nextScheduledRunAt } from "../scheduledTasks/Schedule.ts";
import { WorkflowAgents } from "./WorkflowAgents.ts";
import * as WorkflowEngine from "./WorkflowEngine.ts";
import { WorkflowForge, unavailable } from "./WorkflowForge.ts";
import { WorkflowHome } from "./WorkflowHome.ts";
import * as WorkflowRuntime from "./WorkflowRuntime.ts";
import { type ThreadUsage, WorkflowThreads } from "./WorkflowThreads.ts";
import * as Workflows from "./Workflows.ts";

const FORK = NodePath.resolve(import.meta.dirname, "../../../../fork");
const FIXTURE = NodePath.join(FORK, "research/fixture.mjs");

const UNUSED: ThreadUsage = {
  turns: 0,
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

const setup = Effect.fn("rivalForkTest.setup")(function* () {
  const home = yield* Effect.acquireRelease(
    Effect.sync(() =>
      NodeFS.realpathSync.native(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "rival-fork-"))),
    ),
    (dir) => Effect.sync(() => NodeFS.rmSync(dir, { recursive: true, force: true })),
  );
  const project = NodePath.join(home, "project");
  NodeChildProcess.execFileSync(process.execPath, [FIXTURE, "--out", project]);
  const git = (...args: ReadonlyArray<string>) =>
    NodeChildProcess.execFileSync("git", args, { cwd: project, encoding: "utf8" }).trim();

  const workflowsDir = NodePath.join(home, "workflows");
  NodeFS.mkdirSync(workflowsDir);
  // Side by side, as someone who wants both has them.
  for (const name of ["rival.ts", "dreamstack.ts", "dreamstack-nightly.ts"]) {
    NodeFS.copyFileSync(NodePath.join(FORK, "workflows", name), NodePath.join(workflowsDir, name));
  }
  NodeFS.cpSync(NodePath.join(FORK, "workflows/lib"), NodePath.join(workflowsDir, "lib"), {
    recursive: true,
  });
  /** What the server's owner sets up. `first` runs in the evaluator before the fixture's own, on the request `asked`. */
  const allow = (first?: string) => {
    let tools = NodePath.dirname(FIXTURE);
    if (first !== undefined) {
      tools = NodePath.join(home, "tools");
      NodeFS.mkdirSync(tools);
      // Beside the workflows' lib/, as in a checkout.
      NodeFS.copyFileSync(
        NodePath.join(FORK, "research/rerun.mjs"),
        NodePath.join(tools, "rerun.mjs"),
      );
      NodeFS.writeFileSync(
        NodePath.join(tools, "fixture.mjs"),
        `import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
const asked = JSON.parse(process.argv[3]);
${first}
NodeChildProcess.execFileSync(process.execPath, [${JSON.stringify(FIXTURE)}, ...process.argv.slice(2)], { stdio: "inherit" });
`,
      );
    }
    const config = JSON.stringify({ roots: [home], tools });
    NodeFS.writeFileSync(NodePath.join(home, "research.json"), config, { mode: 0o600 });
  };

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
  // The engine journals a step after its effects land: this says when a run's trace has its end.
  const traces = NodePath.join(home, "traces");
  const written = yield* makeTraces(traces);
  const traced = yield* Deferred.make<void>();
  const recorder = WorkflowTraces.of({
    ...written,
    record: (runId, line) =>
      Effect.tap(written.record(runId, line), () =>
        line.kind === "end" ? Deferred.succeed(traced, undefined) : Effect.void,
      ),
  });
  const started: Array<string> = [];
  const runtime = Layer.effectContext(
    WorkflowRuntime.make(
      Effect.succeed((definitions) =>
        WorkflowEngine.layer(definitions).pipe(
          Layer.provide(
            Layer.succeed(
              WorkflowAgents,
              WorkflowAgents.of({
                start: ({ origin, key }) =>
                  Effect.sync(() => {
                    started.push(origin.step);
                    return { threadId: "thread", turnId: key };
                  }),
                result: () => Effect.succeed({ ending: "failed" as const, detail: "", reply: "" }),
                interrupt: () => Effect.succeed("stopped" as const),
              }),
            ),
          ),
          Layer.provide(Layer.succeed(WorkflowForge, WorkflowForge.of(unavailable))),
          Layer.provide(
            Layer.succeed(
              WorkflowThreads,
              WorkflowThreads.of({
                usage: () => Effect.succeed(UNUSED),
                post: () => Effect.void,
                provider: () => Effect.succeed(null),
              }),
            ),
          ),
          Layer.provide(Layer.succeed(WorkflowTraces, recorder)),
          Layer.provide(Layer.succeed(WorkflowHome, { dir: home })),
          Layer.provide(database),
          Layer.provide(NodeCrypto.layer),
        ),
      ),
      workflowsDir,
      Effect.succeed(true),
    ),
  );
  const payload = {
    project,
    baseCommit: git("rev-parse", "HEAD"),
    task: "Reduce query latency while preserving every ordered result.",
    adapter: "fixture-v1",
    mode: "fixture",
    policy: "pilot-v1",
    seed: 41,
    candidateCount: 2,
  };
  const { task, seed, candidateCount: _, ...common } = payload;
  const campaign = {
    ...common,
    campaign: "nightly",
    tasks: ["a", "b"].map((id) => ({ id, task, seed })),
    onFailure: "continue",
  };
  /** An evaluator that waits `at` some point, such as its turn on B's patch, while `hold` is there, once it has said its process id. It ends
   * only by force, so what doesn't wait for it to stop is seen to. */
  const hold = NodePath.join(home, "hold");
  const pid = NodePath.join(home, "pid");
  // Every one that begins while that process is there still is an overlap.
  const overlaps = NodePath.join(home, "overlaps");
  const holdingAt = (at: string) => `try {
  process.kill(Number(NodeFS.readFileSync(${JSON.stringify(pid)}, "utf8")), 0);
  NodeFS.appendFileSync(${JSON.stringify(overlaps)}, asked.step + "\\n");
} catch {}
if (${at} && NodeFS.existsSync(${JSON.stringify(hold)})) {
  process.on("SIGTERM", () => {});
  NodeFS.writeFileSync(${JSON.stringify(`${pid}.tmp`)}, String(process.pid));
  NodeFS.renameSync(${JSON.stringify(`${pid}.tmp`)}, ${JSON.stringify(pid)});
  while (NodeFS.existsSync(${JSON.stringify(hold)})) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}`;
  const holding = holdingAt('asked.patch === "fast-correct"');
  const held = Effect.callback<void>((resume) => {
    const watching = NodeFS.watch(home, (_event, name) => {
      if (name !== "pid") return;
      watching.close();
      resume(Effect.void);
    });
    return Effect.sync(() => watching.close());
  });
  const heldBy = () => Number(NodeFS.readFileSync(pid, "utf8"));
  const isGone = (one: number) => assert.throws(() => process.kill(one, 0));
  /** The run's evidence, from its folder. */
  const manifestOf = (runId: string) =>
    JSON.parse(
      NodeFS.readFileSync(NodePath.join(home, "research", runId, "manifest.json"), "utf8"),
    );
  const branches = () => git("branch", "--format=%(refname:short)").split("\n");
  const worktrees = () => git("worktree", "list").split("\n").length;
  return {
    home,
    project,
    git,
    allow,
    runtime,
    payload,
    manifestOf,
    branches,
    worktrees,
    started,
    traces,
    traced,
    workflowsDir,
    campaign,
    hold,
    holding,
    holdingAt,
    held,
    heldBy,
    isGone,
    overlaps,
  };
});

const runCampaign = (payload: unknown, key = "night") =>
  Effect.gen(function* () {
    const workflows = yield* Workflows.Workflows;
    return (yield* workflows.start("dreamstack", payload, { idempotencyKey: key })).runId;
  });
const contests = Effect.gen(function* () {
  const workflows = yield* Workflows.Workflows;
  return (yield* workflows.list()).filter((run) => run.workflow === "dreamstack-contest");
});
interface Outcome {
  readonly id: string;
  readonly state: string;
  readonly reason: string | null;
  readonly winner: string | null;
  readonly standing: string | null;
  readonly synthetic: boolean;
  readonly evidence: string | null;
  readonly rerunId: string | null;
  readonly review: string | null;
}
const outcomes = (run: { readonly result: unknown; readonly status: string; detail: unknown }) => {
  assert.equal(run.status, "completed", `${run.status}: ${String(run.detail)}`);
  return (run.result as { readonly tasks: ReadonlyArray<Outcome> }).tasks;
};

const start = (payload: unknown) =>
  Effect.gen(function* () {
    const workflows = yield* Workflows.Workflows;
    return yield* workflows.start("rival", payload, { idempotencyKey: "one" });
  });
const ended = (runId: string) =>
  Effect.gen(function* () {
    const workflows = yield* Workflows.Workflows;
    return yield* workflows.waitFor(
      runId,
      (one) => one.endedAt !== null || one.status === "paused",
    );
  });

describe("the rival workflow in the engine", () => {
  it.live(
    "a contest ends with the right patch provisionally ahead, its evidence, and the project as it was",
    () =>
      Effect.gen(function* () {
        const { home, git, allow, runtime, payload, manifestOf, branches, worktrees, started } =
          yield* setup();
        allow();
        yield* Effect.gen(function* () {
          const workflows = yield* Workflows.Workflows;
          const { runId } = yield* start(payload);
          // Asked for twice, it's one contest.
          assert.equal((yield* start(payload)).runId, runId);
          const run = yield* ended(runId);
          assert.equal(run.status, "completed", `${run.status}: ${String(run.detail)}`);
          assert.deepInclude(run.result as object, {
            state: "completed",
            winner: "B",
            standing: "provisional",
            synthetic: true,
          });
          const manifest = manifestOf(runId);
          assert.equal(manifest.run.runId, runId);
          assert.equal(manifest.measurements.length, 15);

          const { steps } = yield* workflows.get(runId);
          const names = steps.map((one) => one.name);
          assert.equal(new Set(names).size, names.length);
          assert.includeMembers(names, ["candidate/A/tree", "candidate/B/tree", "judge/round/5"]);
          // Neither the answers it was judged by nor the documents they name.
          assert.notMatch(JSON.stringify({ steps, run }), /"d\d+"|expected/u);

          assert.deepEqual(started, []);
          assert.equal(git("rev-parse", "HEAD"), payload.baseCommit);
          assert.equal(git("status", "--porcelain"), "");
          assert.equal(worktrees(), 1);
          assert.lengthOf(branches(), 3);
          assert.isFalse(NodeFS.existsSync(NodePath.join(home, "rival", runId)));
        }).pipe(Effect.provide(runtime));
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live("a replay of a contest's trace measures nothing, and leaves its win provisional", () =>
    Effect.gen(function* () {
      const { home, allow, runtime, payload, manifestOf, traces, traced } = yield* setup();
      const asked = NodePath.join(home, "asked");
      allow(`NodeFS.appendFileSync(${JSON.stringify(asked)}, asked.step + "\\n");`);
      const runId = yield* Effect.gen(function* () {
        const { runId } = yield* start(payload);
        assert.equal((yield* ended(runId)).status, "completed");
        yield* Deferred.await(traced);
        return runId;
      }).pipe(Effect.provide(runtime));
      const count = () => NodeFS.readFileSync(asked, "utf8").trim().split("\n").length;
      const before = manifestOf(runId);
      // Two turns, the checks and five rounds.
      assert.equal(count(), 8);

      const [definition] = yield* WorkflowRuntime.loadDefinitions(
        NodePath.join(home, "workflows/rival.ts"),
      );
      const report = yield* replay(definition!, yield* readTrace(traces, runId));
      assert.isTrue(report.same, reportLines(report).join("\n"));
      assert.equal(count(), 8);
      assert.deepEqual(manifestOf(runId), before);
      assert.equal(before.verdict.standing, "provisional");
      assert.deepEqual(NodeFS.readdirSync(NodePath.join(home, "research")), [runId]);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live("a contender that fails keeps its reason, and the other is still judged", () =>
    Effect.gen(function* () {
      const { home, allow, runtime, payload, manifestOf, branches } = yield* setup();
      // Research is turned off meanwhile too, which is for the next contest and not for this one.
      allow(`if (asked.patch === "skipped-query") {
  NodeFS.rmSync(${JSON.stringify(NodePath.join(home, "research.json"))});
  process.exit(7);
}`);
      yield* Effect.gen(function* () {
        const { runId } = yield* start(payload);
        const run = yield* ended(runId);
        assert.equal(run.status, "completed", `${run.status}: ${String(run.detail)}`);
        assert.deepInclude(run.result as object, {
          winner: "B",
          failedGates: [
            { slot: "A", gate: "no_change" },
            { slot: "A", gate: "turn_failed" },
          ],
        });
        const [a, b] = manifestOf(runId).candidates;
        assert.deepInclude(a, {
          slot: "A",
          patchDigest: null,
          terminalReason: "it ended with 7",
        });
        assert.deepInclude(b, { slot: "B", terminalReason: null });
        // Only the one with a commit is kept.
        assert.lengthOf(branches(), 2);
      }).pipe(Effect.provide(runtime));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live("a contest whose report can't be written still cleans up", () =>
    Effect.gen(function* () {
      const { home, allow, runtime, payload, worktrees } = yield* setup();
      // Something in the way of the run's report, which no try gets past.
      allow(`if (asked.step === "stage") {
  const [run] = NodeFS.readdirSync(${JSON.stringify(NodePath.join(home, "research"))});
  NodeFS.mkdirSync(${JSON.stringify(NodePath.join(home, "research"))} + "/" + run + "/closed.json");
}`);
      yield* Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const { runId } = yield* start(payload);
        assert.equal((yield* ended(runId)).status, "paused");
        yield* workflows.cancel(runId, "it can't be written");
        assert.equal(worktrees(), 1);
        assert.isFalse(NodeFS.existsSync(NodePath.join(home, "rival", runId)));
      }).pipe(Effect.provide(runtime));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live("a cancelled contest stops what it runs, reports what it had and cleans up", () =>
    Effect.gen(function* () {
      const { home, allow, runtime, payload, manifestOf, branches, worktrees } = yield* setup();
      const pid = NodePath.join(home, "pid");
      allow(`if (asked.patch === "fast-correct") {
  NodeFS.writeFileSync(${JSON.stringify(`${pid}.tmp`)}, String(process.pid));
  NodeFS.renameSync(${JSON.stringify(`${pid}.tmp`)}, ${JSON.stringify(pid)});
  for (;;) await new Promise((resolve) => setTimeout(resolve, 1000));
}`);
      yield* Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const { runId } = yield* start(payload);
        yield* Effect.callback<void>((resume) => {
          const watching = NodeFS.watch(home, (_, name) => {
            if (name !== "pid") return;
            watching.close();
            resume(Effect.void);
          });
        });
        yield* workflows.cancel(runId, "not needed");
        const run = yield* ended(runId);
        assert.equal(run.status, "cancelled");
        assert.throws(() => process.kill(Number(NodeFS.readFileSync(pid, "utf8")), 0));
        const { run: record, verdict, candidates } = manifestOf(runId);
        assert.equal(record.state, "cancelled");
        assert.isNull(verdict);
        assert.deepEqual(
          candidates.map((one: { slot: string }) => one.slot),
          ["A"],
        );
        assert.equal(worktrees(), 1);
        assert.lengthOf(branches(), 2);
      }).pipe(Effect.provide(runtime));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live(
    "a server that was down while a turn's time ran out ends the contest, not the contender",
    () =>
      Effect.gen(function* () {
        const { home, allow, runtime, payload, manifestOf, worktrees, hold, holding, held } =
          yield* setup();
        allow(holding);
        NodeFS.writeFileSync(hold, "");
        const runId = yield* Effect.gen(function* () {
          const [, { runId }] = yield* Effect.all([held, start(payload)], {
            concurrency: "unbounded",
          });
          return runId;
        }).pipe(Effect.provide(runtime));
        NodeFS.rmSync(hold);
        const deadline = NodePath.join(home, "research", runId, "deadlines/turn-B.json");
        NodeFS.rmSync(deadline);
        NodeFS.writeFileSync(deadline, JSON.stringify({ until: 0 }));
        yield* Effect.gen(function* () {
          const run = yield* ended(runId);
          assert.equal(run.status, "completed", `${run.status}: ${String(run.detail)}`);
          assert.deepInclude(run.result as object, {
            state: "timed_out",
            winner: null,
            failedGates: [],
          });
          assert.isNull(manifestOf(runId).verdict);
          assert.equal(worktrees(), 1);
        }).pipe(Effect.provide(runtime));
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live("the next contest begins once a cancelled one has stopped", () =>
    Effect.gen(function* () {
      const { home, allow, runtime, payload } = yield* setup();
      const pid = NodePath.join(home, "pid");
      const overlaps = NodePath.join(home, "overlaps");
      // The first is ended only by force. Any that begins while it is there still is an overlap.
      allow(`if (NodeFS.existsSync(${JSON.stringify(pid)})) {
  try {
    process.kill(Number(NodeFS.readFileSync(${JSON.stringify(pid)}, "utf8")), 0);
    NodeFS.appendFileSync(${JSON.stringify(overlaps)}, asked.step + "\\n");
  } catch {}
} else {
  process.on("SIGTERM", () => {});
  NodeFS.writeFileSync(${JSON.stringify(`${pid}.tmp`)}, String(process.pid));
  NodeFS.renameSync(${JSON.stringify(`${pid}.tmp`)}, ${JSON.stringify(pid)});
  for (;;) await new Promise((resolve) => setTimeout(resolve, 1000));
}`);
      yield* Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const held = Effect.callback<void>((resume) => {
          const watching = NodeFS.watch(home, (_event, name) => {
            if (name !== "pid") return;
            watching.close();
            resume(Effect.void);
          });
          return Effect.sync(() => watching.close());
        });
        const [, { runId }] = yield* Effect.all([held, start(payload)], {
          concurrency: "unbounded",
        });
        const next = yield* workflows.start("rival", payload, { idempotencyKey: "two" });
        yield* workflows.waitFor(next.runId, (one) => one.status === "waiting");
        yield* workflows.cancel(runId, "not needed");
        const run = yield* ended(next.runId);
        assert.equal(run.status, "completed", `${run.status}: ${String(run.detail)}`);
        assert.deepInclude(run.result as object, { winner: "B" });
        assert.isFalse(NodeFS.existsSync(overlaps));
      }).pipe(Effect.provide(runtime));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live("a contest nobody set up, or that asks for more, ends before it makes anything", () =>
    Effect.gen(function* () {
      const { home, allow, runtime, payload, branches } = yield* setup();
      yield* Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const refused = yield* ended((yield* start(payload)).runId);
        assert.equal(refused.status, "stopped", `${refused.status}: ${String(refused.detail)}`);
        assert.include(String(refused.detail), "research isn't set up here");
        allow();
        const other = yield* workflows.start(
          "rival",
          { ...payload, baseCommit: "0".repeat(40) },
          { idempotencyKey: "two" },
        );
        assert.equal((yield* ended(other.runId)).status, "stopped");
        assert.deepEqual(branches(), ["main"]);
        assert.isFalse(NodeFS.existsSync(NodePath.join(home, "rival")));
      }).pipe(Effect.provide(runtime));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );
});

describe("the dreamstack workflow in the engine", () => {
  it.live(
    "two campaigns started at once take turns, and every win is run again before it stands",
    () =>
      Effect.gen(function* () {
        const { home, allow, runtime, campaign, manifestOf, started } = yield* setup();
        const busy = NodePath.join(home, "busy");
        const overlaps = NodePath.join(home, "overlaps");
        allow(`try { NodeFS.mkdirSync(${JSON.stringify(busy)}); }
catch { NodeFS.appendFileSync(${JSON.stringify(overlaps)}, asked.step + "\\n"); }
process.on("exit", () => NodeFS.rmSync(${JSON.stringify(busy)}, { recursive: true, force: true }));`);
        yield* Effect.gen(function* () {
          const [one, two] = yield* Effect.all(
            [
              runCampaign(campaign),
              runCampaign({ ...campaign, campaign: "other", tasks: campaign.tasks.slice(1) }, "2"),
              // Asked for twice, it's one campaign.
              runCampaign(campaign),
            ],
            { concurrency: "unbounded" },
          );
          const all = [...outcomes(yield* ended(one)), ...outcomes(yield* ended(two))];
          assert.lengthOf(all, 3);
          for (const outcome of all) {
            assert.deepInclude(outcome, {
              state: "measured",
              winner: "B",
              standing: "reproduced",
              synthetic: true,
              review: null,
            });
            const first = manifestOf(NodePath.basename(outcome.evidence!)).run.runId;
            assert.equal(manifestOf(outcome.rerunId!).run.parentId, first);
          }
          assert.lengthOf(yield* contests, 3);
          assert.isFalse(NodeFS.existsSync(overlaps));
          assert.deepEqual(started, []);
          assert.isNull(((yield* ended(one)).result as { cost: unknown }).cost);
        }).pipe(Effect.provide(runtime));
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live(
    "a server that restarts during a campaign's first contest finishes both, each run once",
    () =>
      Effect.gen(function* () {
        const { home, allow, runtime, campaign, hold, holding, held } = yield* setup();
        allow(holding);
        NodeFS.writeFileSync(hold, "");
        const runId = yield* Effect.gen(function* () {
          const [, id] = yield* Effect.all([held, runCampaign(campaign)], {
            concurrency: "unbounded",
          });
          return id;
        }).pipe(Effect.provide(runtime));
        NodeFS.rmSync(hold);
        const deadline = (id: string) =>
          JSON.parse(
            NodeFS.readFileSync(
              NodePath.join(home, "research", id, "deadlines/turn-B.json"),
              "utf8",
            ),
          ).until as number;
        const [begun] = NodeFS.readdirSync(NodePath.join(home, "research"));
        const before = deadline(begun!);
        yield* Effect.gen(function* () {
          const [a, b] = outcomes(yield* ended(runId));
          assert.deepInclude(a, { state: "measured", standing: "reproduced" });
          assert.deepInclude(b, { state: "measured", standing: "reproduced" });
          assert.equal(NodePath.basename(a!.evidence!), begun);
          assert.equal(deadline(begun!), before);
          assert.lengthOf(yield* contests, 2);
          // Two contests, and one fresh run of each.
          assert.lengthOf(NodeFS.readdirSync(NodePath.join(home, "research")), 4);
        }).pipe(Effect.provide(runtime));
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live(
    "a contest that is cancelled has stopped before the next begins, its campaign's or another's",
    () =>
      Effect.gen(function* () {
        const {
          allow,
          runtime,
          payload,
          campaign,
          hold,
          holding,
          held,
          heldBy,
          isGone,
          worktrees,
          overlaps,
        } = yield* setup();
        allow(holding);
        NodeFS.writeFileSync(hold, "");
        yield* Effect.gen(function* () {
          const workflows = yield* Workflows.Workflows;
          /** What `act` leads to: another contest held, in a process of its own once `before` has gone. */
          const nextHeld = <A, E, R>(before: number, act: Effect.Effect<A, E, R>) =>
            Effect.gen(function* () {
              const [, done] = yield* Effect.all([held, act], { concurrency: "unbounded" });
              isGone(before);
              const all = yield* contests;
              return { done, going: all.find((one) => one.endedAt === null)!.runId, pid: heldBy() };
            });
          const [, runId] = yield* Effect.all([held, runCampaign(campaign)], {
            concurrency: "unbounded",
          });
          const first = heldBy();
          const byHand = yield* workflows.start("dreamstack-contest", payload, {
            idempotencyKey: "by-hand",
          });
          const refused = yield* ended(byHand.runId);
          assert.deepEqual(
            [refused.status, refused.detail],
            ["stopped", "only a campaign starts this one: by hand, start rival"],
          );

          // Another campaign waits its turn. It takes the place of the one that is cancelled, with all its tasks.
          const next = yield* runCampaign({ ...campaign, campaign: "next" }, "next");
          yield* workflows.waitFor(next, (one) => one.status === "waiting");
          const a = yield* nextHeld(first, workflows.cancel(runId, "not tonight"));
          assert.equal((yield* ended(runId)).status, "cancelled");
          // A person ends its first contest, and it goes on to the second.
          const b = yield* nextHeld(a.pid, workflows.cancel(a.going, "not this one"));
          yield* workflows.cancel(b.going, "nor this");
          isGone(b.pid);
          assert.deepEqual(
            outcomes(yield* ended(next)).map((one) => [one.id, one.state, one.reason]),
            [
              ["a", "cancelled", "not this one"],
              ["b", "cancelled", "nor this"],
            ],
          );
          assert.equal(worktrees(), 1);

          // One that is to stop at the first contest that wasn't measured does.
          const last = yield* nextHeld(
            b.pid,
            runCampaign({ ...campaign, onFailure: "stop" }, "last"),
          );
          yield* workflows.cancel(last.going, "not this one");
          const [c, d] = outcomes(yield* ended(last.done));
          assert.deepInclude(c, { state: "cancelled", reason: "not this one", winner: null });
          assert.deepInclude(d, { state: "deferred", winner: null });
          assert.isFalse(NodeFS.existsSync(overlaps));
        }).pipe(Effect.provide(runtime));
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live("a campaign cancelled in a fresh run has stopped before the next begins", () =>
    Effect.gen(function* () {
      const { allow, runtime, campaign, hold, holdingAt, held, heldBy, isGone, overlaps } =
        yield* setup();
      // Only a fresh run asks for the project.
      allow(holdingAt('asked.step === "project"'));
      NodeFS.writeFileSync(hold, "");
      yield* Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const [, runId] = yield* Effect.all([held, runCampaign(campaign)], {
          concurrency: "unbounded",
        });
        const first = heldBy();
        const next = yield* runCampaign({ ...campaign, campaign: "next" }, "next");
        yield* workflows.waitFor(next, (one) => one.status === "waiting");
        // The next one's own fresh run is held too, after a whole contest.
        yield* Effect.all([held, workflows.cancel(runId, "not tonight")], {
          concurrency: "unbounded",
        });
        isGone(first);
        assert.isFalse(NodeFS.existsSync(overlaps));
        yield* workflows.cancel(next, "nor this");
        isGone(heldBy());
      }).pipe(Effect.provide(runtime));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live("a campaign's end holds: no contest that can't fit, and a fresh run cut off by it", () =>
    Effect.gen(function* () {
      const { allow, runtime, campaign, workflowsDir } = yield* setup();
      // Forty seconds a task and sixty in all, for two hours and eight.
      for (const [file, from, to] of [
        ["lib/evidence.mjs", "contestMinutes: 120,", "contestMinutes: 40 / 60,"],
        ["lib/campaign.mjs", "campaignMinutes: 480,", "campaignMinutes: 1,"],
      ] as const) {
        const path = NodePath.join(workflowsDir, file);
        const text = NodeFS.readFileSync(path, "utf8");
        assert.include(text, from);
        NodeFS.writeFileSync(path, text.replace(from, to));
      }
      // Only a fresh run asks for the project.
      allow(
        'if (asked.step === "project") for (;;) await new Promise((r) => setTimeout(r, 1000));',
      );
      yield* Effect.gen(function* () {
        const [a, b] = outcomes(yield* ended(yield* runCampaign(campaign)));
        assert.deepInclude(a, { state: "measured", winner: "B", standing: "provisional" });
        assert.include(a!.review, "it took too long");
        assert.deepInclude(b, {
          state: "deferred",
          reason: "there is not enough time left for it",
        });
        assert.lengthOf(yield* contests, 1);
      }).pipe(Effect.provide(runtime));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live("a contest whose time is over before it begins isn't begun", () =>
    Effect.gen(function* () {
      const { home, allow, runtime, campaign, workflowsDir } = yield* setup();
      allow();
      // As when the server is down between its place and its start.
      const rules = NodePath.join(workflowsDir, "lib/evidence.mjs");
      const text = NodeFS.readFileSync(rules, "utf8");
      assert.include(text, "contestMinutes: 120,");
      NodeFS.writeFileSync(rules, text.replace("contestMinutes: 120,", "contestMinutes: 0,"));
      yield* Effect.gen(function* () {
        const all = outcomes(yield* ended(yield* runCampaign(campaign)));
        assert.deepEqual(
          all.map((one) => [one.state, one.reason]),
          [
            ["timed_out", "its time was up"],
            ["timed_out", "its time was up"],
          ],
        );
        assert.isFalse(NodeFS.existsSync(NodePath.join(home, "research")));
      }).pipe(Effect.provide(runtime));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live("a campaign begins no contest by other rules than it began with", () =>
    Effect.gen(function* () {
      const { allow, runtime, campaign, workflowsDir, hold, holding, held } = yield* setup();
      allow(holding);
      NodeFS.writeFileSync(hold, "");
      // The policy is another once the first contest goes on, as after an update.
      const rules = NodePath.join(workflowsDir, "lib/evidence.mjs");
      const text = NodeFS.readFileSync(rules, "utf8");
      assert.include(text, "contestMinutes: 120,");
      const minutes = `get contestMinutes() { return NodeFS.existsSync(${JSON.stringify(hold)}) ? 120 : 119; },`;
      NodeFS.writeFileSync(rules, text.replace("contestMinutes: 120,", minutes));
      yield* Effect.gen(function* () {
        const [, runId] = yield* Effect.all([held, runCampaign(campaign)], {
          concurrency: "unbounded",
        });
        NodeFS.rmSync(hold);
        const [, b] = outcomes(yield* ended(runId));
        assert.deepInclude(b, {
          state: "deferred",
          reason: "its policy changed since it began",
        });
        assert.lengthOf(yield* contests, 1);
      }).pipe(Effect.provide(runtime));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live(
    "a contest that hangs past its time is ended, and one that is refused leaves its reason",
    () =>
      Effect.gen(function* () {
        const { home, allow, runtime, campaign, workflowsDir } = yield* setup();
        // Five seconds in place of two hours.
        const rules = NodePath.join(workflowsDir, "lib/evidence.mjs");
        const text = NodeFS.readFileSync(rules, "utf8");
        assert.include(text, "contestMinutes: 120,");
        NodeFS.writeFileSync(
          rules,
          text.replace("contestMinutes: 120,", "contestMinutes: 5 / 60,"),
        );
        // Something in the way of what the contest keeps next, so its run rests, for a person. The next contest reads a
        // file that anyone can write, and doesn't believe it.
        allow(`NodeFS.chmodSync(${JSON.stringify(NodePath.join(home, "research.json"))}, 0o666);
const run = asked.tree.split("/").at(-2);
NodeFS.mkdirSync(${JSON.stringify(NodePath.join(home, "research"))} + "/" + run + "/candidates/A.json", { recursive: true });`);
        yield* Effect.gen(function* () {
          const [a, b] = outcomes(yield* ended(yield* runCampaign(campaign)));
          assert.deepInclude(a, { state: "timed_out", reason: "its time was up", winner: null });
          assert.deepInclude(b, { state: "failed", winner: null });
          assert.include(b!.reason, "can be written by others");
        }).pipe(Effect.provide(runtime));
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live("a campaign nobody set up ends before it starts a contest", () =>
    Effect.gen(function* () {
      const { runtime, campaign } = yield* setup();
      yield* Effect.gen(function* () {
        const run = yield* ended(yield* runCampaign(campaign));
        assert.equal(run.status, "stopped", `${run.status}: ${String(run.detail)}`);
        assert.include(String(run.detail), "research isn't set up here");
        assert.lengthOf(yield* contests, 0);
      }).pipe(Effect.provide(runtime));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );
});

describe("the dreamstack-nightly workflow in the engine", () => {
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const setNightly = (value: unknown) =>
    Effect.flatMap(Workflows.Workflows, (workflows) =>
      workflows.storeSet("dreamstack/nightly", value as never),
    );
  /** The schedule going off, on the night of `day`. Each time is a run of its own, as the engine keys them. */
  const tick = (day: string, time = "23:00:00") =>
    Effect.gen(function* () {
      const workflows = yield* Workflows.Workflows;
      const local = DateTime.makeZonedUnsafe(`${day}T${time}`, {
        timeZone: timezone,
        adjustForTimeZone: true,
      });
      const scheduledAt = DateTime.formatIso(local);
      return (yield* workflows.start(
        "dreamstack-nightly",
        { scheduledAt },
        { idempotencyKey: `trigger:${scheduledAt}` },
      )).runId;
    });
  const campaigns = Effect.gen(function* () {
    const workflows = yield* Workflows.Workflows;
    return (yield* workflows.list()).filter((run) => run.workflow === "dreamstack");
  });
  interface Night {
    readonly night: string;
    readonly summary: string;
    readonly campaign: unknown;
  }

  it.live("a night with no sound campaign switched on for it starts nothing", () =>
    Effect.gen(function* () {
      const { allow, runtime, campaign } = yield* setup();
      allow();
      const set = { enabled: true, timezone, until: "2026-12-31", campaign };
      yield* Effect.gen(function* () {
        for (const [day, value, status, why] of [
          ["2026-12-01", undefined, "skipped", "isn't set up"],
          ["2026-12-02", { ...set, enabled: false }, "skipped", "turned off"],
          ["2026-12-03", { ...set, campaign: { ...campaign, tasks: [] } }, "stopped", "tasks"],
          ["2026-12-04", { ...set, timezone: "Mars/Olympus" }, "stopped", "Mars/Olympus"],
          ["2027-01-01", set, "stopped", "until 2026-12-31"],
        ] as const) {
          if (value !== undefined) yield* setNightly(value);
          const run = yield* ended(yield* tick(day));
          assert.equal(run.status, status, String(run.detail));
          assert.include(String(run.detail), why);
        }
        assert.lengthOf(yield* campaigns, 0);
      }).pipe(Effect.provide(runtime));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live("a night cut off in its first contest ends as one campaign and one report", () =>
    Effect.gen(function* () {
      const { home, allow, runtime, campaign, hold, holding, held } = yield* setup();
      allow(holding);
      NodeFS.writeFileSync(hold, "");
      const tasks = campaign.tasks.slice(0, 1);
      const set = {
        enabled: true,
        timezone,
        until: "2099-12-31",
        campaign: { ...campaign, tasks },
      };
      const runId = yield* Effect.gen(function* () {
        yield* setNightly(set);
        const [, id] = yield* Effect.all([held, tick("2099-12-26")], { concurrency: "unbounded" });
        return id;
      }).pipe(Effect.provide(runtime));
      NodeFS.rmSync(hold);
      yield* Effect.gen(function* () {
        // Moved to a later time the same night, with the tasks changed: that campaign has had its night.
        yield* setNightly({ ...set, campaign });
        const again = yield* ended(yield* tick("2099-12-26", "23:30:00"));
        assert.deepEqual([again.status, again.detail], ["skipped", "nightly has had its night"]);
        const run = yield* ended(runId);
        assert.equal(run.status, "completed", `${run.status}: ${String(run.detail)}`);
        const { summary } = run.result as unknown as Night;
        assert.include(summary, "1 improvement held up in 1 task.");
        assert.include(summary, "a: B won, and a fresh run agrees");
        assert.lengthOf(yield* campaigns, 1);
        assert.lengthOf(yield* contests, 1);
        assert.lengthOf(NodeFS.readdirSync(NodePath.join(home, "research")), 2);
      }).pipe(Effect.provide(runtime));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live("turned off during a night, it finishes the contest it is in and begins no other", () =>
    Effect.gen(function* () {
      const { allow, runtime, campaign, hold, holding, held } = yield* setup();
      allow(holding);
      NodeFS.writeFileSync(hold, "");
      const set = { enabled: true, timezone, until: "2099-12-31", campaign };
      yield* Effect.gen(function* () {
        yield* setNightly(set);
        const [, runId] = yield* Effect.all([held, tick("2099-12-26")], {
          concurrency: "unbounded",
        });
        yield* setNightly({ ...set, enabled: false });
        NodeFS.rmSync(hold);
        const run = yield* ended(runId);
        const night = run.result as unknown as Night;
        const [a, b] = outcomes({ ...run, result: night.campaign });
        assert.deepInclude(a, { state: "measured", standing: "reproduced" });
        assert.deepInclude(b, { state: "deferred", reason: "nightly campaigns were turned off" });
        assert.lengthOf(yield* contests, 1);
        assert.equal((yield* ended(yield* tick("2099-12-27"))).status, "skipped");
      }).pipe(Effect.provide(runtime));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live(
    "a night begun after its time is over begins no contest, and is reported as its own",
    () =>
      Effect.gen(function* () {
        const { allow, runtime, campaign } = yield* setup();
        allow();
        yield* Effect.gen(function* () {
          // As when the server went down once the night was planned, and came back days later.
          yield* setNightly({ enabled: true, timezone, until: "2026-12-31", campaign });
          const run = yield* ended(yield* tick("2026-01-31"));
          const { night, campaign: result, summary } = run.result as unknown as Night;
          assert.deepEqual([night, (result as Night).night], ["2026-01-31", "2026-01-31"]);
          assert.include(summary, "Night of 2026-01-31");
          for (const one of outcomes({ ...run, result })) {
            assert.deepInclude(one, {
              state: "deferred",
              reason: "there is not enough time left for it",
            });
          }
          assert.lengthOf(yield* contests, 0);
        }).pipe(Effect.provide(runtime));
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live.each([
    ["turned off", "{ ...now, enabled: false }"],
    ["given to another campaign", '{ ...now, campaign: { ...now.campaign, campaign: "other" } }'],
  ] as const)(
    "the switch %s between a contest's place and its start keeps it from starting",
    ([, off]) =>
      Effect.gen(function* () {
        const { home, allow, runtime, campaign, workflowsDir } = yield* setup();
        allow();
        // As when that happens while the server is down between the two.
        const file = NodePath.join(workflowsDir, "dreamstack.ts");
        const text = NodeFS.readFileSync(file, "utf8");
        const given = "            return { refused, deadline };";
        assert.include(text, given);
        const then = `yield* NIGHTLY.update((kept) => { const now: any = Option.getOrNull(kept); return ${off}; });`;
        NodeFS.writeFileSync(file, text.replace(given, `${then}\n${given}`));
        yield* Effect.gen(function* () {
          yield* setNightly({ enabled: true, timezone, until: "2099-12-31", campaign });
          const run = yield* ended(yield* tick("2099-12-26"));
          const all = outcomes({ ...run, result: (run.result as unknown as Night).campaign });
          assert.deepEqual(
            all.map((one) => [one.state, one.reason]),
            all.map(() => ["deferred", "nightly campaigns were turned off"]),
          );
          assert.isFalse(NodeFS.existsSync(NodePath.join(home, "research")));
        }).pipe(Effect.provide(runtime));
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("it is due at 23:00 every night, those the clock changes in too", () =>
    Effect.gen(function* () {
      const { workflowsDir } = yield* setup();
      const [nightly, ...others] = yield* WorkflowRuntime.loadDefinitions(
        NodePath.join(workflowsDir, "dreamstack-nightly.ts"),
      );
      const [trigger] = nightly!.triggers;
      assert.deepEqual([others, trigger?.kind], [[], "schedule"]);
      if (trigger?.kind !== "schedule") return;
      for (const [from, due] of [
        ["2026-03-27T23:30:00+01:00", ["2026-03-28T22:00", "2026-03-29T21:00", "2026-03-30T21:00"]],
        ["2026-10-23T23:30:00+02:00", ["2026-10-24T21:00", "2026-10-25T22:00", "2026-10-26T22:00"]],
      ] as const) {
        let now: DateTime.DateTime = DateTime.makeZonedUnsafe(from, {
          timeZone: "Europe/Copenhagen",
        });
        for (const at of due) {
          now = nextScheduledRunAt(trigger.schedule, now)!;
          assert.equal(DateTime.formatIso(now).slice(0, 16), at);
        }
      }
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );
});
