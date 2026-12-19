import { describe, expect, it } from "vite-plus/test";

import { runSpend, threadSpend, turnCount } from "./threadSpend.ts";

describe("threadSpend", () => {
  it("shows an exact cost as it is", () => {
    expect(threadSpend({ turns: 2, costUsd: 1.5, pricedUsd: 1.5 }, "en-US")).toEqual({
      text: "$1.50",
      estimate: false,
    });
  });

  it("keeps a fraction of a cent readable", () => {
    expect(threadSpend({ turns: 2, costUsd: 0.0042, pricedUsd: 0.0042 }, "en-US")?.text).toBe(
      "$0.0042",
    );
  });

  it("marks what it could price as an estimate when the total is unknown", () => {
    expect(threadSpend({ turns: 2, costUsd: null, pricedUsd: 0.31 }, "en-US")).toEqual({
      text: "$0.31",
      estimate: true,
    });
  });

  it("shows nothing before any turn or priced work, but a turn's exact $0 is still a cost", () => {
    expect(threadSpend(null)).toBeNull();
    expect(threadSpend({ turns: 0, costUsd: 0, pricedUsd: 0 })).toBeNull();
    expect(threadSpend({ turns: 2, costUsd: null, pricedUsd: 0 })).toBeNull();
    expect(threadSpend({ turns: 1, costUsd: 0, pricedUsd: 0 }, "en-US")?.text).toBe("$0.00");
  });

  it("counts one turn in the singular", () => {
    expect(turnCount(1, "en-US")).toBe("1 turn");
    expect(turnCount(1200, "en-US")).toBe("1,200 turns");
  });
});

describe("runSpend", () => {
  const usage = (costUsd: number | null, pricedUsd: number) => ({
    turns: 3,
    inputTokens: 0,
    cachedInputTokens: 0,
    cacheCreationTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    incompleteTurns: 0,
    costUsd,
    pricedUsd,
    unpricedTokens: 0,
  });

  it("says what a run's threads cost together", () => {
    expect(runSpend({ usage: usage(0.04, 0.04), threads: 1, unreadThreads: 0 }, "en-US")).toEqual({
      text: "$0.04",
      estimate: false,
      summary: "$0.04 at API list prices across 1 thread, 3 turns",
      unread: null,
    });
  });

  it("calls a total short of a thread it couldn't read an estimate, and says so", () => {
    const spent = runSpend({ usage: usage(null, 0.04), threads: 3, unreadThreads: 2 }, "en-US");
    expect(spent?.summary).toBe("About $0.04 at API list prices across 3 threads, 3 turns");
    expect(spent?.unread).toBe("2 threads couldn't be read, so the total is short");
  });

  it("shows nothing before the run's steps have done priced work", () => {
    expect(runSpend(null)).toBeNull();
    expect(
      runSpend({ usage: { ...usage(0, 0), turns: 0 }, threads: 0, unreadThreads: 0 }),
    ).toBeNull();
  });
});
