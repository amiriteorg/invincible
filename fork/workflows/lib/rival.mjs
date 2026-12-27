// Who wins a contest (RESEARCH.md): two changes to a project, each measured beside the project unchanged. Pure: it runs
// nothing, and reads only what the evaluator measured. It says why in codes and counts, never a query or an expected id.
import { CONTESTANTS } from "./evidence.mjs";

const SLOTS = CONTESTANTS.filter((slot) => slot !== "baseline");
const isMeasure = (value) => Number.isSafeInteger(value) && value > 0;
const ascending = (values) => values.toSorted((a, b) => a - b);

/** The nearest-rank percentile: the least of `values` that `percent` of them don't pass. */
export function nearestRank(values, percent) {
  if (values.length === 0) throw new Error("no values to take a percentile of");
  return ascending(values)[Math.ceil((values.length * percent) / 100) - 1];
}

/** Who is measured when in a round (from 1): turned one place a round from where the seed says, every other one back. */
export function roundOrder(seed, round) {
  const start = (seed + round) % CONTESTANTS.length;
  const order = [...CONTESTANTS.slice(start), ...CONTESTANTS.slice(0, start)];
  return round % 2 === 0 ? order.toReversed() : order;
}

// Whether `part` is at most `bp` basis points of `whole`: whole numbers, so nothing is rounded.
const atMost = (part, bp, whole) => BigInt(part) * 10_000n <= BigInt(bp) * BigInt(whole);

// What is wrong with one pass's answers, a code for each query it is wrong in; none when every query is right.
function mismatchesOf(expected, answers, compared) {
  const wanted = new Set(expected.map((one) => one.query));
  const unexpected = answers.filter((one) => !wanted.has(one.query)).map(() => "query_unexpected");
  return expected.reduce((found, { query, ids }) => {
    const given = answers.filter((one) => one.query === query && one.ids !== null);
    if (given.length === 0) return [...found, "query_missing"];
    if (given.length > 1) return [...found, "query_repeated"];
    const got = given[0].ids;
    if (!Array.isArray(got) || !got.every((id) => typeof id === "string")) {
      return [...found, "output_invalid"];
    }
    if (got.length !== ids.length) return [...found, "count_changed"];
    const first = ids.slice(0, compared);
    const mine = got.slice(0, compared);
    if (first.every((id, index) => id === mine[index])) return found;
    const same = first.toSorted().join("\0") === mine.toSorted().join("\0");
    return [...found, same ? "order_changed" : "ids_changed"];
  }, unexpected);
}

/**
 * One contestant's round, `{ passes: [{ answers: [{ query, ids, us }] }], peakRssBytes }`, as counts and codes: nothing
 * of a query or an answer is left, so a workflow's trace can hold it. Null for a round that didn't finish. An answer
 * that never came is left out, or null. A time or size that can't be right leaves both null.
 */
export function observe(expected, round, compared) {
  if (!((round?.passes.length ?? 0) > 0)) return null;
  const wrong = round.passes.flatMap((pass) => mismatchesOf(expected, pass.answers, compared));
  const times = round.passes.flatMap((pass) => pass.answers.map((one) => one.us));
  const sound = times.length > 0 && times.every(isMeasure) && isMeasure(round.peakRssBytes);
  return {
    passes: round.passes.length,
    queryCount: round.passes.length * expected.length,
    mismatchCount: wrong.length,
    gates: [...new Set(wrong)],
    p95Us: sound ? nearestRank(times, 95) : null,
    peakRssBytes: sound ? round.peakRssBytes : null,
  };
}

/**
 * The verdict on a contest. `edits` is the files a candidate may change; `contestants` each slot's `changedPaths` and
 * `checks`, and `refused`, codes for a candidate that can't be taken at all; `rounds`, in order, each slot's round as
 * observed.
 */
export function judge({ policy, edits, contestants, rounds }) {
  const failedGates = [];
  const fail = (slot, gates) => {
    for (const gate of new Set(gates)) failedGates.push({ slot, gate });
    return gates.length > 0;
  };
  const end = (winner, reason) => ({
    winner,
    standing: SLOTS.includes(winner) ? "provisional" : "final",
    reasons: [reason],
    failedGates,
  });

  const wrongIn = (slot) => [
    ...(contestants[slot].refused ?? []),
    ...(contestants[slot].checks.some((one) => one.status === "failed") ? ["checks_failed"] : []),
    ...(contestants[slot].changedPaths.every((path) => edits.includes(path))
      ? []
      : ["path_forbidden"]),
    ...rounds.flatMap((round) => round[slot]?.gates ?? []),
  ];
  // What keeps `slot` from being judged at all, right or wrong: the evidence isn't all there.
  const missingIn = (slot) => {
    const { checks } = contestants[slot];
    const whole = (round) => round[slot] && round[slot].passes === round.baseline?.passes;
    return [
      ...(checks.length > 0 && checks.every((one) => one.status !== "broken")
        ? []
        : ["checks_broken"]),
      ...(rounds.length === policy.rounds && rounds.every(whole) ? [] : ["round_incomplete"]),
      ...(rounds.filter(whole).every((round) => round[slot].p95Us !== null)
        ? []
        : ["measurement_invalid"]),
    ];
  };

  if (fail("baseline", [...wrongIn("baseline"), ...missingIn("baseline")])) {
    return end("inconclusive", "baseline_invalid");
  }
  const right = SLOTS.filter((slot) => !fail(slot, wrongIn(slot)));
  if (right.length === 0) return end("baseline", "none_qualified");
  if (right.map((slot) => fail(slot, missingIn(slot))).includes(true)) {
    return end("inconclusive", "evidence_missing");
  }

  const measured = (slot) => rounds.map((round) => round[slot]);
  const p95s = (slot) => measured(slot).map((one) => one.p95Us);
  const median = (slot) => nearestRank(p95s(slot), 50);
  const base = measured("baseline");
  const spread = Math.max(...p95s("baseline")) - Math.min(...p95s("baseline"));
  if (!atMost(spread, policy.noiseBp, median("baseline"))) {
    fail("baseline", ["unsteady"]);
    return end("inconclusive", "baseline_unsteady");
  }

  const qualified = right.filter((slot) => {
    const mine = measured(slot);
    // Better by `improvementBp` is taking at most the rest of the baseline's time in the same round.
    const won = mine.filter((one, index) =>
      atMost(one.p95Us, 10_000 - policy.improvementBp, base[index].p95Us),
    );
    const held = mine.every((one, index) =>
      atMost(one.peakRssBytes, policy.memoryBp, base[index].peakRssBytes),
    );
    return !fail(slot, [
      ...(won.length >= policy.winningRounds ? [] : ["not_faster"]),
      ...(held ? [] : ["memory_over"]),
    ]);
  });
  if (qualified.length === 0) return end("baseline", "none_qualified");
  if (qualified.length === 1) return end(qualified[0], "only_one_qualified");
  const [faster, slower] = qualified.toSorted((a, b) => median(a) - median(b));
  return atMost(median(slower) - median(faster), policy.tieBp, median(slower))
    ? end("tie", "too_close")
    : end(faster, "faster");
}

// What a contest was, apart from how it came out: a rerun is of the same contest only where all of it is the same.
const contestOf = ({ synthetic, run, candidates }) =>
  JSON.stringify([
    synthetic,
    run.inputDigest,
    run.baseCommit,
    run.adapterVersion,
    run.policyDigest,
    run.seed,
    SLOTS.map((slot) => candidates.findLast((one) => one.slot === slot)?.patchDigest ?? null),
  ]);
const evaluatorsOf = ({ measurements }) =>
  [...new Set(measurements.map((one) => `${one.evaluatorDigest} ${one.corpusDigest}`))].join();

/**
 * What a decision (a win, a tie, or a baseline that stays) comes to once it was run again, from both runs' manifests,
 * neither of which it changes. A rerun that agrees makes it stand; one with any other outcome takes it back; one that
 * couldn't tell does neither.
 */
export function confirm(first, rerun) {
  if ((first.verdict?.winner ?? "inconclusive") === "inconclusive") {
    throw new Error(`${first.run.runId} has no decision to check`);
  }
  const fresh = rerun.run.parentId === first.run.runId && rerun.run.runId !== first.run.runId;
  // One that finished no round names no evaluator, and claims nothing.
  const claims = rerun.verdict?.winner !== "inconclusive" || rerun.measurements.length > 0;
  if (
    !fresh ||
    rerun.run.state !== "completed" ||
    contestOf(first) !== contestOf(rerun) ||
    (claims && evaluatorsOf(first) !== evaluatorsOf(rerun))
  ) {
    throw new Error(`${rerun.run.runId} isn't a fresh rerun of ${first.run.runId}`);
  }
  const rerunId = rerun.run.runId;
  const { winner } = rerun.verdict;
  if (winner === "inconclusive") {
    return { ...first.verdict, reasons: [...first.verdict.reasons, "rerun_inconclusive"], rerunId };
  }
  if (winner === first.verdict.winner) return { ...first.verdict, standing: "reproduced", rerunId };
  const reasons = ["rerun_disagrees"];
  return { ...first.verdict, winner: "inconclusive", standing: "final", reasons, rerunId };
}
