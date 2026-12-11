/* oxlint-disable t3code/no-untranslated-copy -- the fork's Bots UI stays English until its words join the catalogs (FORK.md) */
import {
  botRoomFailedKeepDraftCopy,
  botRoomNonTextWarning,
  botRoomPostWarningTitle,
  botRoomRejectedTitle,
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
}): Promise<{ readonly sent: boolean; readonly pendingKey: PendingRoomSendKey | null }> {
  if (input.hasNonText) {
    input.alert(botRoomNonTextWarning().title, botRoomNonTextWarning().description);
    return { sent: false, pendingKey: input.pendingKey };
  }
  const validated = validateBotRoomMessage(input.draftText);
  if (!validated.ok) {
    input.alert(botRoomRejectedTitle(), validated.reason);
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
        botRoomFailedKeepDraftCopy().title,
        `Your new draft was kept. The failed message was: ${failed.prompt}`,
      ),
    send: async (trimmed, idempotencyKey) => {
      const result = await input.send(trimmed, idempotencyKey);
      if (!result.ok) {
        input.alert(botRoomRejectedTitle(), result.error);
        return false;
      }
      if (result.postError !== undefined && result.runId !== undefined) {
        input.alert(botRoomPostWarningTitle(), roomPostWarningCopy(result.runId, result.postError));
      }
      return true;
    },
  });
  return { sent, pendingKey: sent ? null : pending };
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
