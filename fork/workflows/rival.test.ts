// Run: node --test fork/workflows/rival.test.ts
// Who wins a contest between two changes and the project unchanged (fork/workflows/lib/rival.mjs). Every time here is
// made up; the last tests run the fixture's own patches (fork/research/fixture.mjs).
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import { asked, contest as fixtureContest, described, makeProject } from "../research/fixture.mjs";
import { runRound } from "../research/measure.mjs";
import { openRun, POLICIES } from "./lib/evidence.mjs";
import { confirm, judge as judged, nearestRank, observe, roundOrder } from "./lib/rival.mjs";

const policy = POLICIES["pilot-v1"];
const MIB = 1024 * 1024;

// A tie in score, twelve results of which ten are compared, fewer than ten, and none.
const expected = [
  { query: "tie", ids: ["d1", "d2", "d3"] },
  { query: "many", ids: Array.from({ length: 12 }, (_, index) => `m${index}`) },
  { query: "one", ids: ["d9"] },
  { query: "none", ids: [] },
];
type Answer = { query: string; ids: unknown; us: unknown };
const right = (us: number): Array<Answer> =>
  expected.map(({ query, ids }) => ({ query, ids: [...ids], us }));

/** Five rounds at `ms` (or one each) and `mib`, two passes a round, answered as `answers` has it. */
const timed = (
  ms: number | ReadonlyArray<number>,
  mib: number,
  answers: (us: number) => Array<Answer> = right,
) =>
  Array.from({ length: 5 }, (_, round) => {
    const us = Math.round((typeof ms === "number" ? ms : (ms[round] ?? 0)) * 1000);
    return {
      passes: [{ answers: answers(us) }, { answers: answers(us) }],
      peakRssBytes: Math.round(mib * MIB),
    } as { passes: Array<{ answers: Array<Answer> }>; peakRssBytes: number } | null;
  });
type Rounds = ReturnType<typeof timed>;

const passed = [{ name: "native", status: "passed" }];
const contest = (
  { baseline = timed(100, 100), A, B }: { baseline?: Rounds; A: Rounds; B: Rounds },
  contestants: Record<string, object> = {},
) => ({
  policy,
  edits: ["search.mjs"],
  expected,
  contestants: {
    baseline: { changedPaths: [], checks: passed, ...contestants.baseline },
    A: { changedPaths: ["search.mjs"], checks: passed, ...contestants.A },
    B: { changedPaths: ["search.mjs"], checks: passed, ...contestants.B },
  },
  rounds: baseline.map((one, index) => ({ baseline: one, A: A[index], B: B[index] })),
});
/** The judge, on each round as it is observed. */
const judge = ({ expected: right, rounds, ...asked }: ReturnType<typeof contest>) =>
  judged({
    ...asked,
    rounds: rounds.map((round) =>
      Object.fromEntries(
        Object.entries(round).map(([slot, one]) => [
          slot,
          observe(right, one, policy.resultsCompared),
        ]),
      ),
    ),
  });
const answered = (query: string, ids: unknown) => (us: number) =>
  right(us).map((one) => (one.query === query ? { ...one, ids } : one));
const gatesOf = (verdict: { failedGates: ReadonlyArray<{ slot: string; gate: string }> }) =>
  verdict.failedGates.map(({ slot, gate }) => `${slot} ${gate}`);
const outcome = (verdict: { winner: string; standing: string }) => [
  verdict.winner,
  verdict.standing,
];

NodeTest.test("the acceptance vectors: a baseline of 100 ms and 100 MiB", async (t) => {
  await t.test("A is fastest and drops two hits, B is right: A is out, B wins for now", () => {
    const verdict = judge(
      contest({ A: timed(64, 100, answered("tie", ["d1"])), B: timed(82, 103) }),
    );
    NodeAssert.deepEqual(outcome(verdict), ["B", "provisional"]);
    NodeAssert.deepEqual(gatesOf(verdict), ["A count_changed"]);
  });
  await t.test("A gains 15% in four rounds at 105 MiB, B 10%: A wins for now", () => {
    const verdict = judge(contest({ A: timed([85, 85, 99, 85, 85], 105), B: timed(90, 100) }));
    NodeAssert.deepEqual(outcome(verdict), ["A", "provisional"]);
    NodeAssert.deepEqual(gatesOf(verdict), ["B not_faster"]);
  });
  await t.test("A at 84 ms and B at 81 ms are a tie", () => {
    const verdict = judge(contest({ A: timed(84, 100), B: timed(81, 100) }));
    NodeAssert.deepEqual(outcome(verdict), ["tie", "final"]);
  });
  await t.test("A is fast at 106 MiB, B gains 5%: the baseline stays", () => {
    const verdict = judge(contest({ A: timed(80, 106), B: timed(95, 100) }));
    NodeAssert.deepEqual(outcome(verdict), ["baseline", "final"]);
    NodeAssert.deepEqual(gatesOf(verdict), ["A memory_over", "B not_faster"]);
  });
  await t.test(
    "a round that didn't finish, or a baseline failing its own checks: no verdict",
    () => {
      const cut = timed(60, 100);
      cut[3] = null;
      const unfinished = judge(contest({ A: cut, B: timed(82, 100) }));
      NodeAssert.deepEqual(outcome(unfinished), ["inconclusive", "final"]);
      NodeAssert.deepEqual(gatesOf(unfinished), ["A round_incomplete"]);
      const broken = judge(
        contest(
          { A: timed(60, 100), B: timed(82, 100) },
          { baseline: { checks: [{ name: "native", status: "failed" }] } },
        ),
      );
      NodeAssert.deepEqual(outcome(broken), ["inconclusive", "final"]);
      NodeAssert.deepEqual(gatesOf(broken), ["baseline checks_failed"]);
    },
  );
});

NodeTest.test("a candidate that is wrong is out, however fast, and the other can still win", () => {
  const swapped = ["d2", "d1", "d3"];
  const many = expected[1]?.ids ?? [];
  const wrong: ReadonlyArray<readonly [string, (us: number) => Array<Answer>]> = [
    ["query_missing", (us) => right(us).slice(1)],
    ["query_missing", (us) => right(us).map((one, i) => (i === 0 ? { ...one, ids: null } : one))],
    ["query_repeated", (us) => [...right(us), ...right(us).slice(0, 1)]],
    ["query_unexpected", (us) => [...right(us), { query: "other", ids: [], us }]],
    ["order_changed", answered("tie", swapped)],
    ["ids_changed", answered("one", ["d8"])],
    ["ids_changed", answered("tie", ["d1", "d1", "d3"])],
    ["count_changed", answered("none", ["d1"])],
    ["count_changed", answered("many", many.slice(0, 10))],
    ["output_invalid", answered("one", "d9")],
    ["output_invalid", answered("one", [9])],
  ];
  for (const [gate, answers] of wrong) {
    const verdict = judge(contest({ A: timed(10, 50, answers), B: timed(82, 100) }));
    NodeAssert.deepEqual(
      [outcome(verdict), gatesOf(verdict)],
      [["B", "provisional"], [`A ${gate}`]],
    );
  }
  // Wrong in one pass of ten is wrong.
  const once = timed(10, 50);
  once[4]?.passes[1]?.answers.pop();
  NodeAssert.equal(judge(contest({ A: once, B: timed(82, 100) })).winner, "B");
  // Beyond the ten that are compared, only how many there are counts.
  const beyond = answered("many", [...many.slice(0, 10), "x", "y"]);
  NodeAssert.equal(judge(contest({ A: timed(60, 100, beyond), B: timed(82, 100) })).winner, "A");
});

NodeTest.test("a candidate's checks and the files it changed count before its speed", () => {
  const rounds = { A: timed(60, 100), B: timed(82, 100) };
  const out = (A: object) => {
    const verdict = judge(contest(rounds, { A }));
    return [verdict.winner, ...gatesOf(verdict)];
  };
  NodeAssert.deepEqual(out({ checks: [{ name: "native", status: "failed" }] }), [
    "B",
    "A checks_failed",
  ]);
  NodeAssert.deepEqual(out({ changedPaths: ["search.mjs", "search.test.mjs"] }), [
    "B",
    "A path_forbidden",
  ]);
  // Checks that couldn't run say nothing about the candidate, so there's nobody to call the winner.
  NodeAssert.deepEqual(out({ checks: [{ name: "native", status: "broken" }] }), [
    "inconclusive",
    "A checks_broken",
  ]);
  NodeAssert.deepEqual(out({ checks: [] }), ["inconclusive", "A checks_broken"]);
});

NodeTest.test("no win stands on a baseline that is wrong, unfinished or unsteady", () => {
  const fast = { A: timed(60, 100), B: timed(82, 100) };
  const of = (baseline: Rounds) => {
    const verdict = judge(contest({ baseline, ...fast }));
    return [verdict.winner, verdict.reasons, gatesOf(verdict)];
  };
  NodeAssert.deepEqual(of(timed(100, 100, answered("one", ["d8"]))), [
    "inconclusive",
    ["baseline_invalid"],
    ["baseline ids_changed"],
  ]);
  const cut = timed(100, 100);
  cut[0] = null;
  NodeAssert.deepEqual(of(cut)[0], "inconclusive");
  // (max - min) / median: 5% is steady, more isn't.
  NodeAssert.equal(of(timed([100, 105, 100, 100, 100], 100))[0], "A");
  NodeAssert.deepEqual(of(timed([100, 105.001, 100, 100, 100], 100)), [
    "inconclusive",
    ["baseline_unsteady"],
    ["baseline unsteady"],
  ]);
});

NodeTest.test(
  "a time or size that can't be divided by, or a pass too few, is no measurement",
  () => {
    const B = timed(82, 100);
    for (const us of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, 1.5, null, "82000"]) {
      const answers = () => right(1).map((one) => ({ ...one, us }));
      NodeAssert.equal(judge(contest({ A: timed(60, 100, answers), B })).winner, "inconclusive");
      const baseline = timed(100, 100, answers);
      NodeAssert.equal(judge(contest({ baseline, A: timed(60, 100), B })).winner, "inconclusive");
    }
    NodeAssert.equal(judge(contest({ A: timed(60, 0), B })).winner, "inconclusive");
    const fewer = timed(60, 100);
    fewer[2]?.passes.pop();
    NodeAssert.equal(judge(contest({ A: fewer, B })).winner, "inconclusive");
    const four = contest({ A: timed(60, 100), B });
    NodeAssert.equal(judge({ ...four, rounds: four.rounds.slice(1) }).winner, "inconclusive");
    NodeAssert.equal(judge({ ...four, expected: [] }).winner, "inconclusive");
    // A candidate already out needs no whole set of rounds for the other to win.
    const wrong = timed(10, 50, answered("one", []));
    wrong[4] = null;
    NodeAssert.equal(judge(contest({ A: wrong, B })).winner, "B");
  },
);

NodeTest.test("each limit holds at its edge, unrounded", () => {
  const B = timed(100, 100);
  const winner = (ms: number | ReadonlyArray<number>, mib: number) =>
    judge(contest({ A: timed(ms, mib), B })).winner;
  NodeAssert.equal(winner(85, 105), "A");
  NodeAssert.equal(winner(85.001, 100), "baseline");
  NodeAssert.equal(winner([85, 85, 85, 100, 100], 100), "baseline");
  NodeAssert.equal(winner(85, 105 + 1 / MIB), "baseline");
  // Each round is held against its own baseline, not the first: 88 is 15% under 104, not under 100.
  const warmer = timed([100, 104, 104, 104, 104], 100);
  NodeAssert.equal(judge(contest({ baseline: warmer, A: timed(88, 100), B })).winner, "A");
  // Memory is held to in every round, not on the whole.
  const spike = timed(60, 100);
  if (spike[1]) spike[1].peakRssBytes = 106 * MIB;
  NodeAssert.equal(judge(contest({ A: spike, B })).winner, "baseline");
  // Between two that qualify: 5% of the slower one's median is a tie, more isn't.
  NodeAssert.equal(judge(contest({ A: timed(80, 100), B: timed(76, 100) })).winner, "tie");
  NodeAssert.equal(judge(contest({ A: timed(80, 100), B: timed(75.999, 100) })).winner, "B");
});

NodeTest.test("a slot's letter decides nothing", () => {
  const fast = timed(60, 100);
  const slow = timed(82, 100);
  NodeAssert.equal(judge(contest({ A: fast, B: slow })).winner, "A");
  NodeAssert.equal(judge(contest({ A: slow, B: fast })).winner, "B");
});

NodeTest.test("the 95th percentile is the nearest rank, a time that was measured", () => {
  const upTo = (n: number) => Array.from({ length: n }, (_, index) => n - index);
  NodeAssert.equal(nearestRank(upTo(100), 95), 95);
  NodeAssert.equal(nearestRank(upTo(20), 95), 19);
  NodeAssert.equal(nearestRank(upTo(21), 95), 20);
  NodeAssert.equal(nearestRank([7], 95), 7);
  NodeAssert.throws(() => nearestRank([], 95));
});

NodeTest.test("the order of a round comes from the seed, and no slot keeps a place", () => {
  const orders = [1, 2, 3, 4, 5].map((round) => roundOrder(41, round));
  NodeAssert.deepEqual(
    orders,
    [1, 2, 3, 4, 5].map((round) => roundOrder(41, round)),
  );
  NodeAssert.notDeepEqual(
    orders,
    [1, 2, 3, 4, 5].map((round) => roundOrder(42, round)),
  );
  for (const order of orders) NodeAssert.deepEqual(order.toSorted(), ["A", "B", "baseline"]);
  for (const place of [0, 1, 2]) {
    NodeAssert.equal(new Set(orders.map((order) => order[place])).size, 3);
  }
  // Each candidate is timed before and after the baseline, and right after each of the others.
  for (const slot of ["A", "B"]) {
    const before = orders.map((order) => order.indexOf(slot) < order.indexOf("baseline"));
    NodeAssert.equal(new Set(before).size, 2);
    const after = orders.map((order) => order[order.indexOf(slot) - 1]).filter(Boolean);
    NodeAssert.equal(new Set(after).size, 2);
  }
});

const digest = (letter: string) => `sha256:${letter.repeat(64)}`;
const finished = (winner: string, run: object = {}, change: object = {}) => ({
  synthetic: true,
  run: {
    runId: "first",
    parentId: null,
    inputDigest: digest("1"),
    baseCommit: "0".repeat(40),
    adapterVersion: "fixture-v1",
    policyDigest: digest("2"),
    seed: 41,
    state: "completed",
    ...run,
  },
  candidates: [
    { slot: "A", patchDigest: digest("a") },
    { slot: "B", patchDigest: digest("b") },
  ],
  measurements: ["baseline", "A", "B"].map((slot) => ({
    slot,
    candidateDigest: digest("c"),
    evaluatorDigest: digest("d"),
    corpusDigest: digest("e"),
  })),
  verdict: {
    winner,
    standing: winner === "A" || winner === "B" ? "provisional" : "final",
    reasons: ["faster"],
    failedGates: [],
  },
  ...change,
});

NodeTest.test("only a fresh rerun of the same contest that agrees makes a win stand", () => {
  const first = finished("B");
  const again = { runId: "second", parentId: "first" };
  const agreed = confirm(first, finished("B", again));
  NodeAssert.deepEqual([...outcome(agreed), agreed.rerunId], ["B", "reproduced", "second"]);

  // The rerun reverses it: neither is believed, and both records are as they were.
  const kept = structuredClone(first);
  const reversed = finished("A", again);
  const doubted = confirm(first, reversed);
  NodeAssert.deepEqual(
    [...outcome(doubted), doubted.rerunId, doubted.reasons],
    ["inconclusive", "final", "second", ["rerun_disagrees"]],
  );
  NodeAssert.deepEqual([first, reversed.verdict.winner], [kept, "A"]);
  for (const winner of ["tie", "baseline"]) {
    NodeAssert.equal(confirm(first, finished(winner, again)).winner, "inconclusive");
  }
  // A rerun that couldn't tell neither confirms nor reverses it.
  NodeAssert.deepEqual(outcome(confirm(first, finished("inconclusive", again))), [
    "B",
    "provisional",
  ]);
  const roundless = finished("inconclusive", again, { measurements: [] });
  NodeAssert.equal(confirm(first, roundless).standing, "provisional");

  const other = {
    measurements: first.measurements.map((one) => ({ ...one, corpusDigest: digest("f") })),
  };
  const patched = { candidates: [first.candidates[0], { slot: "B", patchDigest: digest("f") }] };
  for (const unlike of [
    finished("B"),
    finished("B", { ...again, parentId: null }),
    finished("B", { ...again, runId: "first" }),
    finished("B", { ...again, seed: 42 }),
    finished("B", { ...again, policyDigest: digest("9") }),
    finished("B", { ...again, baseCommit: "9".repeat(40) }),
    finished("B", { ...again, inputDigest: digest("9") }),
    finished("B", { ...again, state: "failed" }),
    finished("B", again, other),
    finished("inconclusive", again, other),
    finished("B", again, patched),
    finished("B", again, { synthetic: false }),
    finished("B", again, { measurements: [] }),
  ]) {
    NodeAssert.throws(() => confirm(first, unlike), /isn't a fresh rerun of/u);
  }

  // A tie or a baseline that stays is a decision as much as a win; no verdict is none.
  for (const winner of ["tie", "baseline"]) {
    const same = confirm(finished(winner), finished(winner, again));
    NodeAssert.deepEqual(outcome(same), [winner, "reproduced"]);
    NodeAssert.equal(confirm(finished(winner), finished("B", again)).winner, "inconclusive");
  }
  for (const none of [finished("inconclusive"), { ...first, verdict: null }]) {
    NodeAssert.throws(() => confirm(none, finished("B", again)), /no decision to check/u);
  }
});

const folder = (t: NodeTest.TestContext) => {
  const made = NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-rival-")));
  t.after(() => NodeFS.rmSync(made, { recursive: true, force: true }));
  return made;
};
const git = (cwd: string, ...args: ReadonlyArray<string>) =>
  NodeChildProcess.execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

NodeTest.test(
  "the fixture: the fast patch that skips queries passes its tests and loses",
  async (t) => {
    const out = folder(t);
    const done = await fixtureContest(out, { a: "skipped-query", b: "fast-correct" });
    const manifest = openRun(done.evidence);
    NodeAssert.deepEqual(manifest, done.manifest);
    NodeAssert.deepEqual(outcome(manifest.verdict), ["B", "provisional"]);
    NodeAssert.deepEqual(gatesOf(manifest.verdict), ["A query_missing"]);
    NodeAssert.deepEqual(manifest.candidates[0].checks, passed);
    NodeAssert.equal(manifest.synthetic, true);
    for (const line of described(done)) NodeAssert.match(line, /^\[synthetic\] /u);

    // Each candidate's commit comes back from the base and its saved patch.
    for (const { slot, headCommit } of manifest.candidates) {
      const again = NodePath.join(out, `again-${slot}`);
      git(out, "clone", "--quiet", NodePath.join(out, "project"), again);
      git(again, "apply", "--index", NodePath.join(done.evidence, "patches", `${slot}.patch`));
      const tree = git(NodePath.join(out, slot), "rev-parse", `${headCommit}^{tree}`);
      NodeAssert.equal(git(again, "write-tree"), tree);
    }
    // What it asked, and the answers it wanted, are in none of the run's files. An id stands alone there:
    // inside a digest, the same characters are chance.
    const files = NodeFS.readdirSync(done.evidence, { recursive: true, encoding: "utf8" })
      .map((name) => NodePath.join(done.evidence, name))
      .filter((path) => NodeFS.statSync(path).isFile());
    NodeAssert.ok(files.length > 7);
    for (const path of files)
      NodeAssert.doesNotMatch(NodeFS.readFileSync(path, "utf8"), /zephyr|\bd00\d\d\b/u);
  },
);

NodeTest.test(
  "the fixture: a patch no faster than the project doesn't win, and the project is the same each time",
  async (t) => {
    const out = folder(t);
    const { manifest } = await fixtureContest(out, { a: "equal-speed", b: "equal-speed" });
    NodeAssert.deepEqual(outcome(manifest.verdict), ["baseline", "final"]);
    NodeAssert.deepEqual(gatesOf(manifest.verdict), ["A not_faster", "B not_faster"]);
    const other = NodePath.join(out, "other");
    NodeAssert.equal(makeProject(other), manifest.run.baseCommit);
    NodeAssert.throws(() => makeProject(other), /isn't empty/u);
  },
);

NodeTest.test(
  "the fixture: a contestant that hangs, exits or can't start has no round, and none is left",
  async (t) => {
    const out = folder(t);
    const once = { warmUp: 0, passes: 1, timeoutMs: 1500 };
    const pid = NodePath.join(out, "pid");
    const note = `import * as fs from "node:fs"; fs.writeFileSync(${JSON.stringify(pid)}, String(process.pid));`;
    for (const [search, noted] of [
      [`${note} export const search = () => { for (;;) {} };`, true],
      [`${note} export const search = () => process.exit(0);`, true],
      ["export const other = 1;", false],
    ] as const) {
      NodeFS.writeFileSync(NodePath.join(out, "search.mjs"), search);
      NodeAssert.equal(await runRound(out, { ...asked(out), ...once }), null);
      if (!noted) continue;
      const left = Number(NodeFS.readFileSync(pid, "utf8"));
      // A killed process can take a moment to go.
      for (let i = 0; i < 100 && isAlive(left); i++) await new Promise((r) => setTimeout(r, 20));
      NodeAssert.equal(isAlive(left), false);
    }
  },
);

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
