import { describe, expect, it } from "vite-plus/test";

import { attemptChanges, lastRunMs } from "./threadCompare.ts";

const tree = (insertions: number, deletions: number) => ({ files: [], insertions, deletions });

describe("attemptChanges", () => {
  it("reads the branch against its base when it has changes", () => {
    expect(
      attemptChanges({
        branchChanges: { baseRef: "main", insertions: 12, deletions: 3 },
        workingTree: tree(1, 0),
      }),
    ).toEqual({ insertions: 12, deletions: 3 });
  });

  it("reads uncommitted work when the branch has none of its own", () => {
    expect(
      attemptChanges({
        branchChanges: { baseRef: "main", insertions: 0, deletions: 0 },
        workingTree: tree(3, 1),
      }),
    ).toEqual({ insertions: 3, deletions: 1 });
  });

  it("is null before the status is read", () => {
    expect(attemptChanges(null)).toBeNull();
  });
});

describe("lastRunMs", () => {
  it("times a finished run and not one still going", () => {
    const run = {
      runId: "run" as never,
      status: "completed" as const,
      requestedAt: null,
      startedAt: "2026-12-19T10:00:00.000Z",
      assistantMessageId: null,
    };
    expect(lastRunMs({ latestRun: { ...run, completedAt: "2026-12-19T10:00:05.400Z" } })).toBe(
      5400,
    );
    expect(lastRunMs({ latestRun: { ...run, completedAt: null } })).toBeNull();
    expect(lastRunMs({ latestRun: null })).toBeNull();
  });
});
