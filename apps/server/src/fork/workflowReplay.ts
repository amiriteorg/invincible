// Workflow replay (FORK.md): runs a workflow's current code against a past run's trace (workflowTrace.ts),
// answering every step from it, and says where the new code takes a different path.
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type * as DurableDeferred from "effect/workflow/DurableDeferred";
import * as Workflow from "effect/workflow/Workflow";
import * as WorkflowEngine from "effect/workflow/WorkflowEngine";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";

import { runMigrations } from "../persistence/Migrations.ts";
import { layerEngineLink, layerKeyValues } from "../workflows/stepServices.ts";
import {
  engineTag,
  engineWorkflow,
  layerDefinition,
  type StepFailed,
  text,
  type WorkflowDefinition,
  type WorkflowStop,
} from "../workflows/workflow.ts";
import { WorkflowAgentError, WorkflowAgents } from "../workflows/WorkflowAgents.ts";
import * as WorkflowStore from "../workflows/WorkflowStore.ts";
import { decodeLine, RUN_ID, type TraceLine } from "./workflowTrace.ts";

// Steps' and waits' schemas need no services: workflow.ts journals only JSON codecs.
const decodeJson = <S extends Schema.Top>(schema: S, json: Schema.Json) =>
  // oxlint-disable-next-line t3code/no-inline-schema-compile -- each step brings its own schema.
  Schema.decodeEffect(Schema.toCodecJson(schema))(json);
const decodeStepExit = decodeJson;
const decodeWakeExit = <S extends Schema.Constraint, E extends Schema.Constraint>(
  deferred: DurableDeferred.DurableDeferred<S, E>,
  json: Schema.Json,
) =>
  // A wake's schema is typed loosely; the engine's makeUnsafe reads it the same way.
  decodeJson(
    deferred.exitSchema as unknown as Schema.Codec<Exit.Exit<S["Type"], E["Type"]>, unknown>,
    json,
  );

export interface Trace {
  readonly runId: string;
  readonly workflow: string;
  readonly payload: { readonly idempotencyKey: string; readonly input: Schema.Json };
  /** By `name#attempt`, the last result recorded: a step that failed and was resumed has two. */
  readonly activities: ReadonlyMap<string, { readonly name: string; readonly exit: Schema.Json }>;
  readonly deferreds: ReadonlyMap<string, Schema.Json>;
  readonly outcome: Option.Option<Schema.Json>;
  /** The run outgrew the trace's size cap, so only its start was recorded. */
  readonly cut: boolean;
}

export class TraceUnreadable extends Schema.TaggedError<TraceUnreadable>()("TraceUnreadable", {
  runId: Schema.String,
  problem: Schema.String,
}) {
  override get message() {
    return `The trace of run ${this.runId} can't be read: ${this.problem}`;
  }
}

const RunPayload = Schema.Struct({ idempotencyKey: Schema.String, input: Schema.Json });
const decodeRunPayload = Schema.decodeUnknownEffect(RunPayload);

export const readTrace = Effect.fn("WorkflowTraces.read")(function* (dir: string, runId: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const unreadable = (problem: string) => new TraceUnreadable({ runId, problem });
  if (!RUN_ID.test(runId)) return yield* unreadable("that is not a run id.");
  const file = path.join(dir, `${runId}.jsonl`);
  if (!(yield* Effect.orDie(fs.exists(file)))) {
    return yield* unreadable(
      `there is none at ${file}. Runs are traced from the version of the server that added traces on, and a trace is kept for 30 days.`,
    );
  }
  const content = yield* Effect.orDie(fs.readFileString(file));
  let header: Extract<TraceLine, { kind: "run" }> | undefined;
  const activities = new Map<string, { name: string; exit: Schema.Json }>();
  const deferreds = new Map<string, Schema.Json>();
  let outcome = Option.none<Schema.Json>();
  let cut = false;
  for (const raw of content.split("\n")) {
    if (raw.trim() === "") continue;
    // A line the server was writing as it stopped is cut short: what came before it still stands.
    const line = yield* Effect.option(decodeLine(raw));
    if (Option.isNone(line)) continue;
    const value = line.value;
    if (value.kind === "run") header ??= value;
    else if (value.kind === "activity") {
      activities.set(`${value.name}#${value.attempt}`, { name: value.name, exit: value.exit });
    } else if (value.kind === "deferred") deferreds.set(value.name, value.exit);
    else if (value.kind === "cut") cut = true;
    else outcome = Option.some(value.outcome);
  }
  if (header === undefined) return yield* unreadable("it has no line naming its workflow.");
  const payload = yield* decodeRunPayload(header.payload).pipe(
    Effect.mapError((error) => unreadable(`its payload is not a run's: ${error.message}`)),
  );
  return {
    runId,
    workflow: header.workflow,
    payload,
    activities,
    deferreds,
    outcome,
    cut,
  } satisfies Trace;
});

/** The workflow's name in an engine tag (`name@version`). */
export const traceWorkflowName = (trace: Trace) => trace.workflow.replace(/@\d+$/, "");

export type ReplayEnd =
  | { readonly kind: "completed"; readonly outcome: Schema.Json }
  /** The new code asked for a step's result the trace has none of. */
  | { readonly kind: "new-step"; readonly step: string }
  /** A recorded result does not fit what the new code's step returns. */
  | { readonly kind: "unfit"; readonly step: string; readonly problem: string }
  /** The new code waits on something the recorded run never received. */
  | { readonly kind: "waiting"; readonly wait: string }
  /** The new code failed outside a recorded step, which pauses a real run. */
  | { readonly kind: "failed"; readonly problem: string }
  | { readonly kind: "timed-out" };

export interface ReplayReport {
  readonly runId: string;
  readonly recorded: string;
  readonly replayed: string;
  /** Steps the new code asked for that the trace answered. */
  readonly answered: number;
  readonly end: ReplayEnd;
  /** Whether the recorded run had ended, and how. */
  readonly recordedOutcome: Option.Option<Schema.Json>;
  /** Only the start of the run was recorded. */
  readonly cut: boolean;
  /** Recorded steps, in the order they ran, that the new code never asked for. */
  readonly unused: ReadonlyArray<string>;
  /** The new code took the same path to the same end. */
  readonly same: boolean;
}

/** JSON with each object's keys sorted, so equal values print equal. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_, inner: unknown) =>
    inner !== null && typeof inner === "object" && !Array.isArray(inner)
      ? Object.fromEntries(
          Object.entries(inner).toSorted(([left], [right]) => left.localeCompare(right)),
        )
      : inner,
  );

type Registered = (
  payload: object,
  executionId: string,
) => Effect.Effect<unknown, StepFailed | WorkflowStop>;

interface Replaying {
  readonly asked: Set<string>;
  answered: number;
  end: ReplayEnd | undefined;
  readonly registered: Map<string, Registered>;
}

const replayed = "A replay runs no step, so it starts nothing.";

/** An engine that runs nothing: every step's result and every wait's wake come from `trace`. */
const replayEngine = (trace: Trace, state: Replaying) =>
  WorkflowEngine.WorkflowEngine.of({
    register: Effect.fn("WorkflowTraces.replayRegister")(function* (workflow, execute) {
      const services = yield* Effect.context<never>();
      // Only engineWorkflow(definition) registers here, so its body is a Registered.
      const run = execute as unknown as Registered;
      // As the engine's own makeUnsafe does: the body runs with what was there when it registered.
      state.registered.set(workflow._tag, (payload, executionId) =>
        Effect.updateContext(
          Effect.suspend(() => run(payload, executionId)),
          (input: Context.Context<never>) => Context.merge(services, input),
        ),
      );
    }),
    execute: Effect.fn("WorkflowTraces.replayExecute")(function* () {
      return yield* Effect.die(new Error(replayed));
    }),
    poll: Effect.fn("WorkflowTraces.replayPoll")(function* () {
      return yield* Effect.succeedNone;
    }),
    interrupt: Effect.fn("WorkflowTraces.replayInterrupt")(function* () {}),
    interruptUnsafe: Effect.fn("WorkflowTraces.replayInterruptUnsafe")(function* () {}),
    resume: Effect.fn("WorkflowTraces.replayResume")(function* () {}),
    activityExecute: Effect.fn("WorkflowTraces.replayStep")(function* (activity, attempt) {
      const key = `${activity.name}#${attempt}`;
      state.asked.add(key);
      const recorded = trace.activities.get(key);
      if (recorded === undefined) {
        state.end ??= { kind: "new-step", step: activity.name };
        return new Workflow.Suspended({});
      }
      const exit = yield* Effect.result(decodeStepExit(activity.exitSchema, recorded.exit));
      if (exit._tag === "Failure") {
        state.end ??= { kind: "unfit", step: activity.name, problem: exit.failure.message };
        return new Workflow.Suspended({});
      }
      state.answered += 1;
      return new Workflow.Complete({ exit: exit.success });
    }),
    deferredResult: Effect.fn("WorkflowTraces.replayWait")(function* (deferred) {
      const recorded = trace.deferreds.get(deferred.name);
      if (recorded === undefined) {
        state.end ??= { kind: "waiting", wait: deferred.name };
        return Option.none();
      }
      return Option.some(yield* Effect.orDie(decodeWakeExit(deferred, recorded)));
    }),
    deferredDone: Effect.fn("WorkflowTraces.replayDone")(function* () {}),
    scheduleClock: Effect.fn("WorkflowTraces.replayClock")(function* () {}),
  });

/** Sleeps end at once: a retry's backoff or a short sleep replays without waiting for it. */
const instantClock = Effect.map(
  Clock.clockWith(Effect.succeed),
  // The clock's other methods live on its prototype.
  (clock): Clock.Clock => Object.assign(Object.create(clock), { sleep: () => Effect.void }),
);

// Every live call is inside a step, and a replay answers steps from the trace.
const noAgents = WorkflowAgents.of({
  start: Effect.fn("WorkflowTraces.replayAgentStart")(function* () {
    return yield* new WorkflowAgentError({ reason: replayed, final: true });
  }),
  result: Effect.fn("WorkflowTraces.replayAgentResult")(function* () {
    return yield* new WorkflowAgentError({ reason: replayed, final: true });
  }),
  interrupt: Effect.fn("WorkflowTraces.replayAgentInterrupt")(function* () {
    return yield* Effect.succeed("stopped" as const);
  }),
});

/**
 * Runs `definition` against `trace` on a scratch database in memory, and reports where it took a
 * different path from the recorded run. It touches nothing outside: no step runs.
 */
export const replay = Effect.fn("WorkflowTraces.replay")(function* (
  definition: WorkflowDefinition,
  trace: Trace,
  options: { readonly timeout?: Duration.Input } = {},
) {
  const state: Replaying = { asked: new Set(), answered: 0, end: undefined, registered: new Map() };
  const engine = engineWorkflow(definition);
  const scratch = NodeSqliteClient.layer({ filename: ":memory:" });
  const context = yield* Layer.build(
    layerDefinition(definition, engine).pipe(
      Layer.provideMerge(Layer.merge(layerKeyValues, layerEngineLink)),
      Layer.provideMerge(WorkflowStore.layer),
      Layer.provide(Layer.succeed(WorkflowEngine.WorkflowEngine, replayEngine(trace, state))),
      Layer.provide(Layer.succeed(WorkflowAgents, noAgents)),
      Layer.provideMerge(Layer.effectDiscard(runMigrations()).pipe(Layer.provideMerge(scratch))),
    ),
  );
  const store = Context.get(context, WorkflowStore.WorkflowStore);
  yield* store.runStarted({
    runId: trace.runId,
    workflow: definition.name,
    version: definition.version,
    engineTag: engineTag(definition),
    idempotencyKey: trace.payload.idempotencyKey,
    input: trace.payload.input,
  });
  const body = state.registered.get(engine._tag)!;
  const instance = WorkflowEngine.WorkflowInstance.initial(engine, trace.runId);
  const clock = yield* instantClock;
  const result = yield* body(trace.payload, trace.runId).pipe(
    Workflow.intoResult,
    Effect.provideService(WorkflowEngine.WorkflowInstance, instance),
    Effect.provideService(WorkflowEngine.WorkflowEngine, replayEngine(trace, state)),
    Effect.provideService(Clock.Clock, clock),
    Effect.timeoutOption(options.timeout ?? "2 minutes"),
  );
  const end = ((): ReplayEnd => {
    if (state.end !== undefined) return state.end;
    if (Option.isNone(result)) return { kind: "timed-out" };
    const settled = result.value;
    if (settled._tag === "Suspended") {
      return { kind: "failed", problem: settled.cause ? text(Cause.squash(settled.cause)) : "" };
    }
    return Exit.isSuccess(settled.exit)
      ? { kind: "completed", outcome: settled.exit.value as Schema.Json }
      : { kind: "failed", problem: text(Cause.squash(settled.exit.cause)) };
  })();
  const unused = [...trace.activities]
    .filter(([key]) => !state.asked.has(key))
    .map(([, { name }]) => name);
  const sameEnd = Option.match(trace.outcome, {
    // A run that had not ended is matched up to where it stood: the same open wait or step.
    onNone: () => end.kind === "waiting" || end.kind === "new-step",
    onSome: (outcome) => end.kind === "completed" && canonical(end.outcome) === canonical(outcome),
  });
  return {
    runId: trace.runId,
    recorded: trace.workflow,
    replayed: engineTag(definition),
    answered: state.answered,
    end,
    recordedOutcome: trace.outcome,
    cut: trace.cut,
    unused,
    same: sameEnd && unused.length === 0,
  } satisfies ReplayReport;
}, Effect.scoped);

/** The report as the CLI prints it. */
export const reportLines = (report: ReplayReport): ReadonlyArray<string> => {
  const lines = [
    `Run ${report.runId}: recorded as ${report.recorded}, replayed with ${report.replayed}.`,
    `${report.answered} step result${report.answered === 1 ? "" : "s"} answered from the trace.`,
  ];
  if (report.cut) {
    lines.push("The run outgrew its trace, so only its start was recorded and replayed.");
  }
  const end = report.end;
  const ended = Option.isSome(report.recordedOutcome);
  switch (end.kind) {
    case "completed":
      lines.push(`The new code ended the run: ${canonical(end.outcome)}`);
      if (ended)
        lines.push(`The recorded run ended:     ${canonical(report.recordedOutcome.value)}`);
      else lines.push("The recorded run had not ended.");
      break;
    case "new-step":
      lines.push(
        ended
          ? `The new code asks for step ${end.step}, which the recorded run never ran.`
          : `The new code reached step ${end.step}, where the recorded run had not yet finished.`,
      );
      break;
    case "unfit":
      lines.push(
        `The recorded result of step ${end.step} does not fit what the new code returns: ${end.problem}`,
      );
      break;
    case "waiting":
      lines.push(
        ended
          ? `The new code waits on ${end.wait}, which the recorded run never received.`
          : `The new code reached ${end.wait}, which the recorded run is still waiting on.`,
      );
      break;
    case "failed":
      lines.push(`The new code failed, which would pause the run: ${end.problem}`);
      break;
    case "timed-out":
      lines.push(
        "The replay did not finish in time. Something in the new code waits or loops outside a step.",
      );
      break;
  }
  const [first, ...rest] = report.unused;
  if (first !== undefined && end.kind === "completed") {
    lines.push(`Recorded steps the new code never asked for: ${report.unused.join(", ")}`);
  } else if (first !== undefined) {
    // It stopped at the difference, so the rest of the run was never reached.
    lines.push(
      `First recorded step it never reached: ${first}${rest.length === 0 ? "" : ` (and ${rest.length} more)`}`,
    );
  }
  lines.push(
    report.same
      ? "Same path, same end."
      : end.kind === "completed" && ended && report.unused.length === 0
        ? "Same steps, different end."
        : "The new code takes a different path.",
  );
  return lines;
};
