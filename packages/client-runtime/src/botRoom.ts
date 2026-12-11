import {
  BOT_MESSAGE_MAX_CHARS,
  KEEPERLESS_ROOM_GUARD_MESSAGE,
  isBotReportText,
  type BotsListResult,
} from "@t3tools/contracts";
import { mFallback, msg } from "gt-i18n";
import type { M } from "gt-i18n";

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

export const botRoomNonTextWarning = (resolve: M = mFallback) => ({
  title: resolve(msg("Bot room messages are text-only")),
  description: resolve(msg("Remove attachments or context, then send your message to the room.")),
});

export const botRoomRejectedTitle = (resolve: M = mFallback) =>
  resolve(msg("Message not sent to bot room"));

export const botRoomPostWarningTitle = (resolve: M = mFallback) =>
  resolve(msg("Room message started, but thread post failed"));

export const botRoomFailedKeepDraftCopy = (resolve: M = mFallback) => ({
  title: resolve(msg("Message not sent")),
  description: resolve(msg("Your new draft was kept. Copy the failed message to send it again.")),
  copyLabel: resolve(msg("Copy message")),
});

export function roomPostWarningCopy(
  runId: string,
  postError: string,
  resolve: M = mFallback,
): string {
  return resolve(
    msg`Room run ${{ runId }} started, but posting to the room thread failed: ${{ postError }}`,
  );
}

export function validateBotRoomMessage(
  text: string,
  resolve: M = mFallback,
):
  | { readonly ok: true; readonly trimmed: string }
  | { readonly ok: false; readonly reason: string } {
  const trimmed = text.trim();
  if (trimmed === "") {
    return { ok: false, reason: resolve(msg("Message text cannot be blank.")) };
  }
  if (trimmed.length > BOT_MESSAGE_MAX_CHARS) {
    return {
      ok: false,
      reason: resolve(
        msg`Room messages cannot exceed ${{ max: BOT_MESSAGE_MAX_CHARS.toLocaleString() }} characters.`,
      ),
    };
  }
  if (isBotReportText(trimmed)) {
    return { ok: false, reason: resolve(msg('Room messages cannot start with "[bot report".')) };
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
