import {
  type BotActiveRun,
  type BotListItem,
  type BotRecord,
  type BotRoom,
  type BotSpentDay,
  type BotsDeleteInput,
  type BotsDeleteResult,
  type BotsListInput,
  type BotsListResult,
  type BotsOpenRoomInput,
  type BotsOpenRoomResult,
  BotsRequestError,
  type BotsSendInput,
  type BotsSendResult,
  type BotsSetInput,
  type BotsSetResult,
  CommandId,
  type ModelSelection,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import {
  addressed,
  claimRoom,
  dayOf,
  dayReached,
  parseStop,
  projectTag,
  readBot,
  releaseClaim,
  roomThread,
  rosterOf,
  settleRoom,
} from "../../../../fork/workflows/lib/bot.mjs";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as WorkflowRuntime from "../workflows/WorkflowRuntime.ts";
import { prefixUpperBound } from "../workflows/WorkflowStore.ts";
import * as Workflows from "../workflows/Workflows.ts";
import * as WorkflowThreads from "../workflows/WorkflowThreads.ts";

const BOTS_PREFIX = "bots/";
const BOTS_END = prefixUpperBound(BOTS_PREFIX);
const encodeStoreJson = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
const BOT_RECORD_KEY = /^bots\/([^/]+)$/u;
const ACTIVE_STATUSES = ["running", "waiting", "paused"] as const;
const CODEX_INSTANCE = /^codex\b/iu;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseJson(raw: string | undefined): unknown {
  if (raw === undefined) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function parseSpentDay(value: unknown): BotSpentDay | null {
  if (
    !isRecord(value) ||
    typeof value.pricedUsd !== "number" ||
    !Number.isFinite(value.pricedUsd) ||
    typeof value.unpriced !== "boolean" ||
    !Array.isArray(value.runs) ||
    !value.runs.every((run) => typeof run === "string")
  ) {
    return null;
  }
  return { pricedUsd: value.pricedUsd, unpriced: value.unpriced, runs: value.runs };
}

function toContractBotRecord(bot: NonNullable<ReturnType<typeof readBot>["bot"]>): BotRecord {
  return {
    name: bot.name,
    project: bot.project,
    agent: {
      instanceId: bot.agent.instanceId,
      model: bot.agent.model,
      ...(bot.agent.options === undefined ? {} : { options: bot.agent.options }),
      ...(bot.agent.ceiling === undefined ? {} : { ceiling: bot.agent.ceiling }),
    },
    instructions: bot.instructions,
    base: bot.base,
    deliver: bot.deliver,
    budget: {
      taskUsd: bot.budget.taskUsd,
      dayUsd: bot.budget.dayUsd,
    },
    listen: bot.listen,
  };
}

function toStoredRecord(bot: BotRecord): Record<string, unknown> {
  return {
    project: bot.project,
    agent: {
      instanceId: bot.agent.instanceId,
      model: bot.agent.model,
      ...(bot.agent.options === undefined ? {} : { options: bot.agent.options }),
      ...(bot.agent.ceiling === undefined ? {} : { ceiling: bot.agent.ceiling }),
    },
    instructions: bot.instructions,
    base: bot.base,
    deliver: bot.deliver,
    budget: {
      taskUsd: bot.budget.taskUsd,
      dayUsd: bot.budget.dayUsd,
    },
    listen: bot.listen,
  };
}

function toContractRoom(entry: unknown): {
  readonly room: BotRoom | null;
  readonly claimedBy: string | null;
} {
  const thread = roomThread(entry);
  if (thread !== null) {
    return {
      room: {
        threadId: thread.threadId,
        ...(thread.environment === undefined ? {} : { environment: thread.environment }),
        keeper: thread.keeper !== false,
      },
      claimedBy: null,
    };
  }
  const claimedBy =
    isRecord(entry) && typeof entry.claimedBy === "string" && entry.claimedBy.trim() !== ""
      ? entry.claimedBy
      : null;
  return { room: null, claimedBy };
}

function workflowNameOf(tag: string): string {
  const at = tag.lastIndexOf("@");
  return at === -1 ? tag : tag.slice(0, at);
}

export class BotsService extends Context.Service<
  BotsService,
  {
    readonly list: (input: BotsListInput) => Effect.Effect<BotsListResult, BotsRequestError>;
    readonly set: (input: BotsSetInput) => Effect.Effect<BotsSetResult, BotsRequestError>;
    readonly delete: (input: BotsDeleteInput) => Effect.Effect<BotsDeleteResult, BotsRequestError>;
    readonly openRoom: (
      input: BotsOpenRoomInput,
    ) => Effect.Effect<BotsOpenRoomResult, BotsRequestError>;
    readonly send: (input: BotsSendInput) => Effect.Effect<BotsSendResult, BotsRequestError>;
  }
>()("t3/bots/BotsService") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const workflows = yield* Workflows.Workflows;
  const workflowDefinitions = yield* WorkflowRuntime.WorkflowDefinitions;
  const workflowThreads = yield* WorkflowThreads.WorkflowThreads;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const projects = yield* ProjectService.ProjectService;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const settings = yield* ServerSettings.ServerSettingsService;
  const nextUuid = () => randomUuidV4;

  const kvGet = Effect.fnUntraced(function* (key: string) {
    const rows = yield* sql<{ readonly value_json: string }>`
      SELECT value_json FROM workflow_store WHERE key = ${key}
    `.pipe(Effect.orDie);
    return rows[0]?.value_json;
  });

  const kvSet = Effect.fnUntraced(function* (key: string, value: unknown) {
    const at = DateTime.formatIso(yield* DateTime.now);
    const json = yield* encodeStoreJson(value).pipe(Effect.orDie);
    yield* sql`
      INSERT INTO workflow_store (key, value_json, updated_at)
      VALUES (${key}, ${json}, ${at})
      ON CONFLICT (key) DO UPDATE
      SET value_json = excluded.value_json, updated_at = excluded.updated_at
    `.pipe(Effect.orDie);
  });

  const kvDelete = Effect.fnUntraced(function* (key: string) {
    yield* sql`DELETE FROM workflow_store WHERE key = ${key}`.pipe(Effect.orDie);
  });

  const kvListBots = Effect.fnUntraced(function* () {
    const rows = yield* sql<{ readonly key: string; readonly value_json: string }>`
      SELECT key, value_json FROM workflow_store
      WHERE ${sql.and([
        sql`key >= ${BOTS_PREFIX}`,
        ...(BOTS_END === null ? [] : [sql`key < ${BOTS_END}`]),
      ])}
      ORDER BY key
    `.pipe(Effect.orDie);
    return rows.map((row) => ({ key: row.key, value: parseJson(row.value_json) }));
  });

  const withStoreTransaction = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    sql.withTransaction(effect).pipe(Effect.catchTags({ SqlError: Effect.die }));

  const roomKey = (project: string) => `rooms/${project}`;
  const botKey = (name: string) => `bots/${name}`;

  const resolveNonCodexModel = Effect.fn("BotsService.resolveNonCodexModel")(function* (
    project: string,
  ) {
    const foundProject = yield* projects
      .getByWorkspaceRoot(project)
      .pipe(
        Effect.mapError(
          () => new BotsRequestError({ message: `Could not look up project ${project}.` }),
        ),
      );
    if (Option.isNone(foundProject)) {
      return yield* new BotsRequestError({
        message: `No project is registered at ${project}.`,
      });
    }
    const currentSettings = yield* settings.getSettings.pipe(
      Effect.mapError(() => new BotsRequestError({ message: "Could not read server settings." })),
    );
    const allProviders = yield* providers.getProviders.pipe(Effect.orElseSucceed(() => []));
    const nonCodexProviders = allProviders.filter(
      (provider) =>
        provider.driver !== "codex" && !CODEX_INSTANCE.test(String(provider.instanceId)),
    );
    const resolved = resolveProjectSettings(
      currentSettings,
      foundProject.value.id,
      foundProject.value,
    ).settings;
    const preferred = resolveNewThreadModelSelection({
      defaultSelection: resolved.defaultModelSelection,
      fallbackSelection: resolved.fallbackModelSelection,
      providers: nonCodexProviders,
      settings: resolved,
      projectId: foundProject.value.id,
      now: DateTime.toEpochMillis(yield* DateTime.now),
    }).selection;
    const fallbackProvider = nonCodexProviders.find(
      (provider) => provider.enabled && provider.models.length > 0,
    );
    const modelSelection: ModelSelection =
      preferred !== null && !CODEX_INSTANCE.test(String(preferred.instanceId))
        ? preferred
        : fallbackProvider !== undefined && fallbackProvider.models[0] !== undefined
          ? {
              instanceId: fallbackProvider.instanceId,
              model: fallbackProvider.models[0].slug,
            }
          : {
              // Keeper-less rooms never run a turn; keep a valid non-Codex placeholder when no agent is configured yet.
              instanceId: ProviderInstanceId.make("claudeAgent"),
              model: "claude-sonnet-4-5",
            };
    return { projectId: foundProject.value.id, modelSelection };
  });

  const list: BotsService["Service"]["list"] = Effect.fn("BotsService.list")(function* (input) {
    const now = yield* DateTime.now;
    const day = dayOf(DateTime.toEpochMillis(now));
    const tag = projectTag(input.project);
    const currentSettings = yield* settings.getSettings.pipe(
      Effect.mapError(() => new BotsRequestError({ message: "Could not read server settings." })),
    );
    const workflowsEnabled = currentSettings.workflowsEnabled;

    let roomWorkflowRegistered = false;
    let botWorkflowRegistered = false;
    if (workflowsEnabled) {
      const files = yield* workflowDefinitions.read.pipe(
        Effect.orElseSucceed(() => ({ files: [] })),
      );
      const registered = new Set(files.files.flatMap((file) => file.workflows.map(workflowNameOf)));
      roomWorkflowRegistered = registered.has("room");
      botWorkflowRegistered = registered.has("bot");
    }

    const roomRaw = parseJson(yield* kvGet(roomKey(input.project)));
    const { room, claimedBy } = toContractRoom(roomRaw);
    const entries = yield* kvListBots();

    const spentByName = new Map<string, BotSpentDay>();
    const rawBots: Array<{ readonly name: string; readonly value: unknown }> = [];
    for (const entry of entries) {
      const recordMatch = BOT_RECORD_KEY.exec(entry.key);
      if (recordMatch !== null) {
        const botName = recordMatch[1]!;
        if (isRecord(entry.value) && entry.value.project === input.project) {
          rawBots.push({ name: botName, value: entry.value });
        }
        continue;
      }
      const spentMatch = /^bots\/([^/]+)\/spent\/(\d{4}-\d{2}-\d{2})$/u.exec(entry.key);
      if (spentMatch !== null && spentMatch[2] === day) {
        const parsedSpent = parseSpentDay(entry.value);
        if (parsedSpent !== null) spentByName.set(spentMatch[1]!, parsedSpent);
      }
    }

    const activeByBot = new Map<string, Array<BotActiveRun>>();
    if (workflowsEnabled) {
      const seenRunIds = new Set<string>();
      for (const status of ACTIVE_STATUSES) {
        const runs = yield* workflows.list({ status, tag }).pipe(Effect.orElseSucceed(() => []));
        for (const run of runs) {
          if (seenRunIds.has(run.runId) || run.endedAt !== null) continue;
          seenRunIds.add(run.runId);
          const botTag = run.tags?.find((candidate) => candidate.startsWith("bot:"));
          if (botTag === undefined) continue;
          const botName = botTag.slice("bot:".length);
          const bucket = activeByBot.get(botName) ?? [];
          bucket.push({
            runId: run.runId,
            title: run.title,
            status: run.status,
            detail: run.detail,
            startedAt: run.startedAt,
            updatedAt: run.updatedAt,
          });
          activeByBot.set(botName, bucket);
        }
      }
    }

    const bots: Array<BotListItem> = rawBots.map(({ name, value }) => {
      const parsed = readBot(name, value);
      const record = parsed.bot === null ? null : toContractBotRecord(parsed.bot);
      const spentToday = spentByName.get(name) ?? null;
      const reached = record === null ? null : dayReached(spentToday, record.budget.dayUsd);
      return {
        name,
        record,
        problems: parsed.problems,
        spentToday,
        dayReached: reached,
        activeRuns: activeByBot.get(name) ?? [],
      };
    });

    return {
      project: input.project,
      projectTag: tag,
      workflowsEnabled,
      roomWorkflowRegistered,
      botWorkflowRegistered,
      room,
      roomClaimedBy: claimedBy,
      day,
      bots,
    };
  });

  const set: BotsService["Service"]["set"] = Effect.fn("BotsService.set")(function* (input) {
    const parsed = readBot(input.name, input.record);
    if (parsed.bot === null) {
      return yield* new BotsRequestError({ message: parsed.problems.join("; ") });
    }
    const normalized = toContractBotRecord(parsed.bot);
    const key = botKey(normalized.name);
    const conflict = yield* withStoreTransaction(
      Effect.gen(function* () {
        const existing = parseJson(yield* kvGet(key));
        if (
          isRecord(existing) &&
          typeof existing.project === "string" &&
          existing.project !== normalized.project
        ) {
          return `@${normalized.name} belongs to another project`;
        }
        yield* kvSet(key, toStoredRecord(normalized));
        return null;
      }),
    );
    if (conflict !== null) {
      return yield* new BotsRequestError({ message: conflict });
    }
    return { bot: normalized };
  });

  const remove: BotsService["Service"]["delete"] = Effect.fn("BotsService.delete")(
    function* (input) {
      const key = botKey(input.name);
      const outcome = yield* withStoreTransaction(
        Effect.gen(function* () {
          const raw = yield* kvGet(key);
          if (raw === undefined) return { deleted: false, conflict: null as string | null };
          const existing = parseJson(raw);
          if (
            isRecord(existing) &&
            typeof existing.project === "string" &&
            existing.project !== input.project
          ) {
            return { deleted: false, conflict: `@${input.name} belongs to another project` };
          }
          yield* kvDelete(key);
          return { deleted: true, conflict: null as string | null };
        }),
      );
      if (outcome.conflict !== null) {
        return yield* new BotsRequestError({ message: outcome.conflict });
      }
      return { deleted: outcome.deleted };
    },
  );

  const openRoom: BotsService["Service"]["openRoom"] = Effect.fn("BotsService.openRoom")(
    function* (input) {
      const { projectId, modelSelection } = yield* resolveNonCodexModel(input.project);
      const claimId = `rpc:${yield* nextUuid()}`;
      const key = roomKey(input.project);

      const claimed = yield* withStoreTransaction(
        Effect.gen(function* () {
          const current = parseJson(yield* kvGet(key));
          const result = claimRoom(current, claimId);
          if (result.go) yield* kvSet(key, result.next);
          return result;
        }),
      );
      if (!claimed.go) {
        return yield* new BotsRequestError({
          message: claimed.held ?? "The project's room is already open or being opened.",
        });
      }

      const release = withStoreTransaction(
        Effect.gen(function* () {
          const current = parseJson(yield* kvGet(key));
          const next = releaseClaim(current, claimId);
          if (next === undefined) yield* kvDelete(key);
          else yield* kvSet(key, next);
        }),
      );

      const threadId = ThreadId.make(`bot-room:${yield* nextUuid()}`);
      const createCommandId = CommandId.make(`bot-room-create:${yield* nextUuid()}`);
      const pinCommandId = CommandId.make(`bot-room-pin:${yield* nextUuid()}`);

      const cleanupThread = threads
        .dispatch({
          type: "thread.delete",
          commandId: CommandId.make(`bot-room-cleanup:${yield* nextUuid()}`),
          threadId,
          onlyIfUnused: true,
        })
        .pipe(Effect.ignore);

      const createAndPin = Effect.gen(function* () {
        yield* threads.dispatch({
          type: "thread.create",
          commandId: createCommandId,
          threadId,
          projectId,
          title: "Room",
          titleRenamed: true,
          modelSelection,
          runtimeMode: "approval-required",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          createdBy: "system",
          creationSource: "server",
        });
        yield* threads.dispatch({
          type: "thread.pin",
          commandId: pinCommandId,
          threadId,
        });
      }).pipe(
        Effect.mapError(
          (error) =>
            new BotsRequestError({
              message: `Could not create and pin the room thread: ${error.message}`,
            }),
        ),
      );

      const created = yield* createAndPin.pipe(
        Effect.onError(() => Effect.all([cleanupThread, release], { discard: true })),
      );
      void created;

      const settled = yield* withStoreTransaction(
        Effect.gen(function* () {
          const current = parseJson(yield* kvGet(key));
          const result = settleRoom(current, claimId, { threadId, keeper: false });
          if (result.ours) yield* kvSet(key, result.next);
          return result;
        }),
      );
      if (!settled.ours) {
        yield* cleanupThread;
        return yield* new BotsRequestError({
          message: `Another room took ${key} while this one opened.`,
        });
      }

      return { room: { threadId, keeper: false } };
    },
  );

  const send: BotsService["Service"]["send"] = Effect.fn("BotsService.send")(function* (input) {
    const text = input.text.trim();
    if (text === "") {
      return yield* new BotsRequestError({ message: "Message text cannot be blank." });
    }
    const check = addressed(text, []);
    if (check.refused !== null) {
      return yield* new BotsRequestError({ message: check.refused });
    }

    const currentSettings = yield* settings.getSettings.pipe(
      Effect.mapError(() => new BotsRequestError({ message: "Could not read server settings." })),
    );
    if (!currentSettings.workflowsEnabled) {
      return yield* new BotsRequestError({ message: Workflows.OFF });
    }
    const definitions = yield* workflowDefinitions.read.pipe(
      Effect.orElseSucceed(() => ({ files: [] })),
    );
    const registered = new Set(
      definitions.files.flatMap((file) => file.workflows.map(workflowNameOf)),
    );
    if (!registered.has("room")) {
      return yield* new BotsRequestError({
        message: "The room workflow is not installed on this server yet.",
      });
    }

    const entries = yield* kvListBots();
    const roster = rosterOf(entries, input.project);
    const kind = parseStop(text, roster) !== null ? ("stop" as const) : ("message" as const);
    const idempotencyKey = input.idempotencyKey?.trim() || `room-${yield* nextUuid()}`;

    // Post the owner's message before starting `room` so it always precedes fast room/bot reports.
    const roomRaw = parseJson(yield* kvGet(roomKey(input.project)));
    const { room } = toContractRoom(roomRaw);
    if (room !== null && !room.keeper) {
      yield* workflowThreads
        .post({
          threadId: room.threadId,
          key: `${idempotencyKey}/owner`,
          text: input.text,
          role: "user",
        })
        .pipe(
          Effect.catch((error) =>
            Effect.logWarning("Could not post owner message to keeper-less bot room", {
              threadId: room.threadId,
              idempotencyKey,
              reason: error.reason,
            }),
          ),
        );
    }

    const started = yield* workflows
      .start("room", { project: input.project, text: input.text }, { idempotencyKey })
      .pipe(Effect.mapError((error) => new BotsRequestError({ message: error.message })));

    return { runId: started.runId, kind };
  });

  return BotsService.of({
    list,
    set,
    delete: remove,
    openRoom,
    send,
  });
});

export const layer = Layer.effect(BotsService, make);

const refuseUnavailable = Effect.fn("BotsService.disabled")(function* () {
  return yield* new BotsRequestError({
    message: "Bots are not available on this server.",
  });
});

export const disabled = BotsService.of({
  list: refuseUnavailable,
  set: refuseUnavailable,
  delete: refuseUnavailable,
  openRoom: refuseUnavailable,
  send: refuseUnavailable,
});
