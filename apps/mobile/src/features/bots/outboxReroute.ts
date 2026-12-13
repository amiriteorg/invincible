/* oxlint-disable t3code/no-untranslated-copy -- the fork's Bots UI stays English until its words join the catalogs (FORK.md) */
import {
  BOT_ROOM_NON_TEXT_WARNING,
  rerouteRejectedKeeperlessSend,
  roomPostWarningCopy,
} from "@t3tools/client-runtime/bot-room";

import type { RoomSendResult } from "./roomSend";

export type QueuedRerouteOutcome =
  | { readonly kind: "not_keeperless" }
  | { readonly kind: "rerouted"; readonly warning?: string }
  | { readonly kind: "restore"; readonly message: string };

/**
 * A queued message the server refused because its thread is a keeper-less room (the room lookup had failed or not
 * loaded when it was sent) goes to the room's bots once, as web's composer does. Its key is the message's own, so
 * every attempt is the same message to the server; anything `bots.send` can't take goes back to the draft with why.
 */
export async function rerouteRejectedQueuedMessage(input: {
  readonly error: unknown;
  readonly text: string;
  readonly hasNonText: boolean;
  readonly messageId: string;
  readonly send: (text: string, idempotencyKey: string) => Promise<RoomSendResult>;
}): Promise<QueuedRerouteOutcome> {
  let restore: string | null = null;
  let warning: string | undefined;
  const outcome = await rerouteRejectedKeeperlessSend({
    error: input.error,
    hasNonPromptContent: input.hasNonText,
    draftText: input.text,
    onRejectedNonText: () => {
      restore = BOT_ROOM_NON_TEXT_WARNING.description;
    },
    onInvalidText: (reason) => {
      restore = reason;
    },
    sendToBotRoom: async (trimmed) => {
      const result = await input.send(trimmed, `room-${input.messageId}`);
      if (!result.ok) {
        restore = result.error;
        return false;
      }
      if (result.postError !== undefined && result.runId !== undefined) {
        warning = roomPostWarningCopy(result.runId, result.postError);
      }
      return true;
    },
  });
  if (outcome === "not_keeperless") return { kind: "not_keeperless" };
  if (outcome === "rerouted")
    return warning === undefined ? { kind: "rerouted" } : { kind: "rerouted", warning };
  return { kind: "restore", message: restore ?? "The message could not be sent to the room." };
}
