/* oxlint-disable t3code/no-untranslated-copy -- the fork's Bots UI stays English until its words join the catalogs (FORK.md) */
import {
  BOT_ROOM_FAILED_KEEP_DRAFT_COPY,
  BOT_ROOM_NON_TEXT_WARNING,
  BOT_ROOM_POST_WARNING_TITLE,
  BOT_ROOM_REJECTED_TITLE,
  resolvePendingRoomSendKey,
  roomPostWarningCopy,
  sendKeeperlessRoomDraft,
  validateBotRoomMessage,
  type PendingRoomSendKey,
} from "@t3tools/client-runtime/bot-room";

export type RoomSendResult =
  | { readonly ok: true; readonly runId?: string; readonly postError?: string }
  | { readonly ok: false; readonly error: string };

/**
 * A message typed in a keeper-less room's thread, sent to its bots with `bots.send` as web does (FORK.md): text only,
 * one key per message kept across retries, the draft cleared while it goes and put back on a failure unless a newer
 * one was typed meanwhile. The caller holds the returned pending key for the next try.
 */
export async function sendToKeeperlessRoom(input: {
  readonly draftText: string;
  readonly hasNonText: boolean;
  readonly pendingKey: PendingRoomSendKey | null;
  readonly threadId: string;
  readonly makeKey: () => string;
  readonly readDraft: () => string;
  readonly setDraft: (text: string) => void;
  readonly send: (text: string, idempotencyKey: string) => Promise<RoomSendResult>;
  readonly alert: (title: string, detail: string) => void;
}): Promise<{ readonly sent: boolean; readonly pendingKey: PendingRoomSendKey | null }> {
  if (input.hasNonText) {
    input.alert(BOT_ROOM_NON_TEXT_WARNING.title, BOT_ROOM_NON_TEXT_WARNING.description);
    return { sent: false, pendingKey: input.pendingKey };
  }
  const validated = validateBotRoomMessage(input.draftText);
  if (!validated.ok) {
    input.alert(BOT_ROOM_REJECTED_TITLE, validated.reason);
    return { sent: false, pendingKey: input.pendingKey };
  }
  const pending = resolvePendingRoomSendKey(
    input.pendingKey,
    input.threadId,
    validated.trimmed,
    input.makeKey,
  );
  const sent = await sendKeeperlessRoomDraft({
    promptAtSend: input.draftText,
    idempotencyKey: pending.key,
    clearDraft: () => input.setDraft(""),
    readCurrentDraft: input.readDraft,
    restoreDraft: input.setDraft,
    onFailedWithNewerDraft: (failed) =>
      input.alert(
        BOT_ROOM_FAILED_KEEP_DRAFT_COPY.title,
        `Your new draft was kept. The failed message was: ${failed.prompt}`,
      ),
    send: async (trimmed, idempotencyKey) => {
      const result = await input.send(trimmed, idempotencyKey);
      if (!result.ok) {
        input.alert(BOT_ROOM_REJECTED_TITLE, result.error);
        return false;
      }
      if (result.postError !== undefined && result.runId !== undefined) {
        input.alert(
          BOT_ROOM_POST_WARNING_TITLE,
          roomPostWarningCopy(result.runId, result.postError),
        );
      }
      return true;
    },
  });
  return { sent, pendingKey: sent ? null : pending };
}
