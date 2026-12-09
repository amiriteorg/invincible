// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  DEFAULT_SERVER_SETTINGS,
  MessageId,
  type OrchestrationV2ServerCommand,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import { dayOf, projectTag } from "../../../../fork/workflows/lib/bot.mjs";
import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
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
        Effect.sync(() => {
          postedMessages.push(input);
        }),
    }),
  );

  const mockWorkflows = Layer.succeed(Workflows.Workflows, {
    ...Workflows.disabled,
    start: (workflow, input, opts) =>
      Effect.sync(() => {
        startedWorkflows.push({ workflow, input, idempotencyKey: opts.idempotencyKey });
        return { runId: `room-run-${startedWorkflows.length}` };
      }),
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
    getByWorkspaceRoot: (workspaceRoot) =>
      Effect.succeed(
        workspaceRoot === PROJECT_A
          ? Option.some({
              id: ProjectId.make("proj-a"),
              title: "Project A",
              workspaceRoot: PROJECT_A,
            } as never)
          : workspaceRoot === PROJECT_B
            ? Option.some({
                id: ProjectId.make("proj-b"),
                title: "Project B",
                workspaceRoot: PROJECT_B,
              } as never)
            : Option.none(),
      ),
  });

  const mockProviders = Layer.mock(ProviderRegistry.ProviderRegistry)({
    getProviders: Effect.succeed([
      {
        driver: "claudeAgent",
        instanceId: ProviderInstanceId.make("claudeAgent"),
        displayName: "Claude Code",
        enabled: true,
        installed: true,
        status: "ready",
        models: [{ slug: "claude-sonnet-4-5", name: "Claude Sonnet 4.5" }],
      } as never,
    ]),
  });

  const mockSettings = Layer.mock(ServerSettings.ServerSettingsService)({
    getSettings: Effect.succeed({
      ...DEFAULT_SERVER_SETTINGS,
      workflowsEnabled: options?.workflowsEnabled ?? true,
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
          // Owner message was appended run-lessly as role: "user", with zero message.dispatch turns.
          assert.strictEqual(postedMessages.length, 1);
          assert.strictEqual(postedMessages[0]?.threadId, room.threadId);
          assert.strictEqual(postedMessages[0]?.role, "user");
          assert.strictEqual(postedMessages[0]?.text, "@docs check setup");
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
          const tmLayer = ThreadManagement.layer.pipe(
            Layer.provide(
              Layer.mergeAll(
                Layer.succeed(KeeperlessRoomGuard.KeeperlessRoomGuard, guard),
                Layer.succeed(ServerSettings.ServerSettingsService, settings),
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
});
