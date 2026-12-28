// Where a run's time went (fork/adr/0012): its rows as receipts, one an attempt, and what they add up to. It reads what is
// already written down and starts nothing.
//   node fork/fleet/measure.mjs <file>     a run as `invapp workflow show <run> --json` prints it
import * as NodeFS from "node:fs";

import { canonical, digestOf } from "../workflows/lib/evidence.mjs";
import { onOneLine, RECEIPT_FORMAT, receiptKey, receiptProblems } from "./receipt.mjs";

const isEnd = ({ outcome }) => ["completed", "failed", "cancelled"].includes(outcome);
/** What was made up for a test or read back from an old run is no work done. */
const isWork = ({ evidence }) => evidence === "run" || evidence === "checked";

const blank = (seen) => ({
  format: RECEIPT_FORMAT,
  evidence: "fixture",
  runId: "run",
  stepId: "step",
  attempt: 1,
  planDigest: null,
  repositoryId: null,
  baseSha: null,
  candidateSha: null,
  machineId: null,
  toolchainDigest: null,
  // Every time a run keeps is the clock of the server that holds it, for a step on a linked machine too.
  clock: "coordinator",
  queuedAt: null,
  startedAt: null,
  finishedAt: null,
  outcome: "unknown",
  reason: "end-not-seen",
  cacheStatus: null,
  artifactDigest: null,
  spendStatus: null,
  ...seen,
});

/** A step's name where a receipt can hold it, or a digest of it: a name can be any text, a folder's among them. */
function stepIdOf(name, taken) {
  const place = name.startsWith("@pool:");
  const plain = place ? `queue/${name.slice("@pool:".length).replace("#", "/")}` : name;
  const fits = plain.length <= 100 && receiptProblems(blank({ stepId: plain })).length === 0;
  if (fits && !(place && taken.has(plain))) return plain;
  const [, digest] = digestOf(name).split(":");
  return `${place ? "queue" : "step"}-${digest.slice(0, 12)}`;
}

/** The steps that only wait, and for what. */
const WAITS_FOR = {
  ask: "waits-for-owner",
  queue: "waits-for-place",
  sleep: "waits-for-time",
  wait: "waits-for-signal",
};

/** What a row says of its last attempt, the only one it keeps the times of. */
function lastOf({ kind, status, detail, result, startedAt, endedAt }, run) {
  const ended = status === "running" || endedAt === null ? null : Date.parse(endedAt);
  const began = Date.parse(startedAt);
  // A clock set back leaves a start after its end: the start is then not known.
  const from = ended !== null && began > ended ? null : began;
  const waitsFor = WAITS_FOR[kind];
  // A wait is over the moment it has nothing left to wait for, so all of it is waiting and none of it work.
  const times =
    waitsFor === undefined
      ? { startedAt: from, finishedAt: ended }
      : { queuedAt: from, startedAt: from === null ? null : ended, finishedAt: ended };
  const said = (outcome, reason) => ({ ...times, outcome, reason });
  if (ended === null) {
    if (run.endedAt !== null) return said("unknown", "end-not-seen");
    return waitsFor === undefined ? said("running", null) : said("queued", waitsFor);
  }
  // What the store writes on the steps a cancelled run still had going.
  if (status === "failed" && run.status === "cancelled" && detail === "cancelled") {
    return said("cancelled", "run-cancelled");
  }
  // A step that was tried and failed is a row that completed, with the failure as its result.
  const failed = status === "failed" || result?.outcome === "failed";
  return failed ? said("failed", "step-failed") : said("completed", null);
}

/**
 * A run and its steps, as the server gives them, as receipts. `machine` is the one that holds the run. A wait for a place
 * is a step of its own: nothing says which step it let in.
 */
export function receiptsOf({ run, steps, machine, evidence }) {
  const names = new Set(steps.map(({ name }) => name));
  return steps.flatMap((row) => {
    const stepId = stepIdOf(row.name, names);
    const tell = (seen) => {
      const machineId = row.environmentId ?? machine;
      const receipt = blank({ evidence, runId: run.runId, stepId, machineId, ...seen });
      const problems = receiptProblems(receipt);
      if (problems.length === 0) return receipt;
      throw new Error(`step ${stepId} has no receipt: ${problems.join("; ")}`);
    };
    const last = tell({ attempt: row.attempts, ...lastOf(row, run) });
    const earlier = Array.from({ length: row.attempts - 1 }, (_, index) =>
      tell({ attempt: index + 1, outcome: "unknown", reason: "retried" }),
    );
    return [...earlier, last];
  });
}

/** Which of two tellings of one attempt says less: nothing undoes an end, and a replay never stands in for the work. */
const byWorth = (one, other) =>
  isWork(one.receipt) - isWork(other.receipt) ||
  isEnd(one.receipt) - isEnd(other.receipt) ||
  // Who checks the work was at it for another time than who did it.
  (one.receipt.evidence === "run") - (other.receipt.evidence === "run") ||
  one.sequence - other.sequence ||
  (canonical(one.receipt) < canonical(other.receipt) ? -1 : 1);

/**
 * One receipt an attempt, from events in any order, some told twice. `conflicts` names what an attempt's ends say in ways
 * that can't both be so. Their times aren't held against each other, as another machine has another clock.
 */
export function foldReceipts(events) {
  const attempts = Map.groupBy(events, ({ receipt }) => receiptKey(receipt));
  const receipts = [];
  const conflicts = [];
  for (const told of attempts.values()) {
    const kept = told.reduce((one, other) => (byWorth(one, other) < 0 ? other : one)).receipt;
    const ends = told
      .map(({ receipt }) => receipt)
      .filter((receipt) => isEnd(receipt) && isWork(receipt) === isWork(kept));
    const fields = ["outcome", "candidateSha", "artifactDigest"].filter(
      (name) => new Set(ends.map((end) => end[name]).filter((value) => value !== null)).size > 1,
    );
    const { runId, stepId, attempt } = kept;
    receipts.push(kept);
    if (fields.length > 0) conflicts.push({ runId, stepId, attempt, fields });
  }
  return { receipts, conflicts };
}

/**
 * What one run's receipts, one an attempt, add up to by step. Only work is counted. A time is null where none was seen, and
 * could be more where attempts are `unseen`: an attempt nobody told of, before one that was, is one of those.
 */
export function stepsOf(receipts) {
  const runs = new Set(receipts.map(({ runId }) => runId));
  if (runs.size > 1) throw new Error(`these are ${runs.size} runs' receipts, and a sum is of one`);
  return [...Map.groupBy(receipts.filter(isWork), ({ stepId }) => stepId)].map(([stepId, told]) => {
    const { attempt: attempts, outcome } = told.reduce((one, other) =>
      other.attempt > one.attempt ? other : one,
    );
    const added = (from, to) => {
      const known = told.filter((one) => one[from] !== null && one[to] !== null);
      const ms = known.reduce((total, one) => total + one[to] - one[from], 0);
      return { ms: known.length === 0 ? null : ms, unseen: attempts - known.length };
    };
    const ended = told.filter(isEnd).length;
    const open = told.filter((one) => ["queued", "running"].includes(one.outcome)).length;
    return {
      stepId,
      outcome,
      attempts,
      ended,
      open,
      unknown: attempts - ended - open,
      waited: added("queuedAt", "startedAt"),
      worked: added("startedAt", "finishedAt"),
    };
  });
}

/** How much of the time from `from` to `to` no attempt was seen waiting or working. */
function quiet(receipts, from, to) {
  let ms = to - from;
  let until = from;
  const seen = receipts
    .map(({ queuedAt, startedAt, finishedAt }) => [queuedAt ?? startedAt, finishedAt])
    .filter(([began, ended]) => began !== null && ended !== null)
    .toSorted(([one], [other]) => one - other);
  for (const [began, ended] of seen) {
    const over = Math.min(ended, to);
    ms -= Math.max(0, over - Math.max(began, until));
    until = Math.max(until, over);
  }
  return ms;
}

function spell(ms) {
  if (ms < 1000) return `${ms}ms`;
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${Math.floor(ms / 100) / 10}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}
const listed = (names) =>
  names.length > 5
    ? `${names.slice(0, 5).join(", ")} and ${names.length - 5} more`
    : names.join(", ");

function table(steps) {
  const cell = ({ ms, unseen }) => {
    if (ms === null) return "-";
    return unseen > 0 ? `at least ${spell(ms)}` : spell(ms);
  };
  const rows = [
    ["step", "attempts", "waited", "worked", "last seen"],
    ...steps.map(({ stepId, attempts, waited, worked, outcome }) => [
      stepId,
      String(attempts),
      cell(waited),
      cell(worked),
      outcome,
    ]),
  ];
  const wide = rows[0].map((_, index) => Math.max(...rows.map((row) => row[index].length)));
  return rows.map((row) =>
    row
      .map((text, index) => text.padEnd(wide[index]))
      .join("  ")
      .trimEnd(),
  );
}

/** Where most of a run's time went, in a sentence, or why that can't be told and the most that was seen. */
function where({ run, elapsed, steps, receipts, agents }) {
  if (steps.length === 0) return "It took no step.";
  const partly = steps
    .filter((step) => step.waited.unseen > 0 && step.worked.unseen > 0)
    .map(({ stepId }) => stepId);
  const known = elapsed !== null && partly.length === 0;
  const parts = steps.flatMap(({ stepId, waited, worked }) => [
    { ms: waited.ms, what: `waiting in ${stepId}`, caveat: "" },
    {
      ms: worked.ms,
      what: `work in ${stepId}`,
      caveat: agents.has(stepId)
        ? " An agent's work includes any time the run was paused before it was over."
        : "",
    },
  ]);
  if (elapsed !== null) {
    parts.push({
      ms: quiet(receipts, Date.parse(run.startedAt), Date.parse(run.endedAt)),
      what: `time in which no step ${known ? "waited or worked, as in a pause" : "was seen to wait or work"}`,
      caveat: "",
    });
  }
  const most = parts.reduce((one, other) => (other.ms > one.ms ? other : one));
  const seen = most.ms > 0 ? `${most.what}: ${spell(most.ms)}` : null;
  if (known) {
    if (seen === null) return "It took no time.";
    const share = `${seen} of ${spell(elapsed)}.${most.caveat}`;
    return most.ms * 2 > elapsed
      ? `Most of its time went to ${share}`
      : `Nothing took most of its time. The most is ${share}`;
  }
  const over =
    elapsed === null ? "its clock was set back" : `not all of ${listed(partly)} was seen`;
  const why = run.endedAt === null ? "it isn't over" : over;
  return `Where most of its time goes can't be told, as ${why}.${seen === null ? "" : ` The most seen is ${seen}.${most.caveat}`}`;
}

const isTime = (at) => typeof at === "string" && !Number.isNaN(Date.parse(at));
const isRow = (row) =>
  isTime(row?.startedAt) &&
  (row.endedAt === null || isTime(row.endedAt)) &&
  typeof row.status === "string";
const isStep = (row) =>
  isRow(row) &&
  typeof row.name === "string" &&
  typeof row.kind === "string" &&
  Number.isSafeInteger(row.attempts) &&
  row.attempts > 0;

/** What a run as the server prints it comes to, a line each. */
export function report(text) {
  let shown;
  try {
    shown = JSON.parse(text);
  } catch {
    throw new Error("it isn't JSON");
  }
  const { run, steps: rows } = shown ?? {};
  if (!isRow(run) || typeof run.runId !== "string" || !Array.isArray(rows) || !rows.every(isStep)) {
    throw new Error("it isn't a run as `invapp workflow show <run> --json` prints it");
  }
  // Which machine that was isn't in it.
  const receipts = receiptsOf({ run, steps: rows, machine: "here", evidence: "run" });
  const names = new Set(rows.map(({ name }) => name));
  const agents = new Set(
    rows.filter(({ kind }) => kind === "agent").map(({ name }) => stepIdOf(name, names)),
  );
  const steps = stepsOf(receipts);
  const took = run.endedAt === null ? null : Date.parse(run.endedAt) - Date.parse(run.startedAt);
  const elapsed = took !== null && took >= 0 ? took : null;
  const outcomes = [...Map.groupBy(steps, ({ outcome }) => outcome)].map(
    ([outcome, those]) => `${those.length} ${outcome}`,
  );
  return [
    `Run ${run.runId}: ${run.status}${elapsed === null ? "" : ` after ${spell(elapsed)}`}.`,
    ...(steps.length === 0 ? [] : [`Its steps: ${outcomes.join(", ")}.`, ...table(steps)]),
    where({ run, elapsed, steps, receipts, agents }),
  ].map(onOneLine);
}

if (import.meta.main) {
  try {
    const [file, ...more] = process.argv.slice(2);
    if (file === undefined || more.length > 0) {
      throw new Error("say node fork/fleet/measure.mjs <file>");
    }
    console.log(report(NodeFS.readFileSync(file, "utf8")).join("\n"));
  } catch (error) {
    console.error(`measure.mjs: ${onOneLine(error.message)}`);
    process.exitCode = 1;
  }
}
