import { CommandId, type ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  BOT_MESSAGE_MAX_CHARS,
  botTitle,
  type BotActiveRun,
  type BotListItem,
  type BotOverviewItem,
  type BotOverviewProject,
  type BotRecord,
  type BotRoom,
  type BotsDeleteInput,
  type BotsDeleteResult,
  type BotsHistoryInput,
  type BotsHistoryResult,
  type BotsGiveInput,
  type BotsGiveResult,
  type BotsListInput,
  type BotsListResult,
  type BotsPauseInput,
  type BotsPauseResult,
  type BotsRoutineRemoveInput,
  type BotsRoutineSaveInput,
  type BotsRoutinesInput,
  type BotsRoutinesResult,
  type BotsMemoryDeleteAllInput,
  type BotsMemoryDeleteAllResult,
  type BotsMemoryDeleteInput,
  type BotsMemoryDeleteResult,
  type BotsMemoryListInput,
  type BotsMemoryListResult,
  type BotsMemorySetRecordingInput,
  type BotsMemorySetRecordingResult,
  type BotsMemoryUpdateInput,
  type BotsMemoryUpdateResult,
  type BotsOpenChatInput,
  type BotsOpenChatResult,
  type BotsOpenHomeResult,
  type BotsOpenRoomInput,
  type BotsOpenRoomResult,
  type BotSpentDay,
  type BotsOverviewResult,
  BotsRequestError,
  type BotsSendInput,
  type BotsSendResult,
  type BotsSetInput,
  type BotsSetResult,
  isBotReportText,
  type BotAgent,
} from "@t3tools/contracts/bots";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";
import { normalizeProjectPathForComparison } from "@t3tools/shared/path";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";

import {
  addressed,
  agentDriverProblems,
  claimRoom,
  dayOf,
  dayReached,
  heldMessage,
  parseStop,
  projectBotTag,
  projectTag,
  pushReportKey,
  readBot,
  releaseClaim,
  removeRoutine,
  roomThread,
  rosterOf,
  routinesOf,
  saveRoutine,
  settleRoom,
  STALE_RPC_CLAIM_MS,
  withChat,
} from "../../../../fork/workflows/lib/bot.mjs";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import {
  BOT_CHAT_THREAD_PREFIX,
  BOT_HOME_KEY,
  botChatKey,
  botOfChat,
  parseBotChat,
  botRoutinesKey,
  parseBotHome,
  storedChat,
} from "./botChat.ts";
import { listedTask } from "./botHistory.ts";
import { BOT_ROOM_THREAD_PREFIX } from "./keeperlessRoomGuard.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as WorkflowRuntime from "../workflows/WorkflowRuntime.ts";
import { prefixUpperBound } from "../workflows/WorkflowStore.ts";
import * as Workflows from "../workflows/Workflows.ts";
import * as WorkflowThreads from "../workflows/WorkflowThreads.ts";
import { ClaudeManagedMcpConfig } from "../fork/claudeMcpWall.ts";
import type { ReadBotItem } from "../fork/botItems.ts";
import { botLabelKey, botPausedKey, labelProblemOf } from "../fork/botLabels.ts";
import * as BotMemory from "../fork/botMemory.ts";
import { onlyMcpServers } from "../fork/botTools.ts";

const BOTS_PREFIX = "bots/";
const BOTS_END = prefixUpperBound(BOTS_PREFIX);
const ROOMS_PREFIX = "rooms/";
const ROOMS_END = prefixUpperBound(ROOMS_PREFIX);
const encodeStoreJson = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
const BOT_RECORD_KEY = /^bots\/([^/]+)$/u;
const ACTIVE_STATUSES = ["running", "waiting", "paused"] as const;
const CODEX_INSTANCE = /^codex\b/iu;
const STALE = Symbol("stale");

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
    ...(bot.notify === true ? { notify: true } : {}),
    ...(bot.tools === undefined ? {} : { tools: { mcp: [...bot.tools.mcp] } }),
    ...(bot.machine === undefined ? {} : { machine: bot.machine }),
    ...(bot.runsOn === undefined ? {} : { runsOn: bot.runsOn }),
    ...(bot.pushFrom === undefined ? {} : { pushFrom: bot.pushFrom }),
    ...(bot.label === undefined ? {} : { label: bot.label }),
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
    ...(bot.notify === true ? { notify: true } : {}),
    ...(bot.tools === undefined ? {} : { tools: { mcp: [...bot.tools.mcp] } }),
    ...(bot.machine === undefined ? {} : { machine: bot.machine }),
    ...(bot.runsOn === undefined ? {} : { runsOn: bot.runsOn }),
    ...(bot.pushFrom === undefined ? {} : { pushFrom: bot.pushFrom }),
    ...(bot.label === undefined ? {} : { label: bot.label }),
  };
}

function toContractRoom(
  entry: unknown,
  nowMs?: number,
): {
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
  const staleRpc =
    claimedBy !== null &&
    nowMs !== undefined &&
    claimedBy.startsWith("rpc:") &&
    (!isRecord(entry) ||
      typeof entry.claimedAt !== "number" ||
      nowMs - entry.claimedAt >= STALE_RPC_CLAIM_MS);
  return { room: null, claimedBy: staleRpc ? null : claimedBy };
}

/** An agent as one string, to tell whether a bot's changed since its chat was last opened. */
const agentKey = (agent: BotAgent) =>
  JSON.stringify([
    agent.instanceId,
    agent.model,
    ...(agent.options ?? []).map(({ id, value }) => [id, value]),
  ]);

const modelSelectionOf = (agent: BotAgent): ModelSelection => ({
  instanceId: ProviderInstanceId.make(agent.instanceId),
  model: agent.model,
  ...(agent.options === undefined
    ? {}
    : {
        options: agent.options.map(({ id, value }) => ({
          id,
          value: typeof value === "number" ? String(value) : value,
        })),
      }),
});

const pausedAtOf = (stored: unknown): Pick<BotListItem, "pausedAt"> =>
  isRecord(stored) && typeof stored.at === "string" ? { pausedAt: stored.at } : {};

const suggestedRoutinesOf = (stored: unknown): Pick<BotListItem, "suggestedRoutines"> => {
  const { length } = routinesOf(stored).suggested;
  return length === 0 ? {} : { suggestedRoutines: length };
};

/** How many of a bot's tasks its page lists. */
const HISTORY_TASKS = 50;

const ABOUT_CHARS = 140;
/** The first sentence of a bot's instructions, cut where a list has no more room. */
function aboutOf(instructions: string): string {
  const line = instructions.trim().split("\n", 1)[0] ?? "";
  const sentence = /^.+?[.!?](?=\s|$)/u.exec(line)?.[0] ?? line;
  return sentence.length <= ABOUT_CHARS ? sentence : `${sentence.slice(0, ABOUT_CHARS - 1)}…`;
}

function workflowNameOf(tag: string): string {
  const at = tag.lastIndexOf("@");
  return at === -1 ? tag : tag.slice(0, at);
}

export class BotsService extends Context.Service<
  BotsService,
  {
    readonly list: (input: BotsListInput) => Effect.Effect<BotsListResult, BotsRequestError>;
    /** A bot's newest tasks by what they came to, and what the last 30 days cost. */
    readonly history: (
      input: BotsHistoryInput,
    ) => Effect.Effect<BotsHistoryResult, BotsRequestError>;
    readonly set: (input: BotsSetInput) => Effect.Effect<BotsSetResult, BotsRequestError>;
    readonly delete: (input: BotsDeleteInput) => Effect.Effect<BotsDeleteResult, BotsRequestError>;
    /** Pauses a project's bot, or resumes it: a paused one takes no new task (fork/workflows/BOTS.md, "Pausing one"). */
    readonly pause: (input: BotsPauseInput) => Effect.Effect<BotsPauseResult, BotsRequestError>;
    /** What a bot was taught: its approved routines, and those it suggests (fork/workflows/BOTS.md, "Routines"). */
    readonly routines: (
      input: BotsRoutinesInput,
    ) => Effect.Effect<BotsRoutinesResult, BotsRequestError>;
    readonly saveRoutine: (
      input: BotsRoutineSaveInput,
    ) => Effect.Effect<BotsRoutinesResult, BotsRequestError>;
    readonly removeRoutine: (
      input: BotsRoutineRemoveInput,
    ) => Effect.Effect<BotsRoutinesResult, BotsRequestError>;
    readonly openRoom: (
      input: BotsOpenRoomInput,
    ) => Effect.Effect<BotsOpenRoomResult, BotsRequestError>;
    /** The bot's own chat, made the first time it is opened, or once its thread was deleted (`botChat.ts`). */
    readonly openChat: (
      input: BotsOpenChatInput,
    ) => Effect.Effect<BotsOpenChatResult, BotsRequestError>;
    /**
     * Why a schedule's message may not run in the bot's chat whose thread this is: its day's cap is spent, which the
     * chat then says too, once per `key`. Null where it may, any other thread among them.
     */
    readonly heldInChat: (input: {
      readonly threadId: ThreadId;
      readonly text: string;
      readonly key: string;
    }) => Effect.Effect<string | null>;
    /** The project the owner's personal bots live in, made the first time. */
    readonly openHome: Effect.Effect<BotsOpenHomeResult, BotsRequestError>;
    readonly overview: Effect.Effect<BotsOverviewResult, BotsRequestError>;
    readonly send: (input: BotsSendInput) => Effect.Effect<BotsSendResult, BotsRequestError>;
    /** Starts one task of the bot on an issue or pull request the server has read (`fork/botItems.ts`). */
    readonly give: (
      input: Omit<BotsGiveInput, "item"> & ReadBotItem & { readonly projectId: ProjectId },
    ) => Effect.Effect<BotsGiveResult, BotsRequestError>;
    /** The owner's memory (`apps/server/src/fork/botMemory.ts`). */
    readonly memoryList: (
      input: BotsMemoryListInput,
    ) => Effect.Effect<BotsMemoryListResult, BotsRequestError>;
    readonly memoryUpdate: (
      input: BotsMemoryUpdateInput,
    ) => Effect.Effect<BotsMemoryUpdateResult, BotsRequestError>;
    readonly memoryDelete: (
      input: BotsMemoryDeleteInput,
    ) => Effect.Effect<BotsMemoryDeleteResult, BotsRequestError>;
    readonly memoryDeleteAll: (
      input: BotsMemoryDeleteAllInput,
    ) => Effect.Effect<BotsMemoryDeleteAllResult, BotsRequestError>;
    readonly memorySetRecording: (
      input: BotsMemorySetRecordingInput,
    ) => Effect.Effect<BotsMemorySetRecordingResult, BotsRequestError>;
  }
>()("t3/bots/BotsService") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const workflows = yield* Workflows.Workflows;
  const workflowDefinitions = yield* WorkflowRuntime.WorkflowDefinitions;
  const workflowThreads = yield* WorkflowThreads.WorkflowThreads;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const projects = yield* ProjectService.ProjectService;
  const folders = yield* ManagedProjectFolders.ManagedProjectFolders;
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

  const kvListBotRecords = Effect.fnUntraced(function* () {
    const rows = yield* sql<{ readonly key: string; readonly value_json: string }>`
      SELECT key, value_json FROM workflow_store
      WHERE ${sql.and([
        sql`key >= ${BOTS_PREFIX}`,
        ...(BOTS_END === null ? [] : [sql`key < ${BOTS_END}`]),
        sql`key NOT LIKE 'bots/%/%'`,
      ])}
      ORDER BY key
    `.pipe(Effect.orDie);
    return rows.map((row) => ({ key: row.key, value: parseJson(row.value_json) }));
  });

  // A record's revision is a hash of its generation and stored text: any writer's change moves it, whatever the clock
  // says, and a bot deleted and recreated alike is another bot. A 53-bit hash (cyrb53) is plenty; nothing is secret.
  const revisionOf = (generationJson: string | undefined, valueJson: string) => {
    const text = `${generationJson ?? ""}\n${valueJson}`;
    let h1 = 0xdeadbeef;
    let h2 = 0x41c6ce57;
    for (let index = 0; index < text.length; index++) {
      const code = text.charCodeAt(index);
      h1 = Math.imul(h1 ^ code, 2654435761);
      h2 = Math.imul(h2 ^ code, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
  };

  /** What a bot's chat cost on a UTC day: null without a chat, or with one that can't be read. */
  const chatDay = Effect.fn("BotsService.chatDay")(function* (stored: unknown, day: string) {
    const chat = storedChat(stored);
    if (chat === null) return null;
    const used = yield* workflowThreads
      .usage(chat.threadId, day)
      .pipe(Effect.orElseSucceed(() => null));
    return used === null ? null : { pricedUsd: used.pricedUsd, unpriced: used.costUsd === null };
  });

  const kvListBotsForDay = Effect.fnUntraced(function* (day: string) {
    const todaySpendPattern = `bots/%/spent/${day}`;
    const rows = yield* sql<{ readonly key: string; readonly value_json: string }>`
      SELECT key, value_json FROM workflow_store
      WHERE ${sql.and([
        sql`key >= ${BOTS_PREFIX}`,
        ...(BOTS_END === null ? [] : [sql`key < ${BOTS_END}`]),
        sql`(key NOT LIKE 'bots/%/%' OR key LIKE ${todaySpendPattern} OR key LIKE 'bots/%/generation' OR key LIKE 'bots/%/label' OR key LIKE 'bots/%/paused' OR key LIKE 'bots/%/routines' OR key LIKE 'bots/%/chat')`,
      ])}
      ORDER BY key
    `.pipe(Effect.orDie);
    const generations = new Map(rows.map((row) => [row.key, row.value_json]));
    return rows.map((row) => ({
      key: row.key,
      value: parseJson(row.value_json),
      revision: revisionOf(generations.get(`${row.key}/generation`), row.value_json),
    }));
  });

  const kvFindRoom = Effect.fnUntraced(function* (
    canonicalProject: string,
    comparableProject: string,
  ) {
    const canonicalKey = roomKey(canonicalProject);
    const exact = yield* kvGet(canonicalKey);
    if (exact !== undefined) {
      return { key: canonicalKey, raw: parseJson(exact) };
    }
    const rows = yield* sql<{ readonly key: string; readonly value_json: string }>`
      SELECT key, value_json FROM workflow_store
      WHERE ${sql.and([
        sql`key >= ${ROOMS_PREFIX}`,
        ...(ROOMS_END === null ? [] : [sql`key < ${ROOMS_END}`]),
      ])}
      ORDER BY key
    `.pipe(Effect.orDie);
    for (const row of rows) {
      if (
        normalizeProjectPathForComparison(row.key.slice(ROOMS_PREFIX.length)) === comparableProject
      ) {
        return { key: row.key, raw: parseJson(row.value_json) };
      }
    }
    return { key: canonicalKey, raw: null };
  });

  const isLocalRoomDeleted = Effect.fnUntraced(function* (room: BotRoom) {
    if (room.environment !== undefined) return false;
    return yield* threads.getThreadShell(ThreadId.make(room.threadId)).pipe(
      Effect.map((shell) => shell === null || shell.deletedAt !== null),
      Effect.orElseSucceed(() => false),
    );
  });

  const isPersonal = Effect.fnUntraced(function* (project: string) {
    const home = parseBotHome(yield* kvGet(BOT_HOME_KEY));
    return (
      home !== null &&
      normalizeProjectPathForComparison(home) === normalizeProjectPathForComparison(project)
    );
  });

  const withStoreTransaction = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    sql.withTransaction(effect).pipe(Effect.catchTags({ SqlError: Effect.die }));

  const roomKey = (project: string) => `rooms/${project}`;
  const botKey = (name: string) => `bots/${name}`;
  const botMemoryKey = (name: string) => `bots/${name}/memory`;
  // A bot's identity across edits: a task's memory lands only in the generation it ran for (fork/workflows/bot.ts).
  const botGenerationKey = (name: string) => `bots/${name}/generation`;

  // Match caller-supplied project paths against the registered project list before any filesystem stat.
  const findRegisteredProjectShell = Effect.fn("BotsService.findRegisteredProjectShell")(function* (
    rawProject: string,
  ) {
    const target = normalizeProjectPathForComparison(rawProject);
    const shells = yield* projects.listShells().pipe(
      Effect.tapError((cause) =>
        Effect.logWarning("BotsService.findRegisteredProjectShell failed", { cause }),
      ),
      Effect.mapError(
        () => new BotsRequestError({ message: `Could not look up project ${rawProject}.` }),
      ),
    );
    return (
      shells.find((shell) => shell.workspaceRoot === rawProject) ??
      shells.find((shell) => normalizeProjectPathForComparison(shell.workspaceRoot) === target) ??
      null
    );
  });

  const resolveRegisteredProject = Effect.fn("BotsService.resolveRegisteredProject")(function* (
    rawProject: string,
  ) {
    const shell = yield* findRegisteredProjectShell(rawProject);
    if (shell === null) {
      return yield* new BotsRequestError({
        message: `No project is registered at ${rawProject}.`,
      });
    }
    const found = yield* projects.getByWorkspaceRoot(shell.workspaceRoot).pipe(
      Effect.tapError((cause) =>
        Effect.logWarning("BotsService.resolveRegisteredProject failed", { cause }),
      ),
      Effect.mapError(
        () => new BotsRequestError({ message: `Could not look up project ${rawProject}.` }),
      ),
    );
    if (Option.isNone(found)) {
      return yield* new BotsRequestError({
        message: `No project is registered at ${rawProject}.`,
      });
    }
    return found.value;
  });

  const resolveProviderDriver = Effect.fn("BotsService.resolveProviderDriver")(function* (
    instanceId: string,
  ) {
    const allProviders = yield* providers.getProviders.pipe(
      Effect.tapError((cause) =>
        Effect.logWarning("BotsService.resolveProviderDriver failed to read providers", { cause }),
      ),
      Effect.mapError(
        () => new BotsRequestError({ message: "Could not read configured providers." }),
      ),
    );
    const match = allProviders.find((provider) => String(provider.instanceId) === instanceId);
    if (match === undefined) return null;
    let acpAgentId: string | null = null;
    if (match.driver === "acpRegistry") {
      const currentSettings = yield* settings.getSettings.pipe(
        Effect.tapError((cause) =>
          Effect.logWarning("BotsService.resolveProviderDriver failed to read settings", { cause }),
        ),
        Effect.mapError(() => new BotsRequestError({ message: "Could not read server settings." })),
      );
      const entry = currentSettings.providerInstances[match.instanceId];
      const config = entry?.config;
      if (isRecord(config) && config.source !== "local" && typeof config.agentId === "string") {
        const trimmed = config.agentId.trim();
        acpAgentId = trimmed.length > 0 ? trimmed : null;
      }
    }
    return {
      driver: match.driver,
      acpAgentId,
      managedMcpConfig: (yield* ClaudeManagedMcpConfig)(),
    };
  });

  const resolveNonCodexModel = Effect.fn("BotsService.resolveNonCodexModel")(function* (
    foundProject: Effect.Success<ReturnType<typeof resolveRegisteredProject>>,
  ) {
    const currentSettings = yield* settings.getSettings.pipe(
      Effect.tapError((cause) =>
        Effect.logWarning("BotsService.resolveNonCodexModel failed to read settings", { cause }),
      ),
      Effect.mapError(() => new BotsRequestError({ message: "Could not read server settings." })),
    );
    const allProviders = yield* providers.getProviders.pipe(Effect.orElseSucceed(() => []));
    const nonCodexProviders = allProviders.filter(
      (provider) =>
        provider.driver !== "codex" && !CODEX_INSTANCE.test(String(provider.instanceId)),
    );
    const resolved = resolveProjectSettings(
      currentSettings,
      foundProject.id,
      foundProject,
    ).settings;
    const preferred = resolveNewThreadModelSelection({
      defaultSelection: resolved.defaultModelSelection,
      fallbackSelection: resolved.fallbackModelSelection,
      providers: nonCodexProviders,
      settings: resolved,
      projectId: foundProject.id,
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
    return { projectId: foundProject.id, modelSelection };
  });

  /** The unfinished tasks of each bot, by its name: of one project's bots by its tag, or of every bot. */
  const activeRunsByBot = Effect.fnUntraced(function* (tag?: string) {
    const activeByBot = new Map<string, Array<BotActiveRun>>();
    const seenRunIds = new Set<string>();
    for (const status of ACTIVE_STATUSES) {
      const runs = yield* workflows
        .list({ status, ...(tag === undefined ? {} : { tag }) })
        .pipe(Effect.orElseSucceed(() => []));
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
    return activeByBot;
  });

  const list: BotsService["Service"]["list"] = Effect.fn("BotsService.list")(function* (input) {
    const now = yield* DateTime.now;
    const nowMs = DateTime.toEpochMillis(now);
    const day = dayOf(nowMs);
    const currentSettings = yield* settings.getSettings.pipe(
      Effect.tapError((cause) =>
        Effect.logWarning("BotsService.list failed to read settings", { cause }),
      ),
      Effect.mapError(() => new BotsRequestError({ message: "Could not read server settings." })),
    );
    const workflowsEnabled = currentSettings.workflowsEnabled;
    // A path that isn't a registered project is answered from the registry alone: tagging it would resolve it on
    // disk, which for a caller-chosen path (a Windows share) is a request the server shouldn't make.
    const shell = yield* findRegisteredProjectShell(input.project);
    if (shell === null) {
      return {
        project: input.project,
        projectTag: "",
        workflowsEnabled,
        roomWorkflowRegistered: false,
        botWorkflowRegistered: false,
        room: null,
        roomClaimedBy: null,
        day,
        bots: [],
        unregistered: `No project is registered at ${input.project}.`,
      };
    }
    const canonicalProject = shell.workspaceRoot;
    const comparableProject = normalizeProjectPathForComparison(canonicalProject);
    const tag = projectTag(canonicalProject);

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

    const foundRoom = yield* kvFindRoom(canonicalProject, comparableProject);
    const parsedRoom = toContractRoom(foundRoom.raw, nowMs);
    const room =
      parsedRoom.room !== null && (yield* isLocalRoomDeleted(parsedRoom.room))
        ? null
        : parsedRoom.room;
    const claimedBy = parsedRoom.claimedBy;
    const entries = yield* kvListBotsForDay(day);

    const allProviders = yield* providers.getProviders.pipe(Effect.orElseSucceed(() => []));
    const ceilingInstanceIds = allProviders
      .filter((provider) => {
        if (provider.driver === "claudeAgent") return true;
        if (provider.driver !== "acpRegistry") return false;
        const config = currentSettings.providerInstances[provider.instanceId]?.config;
        return (
          isRecord(config) &&
          config.source !== "local" &&
          typeof config.agentId === "string" &&
          config.agentId.trim() === "invincible-agent"
        );
      })
      .map((provider) => String(provider.instanceId));

    const stored = new Map(entries.map((entry) => [entry.key, entry.value]));
    const spentByName = new Map<string, BotSpentDay>();
    const rawBots: Array<{
      readonly name: string;
      readonly value: unknown;
      readonly revision: string;
    }> = [];
    for (const entry of entries) {
      const recordMatch = BOT_RECORD_KEY.exec(entry.key);
      if (recordMatch !== null) {
        const botName = recordMatch[1]!;
        if (
          isRecord(entry.value) &&
          typeof entry.value.project === "string" &&
          normalizeProjectPathForComparison(entry.value.project) === comparableProject
        ) {
          rawBots.push({ name: botName, value: entry.value, revision: entry.revision });
        }
        continue;
      }
      const spentMatch = /^bots\/([^/]+)\/spent\/(\d{4}-\d{2}-\d{2})$/u.exec(entry.key);
      if (spentMatch !== null && spentMatch[2] === day) {
        const parsedSpent = parseSpentDay(entry.value);
        if (parsedSpent !== null) spentByName.set(spentMatch[1]!, parsedSpent);
      }
    }

    const activeByBot = workflowsEnabled
      ? yield* activeRunsByBot(tag)
      : new Map<string, Array<BotActiveRun>>();

    const chats = new Map(
      yield* Effect.forEach(rawBots, ({ name }) =>
        chatDay(stored.get(botChatKey(name)), day).pipe(
          Effect.map((spent) => [name, spent] as const),
        ),
      ),
    );
    const bots: Array<BotListItem> = rawBots.map(({ name, value, revision }) => {
      const parsed = readBot(name, value);
      const record = parsed.bot === null ? null : toContractBotRecord(parsed.bot);
      const chatToday = chats.get(name) ?? null;
      const spentToday = withChat(spentByName.get(name), chatToday);
      const reached = record === null ? null : dayReached(spentToday, record.budget.dayUsd);
      const labelProblem = labelProblemOf(stored.get(botLabelKey(name)), record?.label);
      return {
        name,
        record,
        problems: parsed.problems,
        spentToday,
        ...(chatToday === null ? {} : { chatToday }),
        dayReached: reached,
        activeRuns: activeByBot.get(name) ?? [],
        revision,
        ...(labelProblem === null ? {} : { labelProblem }),
        ...pausedAtOf(stored.get(botPausedKey(name))),
        ...suggestedRoutinesOf(stored.get(botRoutinesKey(name))),
      };
    });

    const personal = yield* isPersonal(canonicalProject);
    return {
      project: canonicalProject,
      projectTag: tag,
      workflowsEnabled,
      roomWorkflowRegistered,
      botWorkflowRegistered,
      room,
      roomClaimedBy: claimedBy,
      day,
      ceilingInstanceIds,
      personal,
      // The owner's own bots have no tasks to hold back: they work in their chat alone.
      pauses: !personal,
      countsChats: true,
      routines: true,
      bots,
    };
  });

  const set: BotsService["Service"]["set"] = Effect.fn("BotsService.set")(function* (input) {
    const project = yield* resolveRegisteredProject(input.record.project);
    const parsed = readBot(input.name, { ...input.record, project: project.workspaceRoot });
    if (parsed.bot === null) {
      return yield* new BotsRequestError({ message: parsed.problems.join("; ") });
    }
    const provider = yield* resolveProviderDriver(parsed.bot.agent.instanceId);
    const driverProblems = agentDriverProblems(parsed.bot, provider);
    if (driverProblems.length > 0) {
      return yield* new BotsRequestError({ message: driverProblems.join("; ") });
    }
    // A server the project doesn't have, or has off, would be skipped at launch without a word: refused here instead.
    if (parsed.bot.tools !== undefined) {
      const currentSettings = yield* settings.getSettings.pipe(
        Effect.tapError((cause) =>
          Effect.logWarning("BotsService.set failed to read settings", { cause }),
        ),
        Effect.mapError(() => new BotsRequestError({ message: "Could not read server settings." })),
      );
      const servers = resolveProjectSettings(currentSettings, project.id, project).settings
        .mcpServers;
      const unusable = parsed.bot.tools.mcp.filter((name) => servers[name]?.enabled !== true);
      if (unusable.length > 0) {
        return yield* new BotsRequestError({
          message: `@${parsed.bot.name}'s tools name MCP servers this project doesn't have, or has turned off: ${unusable.join(", ")}`,
        });
      }
    }
    const normalized = toContractBotRecord(parsed.bot);
    const comparableProject = normalizeProjectPathForComparison(normalized.project);
    const key = botKey(normalized.name);
    const newGeneration = yield* nextUuid();
    const conflict = yield* withStoreTransaction(
      Effect.gen(function* () {
        const stored = yield* kvGet(key);
        // An edit opened from a record that has since changed, or gone, would undo someone else's save.
        if (
          input.expectedRevision !== undefined &&
          (stored === undefined ||
            revisionOf(yield* kvGet(botGenerationKey(normalized.name)), stored) !==
              input.expectedRevision)
        ) {
          return STALE;
        }
        const existing = parseJson(stored);
        if (
          isRecord(existing) &&
          typeof existing.project === "string" &&
          normalizeProjectPathForComparison(existing.project) !== comparableProject
        ) {
          return `@${normalized.name} belongs to another project`;
        }
        yield* kvSet(key, toStoredRecord(normalized));
        if (existing === null) yield* kvSet(botGenerationKey(normalized.name), newGeneration);
        return null;
      }),
    );
    if (conflict === STALE) {
      return yield* new BotsRequestError({
        message: `@${normalized.name} changed since you opened it: reload it and make your edit again.`,
        stale: true,
      });
    }
    if (conflict !== null) {
      return yield* new BotsRequestError({ message: conflict });
    }
    return { bot: normalized };
  });

  const remove: BotsService["Service"]["delete"] = Effect.fn("BotsService.delete")(
    function* (input) {
      const project = yield* resolveRegisteredProject(input.project);
      const comparableProject = normalizeProjectPathForComparison(project.workspaceRoot);
      const key = botKey(input.name);
      const chat = parseBotChat(yield* kvGet(botChatKey(input.name)));
      const outcome = yield* withStoreTransaction(
        Effect.gen(function* () {
          const raw = yield* kvGet(key);
          if (raw === undefined) return { deleted: false, conflict: null as string | null };
          const existing = parseJson(raw);
          if (
            isRecord(existing) &&
            typeof existing.project === "string" &&
            normalizeProjectPathForComparison(existing.project) !== comparableProject
          ) {
            return { deleted: false, conflict: `@${input.name} belongs to another project` };
          }
          yield* kvDelete(key);
          // Clear learned memory on delete so a recreated bot starts clean, while preserving spent/* daily caps.
          yield* kvDelete(botMemoryKey(input.name));
          yield* kvDelete(botRoutinesKey(input.name));
          yield* kvDelete(botGenerationKey(input.name));
          // A bot made again under the name starts a chat of its own.
          yield* kvDelete(botChatKey(input.name));
          yield* kvDelete(pushReportKey(input.name));
          yield* kvDelete(botLabelKey(input.name));
          yield* kvDelete(botPausedKey(input.name));
          return { deleted: true, conflict: null as string | null };
        }),
      );
      if (outcome.conflict !== null) {
        return yield* new BotsRequestError({ message: outcome.conflict });
      }
      // Lists leave a bot's chat to the bots' side, where nothing names this one now: the archive keeps it readable.
      if (outcome.deleted && chat !== null) {
        yield* threads
          .dispatch({
            type: "thread.archive",
            commandId: CommandId.make(`bot-chat-archive:${chat.threadId}`),
            threadId: ThreadId.make(chat.threadId),
          })
          .pipe(
            Effect.catch((cause) =>
              Effect.logWarning("BotsService.delete could not archive the bot's chat", { cause }),
            ),
          );
      }
      return { deleted: outcome.deleted };
    },
  );

  const history: BotsService["Service"]["history"] = Effect.fn("BotsService.history")(
    function* (input) {
      const project = yield* resolveRegisteredProject(input.project);
      const { bot } = readBot(input.name, parseJson((yield* kvGet(botKey(input.name))) ?? "null"));
      if (
        bot === null ||
        normalizeProjectPathForComparison(bot.project) !==
          normalizeProjectPathForComparison(project.workspaceRoot)
      ) {
        return yield* new BotsRequestError({ message: `This project has no bot @${input.name}.` });
      }
      const runs = yield* workflows
        .list({ tag: projectBotTag(project.workspaceRoot, input.name), limit: HISTORY_TASKS + 1 })
        .pipe(Effect.mapError((error) => new BotsRequestError({ message: error.message })));
      const since = dayOf(DateTime.toEpochMillis(yield* DateTime.now) - 29 * 86_400_000);
      const spentKey = `${botKey(input.name)}/spent/`;
      const spent = yield* sql<{ readonly value_json: string }>`
        SELECT value_json FROM workflow_store
        WHERE key >= ${`${spentKey}${since}`} AND key < ${prefixUpperBound(spentKey) ?? spentKey}
      `.pipe(Effect.orDie);
      const days = spent.flatMap((row) => parseSpentDay(parseJson(row.value_json)) ?? []);
      return {
        tasks: runs.slice(0, HISTORY_TASKS).map(listedTask),
        more: runs.length > HISTORY_TASKS,
        month: {
          pricedUsd: days.reduce((sum, day) => sum + day.pricedUsd, 0),
          unpriced: days.some((day) => day.unpriced),
          tasks: days.reduce((sum, day) => sum + day.runs.length, 0),
        },
      };
    },
  );

  /** Whether the project's bot of that name is there, whatever else its record says. */
  const hasBot = Effect.fnUntraced(function* (projectRoot: string, name: string) {
    const existing = parseJson((yield* kvGet(botKey(name))) ?? "null");
    return (
      isRecord(existing) &&
      typeof existing.project === "string" &&
      normalizeProjectPathForComparison(existing.project) ===
        normalizeProjectPathForComparison(projectRoot)
    );
  });

  const changeRoutines = Effect.fnUntraced(function* (
    input: BotsRoutinesInput,
    change?: (stored: unknown) => ReturnType<typeof saveRoutine>,
  ) {
    const project = yield* resolveRegisteredProject(input.project);
    const key = botRoutinesKey(input.name);
    const { next, problem } = yield* withStoreTransaction(
      Effect.gen(function* () {
        const stored = parseJson((yield* kvGet(key)) ?? "null");
        if (!(yield* hasBot(project.workspaceRoot, input.name))) {
          return { next: routinesOf(null), problem: `This project has no bot @${input.name}.` };
        }
        const changed = change?.(stored) ?? { next: routinesOf(stored), problem: null };
        if (change !== undefined && changed.problem === null) yield* kvSet(key, changed.next);
        return changed;
      }),
    );
    if (problem !== null) return yield* new BotsRequestError({ message: problem });
    return { approved: next.approved, suggested: next.suggested };
  });

  const pause: BotsService["Service"]["pause"] = Effect.fn("BotsService.pause")(function* (input) {
    const project = yield* resolveRegisteredProject(input.project);
    if (yield* isPersonal(project.workspaceRoot)) {
      return yield* new BotsRequestError({
        message: "Your own bots work in their chat alone, so there is nothing to pause.",
      });
    }
    const at = DateTime.formatIso(yield* DateTime.now);
    const found = yield* withStoreTransaction(
      Effect.gen(function* () {
        if (!(yield* hasBot(project.workspaceRoot, input.name))) return false;
        const key = botPausedKey(input.name);
        if (!input.paused) yield* kvDelete(key);
        else if ((yield* kvGet(key)) === undefined) yield* kvSet(key, { at });
        return true;
      }),
    );
    if (!found) {
      return yield* new BotsRequestError({ message: `This project has no bot @${input.name}.` });
    }
    return { paused: input.paused };
  });

  const openRoom: BotsService["Service"]["openRoom"] = Effect.fn("BotsService.openRoom")(
    function* (input) {
      const project = yield* resolveRegisteredProject(input.project);
      const comparableProject = normalizeProjectPathForComparison(project.workspaceRoot);
      const { projectId, modelSelection } = yield* resolveNonCodexModel(project);
      const claimId = `rpc:${yield* nextUuid()}`;
      const threadId = ThreadId.make(`${BOT_ROOM_THREAD_PREFIX}${yield* nextUuid()}`);
      const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
      const key = roomKey(project.workspaceRoot);

      // Check outside the write transaction whether any existing local room thread was deleted in the sidebar.
      const preFound = yield* kvFindRoom(project.workspaceRoot, comparableProject);
      const preRoom = toContractRoom(preFound.raw, nowMs).room;
      const confirmedDeletedThreadId =
        preRoom !== null && (yield* isLocalRoomDeleted(preRoom)) ? preRoom.threadId : null;

      const claimOptions = { nowMs, pendingThreadId: threadId, keeper: false as const };
      const release = withStoreTransaction(
        Effect.gen(function* () {
          const current = parseJson(yield* kvGet(key));
          const next = releaseClaim(current, claimId);
          if (next === undefined) yield* kvDelete(key);
          else yield* kvSet(key, next);
        }),
      ).pipe(Effect.ignore);

      const cleanupThread = (targetThreadId: ThreadId) =>
        threads
          .dispatch({
            type: "thread.delete",
            commandId: CommandId.make(`bot-room-cleanup:${targetThreadId}`),
            threadId: targetThreadId,
            onlyIfUnused: true,
          })
          .pipe(Effect.ignore);

      let settled = false;
      let createdThreadId: ThreadId | null = null;

      // The claim commits, with its release already attached, in one uninterruptible step: an interrupt between
      // the two would otherwise keep the claim until it expires.
      return yield* Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const claimed = yield* withStoreTransaction(
            Effect.gen(function* () {
              const found = yield* kvFindRoom(project.workspaceRoot, comparableProject);
              let current = found.raw;
              if (
                confirmedDeletedThreadId !== null &&
                roomThread(current)?.threadId === confirmedDeletedThreadId
              ) {
                yield* kvDelete(found.key);
                current = null;
              }
              const result = claimRoom(current, claimId, claimOptions);
              if (result.go) {
                if (found.key !== key && found.raw !== null) {
                  yield* kvDelete(found.key);
                }
                yield* kvSet(key, result.next);
              }
              // The stale claim this takes over may name its own unsettled Room thread, which only that claim
              // guarded. Read in this transaction, so a room its opener settled first is never mistaken for it.
              const displaced =
                result.go &&
                isRecord(current) &&
                roomThread(current) === null &&
                typeof current.pendingThreadId === "string" &&
                current.pendingThreadId !== threadId
                  ? ThreadId.make(current.pendingThreadId)
                  : null;
              return { ...result, displaced };
            }),
          );
          if (!claimed.go) {
            return yield* new BotsRequestError({
              message: claimed.held ?? "The project's room is already open or being opened.",
            });
          }
          return yield* restore(
            Effect.gen(function* () {
              // Deleted unused once the claim is ours, before the new thread, so it never becomes an ordinary pinned
              // thread; its late opener can no longer settle it.
              if (claimed.displaced !== null) yield* cleanupThread(claimed.displaced);
              const createCommandId = CommandId.make(`bot-room-create:${yield* nextUuid()}`);
              const pinCommandId = CommandId.make(`bot-room-pin:${yield* nextUuid()}`);

              createdThreadId = threadId;
              yield* Effect.gen(function* () {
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

              // The commit and `settled` are one step: an interrupt landing as COMMIT returns would
              // otherwise delete the thread a settled room points at.
              const settleResult = yield* Effect.uninterruptible(
                withStoreTransaction(
                  Effect.gen(function* () {
                    const current = parseJson(yield* kvGet(key));
                    const result = settleRoom(current, claimId, { threadId, keeper: false });
                    if (result.ours) {
                      yield* kvSet(key, result.next);
                    }
                    return result;
                  }),
                ).pipe(
                  Effect.tap((result) =>
                    Effect.sync(() => {
                      if (result.ours) settled = true;
                    }),
                  ),
                ),
              );
              if (!settleResult.ours) {
                return yield* new BotsRequestError({
                  message: `Another room took ${key} while this one opened.`,
                });
              }

              return { room: { threadId, keeper: false } };
            }),
          ).pipe(
            Effect.ensuring(
              Effect.suspend(() =>
                settled
                  ? Effect.void
                  : Effect.all(
                      [
                        createdThreadId !== null ? cleanupThread(createdThreadId) : Effect.void,
                        release,
                      ],
                      { discard: true },
                    ),
              ),
            ),
          );
        }),
      );
    },
  );

  // One at a time, so two clients opening at once get one chat, and one Personal project.
  const opening = yield* Semaphore.make(1);

  const openChat: BotsService["Service"]["openChat"] = Effect.fn("BotsService.openChat")(function* (
    input,
  ) {
    const project = yield* resolveRegisteredProject(input.project);
    const raw = parseJson(yield* kvGet(botKey(input.name)));
    const { bot, problems } = readBot(input.name, raw);
    if (
      raw === null ||
      (bot !== null &&
        normalizeProjectPathForComparison(bot.project) !==
          normalizeProjectPathForComparison(project.workspaceRoot))
    ) {
      return yield* new BotsRequestError({
        message: `There is no bot @${input.name} in this project.`,
      });
    }
    if (bot === null) return yield* new BotsRequestError({ message: problems.join("; ") });
    const { agent } = toContractBotRecord(bot);
    const wanted = agentKey(agent);
    const key = botChatKey(input.name);
    const current = parseBotChat(yield* kvGet(key));
    if (current !== null && !(yield* isLocalRoomDeleted({ ...current, keeper: false }))) {
      if (current.agent !== wanted) {
        yield* threads
          .dispatch({
            type: "thread.model-selection.set",
            commandId: CommandId.make(`bot-chat-agent:${yield* nextUuid()}`),
            threadId: ThreadId.make(current.threadId),
            modelSelection: modelSelectionOf(agent),
          })
          .pipe(
            Effect.mapError(
              (error) =>
                new BotsRequestError({
                  message: `Could not move @${input.name}'s chat to its agent: ${error.message}`,
                }),
            ),
          );
        yield* kvSet(key, { threadId: current.threadId, agent: wanted });
      }
      const shell = yield* threads
        .getThreadShell(ThreadId.make(current.threadId))
        .pipe(Effect.orElseSucceed(() => null));
      if (shell !== null && shell.archivedAt !== null) {
        yield* threads
          .dispatch({
            type: "thread.unarchive",
            commandId: CommandId.make(`bot-chat-unarchive:${yield* nextUuid()}`),
            threadId: ThreadId.make(current.threadId),
          })
          .pipe(
            Effect.mapError(
              (error) =>
                new BotsRequestError({
                  message: `Could not bring back @${input.name}'s chat: ${error.message}`,
                }),
            ),
          );
      }
      return { threadId: current.threadId };
    }
    const currentSettings = yield* settings.getSettings.pipe(
      Effect.tapError((cause) =>
        Effect.logWarning("BotsService: could not read settings", { cause }),
      ),
      Effect.mapError(() => new BotsRequestError({ message: "Could not read server settings." })),
    );
    const resolved = resolveProjectSettings(currentSettings, project.id, project).settings;
    const threadId = ThreadId.make(`${BOT_CHAT_THREAD_PREFIX}${yield* nextUuid()}`);
    // Kept before the thread is made: a crash in between leaves a key whose thread is missing, which the next open
    // makes again, and never a thread that speaks for the bot without its instructions.
    yield* kvSet(key, { threadId, agent: wanted });
    yield* threads
      .dispatch({
        type: "thread.create",
        commandId: CommandId.make(`bot-chat-create:${threadId}`),
        threadId,
        projectId: project.id,
        title: botTitle(input.name),
        titleRenamed: true,
        modelSelection: modelSelectionOf(agent),
        runtimeMode: resolved.defaultRuntimeMode,
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        ...(bot.tools === undefined
          ? {}
          : { toolOverrides: onlyMcpServers(resolved, bot.tools.mcp) }),
        createdBy: "system",
        creationSource: "server",
      })
      .pipe(
        Effect.mapError(
          (error) =>
            new BotsRequestError({
              message: `Could not open @${input.name}'s chat: ${error.message}`,
            }),
        ),
        Effect.onError(() => kvDelete(key)),
      );
    return { threadId };
  }, opening.withPermits(1));

  const openHome = Effect.gen(function* () {
    const stored = parseBotHome(yield* kvGet(BOT_HOME_KEY));
    if (stored !== null) {
      const shell = yield* findRegisteredProjectShell(stored);
      if (shell !== null) return { project: shell.workspaceRoot };
    }
    const made = yield* folders.createNamedProject({ name: "Personal" }).pipe(
      Effect.tapError((cause) => Effect.logWarning("BotsService.openHome failed", { cause })),
      Effect.mapError(
        (error) =>
          new BotsRequestError({
            message: `Could not make the folder for personal bots: ${error.message}`,
          }),
      ),
    );
    yield* kvSet(BOT_HOME_KEY, { project: made.workspaceRoot });
    return { project: made.workspaceRoot };
  }).pipe(opening.withPermits(1), Effect.withSpan("BotsService.openHome"));

  const overview = Effect.gen(function* () {
    const { workflowsEnabled } = yield* settings.getSettings.pipe(
      Effect.tapError((cause) =>
        Effect.logWarning("BotsService: could not read settings", { cause }),
      ),
      Effect.mapError(() => new BotsRequestError({ message: "Could not read server settings." })),
    );
    const shells = yield* projects.listShells().pipe(
      Effect.tapError((cause) => Effect.logWarning("BotsService.overview failed", { cause })),
      Effect.mapError(() => new BotsRequestError({ message: "Could not read the projects." })),
    );
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    const day = dayOf(nowMs);
    const home = parseBotHome(yield* kvGet(BOT_HOME_KEY));
    const active = workflowsEnabled ? yield* activeRunsByBot() : new Map();
    const stored = new Map(
      (yield* sql<{ readonly key: string; readonly value_json: string }>`
        SELECT key, value_json FROM workflow_store
        WHERE ${sql.and([
          sql`key >= ${BOTS_PREFIX}`,
          ...(BOTS_END === null ? [] : [sql`key < ${BOTS_END}`]),
          sql`(key NOT LIKE 'bots/%/%' OR key LIKE 'bots/%/chat' OR key LIKE 'bots/%/paused' OR key LIKE 'bots/%/routines' OR key LIKE ${`bots/%/spent/${day}`})`,
        ])}
        ORDER BY key`.pipe(Effect.orDie)).map((row) => [row.key, row.value_json]),
    );
    const byProject = new Map<string, Array<BotOverviewItem>>();
    for (const [key, json] of stored) {
      const name = BOT_RECORD_KEY.exec(key)?.[1];
      const value = parseJson(json);
      if (name === undefined || !isRecord(value) || typeof value.project !== "string") continue;
      const { bot } = readBot(name, value);
      const record = bot === null ? null : toContractBotRecord(bot);
      const chat = parseBotChat(stored.get(botChatKey(name)));
      const comparable = normalizeProjectPathForComparison(value.project);
      byProject.set(comparable, [
        ...(byProject.get(comparable) ?? []),
        {
          name,
          agent: record?.agent ?? null,
          about: record === null ? "" : aboutOf(record.instructions),
          ...(record === null ? {} : { deliver: record.deliver }),
          ...(stored.has(botPausedKey(name)) ? { paused: true } : {}),
          ...suggestedRoutinesOf(parseJson(stored.get(botRoutinesKey(name)))),
          dayReached:
            record !== null &&
            dayReached(
              withChat(
                parseSpentDay(parseJson(stored.get(`bots/${name}/spent/${day}`))),
                yield* chatDay(parseJson(stored.get(botChatKey(name))), day),
              ),
              record.budget.dayUsd,
            ) !== null,
          activeRuns: active.get(name) ?? [],
          chatThreadId:
            chat === null || (yield* isLocalRoomDeleted({ ...chat, keeper: false }))
              ? null
              : chat.threadId,
        },
      ]);
    }
    const listed: Array<BotOverviewProject> = [];
    for (const shell of shells) {
      const comparable = normalizeProjectPathForComparison(shell.workspaceRoot);
      const parsed = toContractRoom(
        (yield* kvFindRoom(shell.workspaceRoot, comparable)).raw,
        nowMs,
      ).room;
      const room = parsed !== null && (yield* isLocalRoomDeleted(parsed)) ? null : parsed;
      const bots = byProject.get(comparable) ?? [];
      const personal = home !== null && normalizeProjectPathForComparison(home) === comparable;
      if (bots.length === 0 && room === null && !personal) continue;
      listed.push({
        project: shell.workspaceRoot,
        projectId: shell.id,
        title: shell.title,
        personal,
        room,
        bots,
      });
    }
    return {
      workflowsEnabled,
      gives: true,
      projects: [
        ...listed.filter(({ personal }) => personal),
        ...listed.filter(({ personal }) => !personal),
      ],
    };
  }).pipe(Effect.withSpan("BotsService.overview"));

  const heldInChat = Effect.fn("BotsService.heldInChat")(function* (input: {
    readonly threadId: ThreadId;
    readonly text: string;
    readonly key: string;
  }) {
    const name = yield* botOfChat(sql, input.threadId).pipe(Effect.orDie);
    if (name === undefined) return null;
    const { bot } = readBot(name, parseJson(yield* kvGet(botKey(name))));
    if (bot === null) return null;
    const day = dayOf(DateTime.toEpochMillis(yield* DateTime.now));
    const spent = withChat(
      parseSpentDay(parseJson(yield* kvGet(`bots/${name}/spent/${day}`))),
      yield* chatDay(parseJson(yield* kvGet(botChatKey(name))), day),
    );
    // Only what is known to be spent holds it: with nobody to ask, a model without a price would stop it for good.
    const reached = dayReached(
      spent === null ? null : { ...spent, unpriced: false },
      bot.budget.dayUsd,
    );
    if (reached === null) return null;
    const { said, reason } = heldMessage({ name, text: input.text, reached });
    yield* workflowThreads
      .post({
        threadId: input.threadId,
        key: `held/${day}/${input.key}`,
        text: said,
        role: "assistant",
      })
      .pipe(
        Effect.catch((error) =>
          Effect.logWarning("A bot's chat couldn't say what its day's cap held", {
            bot: name,
            reason: error.reason,
          }),
        ),
      );
    return reason;
  });

  const send: BotsService["Service"]["send"] = Effect.fn("BotsService.send")(function* (input) {
    const project = yield* resolveRegisteredProject(input.project);
    const text = input.text.trim();
    if (text === "") {
      return yield* new BotsRequestError({ message: "Message text cannot be blank." });
    }
    if (input.text.length > BOT_MESSAGE_MAX_CHARS) {
      return yield* new BotsRequestError({
        message: `Message text cannot exceed ${BOT_MESSAGE_MAX_CHARS} characters.`,
      });
    }
    if (isBotReportText(input.text)) {
      return yield* new BotsRequestError({
        message: "Messages starting with [bot report are reserved for bot reports.",
      });
    }
    const check = addressed(text, []);
    if (check.refused !== null) {
      return yield* new BotsRequestError({ message: check.refused });
    }

    const currentSettings = yield* settings.getSettings.pipe(
      Effect.tapError((cause) =>
        Effect.logWarning("BotsService.send failed to read settings", { cause }),
      ),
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

    const entries = yield* kvListBotRecords();
    const roster = rosterOf(entries, project.workspaceRoot);
    const kind = parseStop(text, roster)?.kind ?? ("message" as const);
    const idempotencyKey = input.idempotencyKey?.trim() || `room-${yield* nextUuid()}`;

    const assertIdempotencyMatches = Effect.fnUntraced(function* () {
      const existing = yield* sql<{ readonly input_json: string }>`
        SELECT input_json FROM workflow_runs
        WHERE workflow = 'room' AND idempotency_key = ${idempotencyKey}
        LIMIT 1
      `.pipe(Effect.orDie);
      const row = existing[0];
      if (row === undefined) return;
      const previous = parseJson(row.input_json);
      if (
        !isRecord(previous) ||
        previous.project !== project.workspaceRoot ||
        previous.text !== input.text
      ) {
        return yield* new BotsRequestError({
          message: "Idempotency key was already used for a different room message.",
        });
      }
    });

    yield* assertIdempotencyMatches();

    // Start `room` before recording the owner message so a failed start leaves no orphan room post.
    const started = yield* workflows
      .start("room", { project: project.workspaceRoot, text: input.text }, { idempotencyKey })
      .pipe(Effect.mapError((error) => new BotsRequestError({ message: error.message })));

    yield* assertIdempotencyMatches();

    const foundRoom = yield* kvFindRoom(
      project.workspaceRoot,
      normalizeProjectPathForComparison(project.workspaceRoot),
    );
    const { room } = toContractRoom(foundRoom.raw);
    let posted = false;
    let postError: string | undefined;
    if (room !== null && room.environment === undefined) {
      const postResult = yield* workflowThreads
        .post({
          threadId: room.threadId,
          key: `${started.runId}/owner`,
          text: `${input.text} · /workflows?run=${started.runId}`,
          role: "user",
        })
        .pipe(Effect.result);
      if (Result.isFailure(postResult)) {
        postError = postResult.failure.reason;
        yield* Effect.logWarning(
          "BotsService.send started room run but failed to post to room thread",
          {
            project: project.workspaceRoot,
            runId: started.runId,
            threadId: room.threadId,
            error: postError,
          },
        );
      } else {
        posted = true;
      }
    }

    return {
      runId: started.runId,
      kind,
      posted,
      ...(postError === undefined ? {} : { postError }),
    };
  });

  const give: BotsService["Service"]["give"] = Effect.fn("BotsService.give")(function* (input) {
    const { name, item, note } = input;
    const currentSettings = yield* settings.getSettings.pipe(
      Effect.tapError((cause) =>
        Effect.logWarning("BotsService.give failed to read settings", { cause }),
      ),
      Effect.mapError(() => new BotsRequestError({ message: "Could not read server settings." })),
    );
    if (!currentSettings.workflowsEnabled) {
      return yield* new BotsRequestError({ message: Workflows.OFF });
    }
    const project = yield* projects.getById(input.projectId).pipe(
      Effect.tapError((cause) =>
        Effect.logWarning("BotsService.give failed to look up the project", { cause }),
      ),
      Effect.mapError(() => new BotsRequestError({ message: "Could not look up the project." })),
    );
    const raw = yield* kvGet(botKey(name));
    const { bot } = raw === undefined ? { bot: null } : readBot(name, parseJson(raw));
    if (
      bot === null ||
      Option.isNone(project) ||
      normalizeProjectPathForComparison(bot.project) !==
        normalizeProjectPathForComparison(project.value.workspaceRoot)
    ) {
      return yield* new BotsRequestError({ message: `This project has no bot @${name}.` });
    }
    const idempotencyKey = `give/${name}/${item.url}/${input.idempotencyKey ?? (yield* nextUuid())}`;
    if ((yield* kvGet(botPausedKey(name))) !== undefined) {
      // One given before the pause, asked again: its run, as without the pause.
      const [given] = yield* sql`
        SELECT 1 FROM workflow_runs WHERE workflow = 'bot' AND idempotency_key = ${idempotencyKey}
      `.pipe(Effect.orDie);
      if (given === undefined) {
        return yield* new BotsRequestError({ message: `@${name} is paused: resume it first.` });
      }
    }
    const { runId } = yield* workflows
      .start(
        "bot",
        {
          name,
          project: bot.project,
          text:
            note === undefined
              ? `${item.name}, given from its page: ${item.url}`
              : `${item.name}: ${note} (${item.url})`,
          item: { ...item, ...(note === undefined ? {} : { note }) },
        },
        { idempotencyKey, subject: input.subject },
      )
      .pipe(Effect.mapError((error) => new BotsRequestError({ message: error.message })));
    return { runId };
  });

  // The owner's memory, on this server's database: its own refusals said as they are, the rest as unreadable.
  const inMemory = <A, E>(use: Effect.Effect<A, E, SqlClient.SqlClient>) =>
    use.pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.mapError(
        (error) =>
          new BotsRequestError({
            message:
              (error as { readonly _tag?: unknown })._tag === "BotMemoryError"
                ? (error as unknown as { readonly message: string }).message
                : "The owner's memory can't be read or changed on this server right now.",
          }),
      ),
    );
  return BotsService.of({
    list,
    set,
    delete: remove,
    openRoom,
    openChat,
    heldInChat,
    openHome,
    overview,
    send,
    give,
    history,
    pause,
    routines: Effect.fn("BotsService.routines")(function* (input) {
      return yield* changeRoutines(input);
    }),
    saveRoutine: Effect.fn("BotsService.saveRoutine")(function* (input) {
      const at = DateTime.formatIso(yield* DateTime.now);
      const newId = yield* nextUuid();
      return yield* changeRoutines(input, (stored) => {
        const { next, problem } = saveRoutine(stored, {
          ...input,
          id: input.id ?? null,
          newId,
          at,
        });
        return { next, problem: problem === null ? null : `Not saved: ${problem}.` };
      });
    }),
    removeRoutine: Effect.fn("BotsService.removeRoutine")(function* (input) {
      return yield* changeRoutines(input, (stored) => ({
        next: removeRoutine(stored, input.id),
        problem: null,
      }));
    }),
    memoryList: Effect.fn("BotsService.memoryList")(function* (input) {
      return yield* inMemory(
        Effect.gen(function* () {
          return { ...(yield* BotMemory.list(input)), recording: yield* BotMemory.recording };
        }),
      );
    }),
    memoryUpdate: Effect.fn("BotsService.memoryUpdate")(function* (input) {
      return yield* inMemory(BotMemory.update(input.key, input.text));
    }),
    memoryDelete: Effect.fn("BotsService.memoryDelete")(function* (input) {
      return yield* inMemory(BotMemory.remove(input.key));
    }),
    memoryDeleteAll: Effect.fn("BotsService.memoryDeleteAll")(function* () {
      return yield* inMemory(BotMemory.removeAll());
    }),
    memorySetRecording: Effect.fn("BotsService.memorySetRecording")(function* (input) {
      yield* inMemory(BotMemory.setRecording(input.enabled));
      return { recording: input.enabled };
    }),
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
  openChat: refuseUnavailable,
  heldInChat: Effect.fn("BotsService.heldInChat")(function* () {
    return yield* Effect.succeed(null);
  }),
  openHome: refuseUnavailable(),
  overview: refuseUnavailable(),
  send: refuseUnavailable,
  give: refuseUnavailable,
  history: refuseUnavailable,
  pause: refuseUnavailable,
  routines: refuseUnavailable,
  saveRoutine: refuseUnavailable,
  removeRoutine: refuseUnavailable,
  memoryList: refuseUnavailable,
  memoryUpdate: refuseUnavailable,
  memoryDelete: refuseUnavailable,
  memoryDeleteAll: refuseUnavailable,
  memorySetRecording: refuseUnavailable,
});
