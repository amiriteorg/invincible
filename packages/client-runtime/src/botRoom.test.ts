import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type BotsListResult, KEEPERLESS_ROOM_GUARD_MESSAGE } from "@t3tools/contracts/bots";
import { parseWorkflowRunHref } from "@t3tools/shared/workflowRunLinks";
import { describe, expect, it } from "vite-plus/test";

import {
  isKeeperlessRoomRejectionError,
  keeperlessSendBlocked,
  readableRoomMessage,
  rerouteRejectedKeeperlessSend,
  resolveKeeperlessRoomRoute,
  resolvePendingRoomSendKey,
  roomPostWarningCopy,
  sendHasNonPromptContent,
  sendKeeperlessRoomDraft,
  validateBotRoomMessage,
  type PendingRoomSendKey,
} from "./botRoom.ts";

const keeperlessRoomList: BotsListResult = {
  project: "/repos/web",
  projectTag: "project:111122223333",
  workflowsEnabled: true,
  botWorkflowRegistered: true,
  roomWorkflowRegistered: true,
  room: { threadId: ThreadId.make("bot-room:1"), keeper: false },
  roomClaimedBy: null,
  day: "2026-12-09",
  bots: [],
};

describe("botRoomComposer", () => {
  it("routes to bots.send only when bots.list loaded a keeper-less room; pending, errored, or absent lookups take regular dispatch", () => {
    // Loaded keeper-less room routes straight to bots.send regardless of thread title/pin.
    expect(
      resolveKeeperlessRoomRoute({
        lookupActive: true,
        threadId: "bot-room:1",
        data: keeperlessRoomList,
      }),
    ).toEqual({ kind: "keeperless" });

    // Keeper room or unrelated thread takes regular dispatch.
    expect(
      resolveKeeperlessRoomRoute({
        lookupActive: true,
        threadId: "bot-room:1",
        data: {
          ...keeperlessRoomList,
          room: { threadId: ThreadId.make("bot-room:1"), keeper: true },
        },
      }),
    ).toEqual({ kind: "regular" });

    // Pending lookup, errored lookup, or older server without bots.list NEVER blocks normal chat sends.
    expect(
      resolveKeeperlessRoomRoute({
        lookupActive: true,
        threadId: "ordinary-thread",
        data: null,
      }),
    ).toEqual({ kind: "regular" });
    expect(
      resolveKeeperlessRoomRoute({
        lookupActive: false,
        threadId: "ordinary-thread",
        data: null,
      }),
    ).toEqual({ kind: "regular" });
  });

  it("detects server keeper-less room rejections and re-routes one message once to bots.send", async () => {
    expect(isKeeperlessRoomRejectionError(new Error(KEEPERLESS_ROOM_GUARD_MESSAGE))).toBe(true);
    expect(
      isKeeperlessRoomRejectionError({
        message: `Dispatch failed: ${KEEPERLESS_ROOM_GUARD_MESSAGE}`,
      }),
    ).toBe(true);
    expect(isKeeperlessRoomRejectionError(new Error("Network timeout"))).toBe(false);
    expect(isKeeperlessRoomRejectionError(null)).toBe(false);

    // Unrelated error never calls bots.send.
    const reroutedTexts: Array<string> = [];
    expect(
      await rerouteRejectedKeeperlessSend({
        error: new Error("Network timeout"),
        hasNonPromptContent: false,
        draftText: "@docs check setup",
        sendToBotRoom: async (trimmed) => {
          reroutedTexts.push(trimmed);
          return true;
        },
        onRejectedNonText: () => {
          throw new Error("should not call onRejectedNonText");
        },
        onInvalidText: () => {
          throw new Error("should not call onInvalidText");
        },
      }),
    ).toBe("not_keeperless");
    expect(reroutedTexts).toEqual([]);

    // Keeper-less room rejection re-routes the same trimmed message once to bots.send.
    expect(
      await rerouteRejectedKeeperlessSend({
        error: new Error(KEEPERLESS_ROOM_GUARD_MESSAGE),
        hasNonPromptContent: false,
        draftText: "  @docs check setup  ",
        sendToBotRoom: async (trimmed) => {
          reroutedTexts.push(trimmed);
          return true;
        },
        onRejectedNonText: () => {
          throw new Error("should not call onRejectedNonText");
        },
        onInvalidText: () => {
          throw new Error("should not call onInvalidText");
        },
      }),
    ).toBe("rerouted");
    expect(reroutedTexts).toEqual(["@docs check setup"]);

    // If the one-shot bots.send fails, it reports "failed" without looping.
    let failAttempts = 0;
    expect(
      await rerouteRejectedKeeperlessSend({
        error: new Error(KEEPERLESS_ROOM_GUARD_MESSAGE),
        hasNonPromptContent: false,
        draftText: "@docs retry once",
        sendToBotRoom: async () => {
          failAttempts += 1;
          return false;
        },
        onRejectedNonText: () => {},
        onInvalidText: () => {},
      }),
    ).toBe("failed");
    expect(failAttempts).toBe(1);

    // Attachments are blocked cleanly instead of sending stripped text.
    let nonTextWarned = false;
    expect(
      await rerouteRejectedKeeperlessSend({
        error: new Error(KEEPERLESS_ROOM_GUARD_MESSAGE),
        hasNonPromptContent: true,
        draftText: "@docs with image",
        sendToBotRoom: async () => {
          throw new Error("must not call bots.send with attachments");
        },
        onRejectedNonText: () => {
          nonTextWarned = true;
        },
        onInvalidText: () => {},
      }),
    ).toBe("blocked");
    expect(nonTextWarned).toBe(true);
  });

  it("refuses a room send while an image is still preparing, and clears the thread error after one that went through", async () => {
    // CodeRabbit r4866666167: a pasted image still being prepared isn't an attachment yet, but would be dropped.
    expect(
      keeperlessSendBlocked({
        directAnnotation: null,
        draftHasNonPromptContent: false,
        preparingImages: 1,
      }),
    ).toBe(true);
    expect(
      keeperlessSendBlocked({
        directAnnotation: null,
        draftHasNonPromptContent: false,
        preparingImages: 0,
      }),
    ).toBe(false);
    // CodeRabbit r4866666161: a send that goes through clears an earlier failure's thread error.
    let cleared = 0;
    const ok = await sendKeeperlessRoomDraft({
      promptAtSend: "@docs again",
      idempotencyKey: "room-key-ok",
      clearDraft: () => {},
      readCurrentDraft: () => "",
      restoreDraft: () => {},
      send: async () => true,
      onSent: () => {
        cleared += 1;
      },
    });
    expect(ok).toBe(true);
    expect(cleared).toBe(1);
  });

  it("shows a room message's run as a link clients can open, and leaves other text alone", () => {
    const environmentId = EnvironmentId.make("mac 1&2");
    const read = (text: string) => readableRoomMessage(text, environmentId);
    const [said, link] = read("[bot report] @docs: Two\n\nlines. · /workflows?run=bot-run_1").split(
      /\n\n(?=\[View run\])/u,
    );
    expect(said).toBe("@docs: Two\n\nlines.");
    expect(parseWorkflowRunHref(/\((.*)\)$/u.exec(link!)![1]!)).toEqual({
      environmentId,
      runId: "bot-run_1",
    });
    for (const text of ["see /workflows?run=1 for more", "[bot report] is a tag", ""])
      expect(read(text)).toBe(text);
  });

  it("counts every structured part of a send as content bots.send can't deliver", () => {
    const empty = {
      directAnnotation: null,
      attachments: [],
      terminalContexts: [],
      previewAnnotations: [],
      reviewComments: [],
      threadContexts: [],
      environmentContexts: [],
    };
    expect(sendHasNonPromptContent(empty)).toBe(false);
    for (const field of [
      "attachments",
      "terminalContexts",
      "previewAnnotations",
      "reviewComments",
      "threadContexts",
      "environmentContexts",
    ] as const) {
      expect(sendHasNonPromptContent({ ...empty, [field]: [{}] }), field).toBe(true);
    }
    expect(sendHasNonPromptContent({ ...empty, directAnnotation: { id: "a" } })).toBe(true);
  });

  it("reuses one idempotency key per {threadId, text} across retries and rotates on new text or thread", () => {
    let seq = 0;
    const makeKey = () => `room-${++seq}`;
    let pending: PendingRoomSendKey | null = null;

    pending = resolvePendingRoomSendKey(pending, "bot-room:1", "@docs check", makeKey);
    expect(pending.key).toBe("room-1");

    // Retrying the same text in the same thread reuses the exact same key.
    const retried = resolvePendingRoomSendKey(pending, "bot-room:1", "@docs check", makeKey);
    expect(retried.key).toBe("room-1");

    // Different text or different thread mints a fresh key.
    const nextText = resolvePendingRoomSendKey(pending, "bot-room:1", "@docs other", makeKey);
    expect(nextText.key).toBe("room-2");
    const nextThread = resolvePendingRoomSendKey(pending, "bot-room:2", "@docs check", makeKey);
    expect(nextThread.key).toBe("room-3");
  });

  it("refuses NFKC/zero-width [bot report prefixes and over-limit messages", () => {
    expect(validateBotRoomMessage("\u200B[bot report] @docs: hi").ok).toBe(false);
    expect(validateBotRoomMessage("［bot report］ room: hi").ok).toBe(false);
    expect(validateBotRoomMessage("a".repeat(16_001)).ok).toBe(false);
    expect(validateBotRoomMessage("@docs check setup")).toEqual({
      ok: true,
      trimmed: "@docs check setup",
    });
  });

  it("preserves in-flight typing, restores draft on failure only when empty, and does not restore on partial post failure", async () => {
    let draft = "@docs first";
    let resolveSend!: (ok: boolean) => void;
    const sentCalls: Array<{ readonly text: string; readonly key: string }> = [];

    const inflight = sendKeeperlessRoomDraft({
      promptAtSend: draft,
      idempotencyKey: "room-key-1",
      clearDraft: () => {
        draft = "";
      },
      readCurrentDraft: () => draft,
      restoreDraft: (prompt) => {
        draft = prompt;
      },
      send: (trimmed, key) => {
        sentCalls.push({ text: trimmed, key });
        return new Promise<boolean>((resolve) => {
          resolveSend = resolve;
        });
      },
    });

    // Draft cleared immediately on send; user starts typing next message while request is pending.
    expect(draft).toBe("");
    draft = "@docs follow-up typed while sending";
    resolveSend(true);
    expect(await inflight).toBe(true);
    expect(draft).toBe("@docs follow-up typed while sending");
    expect(sentCalls).toEqual([{ text: "@docs first", key: "room-key-1" }]);

    // Failed send restores previous draft when composer is still empty.
    let failedDraft = "@docs retry me";
    const okEmpty = await sendKeeperlessRoomDraft({
      promptAtSend: failedDraft,
      idempotencyKey: "room-key-2",
      clearDraft: () => {
        failedDraft = "";
      },
      readCurrentDraft: () => failedDraft,
      restoreDraft: (prompt) => {
        failedDraft = prompt;
      },
      send: async () => false,
    });
    expect(okEmpty).toBe(false);
    expect(failedDraft).toBe("@docs retry me");

    // Failed send does NOT overwrite new text typed during the failing request, and reports recovery data.
    let overwrittenDraft = "@docs failed send";
    const recovered: Array<{ readonly prompt: string; readonly idempotencyKey: string }> = [];
    const okTyped = await sendKeeperlessRoomDraft({
      promptAtSend: overwrittenDraft,
      idempotencyKey: "room-key-3",
      clearDraft: () => {
        overwrittenDraft = "";
      },
      readCurrentDraft: () => overwrittenDraft,
      restoreDraft: (prompt) => {
        overwrittenDraft = prompt;
      },
      onFailedWithNewerDraft: (failed) => {
        recovered.push(failed);
      },
      send: async () => {
        overwrittenDraft = "@docs newer text";
        return false;
      },
    });
    expect(okTyped).toBe(false);
    expect(overwrittenDraft).toBe("@docs newer text");
    expect(recovered).toEqual([{ prompt: "@docs failed send", idempotencyKey: "room-key-3" }]);

    // Partial success warning names both runId and postError.
    const partialCopy = roomPostWarningCopy("room-run-9", "room thread locked");
    expect(partialCopy).toContain("room-run-9");
    expect(partialCopy).toContain("room thread locked");
  });
});
