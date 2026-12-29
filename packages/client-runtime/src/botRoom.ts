/* oxlint-disable t3code/no-untranslated-copy -- the fork's Bots UI stays English until its words join the catalogs (FORK.md) */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  BOT_MESSAGE_MAX_CHARS,
  type BotsListResult,
  isBotReportText,
  KEEPERLESS_ROOM_GUARD_MESSAGE,
} from "@t3tools/contracts/bots";

export type KeeperlessRoomRoute = { readonly kind: "regular" } | { readonly kind: "keeperless" };

export interface PendingRoomSendKey {
  readonly threadId: string;
  readonly text: string;
  readonly key: string;
}

/**
 * Route to `bots.send` only once `bots.list` has loaded and confirmed this thread is a
 * keeper-less room. Pending, errored, or absent lookups take regular dispatch so ordinary
 * chats (and older servers without `bots.list`) are never blocked; the server guard stays
 * authoritative and rejects keeper-less turns so the composer can re-route them once.
 */
export function resolveKeeperlessRoomRoute(input: {
  readonly lookupActive: boolean;
  readonly threadId: string | undefined;
  readonly data: BotsListResult | null;
}): KeeperlessRoomRoute {
  if (!input.lookupActive || input.threadId === undefined || input.data === null) {
    return { kind: "regular" };
  }
  return input.data.room !== null &&
    input.data.room.threadId === input.threadId &&
    !input.data.room.keeper
    ? { kind: "keeperless" }
    : { kind: "regular" };
}

function collectErrorStrings(error: unknown, seen = new Set<unknown>()): ReadonlyArray<string> {
  if (error === null || error === undefined || seen.has(error)) return [];
  if (typeof error === "string") return [error];
  if (typeof error !== "object") return [];
  seen.add(error);
  const out: Array<string> = [];
  if (error instanceof Error && error.message.length > 0) out.push(error.message);
  const record = error as Record<string, unknown>;
  if (typeof record.message === "string" && record.message.length > 0) out.push(record.message);
  if (typeof record.detail === "string" && record.detail.length > 0) out.push(record.detail);
  if (typeof record.reason === "string" && record.reason.length > 0) out.push(record.reason);
  if ("cause" in record) out.push(...collectErrorStrings(record.cause, seen));
  if ("error" in record) out.push(...collectErrorStrings(record.error, seen));
  return out;
}

const RUN_LINK = /\s*·\s\/workflows\?run=([\w-]+)\s*$/u;
const REPORT_TAG = /^\s*\[bot report\]\s+/iu;

/**
 * What a room's message says, for a reader. The server and `fork/workflows/lib/bot.mjs` end each with the bare address of
 * its run, which becomes a link clients can open, and mark a bot's own for other bots. Any other text is unchanged.
 */
export function readableRoomMessage(text: string, environmentId: EnvironmentId): string {
  const link = RUN_LINK.exec(text);
  if (link === null) return text;
  const search = new URLSearchParams({ env: environmentId, run: link[1]! });
  return `${text.slice(0, link.index).replace(REPORT_TAG, "")}\n\n[View run](/workflows?${search})`;
}

/** A room the server opened: no agent answers in it. An older one, made by its keeper, has an ordinary thread's id. */
export const isBotRoomThreadId = (threadId: string) => threadId.startsWith("bot-room:");

/** A bot's own chat, which `bots.openChat` alone makes. */
export const isBotChatThreadId = (threadId: string) => threadId.startsWith("bot-chat:");

/** A thread the bots' side of the app lists, so the code side's lists leave it out. */
export const isBotThreadId = (threadId: string) =>
  isBotChatThreadId(threadId) || isBotRoomThreadId(threadId);

export function isKeeperlessRoomRejectionError(error: unknown): boolean {
  return collectErrorStrings(error).some((message) =>
    message.includes(KEEPERLESS_ROOM_GUARD_MESSAGE),
  );
}

/**
 * Keep one idempotency key per `{ threadId, text }` across retries so retrying after a
 * transient failure deduplicates against the server's `room` workflow start.
 */
export function resolvePendingRoomSendKey(
  current: PendingRoomSendKey | null,
  threadId: string,
  trimmedText: string,
  makeKey: () => string,
): PendingRoomSendKey {
  if (current !== null && current.threadId === threadId && current.text === trimmedText) {
    return current;
  }
  return { threadId, text: trimmedText, key: makeKey() };
}

export const BOT_ROOM_NON_TEXT_WARNING = {
  title: "Bot room messages are text-only",
  description: "Remove attachments or context, then send your message to the room.",
} as const;

export const BOT_ROOM_REJECTED_TITLE = "Message not sent to bot room";

export const BOT_ROOM_POST_WARNING_TITLE = "Room message started, but thread post failed";

export const BOT_ROOM_FAILED_KEEP_DRAFT_COPY = {
  title: "Message not sent",
  description: "Your new draft was kept. Copy the failed message to send it again.",
  copyLabel: "Copy message",
} as const;

export function roomPostWarningCopy(runId: string, postError: string): string {
  return `Room run ${runId} started, but posting to the room thread failed: ${postError}`;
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
 * request is in flight is never erased; on failure, restore only if the draft is still empty,
 * otherwise notify `onFailedWithNewerDraft` so the user can recover the failed text.
 */
export async function sendKeeperlessRoomDraft(input: {
  readonly promptAtSend: string;
  readonly idempotencyKey: string;
  readonly clearDraft: () => void;
  readonly readCurrentDraft: () => string;
  readonly restoreDraft: (prompt: string) => void;
  readonly onFailedWithNewerDraft?: (failed: {
    readonly prompt: string;
    readonly idempotencyKey: string;
  }) => void;
  readonly send: (trimmed: string, idempotencyKey: string) => Promise<boolean>;
  /** After a send that went through, as an earlier failure's thread error no longer applies. */
  readonly onSent?: () => void;
}): Promise<boolean> {
  const trimmed = input.promptAtSend.trim();
  input.clearDraft();
  const ok = await input.send(trimmed, input.idempotencyKey);
  if (ok) input.onSent?.();
  if (!ok) {
    if (input.readCurrentDraft() === "") {
      input.restoreDraft(input.promptAtSend);
    } else {
      input.onFailedWithNewerDraft?.({
        prompt: input.promptAtSend,
        idempotencyKey: input.idempotencyKey,
      });
    }
  }
  return ok;
}

/**
 * Whether a known keeper-less room's send must be refused for carrying more than text, which `bots.send` can't
 * deliver, so the draft keeps it.
 */
export function keeperlessSendBlocked(input: {
  readonly directAnnotation: unknown;
  readonly draftHasNonPromptContent: boolean;
  readonly preparingImages: number;
}): boolean {
  return (
    Boolean(input.directAnnotation) || input.draftHasNonPromptContent || input.preparingImages > 0
  );
}

/** Whether a send carries anything besides its text, which `bots.send` can't deliver. */
export function sendHasNonPromptContent(send: {
  readonly directAnnotation: unknown;
  readonly attachments: ReadonlyArray<unknown>;
  readonly terminalContexts: ReadonlyArray<unknown>;
  readonly previewAnnotations: ReadonlyArray<unknown>;
  readonly reviewComments: ReadonlyArray<unknown>;
  readonly threadContexts: ReadonlyArray<unknown>;
  readonly environmentContexts: ReadonlyArray<unknown>;
}): boolean {
  return (
    Boolean(send.directAnnotation) ||
    send.attachments.length > 0 ||
    send.terminalContexts.length > 0 ||
    send.previewAnnotations.length > 0 ||
    send.reviewComments.length > 0 ||
    send.threadContexts.length > 0 ||
    send.environmentContexts.length > 0
  );
}

/**
 * When a normal send raced ahead of `bots.list` and the server rejected it with the
 * keeper-less room guard error, re-route that one message once to `bots.send`.
 */
export async function rerouteRejectedKeeperlessSend(input: {
  readonly error: unknown;
  readonly hasNonPromptContent: boolean;
  readonly draftText: string;
  readonly sendToBotRoom: (trimmed: string) => Promise<boolean>;
  readonly onRejectedNonText: () => void;
  readonly onInvalidText: (reason: string) => void;
}): Promise<"not_keeperless" | "rerouted" | "blocked" | "failed"> {
  if (!isKeeperlessRoomRejectionError(input.error)) {
    return "not_keeperless";
  }
  if (input.hasNonPromptContent) {
    input.onRejectedNonText();
    return "blocked";
  }
  const validated = validateBotRoomMessage(input.draftText);
  if (!validated.ok) {
    input.onInvalidText(validated.reason);
    return "blocked";
  }
  const ok = await input.sendToBotRoom(validated.trimmed);
  return ok ? "rerouted" : "failed";
}
