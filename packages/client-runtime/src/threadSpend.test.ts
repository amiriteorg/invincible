import { describe, expect, it } from "vite-plus/test";

import { threadSpend, turnCount } from "./threadSpend.ts";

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
