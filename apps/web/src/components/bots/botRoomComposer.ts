/* oxlint-disable t3code/no-untranslated-copy -- the fork's Bots UI stays English until its words join the catalogs (FORK.md) */
import { BOT_MESSAGE_MAX_CHARS, isBotReportText, type BotsListResult } from "@t3tools/contracts";

export type KeeperlessRoomRoute =
  | { readonly kind: "regular" }
  | { readonly kind: "pending" }
  | { readonly kind: "error"; readonly message: string }
  | { readonly kind: "keeperless" };

/**
 * Resolve whether a chat composer send belongs to a keeper-less bot room by stable
 * room registration (`botsList`) rather than mutable thread title or pin state.
 */
export function resolveKeeperlessRoomRoute(input: {
  readonly lookupActive: boolean;
  readonly threadId: string | undefined;
  readonly data: BotsListResult | null;
  readonly isPending: boolean;
  readonly error: string | null;
}): KeeperlessRoomRoute {
  if (!input.lookupActive || input.threadId === undefined) {
    return { kind: "regular" };
  }
  if (input.data !== null) {
    return input.data.room !== null &&
      input.data.room.threadId === input.threadId &&
      !input.data.room.keeper
      ? { kind: "keeperless" }
      : { kind: "regular" };
  }
  if (input.error !== null) {
    return { kind: "error", message: input.error };
  }
  return input.isPending
    ? { kind: "pending" }
    : { kind: "error", message: "Room status is unavailable right now." };
}

export function roomRouteWarningCopy(
  route: Extract<KeeperlessRoomRoute, { readonly kind: "pending" | "error" }>,
): {
  readonly title: string;
  readonly description: string;
} {
  return route.kind === "pending"
    ? {
        title: "Checking project room status",
        description: "Wait a moment for room registration to load, then send again.",
      }
    : {
        title: "Could not verify project room status",
        description: "Retry sending once the server connection settles.",
      };
}

export function validateBotRoomMessage(
  text: string,
):
  | { readonly ok: true; readonly trimmed: string }
  | { readonly ok: false; readonly reason: string } {
  const trimmed = text.trim();
  if (trimmed === "") {
    return { ok: false, reason: "Message text cannot be blank." };
  }
  if (trimmed.length > BOT_MESSAGE_MAX_CHARS) {
    return {
      ok: false,
      reason: `Room messages cannot exceed ${BOT_MESSAGE_MAX_CHARS.toLocaleString()} characters.`,
    };
  }
  if (isBotReportText(trimmed)) {
    return { ok: false, reason: 'Room messages cannot start with "[bot report".' };
  }
  return { ok: true, trimmed };
}

/**
 * Consume the submitted draft before awaiting `send` so text typed while a slow
 * request is in flight is never erased; on failure, restore only if the draft is still empty.
 */
export async function sendKeeperlessRoomDraft(input: {
  readonly promptAtSend: string;
  readonly idempotencyKey: string;
  readonly clearDraft: () => void;
  readonly readCurrentDraft: () => string;
  readonly restoreDraft: (prompt: string) => void;
  readonly send: (trimmed: string, idempotencyKey: string) => Promise<boolean>;
}): Promise<boolean> {
  const trimmed = input.promptAtSend.trim();
  input.clearDraft();
  const ok = await input.send(trimmed, input.idempotencyKey);
  if (!ok && input.readCurrentDraft() === "") {
    input.restoreDraft(input.promptAtSend);
  }
  return ok;
}
