// A run in the real engine is traced, and its trace replayed against the same code and against edits.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";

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
import { step, wait, workflow } from "../workflows/workflow.ts";
import { WorkflowAgents } from "../workflows/WorkflowAgents.ts";
import * as WorkflowEngine from "../workflows/WorkflowEngine.ts";
import * as Workflows from "../workflows/Workflows.ts";
import { readTrace, replay, reportLines } from "./workflowReplay.ts";
import { makeTraces, WorkflowTraces } from "./workflowTrace.ts";

type Variant = "base" | "extra" | "shout" | "numbers";

/** The workflow as recorded (`base`), and as edited: a step added, the result changed, a step's type changed. */
const greet = (variant: Variant, failures: Ref.Ref<number>) =>
  workflow(
    "greet",
    { version: 1, payload: Schema.Struct({ name: Schema.String }), returns: Schema.String },
    (payload) =>
      Effect.gen(function* () {
        const hello =
          variant === "numbers"
            ? String(yield* step("hello", { returns: Schema.Number }, Effect.succeed(1)))
            : yield* step(
                "hello",
                { returns: Schema.String, retry: { times: 0 } },
                Effect.flatMap(
                  Ref.getAndUpdate(failures, (left) => Math.max(0, left - 1)),
                  (left) =>
                    left > 0
                      ? Effect.fail("the greeter is down")
                      : Effect.succeed(`hello ${payload.name}`),
                ),
              );
        if (variant === "extra")
          yield* step("extra", { returns: Schema.Number }, Effect.succeed(1));
        const go = Option.getOrElse(yield* wait("go", { returns: Schema.String }), () => "never");
        return variant === "shout" ? `${hello.toUpperCase()} ${go}` : `${hello} ${go}`;
      }),
  );

const setup = Effect.fn("workflowReplayTest.setup")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3-replay-" });
  const database = NodeSqliteClient.layer({ filename: path.join(home, "state.sqlite") });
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
  const dir = path.join(home, "traces");
  const written = yield* makeTraces(dir);
  // The engine journals a step after its effects land, so the run's row can say it is waiting or
  // ended a moment before the trace has that step: these say when the trace has caught up.
  const opened = yield* Deferred.make<void>();
  const ended = yield* Deferred.make<void>();
  const traces = WorkflowTraces.of({
    ...written,
    record: (runId, line) =>
      Effect.tap(written.record(runId, line), () =>
        line.kind === "end"
          ? Deferred.succeed(ended, undefined)
          : line.kind === "activity" && line.name === "wait/go/open"
            ? Deferred.succeed(opened, undefined)
            : Effect.void,
      ),
  });
  const failures = yield* Ref.make(1);
  const engine = WorkflowEngine.layer([greet("base", failures)]).pipe(
    Layer.provide(Layer.succeed(WorkflowTraces, traces)),
    // The workflow starts no agent.
    Layer.provide(
      Layer.succeed(WorkflowAgents, WorkflowAgents.of({} as WorkflowAgents["Service"])),
    ),
    Layer.provide(database),
    Layer.provide(NodeCrypto.layer),
  );
  return { dir, failures, engine, opened, ended };
});

describe("workflow replay", () => {
  it.live("replays a traced run: the same code takes the same path, and edits are found", () =>
    Effect.gen(function* () {
      const { dir, failures, engine, opened, ended } = yield* setup();
      const runId = yield* Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const { runId } = yield* workflows.start("greet", { name: "ada" }, { idempotencyKey: "a" });
        // The step fails once and the run pauses; resuming runs it again, and it passes.
        yield* workflows.waitFor(runId, (run) => run.status === "paused");
        yield* workflows.resume(runId);
        yield* workflows.waitFor(runId, (run) => run.status === "waiting");

        yield* Deferred.await(opened).pipe(Effect.timeout("20 seconds"));

        // Mid-run, the same code reaches the wait the run is on.
        const open = yield* replay(greet("base", failures), yield* readTrace(dir, runId));
        assert.deepStrictEqual(open.end, { kind: "waiting", wait: "wait/go" });
        assert.isTrue(open.same, reportLines(open).join("\n"));

        yield* workflows.signal({ runId, wait: "go" }, "now", { id: "go-1" });
        const done = yield* workflows.waitFor(runId, (run) => run.endedAt !== null);
        assert.equal(done.result, "hello ada now");
        yield* Deferred.await(ended).pipe(Effect.timeout("20 seconds"));
        return runId;
      }).pipe(Effect.provide(engine));

      const trace = yield* readTrace(dir, runId);

      const same = yield* replay(greet("base", failures), trace);
      assert.deepStrictEqual(same.end, {
        kind: "completed",
        outcome: { outcome: "completed", value: "hello ada now" },
      });
      assert.deepStrictEqual(same.unused, []);
      assert.isTrue(same.same, reportLines(same).join("\n"));
      assert.isAbove(same.answered, 2);

      const extra = yield* replay(greet("extra", failures), trace);
      assert.deepStrictEqual(extra.end, { kind: "new-step", step: "step/extra" });
      assert.isFalse(extra.same);
      assert.include(reportLines(extra).join("\n"), "The new code takes a different path.");

      const shout = yield* replay(greet("shout", failures), trace);
      assert.deepStrictEqual(shout.end, {
        kind: "completed",
        outcome: { outcome: "completed", value: "HELLO ADA now" },
      });
      assert.isFalse(shout.same);
      assert.include(reportLines(shout).join("\n"), "Same steps, different end.");

      const numbers = yield* replay(greet("numbers", failures), trace);
      assert.equal(numbers.end.kind, "unfit");
      assert.isFalse(numbers.same);

      // As a server from before lines had a time wrote it: read, and replayed, as the timed one is.
      const fs = yield* FileSystem.FileSystem;
      const timed = yield* fs.readFileString(`${dir}/${runId}.jsonl`);
      const untimed = timed.replaceAll(/,"at":\d+\}$/gmu, "}");
      assert.isAbove(timed.length, untimed.length);
      const before = yield* fs.makeTempDirectoryScoped({ prefix: "t3-replay-" });
      yield* fs.writeFileString(`${before}/${runId}.jsonl`, untimed);
      const old = yield* readTrace(before, runId);
      assert.deepStrictEqual(old, trace);
      assert.deepStrictEqual(yield* replay(greet("base", failures), old), same);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("writes when a step and the run ended, once, however often the body runs", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-replay-" });
      const step = {
        kind: "activity",
        name: "step/hello",
        attempt: 1,
        exit: { _tag: "Success", value: "hello ada" },
      } as const;
      const end = { kind: "end", outcome: "done" } as const;
      const traces = yield* makeTraces(dir);
      yield* TestClock.adjust("5 seconds");
      yield* traces.record("timed", step);
      yield* TestClock.adjust("1 minute");
      yield* traces.record("timed", step);
      // The server stops in the middle of a line, and starts again: the body asks for every result again.
      const file = `${dir}/timed.jsonl`;
      const cut = '{"kind":"activity","na';
      yield* fs.writeFileString(file, cut, { flag: "a" });
      const restarted = yield* makeTraces(dir);
      yield* restarted.record("timed", step);
      yield* restarted.record("timed", end);
      assert.deepStrictEqual((yield* fs.readFileString(file)).trim().split("\n"), [
        JSON.stringify({ ...step, at: 5000 }),
        cut,
        JSON.stringify({ ...end, at: 65_000 }),
      ]);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("stops tracing a run at the size cap, and says so", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-replay-" });
      const traces = yield* makeTraces(dir, 300);
      const run = "capped";
      yield* traces.record(run, {
        kind: "run",
        workflow: "greet@1",
        payload: { idempotencyKey: "a", input: { name: "ada" } },
      });
      for (const attempt of [1, 2, 3, 4, 5]) {
        yield* traces.record(run, {
          kind: "activity",
          name: "step/hello",
          attempt,
          exit: { _tag: "Success", value: "hello ada" },
        });
      }
      const trace = yield* readTrace(dir, run);
      assert.isTrue(trace.cut);
      assert.isAbove(trace.activities.size, 0);
      assert.isBelow(trace.activities.size, 5);
      assert.isAtMost((yield* fs.readFileString(`${dir}/${run}.jsonl`)).split("\n").length, 7);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("says why a trace can't be read", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-replay-" });
      const missing = yield* Effect.flip(readTrace(dir, "nope"));
      assert.include(missing.message, "there is none");
      const unsafe = yield* Effect.flip(readTrace(dir, "../state"));
      assert.include(unsafe.message, "not a run id");
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );
});
