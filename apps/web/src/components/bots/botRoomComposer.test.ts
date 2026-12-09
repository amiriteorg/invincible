import { ThreadId, type BotsListResult } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  resolveKeeperlessRoomRoute,
  sendKeeperlessRoomDraft,
  validateBotRoomMessage,
} from "./botRoomComposer";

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
  it("routes keeper-less rooms by stable threadId even when renamed/unpinned, and refuses regular fallback while loading or errored", () => {
    // Stable threadId matches regardless of thread title or pin state.
    expect(
      resolveKeeperlessRoomRoute({
        lookupActive: true,
        threadId: "bot-room:1",
        data: keeperlessRoomList,
        isPending: false,
        error: null,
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
        isPending: false,
        error: null,
      }),
    ).toEqual({ kind: "regular" });

    // Cold open pending or errored lookup never silently selects regular message.dispatch.
    expect(
      resolveKeeperlessRoomRoute({
        lookupActive: true,
        threadId: "bot-room:1",
        data: null,
        isPending: true,
        error: null,
      }),
    ).toEqual({ kind: "pending" });
    expect(
      resolveKeeperlessRoomRoute({
        lookupActive: true,
        threadId: "bot-room:1",
        data: null,
        isPending: false,
        error: "network timeout",
      }),
    ).toEqual({ kind: "error", message: "network timeout" });

    // Inactive lookup (workflows off) goes straight to regular dispatch.
    expect(
      resolveKeeperlessRoomRoute({
        lookupActive: false,
        threadId: "ordinary-thread",
        data: null,
        isPending: false,
        error: null,
      }),
    ).toEqual({ kind: "regular" });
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

  it("clears draft before awaiting send so text typed in flight is preserved, and restores on failure only when still empty", async () => {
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

    // Failed send does NOT overwrite new text typed during the failing request.
    let overwrittenDraft = "@docs failed send";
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
      send: async () => {
        overwrittenDraft = "@docs newer text";
        return false;
      },
    });
    expect(okTyped).toBe(false);
    expect(overwrittenDraft).toBe("@docs newer text");
  });
});
