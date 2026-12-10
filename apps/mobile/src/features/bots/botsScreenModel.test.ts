import { describe, expect, it } from "vite-plus/test";
import { ThreadId, type BotsListResult } from "@t3tools/contracts";

import { botsScreenState } from "./botsScreenModel";

const list: BotsListResult = {
  project: "/repos/web",
  projectTag: "project:abcdef012345",
  workflowsEnabled: true,
  botWorkflowRegistered: true,
  roomWorkflowRegistered: true,
  room: null,
  roomClaimedBy: null,
  day: "2026-12-10",
  bots: [],
};

describe("the Bots screen's state", () => {
  it("loads, then shows the list", () => {
    expect(botsScreenState({ data: null, error: null, isPending: true, canOperate: true })).toEqual(
      {
        kind: "loading",
      },
    );
    expect(
      botsScreenState({ data: list, error: null, isPending: false, canOperate: true }),
    ).toEqual({ kind: "ready", list, readOnly: false, roomCanOpen: true, canSend: false });
  });

  it("tells an older server, which has no bots.list, from an error worth retrying", () => {
    expect(
      botsScreenState({
        data: null,
        error: "Unknown request tag: bots.list",
        isPending: false,
        canOperate: true,
      }),
    ).toEqual({ kind: "unsupported" });
    expect(
      botsScreenState({
        data: null,
        error: "Server unreachable",
        isPending: false,
        canOperate: true,
      }),
    ).toEqual({ kind: "error", message: "Server unreachable" });
  });

  it("says why bots can't run: workflows off, or a path that isn't a project", () => {
    expect(
      botsScreenState({
        data: { ...list, workflowsEnabled: false },
        error: null,
        isPending: false,
        canOperate: true,
      }).kind,
    ).toBe("workflowsOff");
    expect(
      botsScreenState({
        data: { ...list, unregistered: "No project is registered at /repos/web." },
        error: null,
        isPending: false,
        canOperate: true,
      }),
    ).toEqual({ kind: "unregistered", message: "No project is registered at /repos/web." });
  });

  it("opens a room only with the room workflow and the right to operate; sends once one is open", () => {
    const open = { ...list, room: { threadId: ThreadId.make("bot-room:1"), keeper: false } };
    expect(
      botsScreenState({ data: open, error: null, isPending: false, canOperate: true }),
    ).toMatchObject({ roomCanOpen: false, canSend: true, readOnly: false });
    expect(
      botsScreenState({ data: open, error: null, isPending: false, canOperate: false }),
    ).toMatchObject({ canSend: false, readOnly: true });
    expect(
      botsScreenState({
        data: { ...list, roomWorkflowRegistered: false },
        error: null,
        isPending: false,
        canOperate: true,
      }),
    ).toMatchObject({ roomCanOpen: false });
    expect(
      botsScreenState({
        data: { ...list, roomClaimedBy: "rpc:other" },
        error: null,
        isPending: false,
        canOperate: true,
      }),
    ).toMatchObject({ roomCanOpen: false });
  });
});
