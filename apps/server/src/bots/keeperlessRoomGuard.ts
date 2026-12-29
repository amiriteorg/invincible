import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2InternalCommand,
  OrchestrationV2ServerCommand,
} from "@t3tools/contracts/orchestrationV2";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { roomThread } from "../../../../fork/workflows/lib/bot.mjs";
import { prefixUpperBound } from "../workflows/WorkflowStore.ts";

const ROOMS_PREFIX = "rooms/";
const ROOMS_END = prefixUpperBound(ROOMS_PREFIX);
const decodeRoomJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

function isPendingKeeperlessClaim(value: unknown, threadId: ThreadId): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return record.pendingThreadId === threadId && record.keeper === false;
}

/**
 * Returns the thread id targeted by any orchestration command that starts, resumes, steers,
 * or wakes an agent turn, or null for non-waking metadata/stop/delete controls.
 */
export function keeperlessRoomTurnStartThreadId(
  command: OrchestrationV2ServerCommand | OrchestrationV2InternalCommand,
): ThreadId | null {
  switch (command.type) {
    case "message.dispatch":
    case "queued-run.start":
    case "queue.resume":
    case "queued-message.promote-to-steer":
    case "prepared-run.release":
    case "prepared-run.retry":
    case "notification.delivery.accept":
    case "thread.guest-message.submit":
    case "runtime-request.respond":
    case "secret_request.record":
    case "feedback_request.record":
    case "handoff_request.record":
    case "link_request.record":
      return command.threadId;
    case "thread.metadata.update":
      return command.continuation !== undefined ? command.threadId : null;
    case "thread.create":
      return command.initialMessage !== undefined ? command.threadId : null;
    case "thread.pull-request-watch.sync":
      return command.wake !== undefined ? command.threadId : null;
    default:
      return null;
  }
}

/** The id prefix of a keeper-less Room thread, which `bots.openRoom` alone makes. */
export const BOT_ROOM_THREAD_PREFIX = "bot-room:";

export class KeeperlessRoomGuardError extends Schema.TaggedError<KeeperlessRoomGuardError>()(
  "KeeperlessRoomGuardError",
  {
    threadId: ThreadId,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Could not verify whether thread ${this.threadId} is a keeper-less bot room.`;
  }
}

export class KeeperlessRoomGuard extends Context.Service<
  KeeperlessRoomGuard,
  {
    /** True when `threadId` is registered (or being opened) in `workflow_store` as a keeper-less bot room (`keeper: false`). */
    readonly isKeeperlessRoom: (
      threadId: ThreadId,
    ) => Effect.Effect<boolean, KeeperlessRoomGuardError>;
  }
>()("t3/bots/keeperlessRoomGuard") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const isKeeperlessRoom = Effect.fn("KeeperlessRoomGuard.isKeeperlessRoom")(function* (
    threadId: ThreadId,
  ) {
    // Only bots.openRoom makes these, always keeper-less: one a crash or a takeover orphaned has no entry naming it.
    if (threadId.startsWith(BOT_ROOM_THREAD_PREFIX)) return true;
    // Retry once on transient SQL errors (e.g. brief SQLITE_BUSY) before failing closed.
    const rows = yield* sql<{ readonly value_json: string }>`
      SELECT value_json FROM workflow_store
      WHERE ${sql.and([
        sql`key >= ${ROOMS_PREFIX}`,
        ...(ROOMS_END === null ? [] : [sql`key < ${ROOMS_END}`]),
      ])}
    `.pipe(
      Effect.retry({ times: 1 }),
      Effect.tapError((error) =>
        Effect.logWarning("KeeperlessRoomGuard lookup failed after retry; refusing turn start", {
          threadId,
          error,
        }),
      ),
      Effect.mapError((cause) => new KeeperlessRoomGuardError({ threadId, cause })),
    );
    for (const row of rows) {
      const parsed = decodeRoomJson(row.value_json);
      if (Option.isNone(parsed)) continue;
      const room = roomThread(parsed.value);
      if (
        (room !== null && room.threadId === threadId && room.keeper === false) ||
        isPendingKeeperlessClaim(parsed.value, threadId)
      ) {
        return true;
      }
    }
    return false;
  });

  return KeeperlessRoomGuard.of({ isKeeperlessRoom });
});

export const layer = Layer.effect(KeeperlessRoomGuard, make);
