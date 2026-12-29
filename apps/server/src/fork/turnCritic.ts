// A thread's critic: after each finished turn, a second model, by default another vendor's, reviews the request, the
// agent's final reply, the turn's diff, and what turnChecks.ts has on it. Its verdict is a notice in the thread; on "revise" its feedback goes back to
// the agent as Invincible's message, up to the rounds set per message of the person's. Settings live in the workflow
// store under `turn-critic/`, one entry a thread.
import { CommandId, MessageId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import {
  isProviderAvailable,
  isProviderTextGenerationCapable,
  type ServerProvider,
} from "@t3tools/contracts/server";
import type { ServerSettings as ServerSettingsValue } from "@t3tools/contracts/settings";
import {
  type TurnCriticConfig,
  TurnCriticError,
  type TurnCriticState,
} from "@t3tools/contracts/turnCritic";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { fallbackTextGenerationModelSelection } from "@t3tools/shared/serverSettings";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as CheckpointDiffQuery from "../checkpointing/CheckpointDiffQuery.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as IssueService from "../issue/IssueService.ts";
import { checkpointRefForScopeOrdinal } from "../orchestration-v2/CheckpointService.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import { prefixUpperBound } from "../workflows/WorkflowStore.ts";
import * as ProjectMemory from "./projectMemory.ts";
import { linkedIssues, staticChecks } from "./turnChecks.ts";
import { hostWorkRefusal } from "./vmScope.ts";

const PREFIX = "turn-critic/";
/** The critic's own messages to the agent; a run they start continues the person's request. */
const MESSAGE_PREFIX = "turn-critic:";

const Stored = Schema.Struct({
  config: Schema.Struct({
    goal: Schema.String,
    maxRounds: Schema.Int,
    model: Schema.NullOr(Schema.Unknown),
    skipPaths: Schema.optional(Schema.Array(Schema.String)),
    learn: Schema.optional(Schema.Boolean),
  }),
  rounds: Schema.Int,
  /** The person's message the rounds count from, which the critic judges the agent against. */
  requestMessageId: Schema.NullOr(Schema.String),
  /** The turn that message started. A round's changes count from there, as the request covers them all. */
  requestOrdinal: Schema.optional(Schema.Int),
  /** What the critic asked for since that message, oldest first. */
  asked: Schema.optional(Schema.Array(Schema.String)),
});
type Stored = typeof Stored.Type & { readonly config: TurnCriticConfig };
const StoredJson = Schema.fromJsonString(Stored);
const encode = Schema.encodeSync(StoredJson);
const decode = Schema.decodeUnknownSync(StoredJson);

const keyOf = (threadId: ThreadId) => `${PREFIX}${encodeURIComponent(threadId)}`;

const read = Effect.fn("turnCritic.read")(function* (threadId: ThreadId) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly value_json: string }>`
    SELECT value_json FROM workflow_store WHERE key = ${keyOf(threadId)}`;
  const row = rows[0];
  return row === undefined ? null : (decode(row.value_json) as Stored);
});

const write = Effect.fn("turnCritic.write")(function* (threadId: ThreadId, stored: Stored) {
  const sql = yield* SqlClient.SqlClient;
  const at = DateTime.formatIso(yield* DateTime.now);
  yield* sql`
    INSERT INTO workflow_store (key, value_json, updated_at)
    VALUES (${keyOf(threadId)}, ${encode(stored)}, ${at})
    ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`;
});

const stateOf = (stored: Stored): TurnCriticState => ({
  config: stored.config,
  rounds: stored.rounds,
});

/** The words the agent gets back with a "revise" verdict. */
function sendBackText(feedback: string, round: number, maxRounds: number): string {
  return [
    `A second model reviewed your last turn and asks for changes (round ${round} of ${maxRounds}):`,
    "",
    feedback,
    "",
    "Fix what holds up. Where a point is wrong, say why in your reply instead.",
  ].join("\n");
}

/** A model from a vendor other than `driver`'s that can review a turn now, or null. */
function otherVendorModel(
  providerInstances: ServerSettingsValue["providerInstances"],
  providers: ReadonlyArray<ServerProvider>,
  driver: ProviderDriverKind | undefined,
): ModelSelection | null {
  return fallbackTextGenerationModelSelection(
    providerInstances,
    (instanceId, candidateDriver, model) => {
      const provider = providers.find((candidate) => candidate.instanceId === instanceId);
      return (
        candidateDriver !== driver &&
        provider !== undefined &&
        provider.enabled &&
        provider.installed &&
        provider.auth.status !== "unauthenticated" &&
        provider.status !== "error" &&
        isProviderAvailable(provider) &&
        isProviderTextGenerationCapable(provider) &&
        provider.models.find((candidate) => candidate.slug === model)?.supportsTextGeneration !==
          false
      );
    },
  );
}

export class TurnCritic extends Context.Service<
  TurnCritic,
  {
    readonly get: (threadId: ThreadId) => Effect.Effect<TurnCriticState | null, TurnCriticError>;
    readonly set: (
      threadId: ThreadId,
      config: TurnCriticConfig,
    ) => Effect.Effect<TurnCriticState, TurnCriticError>;
    readonly clear: (threadId: ThreadId) => Effect.Effect<boolean, TurnCriticError>;
  }
>()("t3/fork/turnCritic") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const eventSink = yield* EventSink.EventSinkV2;
  const ids = yield* IdAllocator.IdAllocatorV2;
  const diffs = yield* CheckpointDiffQuery.CheckpointDiffQuery;
  const textGeneration = yield* TextGeneration.TextGeneration;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const providerRegistry = yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry);
  const fileSystem = yield* FileSystem.FileSystem;
  const processes = yield* ProcessRunner.ProcessRunner;
  const digest = yield* Digest.Digest;
  const projectMemory = yield* ProjectMemory.ProjectMemory;
  const issueService = yield* IssueService.IssueService;

  const withSql = <A, E>(use: Effect.Effect<A, E, SqlClient.SqlClient>) =>
    use.pipe(Effect.provideService(SqlClient.SqlClient, sql));
  const failed = <A, E>(use: Effect.Effect<A, E, SqlClient.SqlClient>) =>
    withSql(use).pipe(
      Effect.tapError((error) => Effect.logWarning("fork.turn-critic.failed", error)),
      Effect.mapError(
        () =>
          new TurnCriticError({ message: "The critic can't be changed on this server right now." }),
      ),
    );

  // Threads with a critic, so a finished turn elsewhere costs no read.
  const end = prefixUpperBound(PREFIX);
  const keys = yield* withSql(
    sql<{ readonly key: string }>`
      SELECT key FROM workflow_store
      WHERE key >= ${PREFIX}${end === null ? sql`` : sql` AND key < ${end}`}`,
  ).pipe(Effect.orElseSucceed(() => []));
  const watched = new Set(keys.map((row) => decodeURIComponent(row.key.slice(PREFIX.length))));
  /** The run each thread's critic last took up, so a run's second report isn't reviewed twice. */
  const takenUp = new Map<string, string>();

  const notice = Effect.fn("TurnCritic.notice")(function* (
    run: OrchestrationV2Run,
    signal: string,
    title: string,
    message: string,
    level: "info" | "warning",
  ) {
    const now = yield* DateTime.now;
    const commandId = CommandId.make(`server:turn-critic:${signal}:${run.id}`);
    yield* eventSink.write({
      events: [
        {
          id: yield* ids.allocate.event({ threadId: run.threadId, commandId }),
          type: "turn-item.updated",
          threadId: run.threadId,
          runId: run.id,
          ...(run.rootNodeId === null ? {} : { nodeId: run.rootNodeId }),
          providerInstanceId: run.providerInstanceId,
          occurredAt: now,
          payload: {
            id: ids.derive.runSignalTurnItem({ runId: run.id, signal: `turn-critic-${signal}` }),
            threadId: run.threadId,
            runId: run.id,
            nodeId: run.rootNodeId,
            providerThreadId: run.providerThreadId,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            // EventSink allocates the real position.
            ordinal: 0,
            status: "completed",
            title,
            startedAt: now,
            completedAt: now,
            updatedAt: now,
            type: "system_notice",
            // Clients show a notice's message, not its title, so the verdict leads the message.
            message: `${title}\n\n${message}`,
            level,
          },
        },
      ],
    });
  });

  /** Alchemi's checks of the run's own repository since `firstTurn` began; null where they don't apply. */
  const checksOf = Effect.fn("TurnCritic.checksOf")(function* (
    run: OrchestrationV2Run,
    firstTurn: number,
    skipPaths: ReadonlyArray<string>,
  ) {
    const context = yield* projections.getCheckpointContext(run.threadId);
    // The thread's own folder; repositories inside it have scopes of their own.
    const scopes = context.checkpointScopes.filter(
      (candidate) => typeof candidate.repositoryPath !== "string",
    );
    const head = context.checkpoints.find(
      (checkpoint) =>
        checkpoint.runId === run.id &&
        checkpoint.status === "ready" &&
        scopes.some((candidate) => candidate.id === checkpoint.scopeId),
    );
    const scope = scopes.find((candidate) => candidate.id === head?.scopeId);
    const first = context.checkpoints.find(
      (checkpoint) =>
        checkpoint.scopeId === head?.scopeId && checkpoint.appRunOrdinal === firstTurn,
    );
    if (head === undefined || first === undefined || scope === undefined) return null;
    // A routed project's work stays in its microVM.
    if ((yield* hostWorkRefusal(scope.cwd)) !== null) return null;
    const base = yield* checkpointRefForScopeOrdinal({
      scopeId: scope.id,
      ordinalWithinScope: first.ordinalWithinScope - 1,
    }).pipe(Effect.provideService(Digest.Digest, digest));
    return yield* staticChecks({ root: scope.cwd, base, head: head.ref, skipPaths }).pipe(
      Effect.provideService(ProcessRunner.ProcessRunner, processes),
    );
  });

  const review = Effect.fn("TurnCritic.review")(
    function* (run: OrchestrationV2Run) {
      const threadId = run.threadId;
      const stored = yield* withSql(read(threadId));
      if (stored === null) return;
      const records = yield* projections.getThreadRecords(threadId, ["runs", "messages"], {
        messageRunIds: [run.id],
        runStatuses: ["preparing", "starting", "running", "waiting"],
        includeLatestRun: true,
      });
      const thread = records.thread;
      const own = records.messages.find((message) => message.id === run.userMessageId);
      // Compactions, notifications and delegated results aren't requests to judge.
      if (
        own === undefined ||
        own.idleCompaction !== undefined ||
        own.notification !== undefined ||
        own.delegatedCompletion !== undefined
      )
        return;
      const fromCritic = run.userMessageId.startsWith(MESSAGE_PREFIX);
      const state: Stored = fromCritic
        ? stored
        : {
            ...stored,
            rounds: 0,
            requestMessageId: run.userMessageId,
            requestOrdinal: run.ordinal,
            asked: [],
          };
      const firstTurn = state.requestOrdinal ?? run.ordinal;
      if (!fromCritic && (stored.rounds !== 0 || stored.requestMessageId !== run.userMessageId)) {
        yield* withSql(write(threadId, state));
      }
      const requestId = state.requestMessageId ?? run.userMessageId;
      const request =
        requestId === own.id
          ? own.text
          : ((yield* projections.getMessagesById(threadId, [MessageId.make(requestId)])).get(
              MessageId.make(requestId),
            )?.text ?? own.text);
      const reply =
        records.messages
          .filter((message) => message.role === "assistant" && message.runId === run.id)
          .at(-1)?.text ?? "";

      const turnDiff = yield* diffs
        .getTurnDiff({ threadId, fromTurnCount: firstTurn - 1, toTurnCount: run.ordinal })
        .pipe(Effect.option);
      const diff = Option.match(turnDiff, {
        onNone: () => "(The changes could not be read.)",
        onSome: (result) =>
          [
            result.diff,
            ...(result.repositories ?? []).map(
              (repository) => `# Repository ${repository.relativePath}\n${repository.diff}`,
            ),
          ]
            .filter((part) => part.trim().length > 0)
            .join("\n"),
      });

      const settings = yield* serverSettings.getSettings;
      const driver =
        settings.providerInstances[thread.providerInstanceId]?.driver ??
        (Option.isSome(providerRegistry)
          ? (yield* providerRegistry.value.getProviders).find(
              (provider) => provider.instanceId === thread.providerInstanceId,
            )?.driver
          : undefined);
      const modelSelection =
        state.config.model ??
        (Option.isSome(providerRegistry)
          ? otherVendorModel(
              settings.providerInstances,
              yield* providerRegistry.value.getProviders,
              driver,
            )
          : null) ??
        resolveProjectSettings(settings, thread.projectId).settings.textGenerationModelSelection;

      const project = yield* projects.get(thread.projectId);
      if (Option.isNone(project)) return;
      // Storage cleanup removes worktrees but keeps the path; CLIs cannot spawn in a missing cwd.
      const worktree = thread.worktreePath;
      const cwd =
        worktree !== null &&
        (yield* fileSystem.exists(worktree).pipe(Effect.orElseSucceed(() => false)))
          ? worktree
          : project.value.workspaceRoot;

      const asked = state.asked ?? [];
      // Only a correction that was made teaches something, so the first review of a request never asks for a lesson.
      const learn =
        state.config.learn === true && asked.length > 0
          ? yield* projectMemory.list(thread.projectId).pipe(
              Effect.map(({ notes }) => ({ notes: notes.map((note) => note.text) })),
              Effect.option,
            )
          : Option.none();

      const [checks, issues] = yield* Effect.all(
        [
          diff.trim() === ""
            ? Effect.succeed(null)
            : checksOf(run, firstTurn, state.config.skipPaths ?? []).pipe(
                Effect.orElseSucceed(() => null),
              ),
          linkedIssues(thread.issues).pipe(
            Effect.provideService(IssueService.IssueService, issueService),
          ),
        ],
        { concurrency: "unbounded" },
      );

      const reviewed = yield* textGeneration
        .generateTurnReview({
          cwd,
          request,
          goal: state.config.goal,
          reply,
          diff,
          ...(issues === null ? {} : { issues }),
          ...(asked.length === 0 ? {} : { earlier: asked }),
          ...(Option.isNone(learn) ? {} : { learn: learn.value }),
          ...(checks === null || checks.evidence === null ? {} : { checks: checks.evidence }),
          modelSelection,
          projectId: thread.projectId,
        })
        .pipe(Effect.result);
      const by = `Reviewed by ${modelSelection.model}.${checks === null ? "" : ` ${checks.note}`}`;
      if (reviewed._tag === "Failure") {
        yield* notice(
          run,
          "failed",
          "The critic couldn't review this turn",
          reviewed.failure.detail,
          "warning",
        );
        return;
      }
      const { verdict, feedback, lesson } = reviewed.success;
      if (verdict === "pass") {
        const saved =
          Option.isNone(learn) || lesson === ""
            ? null
            : yield* projectMemory
                .save({
                  projectId: thread.projectId,
                  kind: "correction",
                  text: lesson.slice(0, 1000),
                  threadId,
                })
                .pipe(
                  Effect.map((result) => result.note),
                  Effect.orElseSucceed(() => null),
                );
        const learned = saved === null ? "" : `\n\nSaved to project memory: ${saved.text}`;
        yield* notice(run, "pass", "Critic: done", `${feedback}${learned}\n\n${by}`, "info");
        return;
      }
      if (state.rounds >= state.config.maxRounds) {
        yield* notice(
          run,
          "limit",
          `Critic: still not done after ${state.config.maxRounds} ${state.config.maxRounds === 1 ? "round" : "rounds"}`,
          `${feedback}\n\n${by} It sends nothing more until your next message.`,
          "warning",
        );
        return;
      }
      // The person may have sent something since: their message comes first. Read again, as a review takes minutes.
      const latest = yield* projections.getThreadRecords(threadId, ["runs"], {
        runStatuses: ["preparing", "starting", "running", "waiting"],
        includeLatestRun: true,
      });
      const movedOn = latest.runs.some((candidate) => candidate.ordinal > run.ordinal);
      if (movedOn) {
        yield* notice(
          run,
          "skipped",
          "Critic: changes suggested",
          `${feedback}\n\n${by} Not sent: a newer message is already on its way.`,
          "info",
        );
        return;
      }
      const round = state.rounds + 1;
      yield* withSql(write(threadId, { ...state, rounds: round, asked: [...asked, feedback] }));
      yield* notice(
        run,
        "revise",
        `Critic sent this back (round ${round} of ${state.config.maxRounds})`,
        `${feedback}\n\n${by}`,
        "info",
      );
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        // One send per reviewed run, even across duplicate events.
        commandId: CommandId.make(`server:turn-critic:${threadId}:${run.id}`),
        messageId: MessageId.make(`${MESSAGE_PREFIX}${threadId}:${run.id}`),
        threadId,
        text: sendBackText(feedback, round, state.config.maxRounds),
        attachments: [],
        createdBy: "agent",
        creationSource: "server",
        dispatchMode: { type: "start_immediately" },
      });
    },
    (effect, run) =>
      effect.pipe(
        Effect.catch((cause) =>
          Effect.logWarning("fork.turn-critic.review-skipped", { threadId: run.threadId, cause }),
        ),
      ),
  );

  // Keyed by thread: a newer finished run replaces a review still waiting on the model.
  const reviews = yield* FiberMap.make<ThreadId>();
  yield* forkParked(
    Stream.runForEach(orchestrator.streamDomainEvents, (event) =>
      Effect.gen(function* () {
        if (event.type === "thread.deleted") {
          if (!watched.delete(event.threadId)) return;
          takenUp.delete(event.threadId);
          yield* withSql(sql`DELETE FROM workflow_store WHERE key = ${keyOf(event.threadId)}`).pipe(
            Effect.ignore,
          );
          return;
        }
        if (event.type !== "run.updated" || event.payload.status !== "completed") return;
        if (!watched.has(event.threadId) || takenUp.get(event.threadId) === event.payload.id)
          return;
        // The run reports again with its checkpoint once the turn's capture commits; review then.
        if (
          event.payload.checkpointId === null &&
          (yield* orchestrator.hasUnsettledCheckpointCapture(event.threadId))
        )
          return;
        takenUp.set(event.threadId, event.payload.id);
        yield* FiberMap.run(reviews, event.threadId, review(event.payload));
      }).pipe(Effect.ignore),
    ),
  );

  return TurnCritic.of({
    get: Effect.fn("TurnCritic.get")(function* (threadId) {
      const stored = yield* failed(read(threadId));
      return stored === null ? null : stateOf(stored);
    }),
    set: Effect.fn("TurnCritic.set")(function* (threadId, config) {
      yield* projections.getThread(threadId).pipe(
        Effect.tapError((error) => Effect.logWarning("fork.turn-critic.no-thread", error)),
        Effect.mapError(() => new TurnCriticError({ message: "No such thread." })),
      );
      const stored: Stored = { config, rounds: 0, requestMessageId: null };
      yield* failed(write(threadId, stored));
      watched.add(threadId);
      return stateOf(stored);
    }),
    clear: Effect.fn("TurnCritic.clear")(function* (threadId) {
      const removed = yield* failed(
        sql<{ readonly key: string }>`
          DELETE FROM workflow_store WHERE key = ${keyOf(threadId)} RETURNING key`,
      );
      watched.delete(threadId);
      takenUp.delete(threadId);
      yield* FiberMap.remove(reviews, threadId);
      return removed.length > 0;
    }),
  });
});

export const layer = Layer.effect(TurnCritic, make);
