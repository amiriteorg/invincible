// Run: node --test fork/workflows/campaign.test.ts
// A campaign's bookkeeping (fork/workflows/lib/campaign.mjs): what it takes, one task at a time and never twice, money
// held before it can be spent, and a finished contest run again once. The workflow itself is proven in the engine:
// apps/server/src/workflows/rival.fork.test.ts.
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import { contest } from "../research/fixture.mjs";
import {
  admitTask,
  campaignProblems,
  checkAgain,
  chargeOf,
  EMPTY,
  isOn,
  leftOf,
  morningOf,
  nightly,
  nightOf,
  release,
  settleTask,
  summaryOf,
  switchOf,
} from "./lib/campaign.mjs";
import { claim, digestOf, openRun } from "./lib/evidence.mjs";

// A clock that changes twice a year, wherever this runs.
process.env.TZ = "Europe/Copenhagen";

const HOUR = 3_600_000;
// Local times, as a night is the machine's own.
const at = (...parts: [number, number, number, number]) => new Date(...parts).getTime();
const EVENING = at(2026, 0, 31, 23);

const BUDGET = { currency: "EUR", nightMinor: 500, monthMinor: 10_000, perUsdBp: 9000 };
const asked = (over = {}) => ({
  campaign: "one",
  task: "a",
  night: "2026-01-31",
  at: EVENING,
  deadline: EVENING + 8 * HOUR,
  contestMinutes: 120,
  bound: null,
  budget: null,
  ...over,
});
const metered = (over = {}) => asked({ bound: 200, budget: BUDGET, ...over });
/** A ledger with `ask` admitted. */
const admitted = (ledger: unknown, ask: unknown) => {
  const { ledger: after, refused, reservation } = admitTask(ledger, ask);
  NodeAssert.equal(refused, null);
  return { ledger: after, reservation };
};
const used = (threadId: string, usd: number | null, unpricedTokens = 0) => ({
  environmentId: null,
  threadId,
  usage: usd === null ? null : { pricedUsd: usd, unpricedTokens },
});

const task = (id: string) => ({ id, task: "Reduce query latency.", seed: 41 });
const campaign = (over = {}) => ({
  campaign: "nightly",
  project: "/fixture",
  baseCommit: "0123456789abcdef0123456789abcdef01234567",
  adapter: "fixture-v1",
  mode: "fixture",
  policy: "pilot-v1",
  tasks: [task("a"), task("b")],
  onFailure: "continue",
  ...over,
});

NodeTest.test("a campaign is one evaluator and up to ten tasks, each with an id of its own", () => {
  NodeAssert.deepEqual(campaignProblems(campaign()), []);
  const many = (count: number) => Array.from({ length: count }, (_, index) => task(`t${index}`));
  NodeAssert.deepEqual(campaignProblems(campaign({ tasks: many(10) })), []);
  const nightly = { night: "2028-02-29", deadline: 1 };
  NodeAssert.deepEqual(campaignProblems(campaign({ nightly })), []);
  for (const [over, why] of [
    [{ tasks: [] }, /1 to 10/u],
    [{ tasks: many(11) }, /1 to 10/u],
    [{ tasks: [task("a"), task("a")] }, /a is there twice/u],
    // One file, on a Mac.
    [{ tasks: [task("a"), task("A")] }, /a is there twice/u],
    [{ tasks: [{ ...task("a"), command: "make" }] }, /command isn't a field/u],
    [{ tasks: [task("../a")] }, /tasks\[0\]\.id/u],
    [{ tasks: [{ ...task("a"), seed: -1 }] }, /tasks\[0\]\.seed/u],
    [{ mode: "live" }, /mode/u],
    [{ onFailure: "ask" }, /onFailure/u],
    [{ budget: 5 }, /budget isn't a field/u],
    [{ nightly: true }, /nightly/u],
    [{ nightly: { night: "2026-02-29", deadline: 1 } }, /nightly\.night/u],
  ] as const) {
    NodeAssert.match(campaignProblems(campaign(over)).join("; "), why);
  }
});

NodeTest.test("one task goes at a time, and one asked for twice keeps its first deadline", () => {
  const { ledger, reservation } = admitted(EMPTY, asked());
  NodeAssert.equal(reservation.deadline, EVENING + 2 * HOUR);
  // Its step run again after a restart: the same place, and no more time.
  const again = admitted(ledger, asked({ at: EVENING + HOUR }));
  NodeAssert.deepEqual([again.ledger, again.reservation], [ledger, reservation]);

  for (const other of [asked({ task: "b" }), asked({ campaign: "two" })]) {
    const refused = admitTask(ledger, other);
    NodeAssert.match(refused.refused, /one\/a is still going/u);
    NodeAssert.deepEqual(refused.ledger, ledger);
  }
  const free = settleTask(ledger, { campaign: "one", task: "a", threads: [] });
  NodeAssert.equal(admitTask(free, asked({ task: "b" })).refused, null);
  // Done is done: it isn't begun again.
  NodeAssert.match(admitTask(free, asked()).refused, /one\/a was settled/u);
});

NodeTest.test("a task that couldn't finish in the time left isn't begun", () => {
  const fits = asked({ at: EVENING + 6 * HOUR });
  NodeAssert.equal(admitTask(EMPTY, fits).refused, null);
  const late = admitTask(EMPTY, { ...fits, at: fits.at + 1 });
  NodeAssert.match(late.refused, /not enough time/u);
  NodeAssert.deepEqual(late.ledger, EMPTY);
});

NodeTest.test("money is held before it can be spent, and only where someone set a limit", () => {
  NodeAssert.match(admitTask(EMPTY, metered({ budget: null })).refused, /no budget/u);
  // What can't be held to an amount can't be held to a budget.
  NodeAssert.match(
    admitTask(EMPTY, metered({ bound: Number.NaN })).refused,
    /can't be held to an amount/u,
  );
  let ledger: unknown = EMPTY;
  for (const id of ["a", "b"]) {
    ({ ledger } = admitted(ledger, metered({ task: id })));
    ledger = settleTask(ledger, { campaign: "one", task: id, threads: [used(id, 2)] });
  }
  // $2 at 0.90 is 180, twice: 200 more would pass the night's 500, and 140 fits exactly.
  NodeAssert.match(admitTask(ledger, metered({ task: "c" })).refused, /the night's budget/u);
  NodeAssert.equal(admitTask(ledger, metered({ task: "c", bound: 140 })).refused, null);
  const tight = { ...BUDGET, monthMinor: 499 };
  const next = metered({ campaign: "two", night: "2026-01-30", budget: tight, bound: 140 });
  NodeAssert.match(admitTask(ledger, next).refused, /the month's budget/u);
});

NodeTest.test(
  "a task's cost is counted once: a settlement again, or a thread again, adds none",
  () => {
    const { ledger } = admitted(EMPTY, metered());
    const end = {
      campaign: "one",
      task: "a",
      threads: [used("t", 1), used("t", 1), { ...used("t", 0.5), environmentId: "ultra" }],
    };
    const settled = settleTask(ledger, end);
    NodeAssert.deepEqual(chargeOf(settled, "one"), {
      currency: "EUR",
      minor: 135,
      original: { currency: "USD", minor: 150 },
      perUsdBp: 9000,
      known: true,
    });
    NodeAssert.deepEqual(settleTask(settled, end), settled);
    // Another task that went on in the same thread pays for its own part only.
    const b = admitted(settled, metered({ task: "b" })).ledger;
    const after = settleTask(b, { ...end, task: "b", threads: [used("t", 1.2)] });
    NodeAssert.equal(chargeOf(after, "one").minor, 135 + 18);
  },
);

NodeTest.test("a cost nobody can tell keeps what was held and stops more metered work", () => {
  for (const threads of [[used("gone", null)], [used("t", 0.1, 900)], null]) {
    const { ledger } = admitted(EMPTY, metered());
    const settled = settleTask(ledger, { campaign: "one", task: "a", threads });
    const charge = chargeOf(settled, "one");
    NodeAssert.deepEqual([charge.minor, charge.known], [200, false]);
    NodeAssert.match(admitTask(settled, metered({ task: "b" })).refused, /one\/a.*isn't known/u);
    // Work that costs nothing goes on.
    NodeAssert.equal(admitTask(settled, asked({ task: "b" })).refused, null);
  }
});

NodeTest.test(
  "a night belongs to the day it began, its month's end and both clock changes too",
  () => {
    NodeAssert.equal(nightOf(at(2026, 0, 31, 23)), "2026-01-31");
    NodeAssert.equal(nightOf(at(2026, 1, 1, 7)), "2026-01-31");
    NodeAssert.equal(nightOf(at(2026, 1, 1, 12)), "2026-02-01");
    NodeAssert.equal(at(2026, 2, 29, 12) - at(2026, 2, 28, 12), 23 * HOUR);
    for (const [month, day] of [
      [2, 28],
      [9, 24],
    ] as const) {
      const night = nightOf(at(2026, month, day, 23));
      NodeAssert.equal(night, `2026-${String(month + 1).padStart(2, "0")}-${day}`);
      for (const hour of [0, 1, 2, 3, 4, 11]) {
        NodeAssert.equal(nightOf(at(2026, month, day + 1, hour)), night);
      }
    }

    // One admitted on either side of midnight, and settled in the new month: January's, both of them.
    const budget = { ...BUDGET, monthMinor: 300 };
    const before = admitted(EMPTY, metered({ budget })).ledger;
    const paid = (task_: string) => ({ campaign: "one", task: task_, threads: [used(task_, 2)] });
    const first = settleTask(before, paid("a"));
    const late = metered({ task: "b", at: at(2026, 1, 1, 1), budget });
    NodeAssert.match(admitTask(first, late).refused, /the month's budget/u);
    const other = metered({ campaign: "two", night: "2026-02-01", at: at(2026, 1, 1, 23), budget });
    NodeAssert.equal(admitTask(first, { ...other, deadline: other.at + 8 * HOUR }).refused, null);
  },
);

NodeTest.test("a campaign that ends gives back only its own place, once", () => {
  const { ledger } = admitted(EMPTY, asked());
  NodeAssert.deepEqual(release(ledger, "two", []), ledger);
  const freed = release(ledger, "one", []);
  NodeAssert.equal(admitTask(freed, asked({ campaign: "two" })).refused, null);
  NodeAssert.deepEqual(release(freed, "one", []), freed);
  // With money held, what it came to has to be known before it's given back.
  const paying = admitted(EMPTY, metered()).ledger;
  NodeAssert.equal(chargeOf(release(paying, "one", null), "one").known, false);
});

NodeTest.test(
  "a campaign says in a line what each task came to, and what is left to a person",
  () => {
    const measured = { state: "measured", reason: null, review: null };
    const lines = summaryOf([
      { ...measured, id: "a", winner: "B", standing: "reproduced" },
      { ...measured, id: "b", winner: "A", standing: "provisional", review: "it was cut short" },
      { ...measured, id: "c", winner: "tie", standing: "reproduced" },
      { ...measured, id: "d", winner: "baseline", standing: "provisional" },
      { ...measured, id: "e", winner: "inconclusive", standing: "final" },
      { id: "f", state: "deferred", reason: "no time", winner: null, standing: null, review: null },
    ]).split("\n");
    NodeAssert.deepEqual(lines, [
      "a: B won, and a fresh run agrees",
      "b: A won, provisionally. For you to look at: it was cut short",
      "c: a tie, and a fresh run agrees",
      "d: neither beat the project as it is, provisionally",
      "e: no decision",
      "f: deferred, no time",
    ]);
  },
);

NodeTest.test(
  "a night starts only what is switched on, sound, not past its end and on the right clock",
  () => {
    const set = {
      enabled: true,
      timezone: "Europe/Copenhagen",
      until: "2027-01-31",
      campaign: campaign(),
    };
    const now = { night: "2026-12-26", timezone: "Europe/Copenhagen" };
    NodeAssert.deepEqual(nightly(set, now), { state: "on", reason: null });
    NodeAssert.equal(nightly({ ...set, until: now.night }, now).state, "on");
    for (const [value, state, why] of [
      [null, "off", /isn't set up/u],
      [{ ...set, enabled: false }, "off", /turned off/u],
      [{ ...set, enabled: "true" }, "refused", /enabled/u],
      [{ ...set, until: "2026-12-25" }, "refused", /until 2026-12-25/u],
      [{ ...set, timezone: "UTC" }, "refused", /Europe\/Copenhagen, not UTC/u],
      [{ ...set, campaign: campaign({ tasks: [] }) }, "refused", /campaign: tasks/u],
      [{ ...set, until: "2026-99-99" }, "refused", /until isn't a date/u],
      [{ ...set, until: "2027-02-30" }, "refused", /until isn't a date/u],
      [
        { ...set, campaign: campaign({ nightly: { night: now.night, deadline: 1 } }) },
        "refused",
        /nightly/u,
      ],
      [{ ...set, time: "23:00" }, "refused", /time isn't a field/u],
      ["on", "refused", /isn't an object/u],
    ] as const) {
      const said = nightly(value, now);
      NodeAssert.equal(said.state, state);
      NodeAssert.match(said.reason, why);
    }
  },
);

NodeTest.test(
  "a night's campaign goes by its own switch, not by another's put in its place",
  () => {
    const set = { enabled: true, campaign: campaign() };
    const name = switchOf(set.campaign);
    NodeAssert.equal(isOn(set, name), true);
    NodeAssert.equal(isOn({ ...set, campaign: campaign({ tasks: [task("c")] }) }, name), true);
    for (const other of [
      null,
      "on",
      { enabled: true },
      { ...set, enabled: false },
      { ...set, campaign: campaign({ campaign: "other" }) },
      { ...set, campaign: campaign({ project: "/other" }) },
    ]) {
      NodeAssert.equal(isOn(other, name), false);
    }
  },
);

NodeTest.test("the morning report leads with what held up, and ends with one thing to do", () => {
  const task_ = (id: string, over = {}) => ({
    ...{ id, state: "measured", reason: null, winner: "B", standing: "reproduced", review: null },
    ...{ synthetic: false, evidence: `/research/${id}` },
    ...over,
  });
  const night = { night: "2026-12-25", elapsedMs: 5_100_000, cost: null, left: null };
  const tasks = [
    task_("late", {
      state: "deferred",
      reason: "no time",
      winner: null,
      standing: null,
      evidence: null,
    }),
    task_("unsure", { winner: "inconclusive", standing: "final" }),
    task_("same", { winner: "baseline" }),
    task_("even", { winner: "tie" }),
    task_("faster"),
  ];
  const lines = morningOf({ ...night, tasks }).split("\n");
  NodeAssert.deepEqual(lines, [
    "Night of 2026-12-25: 1 improvement held up in 5 tasks.",
    "faster: B won, and a fresh run agrees",
    "even: a tie, and a fresh run agrees",
    "same: neither beat the project as it is, and a fresh run agrees",
    "unsure: no decision",
    "late: deferred, no time",
    "It took 1 h 25 min. Nothing was paid for, and paid work is off.",
    "Next: read faster's change, /research/faster/patches/B.patch.",
  ]);
  const next = (...some: ReadonlyArray<unknown>) =>
    morningOf({ ...night, tasks: some })
      .split("\n")
      .at(-1);
  // A person's word comes first, then what held up, what is left and what can't be told.
  const cut = task_("cut", { standing: "provisional", review: "its fresh run was cut short" });
  NodeAssert.match(next(...tasks, cut), /look at cut: its fresh run was cut short/u);
  NodeAssert.match(next(tasks[0], tasks[2]), /ask for late again/u);
  NodeAssert.match(next(tasks[1], tasks[2]), /run unsure again/u);
  NodeAssert.match(next(tasks[2]), /new tasks/u);
  NodeAssert.match(morningOf({ ...night, tasks: [task_("a", { synthetic: true })] }), /made up/u);

  const cost = { currency: "EUR", minor: 135, known: true };
  const left = { currency: "EUR", nightMinor: 365, monthMinor: 9865 };
  const paid = (over = {}) => morningOf({ ...night, tasks, cost: { ...cost, ...over }, left });
  NodeAssert.match(paid(), /It cost EUR 1\.35\. EUR 3\.65 is left for that night and EUR 98\.65/u);
  NodeAssert.match(paid({ known: false }), /counted as EUR 1\.35, as not all of it is known/u);
});

NodeTest.test("what is left of a budget is never less than nothing", () => {
  const { ledger } = admitted(EMPTY, metered());
  NodeAssert.deepEqual(leftOf(ledger, "2026-01-31", BUDGET), {
    currency: "EUR",
    nightMinor: 300,
    monthMinor: 9800,
  });
  const small = { ...BUDGET, nightMinor: 100 };
  NodeAssert.equal(leftOf(ledger, "2026-01-31", small).nightMinor, 0);
  NodeAssert.equal(leftOf(ledger, "2026-01-31", null), null);
});

const home = NodeFS.realpathSync(
  NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-campaign-")),
);
NodeTest.after(() => NodeFS.rmSync(home, { recursive: true, force: true }));
const TOOLS = NodePath.join(import.meta.dirname, "..", "research");
const first = contest(home, { a: "skipped-query", b: "fast-correct" });
/** What a rerun of the contest needs, for a campaign of its own. */
const again = async (name: string, over = {}) => {
  const { evidence } = await first;
  const root = NodePath.join(home, name);
  NodeFS.mkdirSync(root);
  return { root, task: "a", evidence, tools: TOOLS, timeoutMs: 60_000, ...over };
};
const runsIn = () => NodeFS.readdirSync(home).filter((name) => name.endsWith("-a"));

NodeTest.test("a decision is run again once, and asked again reads what that came to", async () => {
  const input = await again("steady");
  const said = await checkAgain(input);
  NodeAssert.deepEqual(
    [said.review, said.verdict.winner, said.verdict.standing, said.rerunId],
    [null, "B", "reproduced", "steady-a"],
  );
  // Launching nothing: there are no tools there.
  NodeAssert.deepEqual(await checkAgain({ ...input, tools: "/nowhere" }), said);
  NodeAssert.deepEqual(runsIn(), ["steady-a"]);
  // A crash after it finished and before anyone was told: found, not run again.
  NodeFS.rmSync(NodePath.join(input.root, "intents/a.settled.json"));
  NodeAssert.deepEqual(await checkAgain({ ...input, tools: "/nowhere" }), said);
});

NodeTest.test("a rerun is of the project the contest was let in with", async () => {
  const tools = NodePath.join(home, "asking");
  NodeFS.mkdirSync(tools);
  const told = NodePath.join(tools, "told");
  NodeFS.writeFileSync(
    NodePath.join(tools, "rerun.mjs"),
    `import * as NodeFS from "node:fs";
NodeFS.writeFileSync(${JSON.stringify(told)}, JSON.stringify(process.argv));
`,
  );
  const input = await again("asked", { tools });
  await checkAgain(input);
  const args = JSON.parse(NodeFS.readFileSync(told, "utf8"));
  const begun = JSON.parse(NodeFS.readFileSync(NodePath.join(input.evidence, "run.json"), "utf8"));
  NodeAssert.equal(args[args.indexOf("--project") + 1], begun.project);
  NodeAssert.equal(NodeFS.realpathSync(begun.project), begun.project);
});

NodeTest.test("a rerun cut short leaves the win provisional and for a person", async () => {
  // Begun before a crash, and nobody can say whether it's still going.
  const lost = await again("lost", { timeoutMs: 500 });
  await claim(
    lost.root,
    { id: "a", action: "rerun", inputDigest: digestOf(openRun(lost.evidence)) },
    () => {
      throw new Error("not asked the first time");
    },
  );
  NodeFS.mkdirSync(NodePath.join(home, "lost-a"));
  const unsure = await checkAgain(lost);
  NodeAssert.match(unsure.review, /isn't known/u);
  NodeAssert.equal(unsure.verdict.standing, "provisional");
  NodeAssert.deepEqual(NodeFS.readdirSync(NodePath.join(home, "lost-a")), []);

  // One that hangs is stopped at its time, and leaves a run that says so.
  const slow = NodePath.join(home, "slow");
  NodeFS.cpSync(TOOLS, NodePath.join(slow, "research"), { recursive: true });
  NodeFS.cpSync(NodePath.join(import.meta.dirname, "lib"), NodePath.join(slow, "workflows/lib"), {
    recursive: true,
  });
  const tool = NodePath.join(slow, "research/fixture.mjs");
  const pid = NodePath.join(home, "pid");
  NodeFS.writeFileSync(
    tool,
    `import * as NodeFS from "node:fs";
NodeFS.writeFileSync(${JSON.stringify(pid)}, String(process.pid));
for (;;) await new Promise((resolve) => setTimeout(resolve, 1000));
`,
  );
  const hung = await checkAgain(
    await again("hung", { tools: NodePath.dirname(tool), timeoutMs: 3000 }),
  );
  NodeAssert.match(hung.review, /too long/u);
  NodeAssert.deepEqual([hung.verdict.winner, hung.verdict.standing], ["B", "provisional"]);
  NodeAssert.equal(openRun(NodePath.join(home, "hung-a")).run.state, "cancelled");
  NodeAssert.throws(() => process.kill(Number(NodeFS.readFileSync(pid, "utf8")), 0));
});

NodeTest.test("a rerun ends with the server that began it, and says so to the next", async () => {
  const slow = NodePath.join(home, "slow-too");
  NodeFS.cpSync(TOOLS, NodePath.join(slow, "research"), { recursive: true });
  NodeFS.cpSync(NodePath.join(import.meta.dirname, "lib"), NodePath.join(slow, "workflows/lib"), {
    recursive: true,
  });
  const pid = NodePath.join(slow, "pid");
  NodeFS.writeFileSync(
    NodePath.join(slow, "research/fixture.mjs"),
    `import * as NodeFS from "node:fs";
NodeFS.writeFileSync(${JSON.stringify(`${pid}.tmp`)}, String(process.pid));
NodeFS.renameSync(${JSON.stringify(`${pid}.tmp`)}, ${JSON.stringify(pid)});
for (;;) await new Promise((resolve) => setTimeout(resolve, 1000));
`,
  );
  const input = await again("killed", { tools: NodePath.join(slow, "research") });
  const going = new Promise<void>((resolve) => {
    const watching = NodeFS.watch(slow, (_event, name) => {
      if (name !== "pid") return;
      watching.close();
      resolve();
    });
  });
  const lib = NodePath.join(import.meta.dirname, "lib/campaign.mjs");
  const server = NodeChildProcess.spawn(process.execPath, [
    "--input-type=module",
    "-e",
    `const { checkAgain } = await import(${JSON.stringify(lib)});
await checkAgain(${JSON.stringify(input)});`,
  ]);
  await going;
  server.kill("SIGKILL");
  const said = await checkAgain(input);
  NodeAssert.match(said.review, /cut short \(cancelled\)/u);
  NodeAssert.deepEqual([said.verdict.standing, said.rerunId], ["provisional", "killed-a"]);
  NodeAssert.throws(() => process.kill(Number(NodeFS.readFileSync(pid, "utf8")), 0));
});

NodeTest.test("a rerun with no time left isn't begun", async () => {
  const input = await again("late", { timeoutMs: 0 });
  NodeAssert.match((await checkAgain(input)).review, /no time/u);
  NodeAssert.equal(NodeFS.existsSync(NodePath.join(home, "late-a")), false);
  NodeAssert.equal(NodeFS.existsSync(NodePath.join(input.root, "intents")), false);
});
