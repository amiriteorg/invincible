// Workflow run traces (FORK.md): what each step of a run returned and each wait received, kept past
// the engine's own journal (cleared an hour after a run ends), for `workflow replay` (workflowReplay.ts).
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as WorkflowEngine from "effect/workflow/WorkflowEngine";

import * as ServerConfig from "../config.ts";

/** When what a line tells of ended, in milliseconds. A trace written before lines had it has none. */
const at = Schema.optional(Schema.Int);
export const TraceLine = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("run"), workflow: Schema.String, payload: Schema.Json }),
  Schema.Struct({
    kind: Schema.Literal("activity"),
    name: Schema.String,
    attempt: Schema.Number,
    exit: Schema.Json,
    at,
  }),
  Schema.Struct({ kind: Schema.Literal("deferred"), name: Schema.String, exit: Schema.Json }),
  Schema.Struct({ kind: Schema.Literal("end"), outcome: Schema.Json, at }),
  /** The trace reached its size cap: what follows in the run was not recorded. */
  Schema.Struct({ kind: Schema.Literal("cut") }),
]);
export type TraceLine = typeof TraceLine.Type;
const TraceLineJson = Schema.fromJsonString(TraceLine);
export const decodeLine = Schema.decodeUnknownEffect(TraceLineJson);
const encodeLine = Schema.encodeEffect(TraceLineJson);

/** A trace older than this is deleted when the next run's trace is started. */
const KEEP = Duration.days(30);
/** A run that goes on for good, as a bot's room does, stops being traced past this. */
const MAX_BYTES = 32 * 1024 * 1024;
export const RUN_ID = /^[\w.-]+$/;
/** Under the server's base directory. */
export const TRACE_DIR = "workflow-traces";

export class WorkflowTraces extends Context.Service<
  WorkflowTraces,
  {
    readonly dir: string;
    /** Never fails: a trace that can't be written costs the replay, not the run. */
    readonly record: (runId: string, line: TraceLine) => Effect.Effect<void>;
  }
>()("t3/fork/workflowTrace/WorkflowTraces") {}

/** FNV-1a, to tell one recorded result from another without keeping it. */
const fingerprint = (value: string) => {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index++) {
    hash = Math.imul(hash ^ value.charCodeAt(index), 0x01000193);
  }
  return `${value.length}:${hash >>> 0}`;
};

const keyOf = (line: TraceLine) =>
  line.kind === "activity"
    ? `a ${line.name} ${line.attempt}`
    : line.kind === "deferred"
      ? `d ${line.name}`
      : line.kind;
/** The same for two lines that differ only in when they were written. */
const printOf = (line: TraceLine) =>
  Effect.map(encodeLine("at" in line ? { ...line, at: undefined } : line), fingerprint);

export const makeTraces = Effect.fn("WorkflowTraces.make")(function* (
  dir: string,
  maxBytes = MAX_BYTES,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const lock = Semaphore.makeUnsafe(1);
  // A body runs again from the top on every resume and restart, asking for every result again.
  const written = new Map<string, Map<string, string>>();
  const prune = Effect.gen(function* () {
    const cutoff = (yield* Clock.currentTimeMillis) - Duration.toMillis(KEEP);
    for (const name of yield* fs.readDirectory(dir)) {
      const file = path.join(dir, name);
      const info = yield* fs.stat(file);
      const at = Option.getOrUndefined(info.mtime);
      if (at !== undefined && at.getTime() < cutoff) yield* fs.remove(file);
    }
  });
  const append = Effect.fn("WorkflowTraces.append")(function* (runId: string, line: TraceLine) {
    if (!RUN_ID.test(runId)) return;
    const file = path.join(dir, `${runId}.jsonl`);
    const key = keyOf(line);
    let seen = written.get(runId);
    if (seen === undefined) {
      seen = new Map();
      // Written before a restart: a second line would say the step ended when the server came back.
      const before = yield* Effect.orElseSucceed(fs.readFileString(file), () => "");
      for (const raw of before.split("\n")) {
        const old = yield* Effect.option(decodeLine(raw));
        if (Option.isSome(old)) seen.set(keyOf(old.value), yield* printOf(old.value));
      }
      // The line it was writing as it stopped is cut short, and the next one must not go on from it.
      if (before !== "" && !before.endsWith("\n"))
        yield* fs.writeFileString(file, "\n", { flag: "a" });
      written.set(runId, seen);
      if (written.size > 500) written.delete(written.keys().next().value!);
    }
    const print = yield* printOf(line);
    if (seen.get(key) === print) return;
    seen.set(key, print);
    const ends = line.kind === "activity" || line.kind === "end";
    const body = yield* encodeLine(ends ? { ...line, at: yield* Clock.currentTimeMillis } : line);
    const size = Option.map(yield* Effect.option(fs.stat(file)), (info) => Number(info.size));
    const fresh = Option.isNone(size);
    if (Option.getOrElse(size, () => 0) + body.length > maxBytes) {
      if (seen.get("cut") === undefined) {
        seen.set("cut", "cut");
        yield* fs.writeFileString(file, `${yield* encodeLine({ kind: "cut" })}\n`, { flag: "a" });
      }
      return;
    }
    yield* fs.makeDirectory(dir, { recursive: true });
    yield* fs.writeFileString(file, `${body}\n`, { flag: "a" });
    if (line.kind === "end") written.delete(runId);
    if (fresh) yield* Effect.ignore(prune);
  });
  return WorkflowTraces.of({
    dir,
    record: Effect.fn("WorkflowTraces.record")(
      function* (runId, line) {
        yield* append(runId, line);
      },
      lock.withPermits(1),
      Effect.catchCause((cause) =>
        Effect.logWarning("A workflow trace line was not written", { cause }),
      ),
    ),
  });
});

export const layer = Layer.effect(
  WorkflowTraces,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const path = yield* Path.Path;
    return yield* makeTraces(path.join(config.baseDir, TRACE_DIR));
  }),
);

// Steps' and waits' schemas need no services: workflow.ts journals only JSON codecs.
const exitJson = (schema: Schema.Top, exit: unknown) =>
  // oxlint-disable-next-line t3code/no-inline-schema-compile -- each step brings its own schema.
  Schema.encodeUnknownEffect(Schema.toCodecJson(schema as Schema.Codec<unknown, unknown>))(exit);
const recording = (
  inner: WorkflowEngine.WorkflowEngine["Service"],
  traces: WorkflowTraces["Service"],
): WorkflowEngine.WorkflowEngine["Service"] => {
  const record = Effect.fn("WorkflowTraces.recordResult")(
    function* (line: Effect.Effect<TraceLine, Schema.SchemaError>) {
      const instance = yield* WorkflowEngine.WorkflowInstance;
      yield* traces.record(instance.executionId, yield* line);
    },
    Effect.catch((error) => Effect.logWarning("A workflow trace line was not written", error)),
  );
  return WorkflowEngine.WorkflowEngine.of({
    ...inner,
    register: Effect.fn("WorkflowTraces.recordRegister")(function* (workflow, execute) {
      return yield* inner.register(
        workflow,
        Effect.fn("WorkflowTraces.recordRun")(function* (payload, executionId) {
          yield* traces.record(executionId, {
            kind: "run",
            workflow: workflow._tag,
            payload: payload as Schema.Json,
          });
          const outcome = yield* execute(payload, executionId);
          yield* traces.record(executionId, { kind: "end", outcome: outcome as Schema.Json });
          return outcome;
        }),
      );
    }),
    activityExecute: Effect.fn("WorkflowTraces.recordStep")(function* (activity, attempt) {
      const result = yield* inner.activityExecute(activity, attempt);
      if (result._tag === "Complete") {
        yield* record(
          Effect.map(exitJson(activity.exitSchema, result.exit), (exit) => ({
            kind: "activity" as const,
            name: activity.name,
            attempt,
            exit,
          })),
        );
      }
      return result;
    }),
    deferredResult: Effect.fn("WorkflowTraces.recordWake")(function* (deferred) {
      const exit = yield* inner.deferredResult(deferred);
      if (Option.isSome(exit)) {
        yield* record(
          Effect.map(exitJson(deferred.exitSchema, exit.value), (json) => ({
            kind: "deferred" as const,
            name: deferred.name,
            exit: json,
          })),
        );
      }
      return exit;
    }),
  });
};

/** `engine` with each run it executes traced, when the server keeps traces. */
export const recordTraces = <ROut, E, R>(
  engine: Layer.Layer<ROut | WorkflowEngine.WorkflowEngine, E, R>,
) =>
  Layer.effect(
    WorkflowEngine.WorkflowEngine,
    Effect.gen(function* () {
      const inner = yield* WorkflowEngine.WorkflowEngine;
      const traces = yield* Effect.serviceOption(WorkflowTraces);
      return Option.isNone(traces) ? inner : recording(inner, traces.value);
    }),
  ).pipe(Layer.provideMerge(engine));
