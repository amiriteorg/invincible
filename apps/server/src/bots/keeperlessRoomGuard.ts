import type { ThreadId } from "@t3tools/contracts";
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

export class KeeperlessRoomGuardError extends Schema.TaggedError<KeeperlessRoomGuardError>()(
  "KeeperlessRoomGuardError",
  { reason: Schema.String },
) {}

export class KeeperlessRoomGuard extends Context.Service<
  KeeperlessRoomGuard,
  {
    /** True when `threadId` is registered in `workflow_store` as a keeper-less bot room (`keeper: false`). */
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
    const rows = yield* sql<{ readonly value_json: string }>`
      SELECT value_json FROM workflow_store
      WHERE ${sql.and([
        sql`key >= ${ROOMS_PREFIX}`,
        ...(ROOMS_END === null ? [] : [sql`key < ${ROOMS_END}`]),
      ])}
    `.pipe(
      Effect.mapError(
        (error) =>
          new KeeperlessRoomGuardError({
            reason: `Could not verify whether thread ${threadId} is a keeper-less bot room: ${String(error)}`,
          }),
      ),
    );
    for (const row of rows) {
      const parsed = decodeRoomJson(row.value_json);
      if (Option.isNone(parsed)) continue;
      const room = roomThread(parsed.value);
      if (room !== null && room.threadId === threadId && room.keeper === false) {
        return true;
      }
    }
    return false;
  });

  return KeeperlessRoomGuard.of({ isKeeperlessRoom });
});

export const layer = Layer.effect(KeeperlessRoomGuard, make);

/** Unit-test layer for isolated ThreadManagementService tests that have no workflow_store table. */
export const layerAllowAll = Layer.succeed(
  KeeperlessRoomGuard,
  KeeperlessRoomGuard.of({
    isKeeperlessRoom: Effect.fn("KeeperlessRoomGuard.isKeeperlessRoom")(function () {
      return Effect.succeed(false);
    }),
  }),
);
