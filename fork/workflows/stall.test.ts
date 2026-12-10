// Run: node --test fork/workflows/stall.test.ts
// The stall breaker's own logic (fork/workflows/lib/stall.mjs): what counts as progress, when a worker stops, the
// run's time, and the question a person is asked.
import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";

import {
  capOf,
  failingOf,
  freshStall,
  looked,
  noted,
  resumed,
  stallLine,
  stallQuestion,
  started,
} from "./lib/stall.mjs";

const HOUR = 3_600_000;
const open = { deadline: Number.POSITIVE_INFINITY, cap: 4 * HOUR, at: 0 };

// Turns taken one after another, each looked at on `tree` first; the reason the last look gives.
const walk = (record, trees, seen = []) => {
  let now = record;
  let why = null;
  for (const [index, tree] of trees.entries()) {
    if (seen[index] !== undefined) now = noted(now, seen[index]);
    ({ record: now, why } = looked(now, { ...open, tree }));
    if (why !== null) break;
    now = started(now);
  }
  return { record: now, why };
};

NodeTest.test("three turns without progress stop the fourth before it starts", () => {
  NodeAssert.equal(walk(freshStall(), ["base", "base", "base"]).why, null);
  const stopped = walk(freshStall(), ["base", "base", "base", "base"]);
  NodeAssert.equal(stopped.why, "no progress in 3 turns");
  NodeAssert.equal(stopped.record.turns, 3);
});

NodeTest.test("a tree the worker hasn't had is progress; going back to one it had is not", () => {
  NodeAssert.equal(walk(freshStall(), ["base", "a", "a", "b", "b", "b"]).why, null);
  NodeAssert.equal(walk(freshStall(), ["base", "a", "base", "a"]).why, null);
  NodeAssert.equal(
    walk(freshStall(), ["base", "a", "base", "a", "base"]).why,
    "no progress in 3 turns",
  );
  // A tree that can't be read is no progress.
  NodeAssert.equal(walk(freshStall(), ["base", null, null, null]).why, "no progress in 3 turns");
});

NodeTest.test(
  "a check that now passes, or another set failing, is progress; the same set is not",
  () => {
    const exit1 = { checks: ["exit 1"] };
    NodeAssert.equal(
      walk(freshStall(), ["t", "t", "t", "t"], [exit1, exit1, exit1, exit1]).why,
      "no progress in 3 turns",
    );
    // One failure fixed at a time, on the same tree: the set changes each turn, so it goes on.
    const fixing = [
      { checks: ["exit 2"] },
      { checks: ["exit 1"] },
      { ci: ["Lint", "Test"] },
      { ci: ["Test"] },
    ];
    NodeAssert.equal(walk(freshStall(), ["t", "t", "t", "t"], fixing).why, null);
    NodeAssert.equal(
      walk(freshStall(), ["t", "t", "t", "t"], [exit1, exit1, exit1, { checks: [] }]).why,
      null,
    );
    // A first reading is no change, even after turns without progress, and the order CI lists its checks in is none.
    const ci = [{ ci: ["Lint", "Test"] }, { ci: ["Test", "Lint"] }, {}, {}];
    NodeAssert.equal(walk(freshStall(), ["t", "t", "t", "t"], ci).why, "no progress in 3 turns");
    const late = [{}, {}, {}, { ci: ["Lint"] }];
    NodeAssert.equal(walk(freshStall(), ["t", "t", "t", "t"], late).why, "no progress in 3 turns");
  },
);

NodeTest.test(
  "a run past its deadline stops the next turn, and a person's go-on counts turns from none",
  () => {
    const record = started(freshStall());
    const past = looked(record, { tree: "t", at: 5 * HOUR, deadline: 4 * HOUR, cap: 4 * HOUR });
    NodeAssert.equal(past.why, "the run's time is up (4 hours)");
    NodeAssert.equal(
      looked(record, { tree: "t", at: 10, deadline: 10, cap: 60_000 }).why,
      "the run's time is up (1 minute)",
    );
    NodeAssert.equal(
      looked(record, { tree: "t", at: 9, deadline: 10, cap: 90 * 60_000 }).why,
      null,
    );
    const stopped = walk(freshStall(), ["t", "t", "t", "t"]);
    NodeAssert.equal(walk(resumed(stopped.record), ["t", "t", "t"]).why, null);
    NodeAssert.equal(
      walk(resumed(stopped.record), ["t", "t", "t", "t"]).why,
      "no progress in 3 turns",
    );
  },
);

NodeTest.test("the run's time is whole minutes from 1 to 1440, 240 when not given", () => {
  NodeAssert.equal(capOf({}), 4 * HOUR);
  NodeAssert.equal(capOf({ capMinutes: 90.7 }), 90 * 60_000);
  NodeAssert.equal(capOf({ capMinutes: 0 }), 60_000);
  NodeAssert.equal(capOf({ capMinutes: 5000 }), 24 * HOUR);
  NodeAssert.equal(capOf({ capMinutes: Number.NaN }), 4 * HOUR);
});

NodeTest.test(
  "what a run of checks failed: nothing when it passed, else its exit or its state",
  () => {
    NodeAssert.deepEqual(failingOf({ status: "passed", exit: 0 }), []);
    NodeAssert.deepEqual(failingOf({ status: "failed", exit: 1 }), ["exit 1"]);
    NodeAssert.deepEqual(failingOf({ status: "broken", exit: null }), ["broken"]);
  },
);

NodeTest.test("the question says where each worker stands and what the run has cost", () => {
  const line = stallLine({
    why: "no progress in 3 turns",
    turn: "ci/2/fix",
    head: "1a2b3c4d5e6f7a8b9c0d1a2b3c4d5e6f7a8b9c0d",
    failing: { checks: [], ci: ["Lint", "Test"] },
  });
  NodeAssert.equal(
    line,
    "no progress in 3 turns before ci/2/fix, at 1a2b3c4d5e, failing ci (Lint, Test)",
  );
  NodeAssert.equal(
    stallLine({ why: "the run's time is up (4 hours)", turn: "work", head: null, failing: {} }),
    "the run's time is up (4 hours) before work, at no commit",
  );
  NodeAssert.equal(
    stallQuestion(
      [`part ui: ${line}`, "part api: the run's time is up (4 hours) before fix, at 9f8e7d6c5b"],
      "$4.10",
    ),
    `Stalled: part ui: ${line}; part api: the run's time is up (4 hours) before fix, at 9f8e7d6c5b. It has cost $4.10. Go on, or give up?`,
  );
});
