// Run: node --test fork/fleet/measure.test.ts
// The fixture is a made-up run as the server prints one, and every text a receipt must not hold says "private".
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeTest from "node:test";
import * as NodeURL from "node:url";

import { foldReceipts, receiptsOf, report, stepsOf } from "./measure.mjs";
import { receiptProblems } from "./receipt.mjs";

const FIXTURE = NodeURL.fileURLToPath(new URL("fixtures/run.json", import.meta.url));
const fixture = JSON.parse(NodeFS.readFileSync(FIXTURE, "utf8"));
const BEGAN = Date.parse(fixture.run.startedAt);
const minute = (time: number | null) => (time === null ? null : (time - BEGAN) / 60_000);
const iso = (minutes: number | null) =>
  minutes === null ? null : new Date(BEGAN + minutes * 60_000).toISOString();

const told = (over = {}) =>
  receiptsOf({ ...fixture, machine: "protected", evidence: "run", ...over });
/** A step's row, in minutes from the run's start. */
const row = (name: string, from: number, to: number | null, over = {}) => ({
  name,
  kind: "step",
  status: to === null ? "running" : "completed",
  attempts: 1,
  detail: null,
  environmentId: null,
  result: null,
  startedAt: iso(from),
  endedAt: iso(to),
  ...over,
});
type Row = ReturnType<typeof row>;
/** The last line of a run's report: `to` is when it ended, in minutes, or null for one that goes on. */
const where = (to: number | null, steps: ReadonlyArray<Row>, run = {}) =>
  report(
    JSON.stringify({
      run: {
        ...fixture.run,
        status: to === null ? "running" : "completed",
        endedAt: iso(to),
        ...run,
      },
      steps,
    }),
  ).at(-1);
/** One attempt at one step, seen from `from` to `to`. */
const done = (stepId: string, from: number, to: number, over = {}) => ({
  ...told({ steps: [row(stepId, from, to)] })[0],
  ...over,
});

NodeTest.test("a run's rows become receipts, and what no row says stays unknown", () => {
  const receipts = told();
  NodeAssert.deepEqual(receipts.flatMap(receiptProblems), []);
  NodeAssert.deepEqual(
    receipts.map((one) => [
      `${one.stepId} ${one.attempt} on ${one.machineId}`,
      ...[one.queuedAt, one.startedAt, one.finishedAt].map(minute),
      one.reason ?? one.outcome,
    ]),
    [
      ["queue/nightly 1 on protected", 0, 10, 10, "completed"],
      ["plan 1 on protected", null, 10, 12, "completed"],
      ["work/2 1 on protected", null, 12, 20, "completed"],
      ["queue/builders 1 on protected", 12, 14, 14, "completed"],
      // A row has only its last attempt's times.
      ["work/1 1 on build", null, null, null, "retried"],
      ["work/1 2 on build", null, 30, 40, "completed"],
      ["lint 1 on protected", null, null, null, "retried"],
      ["lint 2 on protected", null, 42, 43, "completed"],
      ["step-c92afd4967f0 1 on protected", null, 43, 44, "step-failed"],
      // An hour until a person answered is waiting, not work.
      ["merge 1 on protected", 44, 104, 104, "completed"],
      ["report 1 on protected", null, 104, null, "end-not-seen"],
    ],
  );
  // A queue's name can be a step's too.
  const ids = told({ steps: [row("@pool:a#2", 0, 1), row("queue/a/2", 1, 2)] });
  NodeAssert.deepEqual(
    ids.map(({ stepId }) => stepId.replace(/-.*/u, "-")),
    ["queue-", "queue/a/2"],
  );
});

NodeTest.test(
  "no title, folder, thread, result or message gets into a receipt or the report",
  () => {
    NodeAssert.match(JSON.stringify(fixture), /private/u);
    NodeAssert.doesNotMatch(JSON.stringify(told()), /private/u);
    NodeAssert.doesNotMatch(report(JSON.stringify(fixture)).join("\n"), /private/u);
  },
);

NodeTest.test("how a step ended is told as it was, and a failure it returned is one", () => {
  const steps = [
    row("a", 0, null),
    row("b", 1, null, { kind: "ask" }),
    row("c", 2, 3, { status: "failed", detail: "cancelled" }),
    // What `step.try` gives a workflow that goes on after a failure.
    row("d", 3, 4, { result: { outcome: "failed", reason: "private" } }),
    // A clock set back.
    row("e", 5, 4),
    row("f", 5, 4, { kind: "sleep" }),
    row("g", 6, null, { kind: "wait" }),
    row("h", 7, null, { kind: "sleep" }),
  ];
  const said = (run: object) =>
    told({ steps, run: { ...fixture.run, ...run } }).map((one) => [
      one.reason ?? one.outcome,
      minute(one.queuedAt),
      minute(one.startedAt),
    ]);
  NodeAssert.deepEqual(said({ status: "waiting", endedAt: null }), [
    ["running", null, 0],
    ["waits-for-owner", 1, null],
    ["step-failed", null, 2],
    ["step-failed", null, 3],
    ["completed", null, null],
    ["completed", null, null],
    ["waits-for-signal", 6, null],
    ["waits-for-time", 7, null],
  ]);
  NodeAssert.deepEqual(said({ status: "cancelled" }).slice(0, 3), [
    ["end-not-seen", null, 0],
    ["end-not-seen", 1, null],
    ["run-cancelled", null, 2],
  ]);
});

NodeTest.test("a completion told twice, late or out of order counts once", () => {
  const end = done("a", 0, 5);
  const going = { ...end, finishedAt: null, outcome: "running" };
  const lost = { ...going, outcome: "unknown", reason: "machine-lost" };
  const events = [going, end, end, going, lost].map((receipt, sequence) => ({ sequence, receipt }));
  for (const order of [events, events.toReversed()]) {
    NodeAssert.deepEqual(foldReceipts(order), { receipts: [end], conflicts: [] });
  }
  const [step] = stepsOf(foldReceipts(events).receipts);
  NodeAssert.deepEqual([step.attempts, step.ended, step.unknown], [1, 1, 0]);
  // Without an end, the last told stands.
  const open = events.filter(({ receipt }) => receipt !== end).toReversed();
  NodeAssert.deepEqual(foldReceipts(open).receipts, [lost]);
});

NodeTest.test("ends that can't both be so are named, and another clock's time isn't one", () => {
  const good = done("a", 0, 5, { artifactDigest: `sha256:${"a".repeat(64)}` });
  const bad = { ...good, outcome: "failed", reason: "checks-failed", artifactDigest: null };
  const folded = (...receipts: ReadonlyArray<unknown>) =>
    foldReceipts(receipts.map((receipt, sequence) => ({ sequence, receipt })));
  const at = { runId: good.runId, stepId: "a", attempt: 1 };
  NodeAssert.deepEqual(folded(bad, good), {
    receipts: [good],
    conflicts: [{ ...at, fields: ["outcome"] }],
  });
  const other = { ...good, artifactDigest: `sha256:${"b".repeat(64)}` };
  NodeAssert.deepEqual(folded(good, other).conflicts, [{ ...at, fields: ["artifactDigest"] }]);
  const [one, another] = ["a", "b"].map((digit) => ({ ...good, candidateSha: digit.repeat(40) }));
  NodeAssert.deepEqual(folded(one, another).conflicts, [{ ...at, fields: ["candidateSha"] }]);
  const elsewhere = { ...good, clock: "machine", finishedAt: good.finishedAt + 1 };
  NodeAssert.deepEqual(folded(good, elsewhere).conflicts, []);
  // Who checked it says how it ended, not how long the work took.
  const checked = { ...good, evidence: "checked", startedAt: good.finishedAt - 1 };
  NodeAssert.deepEqual(folded(good, checked), { receipts: [good], conflicts: [] });
  NodeAssert.equal(stepsOf([checked])[0].ended, 1);
  // What an old run or a test says isn't held against the work.
  NodeAssert.deepEqual(folded(good, { ...bad, evidence: "replay" }).conflicts, []);
});

NodeTest.test("a replay is no work, takes no work's place and starts nothing", () => {
  const work = done("a", 0, 5);
  for (const evidence of ["replay", "fixture"]) {
    const apart = [work, done("b", 5, 9)].map((one) => ({ ...one, evidence }));
    const events = [{ ...work, finishedAt: null, outcome: "running" }, ...apart].map(
      (receipt, sequence) => ({ sequence, receipt }),
    );
    NodeAssert.deepEqual(
      stepsOf(foldReceipts(events).receipts).map(({ stepId, outcome }) => [stepId, outcome]),
      [["a", "running"]],
    );
  }

  const imports = NodeFS.readFileSync(new URL("measure.mjs", import.meta.url), "utf8").matchAll(
    /(?:from|import\(?)\s*"([^"]+)"/gu,
  );
  NodeAssert.deepEqual(
    [...imports].map(([, from]) => from),
    ["node:fs", "../workflows/lib/evidence.mjs", "./receipt.mjs"],
  );
  // evidence.mjs can start git, so the command also runs where node lets it start, write or reach nothing.
  const { status, stderr } = NodeChildProcess.spawnSync(
    process.execPath,
    [
      ...["--permission", "--allow-fs-read=*"],
      NodeURL.fileURLToPath(new URL("measure.mjs", import.meta.url)),
      FIXTURE,
    ],
    { encoding: "utf8" },
  );
  NodeAssert.deepEqual([status, stderr], [0, ""]);
});

NodeTest.test("an attempt only a later one gives away is unknown, and a sum is of one run", () => {
  const [step] = stepsOf([done("a", 0, 5, { attempt: 3 }), done("a", 6, 8, { attempt: 2 })]);
  NodeAssert.deepEqual(
    [step.attempts, step.ended, step.unknown, step.worked],
    [3, 2, 1, { ms: 7 * 60_000, unseen: 1 }],
  );
  NodeAssert.throws(
    () => stepsOf([done("a", 0, 5), done("a", 0, 5, { runId: "other" })]),
    /2 runs/u,
  );
});

NodeTest.test("the report says where the time went, a pause and time nobody saw included", () => {
  const build = row("build", 0, 6);
  for (const [said, expected] of [
    [
      where(9, [build, row("check", 6, 9)]),
      "Most of its time went to work in build: 6m 0s of 9m 0s.",
    ],
    [
      where(12, [build, row("check", 6, 12)]),
      "Nothing took most of its time. The most is work in build: 6m 0s of 12m 0s.",
    ],
    [
      where(70, [build, row("merge", 6, 66, { kind: "ask" })]),
      "Most of its time went to waiting in merge: 1h 0m of 1h 10m.",
    ],
    // Paused after its last step, and between two. Steps at work together leave no more of it than one.
    [
      where(486, [build]),
      "Most of its time went to time in which no step waited or worked, as in a pause: 8h 0m of 8h 6m.",
    ],
    [
      where(30, [row("check", 28, 30), build, row("beside", 1, 4)]),
      "Most of its time went to time in which no step waited or worked, as in a pause: 22m 0s of 30m 0s.",
    ],
    // The clock was set back as the last step was at work.
    [
      where(10, [row("build", 0, 2), row("check", 9, 14)]),
      "Most of its time went to time in which no step waited or worked, as in a pause: 7m 0s of 10m 0s.",
    ],
    [
      where(10, [build, row("merge", 6, 10, { status: "failed", detail: "cancelled" })], {
        status: "cancelled",
      }),
      "Most of its time went to work in build: 6m 0s of 10m 0s.",
    ],
    [
      where(60, [build, row("report", 6, null)]),
      "Where most of its time goes can't be told, as not all of report was seen. The most seen is time in which no step was seen to wait or work: 54m 0s.",
    ],
    // Nothing of it says whether it was paused while the agent was at work.
    [
      where(9, [row("change", 0, 9, { kind: "agent" })]),
      "Most of its time went to work in change: 9m 0s of 9m 0s. An agent's work includes any time the run was paused before it was over.",
    ],
    [
      where(60, [build, row("check", 50, 60, { attempts: 2 })]),
      "Where most of its time goes can't be told, as not all of check was seen. The most seen is time in which no step was seen to wait or work: 44m 0s.",
    ],
    [
      where(60, [build, row("check", 59, 58)]),
      "Where most of its time goes can't be told, as not all of check was seen. The most seen is time in which no step was seen to wait or work: 54m 0s.",
    ],
    [
      where(null, [build, row("check", 6, null)]),
      "Where most of its time goes can't be told, as it isn't over. The most seen is work in build: 6m 0s.",
    ],
    [
      where(null, [row("build", 0, null)]),
      "Where most of its time goes can't be told, as it isn't over.",
    ],
    [
      where(-1, [build]),
      "Where most of its time goes can't be told, as its clock was set back. The most seen is work in build: 6m 0s.",
    ],
    [where(1, []), "It took no step."],
    [where(0, [row("build", 0, 0)]), "It took no time."],
  ]) {
    NodeAssert.equal(said, expected);
  }
});

NodeTest.test("the command prints a run's own status, and refuses what isn't a run", () => {
  const run = (...args: ReadonlyArray<string>) => {
    const { status, stdout, stderr } = NodeChildProcess.spawnSync(
      process.execPath,
      [NodeURL.fileURLToPath(new URL("measure.mjs", import.meta.url)), ...args],
      { encoding: "utf8" },
    );
    return [status, stdout, stderr];
  };
  const [status, stdout] = run(FIXTURE);
  NodeAssert.equal(status, 0);
  NodeAssert.deepEqual(stdout.split("\n").slice(0, 8), [
    "Run fixture-run-2: completed after 1h 45m.",
    "Its steps: 7 completed, 1 failed, 1 unknown.",
    "step               attempts  waited  worked           last seen",
    "queue/nightly      1         10m 0s  0ms              completed",
    "plan               1         -       2m 0s            completed",
    "work/2             1         -       8m 0s            completed",
    "queue/builders     1         2m 0s   0ms              completed",
    "work/1             2         -       at least 10m 0s  completed",
  ]);
  NodeAssert.deepEqual(run(), [1, "", "measure.mjs: say node fork/fleet/measure.mjs <file>\n"]);

  const wrong = "it isn't a run as `invapp workflow show <run> --json` prints it";
  for (const [text, said] of [
    ["{", "it isn't JSON"],
    ["null", wrong],
    [JSON.stringify({ ...fixture, steps: [null] }), wrong],
    [JSON.stringify({ ...fixture, steps: [row("a", 0, 1, { startedAt: "noon" })] }), wrong],
    [JSON.stringify({ ...fixture, steps: [row("a", 0, 1, { attempts: 0 })] }), wrong],
    [
      JSON.stringify({ ...fixture, steps: [row("a", 0, 1, { attempts: 1001 })] }),
      "step a has no receipt: attempt isn't a whole number from 1 to 1000",
    ],
  ] as const) {
    NodeAssert.throws(() => report(text), { message: said });
  }
  // What a file says can't pass for a line of the report, or be long enough to hide one.
  const forged = "completed\u001b[2K\nRun a: completed";
  const [first] = report(JSON.stringify({ run: { ...fixture.run, status: forged }, steps: [] }));
  NodeAssert.match(
    first,
    /^Run fixture-run-2: completed\\u\{1b\}\[2K\\u\{a\}Run a: completed after/u,
  );
  const long = report(JSON.stringify({ run: fixture.run, steps: [row("a".repeat(1e6), 0, 1)] }));
  NodeAssert.ok(long.every((line) => line.length < 200));
});
