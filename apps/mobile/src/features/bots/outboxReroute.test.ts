import { describe, expect, it } from "vite-plus/test";
import { KEEPERLESS_ROOM_GUARD_MESSAGE } from "@t3tools/contracts/bots";

import { rerouteRejectedQueuedMessage } from "./outboxReroute";

const guard = new Error(KEEPERLESS_ROOM_GUARD_MESSAGE);

const run = (overrides: Partial<Parameters<typeof rerouteRejectedQueuedMessage>[0]> = {}) => {
  const sent: Array<string> = [];
  const input: Parameters<typeof rerouteRejectedQueuedMessage>[0] = {
    error: guard,
    text: "  @docs check the setup ",
    hasNonText: false,
    messageId: "msg-1",
    send: async (text, key) => {
      sent.push(`${text}:${key}`);
      return { ok: true };
    },
    ...overrides,
  };
  return { sent, outcome: rerouteRejectedQueuedMessage(input) };
};

describe("a queued message the server refuses for a keeper-less room", () => {
  it("leaves every other refusal to the outbox", async () => {
    const { sent, outcome } = run({ error: new Error("Provider unavailable") });
    expect(await outcome).toEqual({ kind: "not_keeperless" });
    expect(sent).toEqual([]);
  });

  it("goes to the room's bots once, under a key that is the message's own on every attempt", async () => {
    const first = run();
    expect(await first.outcome).toEqual({ kind: "rerouted" });
    const again = run();
    await again.outcome;
    expect([...first.sent, ...again.sent]).toEqual([
      "@docs check the setup:room-msg-1",
      "@docs check the setup:room-msg-1",
    ]);
  });

  it("hands back attachments or context with why, sending nothing", async () => {
    const { sent, outcome } = run({ hasNonText: true });
    expect(await outcome).toEqual({
      kind: "restore",
      message: "Remove attachments or context, then send your message to the room.",
    });
    expect(sent).toEqual([]);
  });

  it("hands back a message the room can't take, or one bots.send refused", async () => {
    expect(await run({ text: "[bot report] done" }).outcome).toEqual({
      kind: "restore",
      message: 'Room messages cannot start with "[bot report".',
    });
    expect(
      await run({ send: async () => ({ ok: false, error: "server unreachable" }) }).outcome,
    ).toEqual({ kind: "restore", message: "server unreachable" });
  });

  it("says when the run started but its post to the room failed", async () => {
    expect(
      await run({ send: async () => ({ ok: true, runId: "run-1", postError: "locked" }) }).outcome,
    ).toEqual({
      kind: "rerouted",
      warning: "Room run run-1 started, but posting to the room thread failed: locked",
    });
  });
});
