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
  type KeeperlessRoomRoute,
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
}): Promise<{
  readonly sent: boolean;
  readonly pendingKey: PendingRoomSendKey | null;
  readonly runId?: string;
  readonly postFailed?: true;
}> {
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
  let runId: string | undefined;
  let postFailed = false;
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
      runId = result.runId;
      if (result.postError !== undefined && result.runId !== undefined) {
        postFailed = true;
        warnIfRoomPostFailed(
          { runId: result.runId, posted: false, postError: result.postError },
          input.alert,
        );
      }
      return true;
    },
  });
  return {
    sent,
    pendingKey: sent ? null : pending,
    ...(sent && runId !== undefined ? { runId } : {}),
    ...(sent && postFailed ? { postFailed: true as const } : {}),
  };
}

/** A room send whose run started but whose post didn't reach the room thread says so, as the web's Bots panel does. */
export function warnIfRoomPostFailed(
  sent: { readonly runId: string; readonly posted?: boolean; readonly postError?: string },
  alert: (title: string, detail: string) => void,
): void {
  if (sent.posted === false && sent.postError !== undefined) {
    alert(BOT_ROOM_POST_WARNING_TITLE, roomPostWarningCopy(sent.runId, sent.postError));
  }
}

/** The project root a composer send goes to as a room message, or null for an ordinary send. */
export function keeperlessRoomProject(
  route: KeeperlessRoomRoute,
  project: { readonly workspaceRoot: string } | null,
): string | null {
  return route.kind === "keeperless" && project !== null ? project.workspaceRoot : null;
}

/** Whether a draft carries more than text, which `bots.send` can't take. */
export function draftHasNonText(draft: {
  readonly attachments: ReadonlyArray<unknown>;
  readonly context?: unknown;
}): boolean {
  return draft.attachments.length > 0 || draft.context !== undefined;
}
