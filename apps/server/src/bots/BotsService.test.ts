// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, describe, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  AuthSourceControlWriteScope,
  CommandId,
  DEFAULT_SERVER_SETTINGS,
  MessageId,
  type OrchestrationV2ServerCommand,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerSettings as ServerSettingsType,
  ThreadId,
  WS_METHODS,
  WsRpcGroup,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { normalizeProjectPathForComparison } from "@t3tools/shared/path";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlError from "effect/sql/SqlError";
import * as RpcTest from "effect/rpc/RpcTest";

import { dayOf, projectTag } from "../../../../fork/workflows/lib/bot.mjs";
import * as RpcAuthorization from "../auth/RpcAuthorization.ts";
import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import * as LegacyV1ThreadImporter from "../orchestration-v2/legacy/LegacyV1ThreadImporter.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { ThreadWorktreeRestore } from "../workspace/restoreMissingWorktree.ts";
import WorkflowsMigration from "../persistence/Migrations/110_Workflows.ts";
import WorkflowSkippedRunsMigration from "../persistence/Migrations/113_WorkflowSkippedRuns.ts";
import WorkflowRunTagsMigration from "../persistence/Migrations/115_WorkflowRunTags.ts";
import WorkflowMailSenderMigration from "../persistence/Migrations/117_WorkflowMailSender.ts";
import WorkflowPoolsMigration from "../persistence/Migrations/118_WorkflowPools.ts";
import WorkflowRunSubjectMigration from "../persistence/Migrations/119_WorkflowRunSubject.ts";
import WorkflowOpenedRunReceiptsMigration from "../persistence/Migrations/122_WorkflowOpenedRunReceipts.ts";
import WorkflowRunTagIndexMigration from "../persistence/Migrations/123_WorkflowRunTagIndex.ts";
import WorkflowRunResultPreviewsMigration from "../persistence/Migrations/131_WorkflowRunResultPreviews.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as WorkflowRuntime from "../workflows/WorkflowRuntime.ts";
import * as Workflows from "../workflows/Workflows.ts";
import * as WorkflowThreads from "../workflows/WorkflowThreads.ts";
import * as BotsService from "./BotsService.ts";
import * as KeeperlessRoomGuard from "./keeperlessRoomGuard.ts";

const PROJECT_A = "/tmp/bots-service-project-a";
const PROJECT_B = "/tmp/bots-service-project-b";

const setup = Effect.fn("botsServiceTest.setup")(function* (options?: {
  readonly workflowsEnabled?: boolean;
  readonly definitions?: ReadonlyArray<string>;
  readonly failOnDispatch?: (command: OrchestrationV2ServerCommand) => boolean;
  readonly onDispatch?: (command: OrchestrationV2ServerCommand) => Effect.Effect<void>;
  readonly failOnStart?: boolean;
  readonly failOnPost?: boolean;
  readonly providers?: ReadonlyArray<ServerProvider>;
  readonly providerInstances?: ServerSettingsType["providerInstances"];
  readonly activeRuns?: ReadonlyArray<{
    readonly runId: string;
    readonly title: string;
    readonly status: "running" | "waiting" | "paused";
    readonly tags: ReadonlyArray<string>;
  }>;
}) {
  const dir = yield* Effect.acquireRelease(
    Effect.sync(() => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "bots-svc-"))),
    (path) => Effect.sync(() => NodeFS.rmSync(path, { recursive: true, force: true })),
  );
  const database = NodeSqliteClient.layer({ filename: NodePath.join(dir, "state.sqlite") });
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

  const dispatched: Array<OrchestrationV2ServerCommand> = [];
  const startedWorkflows: Array<{
    readonly workflow: string;
    readonly input: unknown;
    readonly idempotencyKey: string;
  }> = [];
  const postedMessages: Array<WorkflowThreads.WorkflowThreadPostInput> = [];

  const mockThreads = Layer.mock(ThreadManagement.ThreadManagementService)({
    dispatch: (command) =>
      Effect.gen(function* () {
        if (options?.onDispatch !== undefined) yield* options.onDispatch(command);
        dispatched.push(command);
        if (options?.failOnDispatch?.(command)) {
          return yield* new Orchestrator.OrchestratorCommandRejectedError({
            commandId: command.commandId,
            commandType: command.type,
            cause: "simulated dispatch failure",
          });
        }
        return { sequence: dispatched.length, storedEvents: [] };
      }),
  });

  const mockWorkflowThreads = Layer.succeed(
    WorkflowThreads.WorkflowThreads,
    WorkflowThreads.WorkflowThreads.of({
      usage: () => Effect.die("unused"),
      post: (input) =>
        options?.failOnPost
          ? Effect.fail(new WorkflowThreads.WorkflowThreadError({ reason: "post failed" }))
          : Effect.sync(() => {
              postedMessages.push(input);
            }),
      provider: () => Effect.succeed(null),
    }),
  );

  const runsByKey = new Map<string, { readonly runId: string; readonly input: unknown }>();
  const mockWorkflows = Layer.succeed(Workflows.Workflows, {
    ...Workflows.disabled,
    start: (workflow, input, opts) =>
      Effect.gen(function* () {
        if (options?.failOnStart) {
          return yield* new Workflows.WorkflowInputError({ problem: "workflow start failed" });
        }
        const key = `${workflow}:${opts.idempotencyKey}`;
        const existing = runsByKey.get(key);
        if (existing !== undefined) return { runId: existing.runId };
        startedWorkflows.push({ workflow, input, idempotencyKey: opts.idempotencyKey });
        const runId = `room-run-${startedWorkflows.length}`;
        runsByKey.set(key, { runId, input });
        const sql = yield* SqlClient.SqlClient;
        yield* sql`
          INSERT OR IGNORE INTO workflow_runs (
            run_id, workflow, version, engine_tag, idempotency_key,
            status, title, input_json, started_at, updated_at
          ) VALUES (
            ${runId}, ${workflow}, ${2}, ${`${workflow}@2`}, ${opts.idempotencyKey},
            ${"running"}, ${"Room"}, ${JSON.stringify(input)}, ${"2026-12-09T10:00:00.000Z"}, ${"2026-12-09T10:00:00.000Z"}
          )
        `.pipe(Effect.orDie);
        return { runId };
      }).pipe(Effect.provide(database.pipe(Layer.orDie))),
    list: (filter) =>
      Effect.sync(() =>
        (options?.activeRuns ?? [])
          .filter(
            (run) =>
              (filter?.status === undefined || run.status === filter.status) &&
              (filter?.tag === undefined || run.tags.includes(filter.tag)),
          )
          .map((run) => ({
            runId: run.runId,
            workflow: "bot",
            version: 3,
            title: run.title,
            status: run.status,
            detail: null,
            result: null,
            pauses: 0,
            retired: false,
            resumesAt: null,
            parentRunId: null,
            parentStep: null,
            tags: run.tags,
            startedAt: "2026-12-09T10:00:00.000Z",
            updatedAt: "2026-12-09T10:01:00.000Z",
            endedAt: null,
          })),
      ),
  });

  const registered = options?.definitions ?? ["bot@3", "room@2", "room-open@1"];
  const mockDefinitions = Layer.succeed(
    WorkflowRuntime.WorkflowDefinitions,
    WorkflowRuntime.WorkflowDefinitions.of({
      read: Effect.succeed({
        directory: dir,
        single: false,
        files: [
          {
            name: "bot.ts",
            source: "",
            workflows: registered,
            problems: [],
          },
        ],
        problems: [],
        revision: 1,
        problem: null,
      }),
      save: () => Effect.succeed({ changed: false, problems: [] }),
      remove: () => Effect.succeed({ changed: false, problems: [] }),
    }),
  );

  const mockProjects = Layer.mock(ProjectService.ProjectService)({
    getByWorkspaceRoot: (workspaceRoot) => {
      const normalized = normalizeProjectPathForComparison(workspaceRoot);
      return Effect.succeed(
        normalized === normalizeProjectPathForComparison(PROJECT_A)
          ? Option.some({
              id: ProjectId.make("proj-a"),
              title: "Project A",
              workspaceRoot: PROJECT_A,
            } as never)
          : normalized === normalizeProjectPathForComparison(PROJECT_B)
            ? Option.some({
                id: ProjectId.make("proj-b"),
                title: "Project B",
                workspaceRoot: PROJECT_B,
              } as never)
            : Option.none(),
      );
    },
  });

  const defaultProviders: ReadonlyArray<ServerProvider> = [
    {
      driver: ProviderDriverKind.make("claudeAgent"),
      instanceId: ProviderInstanceId.make("claudeAgent"),
      displayName: "Claude Code",
      enabled: true,
      installed: true,
      status: "ready",
      models: [{ slug: "claude-sonnet-4-5", name: "Claude Sonnet 4.5" }],
    } as never,
    {
      driver: ProviderDriverKind.make("antigravity"),
      instanceId: ProviderInstanceId.make("antigravity"),
      displayName: "Antigravity",
      enabled: true,
      installed: true,
      status: "ready",
      models: [{ slug: "gemini-3-pro", name: "Gemini 3 Pro" }],
    } as never,
    {
      driver: ProviderDriverKind.make("codex"),
      instanceId: ProviderInstanceId.make("codex"),
      displayName: "Codex",
      enabled: true,
      installed: true,
      status: "ready",
      models: [{ slug: "gpt-5", name: "GPT-5" }],
    } as never,
  ];
  const mockProviders = Layer.mock(ProviderRegistry.ProviderRegistry)({
    getProviders: Effect.succeed(options?.providers ?? defaultProviders),
  });

  const mockSettings = Layer.mock(ServerSettings.ServerSettingsService)({
    getSettings: Effect.succeed({
      ...DEFAULT_SERVER_SETTINGS,
      workflowsEnabled: options?.workflowsEnabled ?? true,
      ...(options?.providerInstances !== undefined
        ? { providerInstances: options.providerInstances }
        : {}),
    }),
  });

  const baseLayer = Layer.mergeAll(
    database,
    mockThreads,
    mockWorkflowThreads,
    mockWorkflows,
    mockDefinitions,
    mockProjects,
    mockProviders,
    mockSettings,
    NodeCrypto.layer,
  );
  const fullLayer = Layer.mergeAll(
    baseLayer,
    BotsService.layer.pipe(Layer.provide(baseLayer)),
    KeeperlessRoomGuard.layer.pipe(Layer.provide(database)),
  );

  return { fullLayer, dispatched, startedWorkflows, postedMessages };
});

describe("BotsService", () => {
  it.effect("lists, sets, edits, and deletes bots with today's spend and active runs", () =>
    Effect.gen(function* () {
      const tagA = projectTag(PROJECT_A);
      const { fullLayer } = yield* setup({
        activeRuns: [
          {
            runId: "run-active-1",
            title: "@docs: check README",
            status: "running",
            tags: ["bot", "bot:docs", tagA, `${tagA}/docs`],
          },
          {
            runId: "run-other-project",
            title: "@docs: other project",
            status: "running",
            tags: ["bot", "bot:docs", projectTag(PROJECT_B)],
          },
        ],
      });

      yield* Effect.gen(function* () {
        const bots = yield* BotsService.BotsService;
        const sql = yield* SqlClient.SqlClient;

        const saved = yield* bots.set({
          name: "docs",
          record: {
            project: PROJECT_A,
            agent: { instanceId: "claudeAgent", model: "claude-sonnet-4-5", ceiling: true },
            instructions: "Keep docs accurate.",
          },
        });
        assert.strictEqual(saved.bot.name, "docs");
        assert.strictEqual(saved.bot.deliver, "answer");
        assert.strictEqual(saved.bot.base, "main");
        assert.deepStrictEqual(saved.bot.budget, { taskUsd: 1, dayUsd: 5 });
        assert.strictEqual(saved.bot.listen, true);

        // Antigravity is allowed with taskUsd: "none" (owner decision).
        const agy = yield* bots.set({
          name: "triage",
          record: {
            project: PROJECT_A,
            agent: { instanceId: "antigravity", model: "gemini-3-pro" },
            instructions: "Triage bug reports.",
            budget: { taskUsd: "none", dayUsd: 5 },
            listen: false,
          },
        });
        assert.strictEqual(agy.bot.budget.taskUsd, "none");
        assert.strictEqual(agy.bot.listen, false);

        // Seed today's UTC spend for @docs at its $5 cap.
        const today = dayOf(DateTime.toEpochMillis(yield* DateTime.now));
        yield* sql`
          INSERT INTO workflow_store (key, value_json, updated_at)
          VALUES (
            ${`bots/docs/spent/${today}`},
            ${JSON.stringify({ pricedUsd: 5.0, unpriced: false, runs: ["r1"] })},
            ${"2026-12-09T10:00:00.000Z"}
          )
        `;

        const listed = yield* bots.list({ project: PROJECT_A });
        assert.strictEqual(listed.workflowsEnabled, true);
        assert.strictEqual(listed.roomWorkflowRegistered, true);
        assert.strictEqual(listed.botWorkflowRegistered, true);
        assert.strictEqual(listed.room, null);
        assert.deepStrictEqual(
          listed.bots.map((item) => item.name),
          ["docs", "triage"],
        );
        const docs = listed.bots[0]!;
        assert.deepStrictEqual(docs.spentToday, { pricedUsd: 5, unpriced: false, runs: ["r1"] });
        assert.deepStrictEqual(docs.dayReached, { spentUsd: 5, dayUsd: 5, unknown: false });
        assert.deepStrictEqual(
          docs.activeRuns.map((run) => run.runId),
          ["run-active-1"],
        );

        // Refuses overwriting or deleting @docs from another project.
        const crossSet = yield* Effect.flip(
          bots.set({
            name: "docs",
            record: {
              project: PROJECT_B,
              agent: { instanceId: "claudeAgent", model: "claude-sonnet-4-5", ceiling: true },
              instructions: "Hijack.",
            },
          }),
        );
        assert.include(crossSet.message, "another project");

        const crossDel = yield* Effect.flip(bots.delete({ project: PROJECT_B, name: "docs" }));
        assert.include(crossDel.message, "another project");

        const deleted = yield* bots.delete({ project: PROJECT_A, name: "docs" });
        assert.strictEqual(deleted.deleted, true);
        const afterDelete = yield* bots.list({ project: PROJECT_A });
        assert.deepStrictEqual(
          afterDelete.bots.map((item) => item.name),
          ["triage"],
        );
      }).pipe(Effect.provide(fullLayer));
    }).pipe(Effect.scoped),
  );

  it.effect(
    "refuses invalid bot records with the exact checks from lib/bot.mjs (Codex, bad name, missing ceiling, Antigravity ceiling)",
    () =>
      Effect.gen(function* () {
        const { fullLayer } = yield* setup();

        yield* Effect.gen(function* () {
          const bots = yield* BotsService.BotsService;

          const codex = yield* Effect.flip(
            bots.set({
              name: "docs",
              record: {
                project: PROJECT_A,
                agent: { instanceId: "codex", model: "gpt-5", ceiling: true },
                instructions: "Help.",
              },
            }),
          );
          assert.include(codex.message, "Codex isn't one of the bots' agents");

          const badName = yield* Effect.flip(
            bots.set({
              name: "all" as never,
              record: {
                project: PROJECT_A,
                agent: { instanceId: "claudeAgent", model: "claude-sonnet-4-5", ceiling: true },
                instructions: "Help.",
              },
            }),
          );
          assert.include(badName.message, "reserved");

          const noCeiling = yield* Effect.flip(
            bots.set({
              name: "docs",
              record: {
                project: PROJECT_A,
                agent: { instanceId: "claudeAgent", model: "claude-sonnet-4-5" },
                instructions: "Help.",
                budget: { taskUsd: 1, dayUsd: 5 },
              },
            }),
          );
          assert.include(noCeiling.message, "isn't marked as holding a spend ceiling");

          const agyCeiling = yield* Effect.flip(
            bots.set({
              name: "agy",
              record: {
                project: PROJECT_A,
                agent: { instanceId: "antigravity", model: "gemini-3-pro", ceiling: true },
                instructions: "Help.",
                budget: { taskUsd: 1, dayUsd: 5 },
              },
            }),
          );
          assert.include(agyCeiling.message, "Antigravity holds no spend ceiling");
        }).pipe(Effect.provide(fullLayer));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "opens a pinned keeper-less room with zero agent turns, enforces claim races, and releases claims on failure",
    () =>
      Effect.gen(function* () {
        // 1. Existing room-open claim refuses openRoom (claim race).
        const { fullLayer } = yield* setup();
        yield* Effect.gen(function* () {
          const bots = yield* BotsService.BotsService;
          const sql = yield* SqlClient.SqlClient;
          const guard = yield* KeeperlessRoomGuard.KeeperlessRoomGuard;

          yield* sql`
            INSERT INTO workflow_store (key, value_json, updated_at)
            VALUES (${`rooms/${PROJECT_A}`}, ${JSON.stringify({ claimedBy: "room-open-run-9" })}, ${"2026-12-09T10:00:00.000Z"})
          `;
          const raced = yield* Effect.flip(bots.openRoom({ project: PROJECT_A }));
          assert.include(raced.message, "room-open-run-9");

          yield* sql`DELETE FROM workflow_store WHERE key = ${`rooms/${PROJECT_A}`}`;
          const opened = yield* bots.openRoom({ project: PROJECT_A });
          assert.strictEqual(opened.room.keeper, false);
          assert.isTrue(opened.room.threadId.length > 0);
          assert.isTrue(yield* guard.isKeeperlessRoom(ThreadId.make(opened.room.threadId)));

          // Second openRoom refuses because room is already open.
          const second = yield* Effect.flip(bots.openRoom({ project: PROJECT_A }));
          assert.include(second.message, "already");
        }).pipe(Effect.provide(fullLayer));

        // 2. Failure during pin releases claim and deletes unused thread.
        const failing = yield* setup({
          failOnDispatch: (command) => command.type === "thread.pin",
        });
        yield* Effect.gen(function* () {
          const bots = yield* BotsService.BotsService;
          const sql = yield* SqlClient.SqlClient;
          const err = yield* Effect.flip(bots.openRoom({ project: PROJECT_A }));
          assert.include(err.message, "room");
          const rows = yield* sql<{ value_json: string }>`
            SELECT value_json FROM workflow_store WHERE key = ${`rooms/${PROJECT_A}`}
          `;
          assert.strictEqual(rows.length, 0);
          assert.isTrue(
            failing.dispatched.some(
              (cmd) => cmd.type === "thread.delete" && cmd.onlyIfUnused === true,
            ),
          );
          assert.isFalse(failing.dispatched.some((cmd) => cmd.type === "message.dispatch"));
        }).pipe(Effect.provide(failing.fullLayer));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "sends room messages and stop commands directly to room workflow with zero keeper turns and refuses [bot report",
    () =>
      Effect.gen(function* () {
        const { fullLayer, dispatched, startedWorkflows, postedMessages } = yield* setup();

        yield* Effect.gen(function* () {
          const bots = yield* BotsService.BotsService;
          yield* bots.set({
            name: "docs",
            record: {
              project: PROJECT_A,
              agent: { instanceId: "claudeAgent", model: "claude-sonnet-4-5", ceiling: true },
              instructions: "Docs.",
            },
          });
          const { room } = yield* bots.openRoom({ project: PROJECT_A });
          // Zero message.dispatch commands were issued to open the room.
          assert.isFalse(dispatched.some((cmd) => cmd.type === "message.dispatch"));

          const sent = yield* bots.send({ project: PROJECT_A, text: "@docs check setup" });
          assert.strictEqual(sent.kind, "message");
          assert.strictEqual(startedWorkflows.length, 1);
          assert.strictEqual(startedWorkflows[0]?.workflow, "room");
          assert.deepStrictEqual(startedWorkflows[0]?.input, {
            project: PROJECT_A,
            text: "@docs check setup",
          });
          // Owner message was appended run-lessly as role: "user" with the run link, with zero message.dispatch turns.
          assert.strictEqual(postedMessages.length, 1);
          assert.strictEqual(postedMessages[0]?.threadId, room.threadId);
          assert.strictEqual(postedMessages[0]?.role, "user");
          assert.strictEqual(
            postedMessages[0]?.text,
            `@docs check setup · /workflows?run=${sent.runId}`,
          );
          assert.isFalse(dispatched.some((cmd) => cmd.type === "message.dispatch"));

          const stopped = yield* bots.send({ project: PROJECT_A, text: "stop @docs" });
          assert.strictEqual(stopped.kind, "stop");
          const stoppedAll = yield* bots.send({ project: PROJECT_A, text: "stop @all" });
          assert.strictEqual(stoppedAll.kind, "stop");

          const refusedReport = yield* Effect.flip(
            bots.send({ project: PROJECT_A, text: "[bot report] @docs: loop" }),
          );
          assert.include(refusedReport.message, "report");
        }).pipe(Effect.provide(fullLayer));
      }).pipe(Effect.scoped),
  );

  it.effect("KeeperlessRoomGuard distinguishes keeper-less rooms from keeper rooms", () =>
    Effect.gen(function* () {
      const { fullLayer } = yield* setup();
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const guard = yield* KeeperlessRoomGuard.KeeperlessRoomGuard;
        yield* sql`
          INSERT INTO workflow_store (key, value_json, updated_at)
          VALUES
            (${`rooms/${PROJECT_A}`}, ${JSON.stringify({ threadId: "room-nokeeper", keeper: false })}, ${"2026-12-09T10:00:00.000Z"}),
            (${`rooms/${PROJECT_B}`}, ${JSON.stringify({ threadId: "room-keeper" })}, ${"2026-12-09T10:00:00.000Z"})
        `;
        assert.isTrue(yield* guard.isKeeperlessRoom(ThreadId.make("room-nokeeper")));
        assert.isFalse(yield* guard.isKeeperlessRoom(ThreadId.make("room-keeper")));
        assert.isFalse(yield* guard.isKeeperlessRoom(ThreadId.make("other-thread")));
      }).pipe(Effect.provide(fullLayer));
    }).pipe(Effect.scoped),
  );

  it.effect(
    "ThreadManagementService.dispatch rejects message.dispatch to a keeper-less room without reaching Orchestrator",
    () =>
      Effect.gen(function* () {
        const { fullLayer } = yield* setup();
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const guard = yield* KeeperlessRoomGuard.KeeperlessRoomGuard;
          const settings = yield* ServerSettings.ServerSettingsService;
          yield* sql`
            INSERT INTO workflow_store (key, value_json, updated_at)
            VALUES
              (${`rooms/${PROJECT_A}`}, ${JSON.stringify({ threadId: "room-nokeeper", keeper: false })}, ${"2026-12-09T10:00:00.000Z"}),
              (${`rooms/${PROJECT_B}`}, ${JSON.stringify({ threadId: "room-keeper" })}, ${"2026-12-09T10:00:00.000Z"})
          `;

          const reachedOrchestrator: Array<OrchestrationV2ServerCommand> = [];
          const tmLayer = ThreadManagement.layerWithLegacyImporter.pipe(
            Layer.provide(
              Layer.mergeAll(
                Layer.succeed(KeeperlessRoomGuard.KeeperlessRoomGuard, guard),
                Layer.succeed(ServerSettings.ServerSettingsService, settings),
                Layer.mock(LegacyV1ThreadImporter.LegacyV1ThreadImporter)({
                  ensureTranscript: () =>
                    Effect.succeed({ importedThreadCount: 0, importedMessageCount: 0 }),
                }),
                Layer.mock(ThreadWorktreeRestore)({
                  markSetupPending: () => Effect.void,
                  pendingSetup: () => Effect.undefined,
                  setupDone: () => Effect.void,
                }),
                Layer.mock(CommandReceiptStore.CommandReceiptStoreV2)({
                  getByCommandId: () => Effect.succeedNone,
                }),
                Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({}),
                Layer.mock(Orchestrator.OrchestratorV2)({
                  getThreadRecords: (threadId) =>
                    Effect.succeed({
                      thread: {
                        id: threadId,
                        projectId: ProjectId.make("proj-a"),
                        modelSelection: {
                          instanceId: ProviderInstanceId.make("claudeAgent"),
                          model: "claude-sonnet-4-5",
                        },
                      },
                    } as never),
                  dispatch: (command) =>
                    Effect.sync(() => {
                      reachedOrchestrator.push(command);
                      return {
                        sequence: reachedOrchestrator.length,
                        storedEvents: [],
                      };
                    }),
                }),
              ),
            ),
          );

          yield* Effect.gen(function* () {
            const tm = yield* ThreadManagement.ThreadManagementService;
            const makeMsg = (threadId: string): OrchestrationV2ServerCommand => ({
              type: "message.dispatch",
              commandId: CommandId.make(`cmd-${threadId}`),
              threadId: ThreadId.make(threadId),
              messageId: MessageId.make(`msg-${threadId}`),
              text: "@docs check setup",
              attachments: [],
              dispatchMode: { type: "start_immediately" },
              createdBy: "user",
              creationSource: "web",
            });

            // Keeper-less room thread is refused before Orchestrator.dispatch.
            const rejected = yield* Effect.flip(tm.dispatch(makeMsg("room-nokeeper")));
            assert.strictEqual(rejected._tag, "OrchestratorCommandRejectedError");
            assert.include(String(rejected.cause), "no keeper");
            assert.strictEqual(reachedOrchestrator.length, 0);

            // Keeper room thread is still allowed through.
            yield* tm.dispatch(makeMsg("room-keeper"));
            assert.strictEqual(reachedOrchestrator.length, 1);
          }).pipe(Effect.provide(tmLayer));
        }).pipe(Effect.provide(fullLayer));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "bots.set resolves driver through ProviderRegistry so renamed Codex/Antigravity/unknown/non-ceiling instances cannot bypass rules",
    () =>
      Effect.gen(function* () {
        const { fullLayer } = yield* setup({
          providers: [
            {
              driver: ProviderDriverKind.make("codex"),
              instanceId: ProviderInstanceId.make("work"),
              displayName: "Work",
              enabled: true,
              installed: true,
              status: "ready",
              models: [{ slug: "gpt-5", name: "GPT-5" }],
            } as never,
            {
              driver: ProviderDriverKind.make("antigravity"),
              instanceId: ProviderInstanceId.make("agy"),
              displayName: "Agy",
              enabled: true,
              installed: true,
              status: "ready",
              models: [{ slug: "gemini-3-pro", name: "Gemini 3 Pro" }],
            } as never,
            {
              driver: ProviderDriverKind.make("acpRegistry"),
              instanceId: ProviderInstanceId.make("my-inv"),
              displayName: "Custom Name",
              enabled: true,
              installed: true,
              status: "ready",
              models: [{ slug: "m1", name: "M1" }],
            } as never,
            {
              driver: ProviderDriverKind.make("acpRegistry"),
              instanceId: ProviderInstanceId.make("other-acp"),
              displayName: "Other ACP",
              enabled: true,
              installed: true,
              status: "ready",
              models: [{ slug: "m1", name: "M1" }],
            } as never,
          ],
          providerInstances: {
            [ProviderInstanceId.make("my-inv")]: {
              driver: ProviderDriverKind.make("acpRegistry"),
              config: { agentId: "invincible-agent" },
            },
            [ProviderInstanceId.make("other-acp")]: {
              driver: ProviderDriverKind.make("acpRegistry"),
              config: { agentId: "some-other-agent" },
            },
          },
        });

        yield* Effect.gen(function* () {
          const bots = yield* BotsService.BotsService;

          const codexWork = yield* Effect.flip(
            bots.set({
              name: "docs",
              record: {
                project: PROJECT_A,
                agent: { instanceId: "work", model: "gpt-5", ceiling: true },
                instructions: "Help.",
              },
            }),
          );
          assert.match(codexWork.message, /codex/i);

          const agyCapped = yield* Effect.flip(
            bots.set({
              name: "docs",
              record: {
                project: PROJECT_A,
                agent: { instanceId: "agy", model: "gemini-3-pro", ceiling: true },
                instructions: "Help.",
                budget: { taskUsd: 1, dayUsd: 5 },
              },
            }),
          );
          assert.match(agyCapped.message, /antigravity/i);

          const agyUncapped = yield* bots.set({
            name: "triage",
            record: {
              project: PROJECT_A,
              agent: { instanceId: "agy", model: "gemini-3-pro" },
              instructions: "Triage.",
              budget: { taskUsd: "none", dayUsd: 5 },
            },
          });
          assert.strictEqual(agyUncapped.bot.budget.taskUsd, "none");

          const invAgent = yield* bots.set({
            name: "code",
            record: {
              project: PROJECT_A,
              agent: { instanceId: "my-inv", model: "m1", ceiling: true },
              instructions: "Code.",
            },
          });
          assert.strictEqual(invAgent.bot.agent.ceiling, true);

          const otherAcp = yield* Effect.flip(
            bots.set({
              name: "other",
              record: {
                project: PROJECT_A,
                agent: { instanceId: "other-acp", model: "m1", ceiling: true },
                instructions: "Other.",
              },
            }),
          );
          assert.match(otherAcp.message, /ceiling/i);

          const unknown = yield* Effect.flip(
            bots.set({
              name: "ghost",
              record: {
                project: PROJECT_A,
                agent: { instanceId: "missing-provider", model: "m1", ceiling: true },
                instructions: "Ghost.",
              },
            }),
          );
          assert.match(unknown.message, /not configured/i);
        }).pipe(Effect.provide(fullLayer));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "KeeperlessRoomGuard blocks thread.metadata.update continuations, fails closed on SQL error, and is enforced by layerWithLegacyImporter",
    () =>
      Effect.gen(function* () {
        const { fullLayer } = yield* setup();
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const guard = yield* KeeperlessRoomGuard.KeeperlessRoomGuard;
          const settings = yield* ServerSettings.ServerSettingsService;

          yield* sql`
            INSERT INTO workflow_store (key, value_json, updated_at)
            VALUES (${`rooms/${PROJECT_A}`}, ${JSON.stringify({ threadId: "room-nokeeper", keeper: false })}, ${"2026-12-09T10:00:00.000Z"})
          `;

          const reachedOrchestrator: Array<OrchestrationV2ServerCommand> = [];
          const tmProductionLayer = ThreadManagement.layerWithLegacyImporter.pipe(
            Layer.provide(
              Layer.mergeAll(
                Layer.succeed(KeeperlessRoomGuard.KeeperlessRoomGuard, guard),
                Layer.succeed(ServerSettings.ServerSettingsService, settings),
                Layer.mock(LegacyV1ThreadImporter.LegacyV1ThreadImporter)({
                  ensureTranscript: () =>
                    Effect.succeed({ importedThreadCount: 0, importedMessageCount: 0 }),
                }),
                Layer.mock(ThreadWorktreeRestore)({
                  markSetupPending: () => Effect.void,
                  pendingSetup: () => Effect.undefined,
                  setupDone: () => Effect.void,
                }),
                Layer.mock(CommandReceiptStore.CommandReceiptStoreV2)({
                  getByCommandId: () => Effect.succeedNone,
                }),
                Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({}),
                Layer.mock(Orchestrator.OrchestratorV2)({
                  getThreadRecords: (threadId) =>
                    Effect.succeed({
                      thread: {
                        id: threadId,
                        projectId: ProjectId.make("proj-a"),
                        modelSelection: {
                          instanceId: ProviderInstanceId.make("claudeAgent"),
                          model: "claude-sonnet-4-5",
                        },
                      },
                    } as never),
                  dispatch: (command) =>
                    Effect.sync(() => {
                      reachedOrchestrator.push(command);
                      return { sequence: reachedOrchestrator.length, storedEvents: [] };
                    }),
                }),
              ),
            ),
          );

          yield* Effect.gen(function* () {
            const tm = yield* ThreadManagement.ThreadManagementService;
            // Continuation on thread.metadata.update must be blocked just like message.dispatch.
            const blockedContinuation = yield* Effect.flip(
              tm.dispatch({
                type: "thread.metadata.update",
                commandId: CommandId.make("cmd-cont"),
                threadId: ThreadId.make("room-nokeeper"),
                title: "Room",
                continuation: {
                  messageId: MessageId.make("msg-cont"),
                  text: "sneak turn start",
                },
              } as OrchestrationV2ServerCommand),
            );
            assert.strictEqual(blockedContinuation._tag, "OrchestratorCommandRejectedError");
            assert.strictEqual(reachedOrchestrator.length, 0);

            // Plain metadata rename without continuation still works.
            yield* tm.dispatch({
              type: "thread.metadata.update",
              commandId: CommandId.make("cmd-rename"),
              threadId: ThreadId.make("room-nokeeper"),
              title: "Team Room",
            } as OrchestrationV2ServerCommand);
            assert.strictEqual(reachedOrchestrator.length, 1);
          }).pipe(Effect.provide(tmProductionLayer));

          // Failing SQL must fail CLOSED (reject) instead of silently allowing the turn.
          const brokenGuard = yield* KeeperlessRoomGuard.KeeperlessRoomGuard.pipe(
            Effect.provide(
              KeeperlessRoomGuard.layer.pipe(
                Layer.provide(
                  Layer.succeed(
                    SqlClient.SqlClient,
                    Object.assign(
                      () =>
                        Effect.fail(
                          new SqlError.SqlError({
                            reason: new SqlError.UnknownError({
                              cause: "database disk image is malformed",
                              message: "database disk image is malformed",
                            }),
                          }),
                        ),
                      { and: () => "" },
                    ) as never,
                  ),
                ),
              ),
            ),
          );
          const brokenTmLayer = ThreadManagement.layerWithLegacyImporter.pipe(
            Layer.provide(
              Layer.mergeAll(
                Layer.succeed(KeeperlessRoomGuard.KeeperlessRoomGuard, brokenGuard),
                Layer.succeed(ServerSettings.ServerSettingsService, settings),
                Layer.mock(LegacyV1ThreadImporter.LegacyV1ThreadImporter)({
                  ensureTranscript: () =>
                    Effect.succeed({ importedThreadCount: 0, importedMessageCount: 0 }),
                }),
                Layer.mock(ThreadWorktreeRestore)({
                  markSetupPending: () => Effect.void,
                  pendingSetup: () => Effect.undefined,
                  setupDone: () => Effect.void,
                }),
                Layer.mock(CommandReceiptStore.CommandReceiptStoreV2)({
                  getByCommandId: () => Effect.succeedNone,
                }),
                Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({}),
                Layer.mock(Orchestrator.OrchestratorV2)({
                  dispatch: () => Effect.die("must never reach orchestrator when guard fails"),
                }),
              ),
            ),
          );
          yield* Effect.gen(function* () {
            const tm = yield* ThreadManagement.ThreadManagementService;
            const err = yield* Effect.flip(
              tm.dispatch({
                type: "message.dispatch",
                commandId: CommandId.make("cmd-sql-fail"),
                threadId: ThreadId.make("room-nokeeper"),
                messageId: MessageId.make("msg-sql-fail"),
                text: "hello",
                attachments: [],
                dispatchMode: { type: "start_immediately" },
                createdBy: "user",
                creationSource: "web",
              }),
            );
            assert.strictEqual(err._tag, "OrchestratorCommandRejectedError");
          }).pipe(Effect.provide(brokenTmLayer));
        }).pipe(Effect.provide(fullLayer));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "bots.openRoom releases claim on fiber interruption, takes over stale rpc: claims, and serializes concurrent calls",
    () =>
      Effect.gen(function* () {
        const enteredCreate = yield* Deferred.make<void>();
        const releaseCreate = yield* Deferred.make<void>();
        let holdNextCreate = true;

        const { fullLayer, dispatched } = yield* setup({
          onDispatch: (command) =>
            command.type === "thread.create" && holdNextCreate
              ? Deferred.succeed(enteredCreate, undefined).pipe(
                  Effect.andThen(Deferred.await(releaseCreate)),
                )
              : Effect.void,
        });

        yield* Effect.gen(function* () {
          const bots = yield* BotsService.BotsService;
          const sql = yield* SqlClient.SqlClient;

          // 1) Interrupt openRoom mid-flight: claim must be released and unused thread deleted.
          const fiber = yield* Effect.forkChild(bots.openRoom({ project: PROJECT_A }));
          yield* Deferred.await(enteredCreate);
          yield* Fiber.interrupt(fiber);
          const afterInterrupt = yield* sql<{ readonly value_json: string }>`
            SELECT value_json FROM workflow_store WHERE key = ${`rooms/${PROJECT_A}`}
          `;
          assert.strictEqual(afterInterrupt.length, 0);

          // 2) Stale rpc: claim older than 5 minutes can be taken over cleanly.
          holdNextCreate = false;
          const tenMinAgo = DateTime.toEpochMillis(yield* DateTime.now) - 10 * 60_000;
          yield* sql`
            INSERT INTO workflow_store (key, value_json, updated_at)
            VALUES (
              ${`rooms/${PROJECT_A}`},
              ${JSON.stringify({ claimedBy: "rpc:crashed", claimedAt: tenMinAgo })},
              ${"2026-12-09T09:50:00.000Z"}
            )
          `;
          // A stale rpc: claim is no longer surfaced as an active opening lock in bots.list.
          const listedStale = yield* bots.list({ project: PROJECT_A });
          assert.strictEqual(listedStale.roomClaimedBy, null);
          const takenOver = yield* bots.openRoom({ project: PROJECT_A });
          assert.strictEqual(takenOver.room.keeper, false);

          // 3) Two concurrent openRoom calls on PROJECT_B produce exactly one room.
          const [first, second] = yield* Effect.all(
            [
              Effect.exit(bots.openRoom({ project: PROJECT_B })),
              Effect.exit(bots.openRoom({ project: PROJECT_B })),
            ],
            { concurrency: 2 },
          );
          const successes = [first, second].filter((exit) => exit._tag === "Success");
          const failures = [first, second].filter((exit) => exit._tag === "Failure");
          assert.strictEqual(successes.length, 1);
          assert.strictEqual(failures.length, 1);
          const createdForB = dispatched.filter(
            (cmd) => cmd.type === "thread.create" && cmd.projectId === ProjectId.make("proj-b"),
          );
          assert.strictEqual(createdForB.length, 1);
        }).pipe(Effect.provide(fullLayer));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "canonicalizes project paths via ProjectService and requires registered projects for set, delete, send, and openRoom",
    () =>
      Effect.gen(function* () {
        const { fullLayer } = yield* setup();
        yield* Effect.gen(function* () {
          const bots = yield* BotsService.BotsService;

          const opened = yield* bots.openRoom({ project: `${PROJECT_A}/` });
          assert.strictEqual(opened.room.keeper, false);
          // Same project without trailing slash resolves to the same room and refuses duplicate open.
          const duplicate = yield* Effect.flip(bots.openRoom({ project: PROJECT_A }));
          assert.include(duplicate.message, opened.room.threadId);

          const saved = yield* bots.set({
            name: "docs",
            record: {
              project: `${PROJECT_A}/`,
              agent: { instanceId: "claudeAgent", model: "claude-sonnet-4-5", ceiling: true },
              instructions: "Docs.",
            },
          });
          assert.strictEqual(saved.bot.project, PROJECT_A);

          const unregistered = "/tmp/bots-unregistered-project";
          assert.include(
            (yield* Effect.flip(
              bots.set({
                name: "rogue",
                record: {
                  project: unregistered,
                  agent: { instanceId: "claudeAgent", model: "claude-sonnet-4-5", ceiling: true },
                  instructions: "Rogue.",
                },
              }),
            )).message,
            "No project is registered",
          );
          assert.include(
            (yield* Effect.flip(bots.delete({ project: unregistered, name: "docs" }))).message,
            "No project is registered",
          );
          assert.include(
            (yield* Effect.flip(bots.send({ project: unregistered, text: "hi" }))).message,
            "No project is registered",
          );
          assert.include(
            (yield* Effect.flip(bots.openRoom({ project: unregistered }))).message,
            "No project is registered",
          );
        }).pipe(Effect.provide(fullLayer));
      }).pipe(Effect.scoped),
  );

  it.effect("bots.delete removes bots/<name>/memory while preserving bots/<name>/spent/*", () =>
    Effect.gen(function* () {
      const { fullLayer } = yield* setup();
      yield* Effect.gen(function* () {
        const bots = yield* BotsService.BotsService;
        const sql = yield* SqlClient.SqlClient;
        const today = dayOf(DateTime.toEpochMillis(yield* DateTime.now));

        yield* bots.set({
          name: "docs",
          record: {
            project: PROJECT_A,
            agent: { instanceId: "claudeAgent", model: "claude-sonnet-4-5", ceiling: true },
            instructions: "Docs.",
          },
        });
        yield* sql`
          INSERT INTO workflow_store (key, value_json, updated_at)
          VALUES
            (${"bots/docs/memory"}, ${JSON.stringify({ lines: ["secret project note"], applied: ["r1"] })}, ${"2026-12-09T10:00:00.000Z"}),
            (${`bots/docs/spent/${today}`}, ${JSON.stringify({ pricedUsd: 4.5, unpriced: false, runs: ["r1"] })}, ${"2026-12-09T10:00:00.000Z"})
        `;

        const del = yield* bots.delete({ project: PROJECT_A, name: "docs" });
        assert.strictEqual(del.deleted, true);

        const memRows = yield* sql<{ readonly key: string }>`
          SELECT key FROM workflow_store WHERE key = ${"bots/docs/memory"}
        `;
        assert.strictEqual(memRows.length, 0);

        const spentRows = yield* sql<{ readonly key: string }>`
          SELECT key FROM workflow_store WHERE key = ${`bots/docs/spent/${today}`}
        `;
        assert.strictEqual(spentRows.length, 1);
      }).pipe(Effect.provide(fullLayer));
    }).pipe(Effect.scoped),
  );

  it.effect(
    "bots.send starts workflow before posting with run link, refuses mismatched idempotencyKey, surfaces post errors, and classifies bare stop as usage",
    () =>
      Effect.gen(function* () {
        // 1) Failed workflows.start leaves zero posted messages.
        const failStart = yield* setup({ failOnStart: true });
        yield* Effect.gen(function* () {
          const bots = yield* BotsService.BotsService;
          yield* bots.openRoom({ project: PROJECT_A });
          const err = yield* Effect.flip(bots.send({ project: PROJECT_A, text: "@docs hi" }));
          assert.include(err.message, "workflow start failed");
          assert.strictEqual(failStart.postedMessages.length, 0);
        }).pipe(Effect.provide(failStart.fullLayer));

        // 2) Failed post surfaces BotsRequestError rather than swallowing.
        const failPost = yield* setup({ failOnPost: true });
        yield* Effect.gen(function* () {
          const bots = yield* BotsService.BotsService;
          yield* bots.openRoom({ project: PROJECT_A });
          const err = yield* Effect.flip(bots.send({ project: PROJECT_A, text: "@docs hi" }));
          assert.include(err.message, "post failed");
        }).pipe(Effect.provide(failPost.fullLayer));

        // 3) Run link in owner post, idempotency conflict check, bare stop -> usage, NFKC refusal.
        const happy = yield* setup();
        yield* Effect.gen(function* () {
          const bots = yield* BotsService.BotsService;
          yield* bots.openRoom({ project: PROJECT_A });

          const sent = yield* bots.send({
            project: PROJECT_A,
            text: "@docs check README",
            idempotencyKey: "client-key-1",
          });
          assert.strictEqual(sent.kind, "message");
          assert.strictEqual(happy.postedMessages.length, 1);
          assert.include(happy.postedMessages[0]!.text, `/workflows?run=${sent.runId}`);

          // Reusing key with identical payload succeeds idempotently.
          const retry = yield* bots.send({
            project: PROJECT_A,
            text: "@docs check README",
            idempotencyKey: "client-key-1",
          });
          assert.strictEqual(retry.runId, sent.runId);

          // Reusing key with different text or different project is refused.
          const conflictText = yield* Effect.flip(
            bots.send({
              project: PROJECT_A,
              text: "@docs different message",
              idempotencyKey: "client-key-1",
            }),
          );
          assert.match(conflictText.message, /idempotency/i);

          const conflictProject = yield* Effect.flip(
            bots.send({
              project: PROJECT_B,
              text: "@docs check README",
              idempotencyKey: "client-key-1",
            }),
          );
          assert.match(conflictProject.message, /idempotency/i);

          // Bare stop returns kind: "usage", not "stop".
          const bareStop = yield* bots.send({ project: PROJECT_A, text: "stop" });
          assert.strictEqual(bareStop.kind, "usage");

          const stopAll = yield* bots.send({ project: PROJECT_A, text: "stop @all" });
          assert.strictEqual(stopAll.kind, "stop");

          // NFKC / zero-width [bot report and >16k text are refused.
          const nfkcRefused = yield* Effect.flip(
            bots.send({ project: PROJECT_A, text: "\u200B［bot report］ room: hi" }),
          );
          assert.match(nfkcRefused.message, /bot report/i);
          const tooLong = yield* Effect.flip(
            bots.send({ project: PROJECT_A, text: "a".repeat(16_001) }),
          );
          assert.match(tooLong.message, /16,000|16000/);

          // Panel sends to an existing local keeper room also record the owner message without waking the keeper.
          const sql = yield* SqlClient.SqlClient;
          yield* sql`
            INSERT INTO workflow_store (key, value_json, updated_at)
            VALUES (${`rooms/${PROJECT_B}`}, ${JSON.stringify({ threadId: "keeper-room-b" })}, ${"2026-12-09T10:00:00.000Z"})
          `;
          const keeperSent = yield* bots.send({ project: PROJECT_B, text: "@docs keeper msg" });
          assert.strictEqual(keeperSent.kind, "message");
          const keeperPost = happy.postedMessages.find((msg) => msg.threadId === "keeper-room-b");
          assert.isDefined(keeperPost);
          assert.strictEqual(
            keeperPost?.text,
            `@docs keeper msg · /workflows?run=${keeperSent.runId}`,
          );
          assert.isFalse(happy.dispatched.some((cmd) => cmd.type === "message.dispatch"));
        }).pipe(Effect.provide(happy.fullLayer));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "RpcAuthorization requires AuthSourceControlWriteScope for bots.set with deliver branch or pr",
    () =>
      Effect.gen(function* () {
        const group = WsRpcGroup.omit(
          ...[...WsRpcGroup.requests.keys()].filter(
            (
              tag,
            ): tag is Exclude<
              keyof typeof RpcAuthorization.RPC_REQUIRED_SCOPES,
              typeof WS_METHODS.botsSet
            > => tag !== WS_METHODS.botsSet,
          ),
        );
        let calls = 0;
        const handlers = group.toLayerHandler(WS_METHODS.botsSet, (input) =>
          Effect.sync(() => {
            calls += 1;
            return {
              bot: {
                name: input.name,
                project: input.record.project,
                agent: input.record.agent,
                instructions: input.record.instructions,
                base: input.record.base ?? "main",
                deliver: input.record.deliver ?? "answer",
                budget: {
                  taskUsd: input.record.budget?.taskUsd ?? 1,
                  dayUsd: input.record.budget?.dayUsd ?? 5,
                },
                listen: input.record.listen ?? true,
              },
            };
          }),
        );
        const operateOnly = yield* RpcTest.makeClient(group).pipe(
          Effect.provide(
            Layer.merge(handlers, RpcAuthorization.layer([AuthOrchestrationOperateScope])),
          ),
        );
        const baseRecord = {
          project: PROJECT_A,
          agent: { instanceId: "claudeAgent", model: "claude-sonnet-4-5", ceiling: true },
          instructions: "Docs.",
        };

        // Answer bot allowed with operate scope alone.
        yield* operateOnly[WS_METHODS.botsSet]({
          name: "docs",
          record: { ...baseRecord, deliver: "answer" },
        });
        assert.strictEqual(calls, 1);

        // Branch & PR bots rejected without source-control:write.
        for (const deliver of ["branch", "pr"] as const) {
          const denied = yield* Effect.flip(
            operateOnly[WS_METHODS.botsSet]({
              name: "code",
              record: { ...baseRecord, deliver },
            }),
          );
          assert.strictEqual(denied._tag, "EnvironmentAuthorizationError");
          if (denied._tag === "EnvironmentAuthorizationError") {
            assert.strictEqual(denied.requiredPermission, AuthSourceControlWriteScope);
          }
        }
        assert.strictEqual(calls, 1);

        // Allowed when session holds both operate + source-control:write.
        const withScWrite = yield* RpcTest.makeClient(group).pipe(
          Effect.provide(
            Layer.merge(
              handlers,
              RpcAuthorization.layer([AuthOrchestrationOperateScope, AuthSourceControlWriteScope]),
            ),
          ),
        );
        yield* withScWrite[WS_METHODS.botsSet]({
          name: "code",
          record: { ...baseRecord, deliver: "pr" },
        });
        assert.strictEqual(calls, 2);
      }).pipe(Effect.scoped),
  );
});
