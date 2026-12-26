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

/** What is wrong with one pass's answers, a code for each query it is wrong in; none when every query is right. */
export function mismatchesOf(expected, answers, compared) {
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

/** A round as measured: its p95 over every answer of every pass, and the most memory it held. Null for one that wasn't. */
export function measureOf(round) {
  const times = (round?.passes ?? []).flatMap((pass) => pass.answers.map((one) => one.us));
  if (times.length === 0 || !times.every(isMeasure) || !isMeasure(round.peakRssBytes)) return null;
  return { p95Us: nearestRank(times, 95), peakRssBytes: round.peakRssBytes };
}

/**
 * The verdict on a contest. `expected` is every query with its ids in order; `edits` the files a candidate may change;
 * `contestants` each slot's `changedPaths` and `checks`; `rounds`, in order, each slot's `{ passes: [{ answers: [{ query,
 * ids, us }] }], peakRssBytes }`, or null for one that didn't finish. An answer that never came is left out, or null.
 */
export function judge({ policy, edits, expected, contestants, rounds }) {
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
    ...(contestants[slot].checks.some((one) => one.status === "failed") ? ["checks_failed"] : []),
    ...(contestants[slot].changedPaths.every((path) => edits.includes(path))
      ? []
      : ["path_forbidden"]),
    ...rounds
      .flatMap((round) => round[slot]?.passes ?? [])
      .flatMap((pass) => mismatchesOf(expected, pass.answers, policy.resultsCompared)),
  ];
  // What keeps `slot` from being judged at all, right or wrong: the evidence isn't all there.
  const missingIn = (slot) => {
    const { checks } = contestants[slot];
    const whole = (round) =>
      (round[slot]?.passes.length ?? 0) > 0 &&
      round[slot].passes.length === round.baseline?.passes.length;
    return [
      ...(checks.length > 0 && checks.every((one) => one.status !== "broken")
        ? []
        : ["checks_broken"]),
      ...(rounds.length === policy.rounds && rounds.every(whole) ? [] : ["round_incomplete"]),
      ...(rounds.filter(whole).every((round) => measureOf(round[slot]) !== null)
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

  const measured = (slot) => rounds.map((round) => measureOf(round[slot]));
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
const contestOf = ({ synthetic, run, candidates, measurements }) =>
  JSON.stringify([
    synthetic,
    run.inputDigest,
    run.baseCommit,
    run.adapterVersion,
    run.policyDigest,
    run.seed,
    SLOTS.map((slot) => candidates.findLast((one) => one.slot === slot)?.patchDigest ?? null),
    [...new Set(measurements.map((one) => [one.evaluatorDigest, one.corpusDigest].join()))],
  ]);

/**
 * What a provisional win comes to once it was run again, from both runs' manifests, neither of which it changes. A
 * rerun that agrees makes it stand; one with any other outcome takes it back; one that couldn't tell does neither.
 */
export function confirm(first, rerun) {
  if (first.verdict?.standing !== "provisional") {
    throw new Error(`${first.run.runId} has no provisional win to confirm`);
  }
  const fresh = rerun.run.parentId === first.run.runId && rerun.run.runId !== first.run.runId;
  if (!fresh || rerun.run.state !== "completed" || contestOf(first) !== contestOf(rerun)) {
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
