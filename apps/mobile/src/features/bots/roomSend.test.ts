import { describe, expect, it } from "vite-plus/test";

import { sendToKeeperlessRoom } from "./roomSend";

const ports = (overrides: Partial<Parameters<typeof sendToKeeperlessRoom>[0]> = {}) => {
  const log: Array<string> = [];
  let draft = overrides.draftText ?? "@docs check the setup";
  const input: Parameters<typeof sendToKeeperlessRoom>[0] = {
    draftText: draft,
    hasNonText: false,
    pendingKey: null,
    threadId: "bot-room:1",
    makeKey: () => "room-key-1",
    readDraft: () => draft,
    setDraft: (text) => {
      draft = text;
      log.push(`draft:${text}`);
    },
    send: async (text, key) => {
      log.push(`send:${text}:${key}`);
      return { ok: true };
    },
    alert: (title, detail) => log.push(`alert:${title}:${detail}`),
    ...overrides,
  };
  return { input, log, draft: () => draft };
};

describe("a keeper-less room's send from the phone", () => {
  it("sends the text to the room's bots, clearing the draft, under one key per message", async () => {
    const { input, log, draft } = ports();
    const outcome = await sendToKeeperlessRoom(input);
    expect(outcome.sent).toBe(true);
    expect(outcome.pendingKey).toBeNull();
    expect(log).toEqual(["draft:", "send:@docs check the setup:room-key-1"]);
    expect(draft()).toBe("");
  });

  it("refuses attachments or context, keeping the draft, as bots.send takes text only", async () => {
    const { input, log } = ports({ hasNonText: true });
    const outcome = await sendToKeeperlessRoom(input);
    expect(outcome.sent).toBe(false);
    expect(log).toEqual([
      "alert:Bot room messages are text-only:Remove attachments or context, then send your message to the room.",
    ]);
  });

  it("refuses a message the room can't take, keeping the draft", async () => {
    const { input, log } = ports({ draftText: "[bot report] done" });
    const outcome = await sendToKeeperlessRoom(input);
    expect(outcome.sent).toBe(false);
    expect(log).toEqual([
      'alert:Message not sent to bot room:Room messages cannot start with "[bot report".',
    ]);
  });

  it("puts a failed message back when the draft is still empty, and keeps its key for the retry", async () => {
    const { input, log, draft } = ports({
      send: async () => ({ ok: false, error: "server unreachable" }),
    });
    const outcome = await sendToKeeperlessRoom(input);
    expect(outcome.sent).toBe(false);
    expect(outcome.pendingKey).toEqual({
      threadId: "bot-room:1",
      text: "@docs check the setup",
      key: "room-key-1",
    });
    expect(draft()).toBe("@docs check the setup");
    expect(log).toContain("alert:Message not sent to bot room:server unreachable");
  });

  it("keeps a newer draft typed during the send, and shows the failed text to copy", async () => {
    let draftNow = "@docs check the setup";
    const { input, log } = ports({
      readDraft: () => draftNow,
      setDraft: (text) => {
        draftNow = text;
      },
      send: async () => {
        draftNow = "@tests newer";
        return { ok: false, error: "timeout" };
      },
    });
    await sendToKeeperlessRoom(input);
    expect(draftNow).toBe("@tests newer");
    expect(log).toContain(
      "alert:Message not sent:Your new draft was kept. The failed message was: @docs check the setup",
    );
  });

  it("warns when the run started but its message didn't reach the room", async () => {
    const { input, log } = ports({
      send: async () => ({ ok: true, postError: "room thread locked", runId: "run-1" }),
    });
    const outcome = await sendToKeeperlessRoom(input);
    expect(outcome.sent).toBe(true);
    expect(log).toContain(
      "alert:Room message started, but thread post failed:Room run run-1 started, but posting to the room thread failed: room thread locked",
    );
  });
});
