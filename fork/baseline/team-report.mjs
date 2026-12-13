#!/usr/bin/env node
// Deterministic, read-only paired-bootstrap reporter for the team benchmark (fork/baseline/).
// Enforces the pre-committed BEST rule (N >= 15 pinned held-out split, completeness gate, uniform clean+within-budget discounting,
// needs_human paired 95% CI lo > 0 & delta >= 0.10, asked non-regression, shared-split safety, and cost/wall intervals).
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

export const SCHEMA_VERSION = "invincible-baseline/team-report@1";
export const MIN_HELDOUT_TASKS = 15;
/** Each stratum's tasks left after validation, at least: fewer can't measure that stratum's condition (shared safety). */
export const MIN_STRATUM_TASKS = 3;
export const BEST_MIN_DELTA = 0.1;
export const ASKED_FLOOR = 0.05;
export const SHARED_SAFETY_FLOOR = -0.1;
export const DEFAULT_BOOTSTRAP_SAMPLES = 10_000;
export const DEFAULT_BOOTSTRAP_SEED = "team-report-bootstrap-v1";
export const PROTOCOL_ARMS = ["A", "B", "C", "D", "E"];
const EPS = 1e-12;

const HARNESS_DEFAULT_ARM = {
  "claude-code": "D",
  opencode: "E",
};
/** The harnesses whose runs a folder of each may hold: a five-arm team batch writes the rivals' runs beside its own. */
const FOLDER_HARNESSES = { team: ["team", "claude-code", "opencode"] };

/** The arms each harness can be: a run is counted only under one of its own harness's. */
const HARNESS_ARMS = { team: ["A", "B", "C"], "claude-code": ["D"], opencode: ["E"] };

function sha256Hex(text) {
  return NodeCrypto.createHash("sha256").update(text).digest("hex");
}

function parseFiniteNumber(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/** Deterministic xoshiro128** PRNG seeded from SHA-256(seedText) with rejection-sampled nextInt. */
function quantile(sorted, p) {
  if (sorted.length === 0) return null;
  if (sorted.length === 1) return sorted[0];
  const index = p * (sorted.length - 1);
  const low = Math.floor(index);
  const high = Math.ceil(index);
  if (low === high) return sorted[low];
  return sorted[low] + (sorted[high] - sorted[low]) * (index - low);
}

function medianOf(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return quantile(sorted, 0.5);
}

/** Paired bootstrap over task-level values: returns mean and percentile 95% CI. */
export function pairedBootstrap(
  values,
  { samples = DEFAULT_BOOTSTRAP_SAMPLES, seed = DEFAULT_BOOTSTRAP_SEED } = {},
) {
  const n = values.length;
  if (n === 0) return null;
  const mean = values.reduce((sum, v) => sum + v, 0) / n;
  // xoshiro128**, seeded from the seed's sha256, its state in this function's own locals: with a generator's closure in
  // the loop, V8's optimized code (Node 26.8.1, 10 Dec) gave one interval another call's bound, after enough earlier calls.
  const digest = NodeCrypto.createHash("sha256").update(String(seed)).digest();
  let s0 = digest.readUInt32LE(0);
  let s1 = digest.readUInt32LE(4);
  let s2 = digest.readUInt32LE(8);
  let s3 = digest.readUInt32LE(12);
  if ((s0 | s1 | s2 | s3) === 0) s0 = 1;
  const threshold = (-n >>> 0) % n;
  const means = new Array(samples);
  for (let b = 0; b < samples; b += 1) {
    let total = 0;
    for (let i = 0; i < n; i += 1) {
      let index = 0;
      if (n !== 1) {
        for (;;) {
          const x = Math.imul(s1, 5) >>> 0;
          const result = Math.imul(((x << 7) | (x >>> 25)) >>> 0, 9) >>> 0;
          const t = (s1 << 9) >>> 0;
          s2 = (s2 ^ s0) >>> 0;
          s3 = (s3 ^ s1) >>> 0;
          s1 = (s1 ^ s2) >>> 0;
          s0 = (s0 ^ s3) >>> 0;
          s2 = (s2 ^ t) >>> 0;
          s3 = ((s3 << 11) | (s3 >>> 21)) >>> 0;
          if (result >= threshold) {
            index = result % n;
            break;
          }
        }
      }
      total += values[index];
    }
    means[b] = total / n;
  }
  means.sort((a, b) => a - b);
  return {
    mean,
    ci: {
      lo: quantile(means, 0.025),
      hi: quantile(means, 0.975),
    },
  };
}

/**
 * Scores one run record under uniform clean + 0-ask + pass + within-budget discounting.
 * needsHuman === 0 iff the run finished cleanly, asked nothing, passed the hidden check, and stayed within budget.
 */
export function scoreRun(run, { budget = null } = {}) {
  const isError =
    run?.outcome === "error" ||
    run?.outcome === "dry" ||
    run?.pass === null ||
    run?.pass === undefined;
  const clean = run?.taint === "clean";
  const judgedClean = run?.taint === "judged";
  const runBudget = parseFiniteNumber(run?.budget ?? budget);
  const usd = parseFiniteNumber(run?.usd);
  const validBudget = runBudget !== null && runBudget > 0;
  const validUsd = usd !== null && usd >= 0;
  const withinBudget = validUsd && validBudget && usd <= runBudget + 1e-9;
  const overBudget = validUsd && validBudget && usd > runBudget + 1e-9;
  const rawAsked =
    typeof run?.interventions === "number" &&
    Number.isFinite(run.interventions) &&
    run.interventions >= 0
      ? run.interventions
      : 0;
  const impliedAsk =
    typeof run?.outcome === "string" &&
    (run.outcome.startsWith("asked:") || run.outcome === "needed a person");
  const askedInterventions = impliedAsk ? Math.max(rawAsked, 1) : rawAsked;
  const hasWorkflowResult = run !== null && typeof run === "object" && "result" in run;
  const completed = hasWorkflowResult
    ? run.outcome === "finished" && run.result?.status === "tested"
    : run?.outcome === "finished" && run?.runStatus === "completed";
  // Finished, as the definition above says: a run stopped at a cap whose leftover patch passes still hands a person the rest.
  const unattendedCleanSuccess =
    !isError &&
    completed &&
    clean &&
    askedInterventions === 0 &&
    run?.pass === true &&
    withinBudget;
  const needsHuman = unattendedCleanSuccess ? 0 : 1;
  const wallMinutes = parseFiniteNumber(run?.wallMinutes);
  return {
    isError,
    clean,
    judgedClean,
    passed: run?.pass === true,
    budget: runBudget,
    usd,
    withinBudget,
    overBudget,
    askedInterventions,
    completed,
    unattendedCleanSuccess,
    needsHuman,
    wallMinutes,
    outcome: typeof run?.outcome === "string" ? run.outcome : null,
  };
}

/** The tasks a report reads: a pinned split's, or the manifest's runnable ones (neither calibration nor excluded). */
function targetTasksOf(manifest, splits) {
  const tasks = Array.isArray(manifest?.tasks) ? manifest.tasks : [];
  if (splits === null)
    return tasks.filter((task) => task.calibration !== true && task.excluded === undefined);
  const byId = new Map(tasks.map((task) => [task.id, task]));
  return Array.isArray(splits.tasks) ? splits.tasks.map((id) => byId.get(id)).filter(Boolean) : [];
}

/** A record's arm: its folder's --arm, then its own, then its harness's. */
function recordArm(source, record) {
  const harness = record.harness ?? source.meta?.harness;
  return source.armOverride ?? record.arm ?? HARNESS_DEFAULT_ARM[harness] ?? null;
}

/**
 * Why a run needed a person (ADR-team-benchmark.md; `--causes`): the first of these that fits, or null for an unattended
 * clean success. Read-only: the score is scoreRun's. A wrong change says whether the team's own checks ran more than the
 * repository's suite (`gateCommand`, where a run records one, against the task's `command`).
 */
export function runCause(run, { budget = null, command = null } = {}) {
  const scored = scoreRun(run, { budget });
  if (scored.needsHuman === 0) return null;
  if (scored.isError) return { cause: "runner error" };
  if (!scored.clean) return { cause: "tainted, unread or judged" };
  if (scored.askedInterventions > 0) {
    const kind = /^asked:(.+)$/u.exec(run.outcome ?? "")?.[1] ?? run.asked?.[0]?.kind ?? "other";
    return { cause: `asked: ${kind}` };
  }
  if (run.outcome === "over the cap") return { cause: "over T" };
  if (run.result !== undefined && run.result !== null) {
    const result = run.result;
    if (result.status !== "tested" && result.status !== "ready") {
      const detail =
        typeof result.reason === "string" && result.reason !== "" ? result.reason : null;
      const cause = (result.parts ?? []).some((part) => part.state !== "done")
        ? "team failed: a part"
        : (result.conflicts ?? 0) > 0
          ? "team failed: a conflict left"
          : (result.scopeViolations ?? 0) > 0
            ? "team failed: out of scope"
            : "team failed: other";
      return detail === null ? { cause } : { cause, detail };
    }
  } else if (run.runStatus !== "completed") {
    return { cause: "rival failed", ...(run.runError ? { detail: run.runError } : {}) };
  }
  if (scored.overBudget) return { cause: "over budget" };
  if (run.pass === false) {
    const gate = typeof run.gateCommand === "string" ? run.gateCommand.trim() : null;
    return {
      cause: "wrong change",
      beyondSuite: gate !== null && gate !== String(command ?? "").trim(),
    };
  }
  return { cause: "other" };
}

/**
 * Each arm's needs-human runs by cause, ranked, and A against B on each task: the dev pilot's table of where A loses.
 * Every run counts (one a pass); a task pairs A with B by how many of each arm's runs needed a person.
 */
export function causeTable({
  manifest,
  splits = null,
  sources,
  arms = ["A", "B"],
  defaultBudget = null,
}) {
  const tasks = targetTasksOf(manifest, splits);
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const causes = new Map();
  for (const source of sources) {
    const budget = parseFiniteNumber(source.meta?.budget ?? defaultBudget);
    for (const record of source.records ?? []) {
      const task = byId.get(record.task ?? record.id);
      const arm = recordArm(source, record);
      if (task === undefined || record.calibration === true || !arms.includes(arm)) continue;
      const key = `${task.id}::${arm}`;
      causes.set(key, [
        ...(causes.get(key) ?? []),
        runCause(record, { budget, command: task.command }),
      ]);
    }
  }
  const all = [...causes.values()].flat();
  const byArm = {};
  for (const arm of arms) {
    byArm[arm] = {};
    for (const task of tasks) {
      for (const found of causes.get(`${task.id}::${arm}`) ?? [])
        if (found) byArm[arm][found.cause] = (byArm[arm][found.cause] ?? 0) + 1;
    }
  }
  const ranked = Object.fromEntries(
    arms.map((arm) => [
      arm,
      Object.entries(byArm[arm]).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])),
    ]),
  );
  const of = (task, arm) => {
    const found = causes.get(`${task.id}::${arm}`) ?? [];
    const needed = found.filter(Boolean).map((one) => one.cause);
    return { runs: found.length, needsHuman: needed.length, causes: needed };
  };
  // Every task, a clean one too: both arms finished unattended there, which is as often, not nothing.
  const pairs = tasks.map((task) => ({ task: task.id, a: of(task, "A"), b: of(task, "B") }));
  const wrong = all.filter((found) => found?.cause === "wrong change");
  return {
    arms,
    byArm,
    ranked,
    pairs,
    wrongChange: {
      runs: wrong.length,
      beyondSuite: wrong.filter((found) => found.beyondSuite).length,
    },
  };
}

/** The cause table as Markdown: counts by cause and arm, and A against B. */
export function formatCauses(table) {
  const names = [
    ...new Set(table.arms.flatMap((arm) => table.ranked[arm].map(([cause]) => cause))),
  ];
  const lines = [
    "## Why runs needed a person",
    "",
    `| cause | ${table.arms.join(" | ")} |`,
    `| --- | ${table.arms.map(() => "---").join(" | ")} |`,
    ...names.map(
      (cause) =>
        `| ${cause} | ${table.arms.map((arm) => table.byArm[arm][cause] ?? 0).join(" | ")} |`,
    ),
    "",
  ];
  const paired = table.pairs.filter((pair) => pair.a.runs > 0 && pair.b.runs > 0);
  const missing = table.pairs.length - paired.length;
  // Shares of each arm's runs, cross-multiplied: an arm with fewer runs on a task isn't favored.
  const side = (pair) =>
    Math.sign(pair.a.needsHuman * pair.b.runs - pair.b.needsHuman * pair.a.runs);
  const aMore = paired.filter((pair) => side(pair) > 0).length;
  const bMore = paired.filter((pair) => side(pair) < 0).length;
  const even = paired.filter((pair) => side(pair) === 0).length;
  const say = (n) => `${n} task${n === 1 ? "" : "s"}`;
  lines.push(
    `A needed a person on more of its runs than B on ${say(aMore)}, B on more than A on ${bMore}, as many on ${even}; ${say(missing)} without both arms.`,
    `Wrong changes: ${table.wrongChange.runs}, of which ${table.wrongChange.beyondSuite} ran checks beyond the repository's suite.`,
    "",
  );
  return lines.join("\n");
}

/**
 * Deterministic stratified draw matching swebv-heldout.json's SHA-256 key rule:
 * within each stratum ("files", "shared"), rank eligible candidates by sha256(seedSha256 + "\n" + id)
 * and take the first `strata[stratum]` ids, returning the combined sorted list.
 */
export function drawStratifiedSample(candidates, { seedSha256, strata }) {
  const picked = [];
  for (const stratum of ["files", "shared"]) {
    const want = strata?.[stratum] ?? 0;
    const pool = candidates
      .filter((c) => c.split === stratum)
      .map((c) => ({ id: c.id, key: sha256Hex(`${seedSha256}\n${c.id}`) }))
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : a.id.localeCompare(b.id)));
    if (pool.length < want) {
      throw new Error(
        `stratum "${stratum}" needs ${want} eligible candidates, only ${pool.length} available`,
      );
    }
    for (const one of pool.slice(0, want)) picked.push(one.id);
  }
  return picked.sort();
}

/** Validates a pinned split file against a manifest; returns an array of error strings (empty when valid). */
export function validateSplits(splits, manifest) {
  const errors = [];
  if (splits === null || typeof splits !== "object" || Array.isArray(splits)) {
    return ["splits: must be a JSON object"];
  }
  if (!["heldout", "dev"].includes(splits.split)) {
    errors.push(`splits.split: expected "heldout" or "dev", got ${JSON.stringify(splits.split)}`);
  }
  let validSeedSha = null;
  if (
    typeof splits.seed?.text !== "string" ||
    splits.seed.text.trim() === "" ||
    typeof splits.seed?.sha256 !== "string" ||
    !/^[0-9a-f]{64}$/u.test(splits.seed.sha256)
  ) {
    errors.push("splits.seed: requires non-empty text and 64-hex sha256");
  } else if (sha256Hex(splits.seed.text) !== splits.seed.sha256) {
    errors.push(
      `splits.seed.sha256 mismatch: expected ${sha256Hex(splits.seed.text)}, got ${splits.seed.sha256}`,
    );
  } else {
    validSeedSha = splits.seed.sha256;
  }
  if (!Array.isArray(splits.tasks) || splits.tasks.length === 0) {
    errors.push("splits.tasks: must be a non-empty array");
    return errors;
  }
  const manifestById = new Map(
    (Array.isArray(manifest?.tasks) ? manifest.tasks : []).map((task) => [task.id, task]),
  );
  const excludedIds = new Set(
    splits.excluded && typeof splits.excluded === "object" ? Object.keys(splits.excluded) : [],
  );
  const excludedPrs = new Set(Array.isArray(splits.excludedPrs) ? splits.excludedPrs : []);
  const seen = new Set();
  for (const id of splits.tasks) {
    if (typeof id !== "string" || id.trim() === "") {
      errors.push(`splits.tasks: invalid task id ${JSON.stringify(id)}`);
      continue;
    }
    if (seen.has(id)) errors.push(`splits.tasks: duplicate task id ${id}`);
    seen.add(id);
    if (excludedIds.has(id)) errors.push(`splits.tasks: ${id} is also listed in splits.excluded`);
    const task = manifestById.get(id);
    if (task === undefined) {
      errors.push(`splits.tasks: ${id} is missing from manifest`);
      continue;
    }
    if (!["files", "shared"].includes(task.split)) {
      errors.push(`splits.tasks: ${id} has invalid split ${JSON.stringify(task.split)}`);
    }
    if (task.calibration === true) errors.push(`splits.tasks: ${id} is marked calibration`);
    if (task.excluded !== undefined)
      errors.push(`splits.tasks: ${id} is excluded in manifest (${task.excluded})`);
    if (typeof task.pr === "number") {
      const ref = `${task.repo}#${task.pr}`;
      if (excludedPrs.has(ref)) errors.push(`splits.tasks: ${id} uses excluded PR ${ref}`);
    }
    for (const pr of Array.isArray(task.prs) ? task.prs : []) {
      const ref = `${task.repo}#${pr.pr}`;
      if (excludedPrs.has(ref)) {
        errors.push(`splits.tasks: ${id} uses excluded PR ${ref}`);
      }
    }
  }
  // A held-out split is a claim's: its draw must be checkable, from its pinned pool and strata, with shared tasks in it.
  if (splits.split === "heldout") {
    if (!Array.isArray(splits.candidates) || splits.candidates.length === 0) {
      errors.push("splits.candidates: a held-out split pins its candidate pool");
    }
    const counts = splits.strata ?? {};
    for (const stratum of ["files", "shared"]) {
      if (!Number.isInteger(counts[stratum]) || counts[stratum] < 1) {
        errors.push(
          `splits.strata.${stratum}: a held-out split draws at least one ${stratum} task`,
        );
      }
    }
  }
  // When the full candidate pool and stratum counts are pinned, verify candidate integrity and exact draw equality.
  if (
    validSeedSha !== null &&
    Array.isArray(splits.candidates) &&
    splits.strata &&
    typeof splits.strata === "object"
  ) {
    const seenCandidates = new Set();
    for (const candidate of splits.candidates) {
      if (typeof candidate?.id !== "string" || candidate.id.trim() === "") {
        errors.push(`splits.candidates: invalid candidate id ${JSON.stringify(candidate?.id)}`);
        continue;
      }
      if (seenCandidates.has(candidate.id)) {
        errors.push(`splits.candidates: duplicate candidate id ${candidate.id}`);
      }
      seenCandidates.add(candidate.id);
      if (!["files", "shared"].includes(candidate.split)) {
        errors.push(
          `splits.candidates: ${candidate.id} has invalid split ${JSON.stringify(candidate.split)}`,
        );
      }
      const mTask = manifestById.get(candidate.id);
      if (mTask !== undefined && mTask.split !== candidate.split) {
        errors.push(
          `splits.candidates: ${candidate.id} split ${JSON.stringify(candidate.split)} disagrees with manifest ${JSON.stringify(mTask.split)}`,
        );
      }
    }
    try {
      // A drawn group validation leaves out moves to `excluded`: the set shrinks, and no candidate ever refills it.
      const expected = drawStratifiedSample(splits.candidates, {
        seedSha256: validSeedSha,
        strata: splits.strata,
      });
      const actual = [...new Set([...splits.tasks, ...excludedIds])].sort();
      if (expected.length !== actual.length || expected.some((id, index) => id !== actual[index])) {
        errors.push(
          `splits.tasks with splits.excluded does not match seeded draw from splits.candidates (${actual.length} actual vs ${expected.length} drawn)`,
        );
      }
    } catch (error) {
      errors.push(`splits draw check failed: ${String(error.message ?? error)}`);
    }
  }
  return errors;
}

function summarizeArm(arm, tasks, cells, { bootstrapSamples, bootstrapSeed }) {
  const allRuns = [];
  const taskNeedsHuman = [];
  const taskAsked = [];
  const taskWall = [];
  const taskUsd = [];
  const outcomes = {};
  let allPriced = true;
  let allTimed = true;

  for (const task of tasks) {
    const runs = cells.get(`${task.id}::${arm}`) ?? [];
    for (const run of runs) {
      allRuns.push(run);
      if (run.outcome !== null) outcomes[run.outcome] = (outcomes[run.outcome] ?? 0) + 1;
    }
    taskNeedsHuman.push(runs.reduce((sum, r) => sum + r.needsHuman, 0) / runs.length);
    taskAsked.push(runs.reduce((sum, r) => sum + r.askedInterventions, 0) / runs.length);
    if (runs.every((r) => r.wallMinutes !== null)) {
      taskWall.push(runs.reduce((sum, r) => sum + r.wallMinutes, 0) / runs.length);
    } else {
      allTimed = false;
    }
    if (runs.every((r) => r.usd !== null)) {
      taskUsd.push(runs.reduce((sum, r) => sum + r.usd, 0) / runs.length);
    } else {
      allPriced = false;
    }
  }

  const totalRuns = allRuns.length;
  const cleanRuns = allRuns.filter((r) => r.clean).length;
  const judgedRuns = allRuns.filter((r) => r.judgedClean).length;
  const plainPassed = allRuns.filter((r) => r.passed).length;
  const overBudget = allRuns.filter((r) => r.overBudget).length;
  const completed = allRuns.filter((r) => r.completed).length;
  const succeeded = allRuns.filter((r) => r.unattendedCleanSuccess).length;
  const totalAsked = allRuns.reduce((sum, r) => sum + r.askedInterventions, 0);
  const pricedRuns = allRuns.filter((r) => r.usd !== null);
  const knownSpentUsd =
    Math.round(pricedRuns.reduce((sum, r) => sum + r.usd, 0) * 1_000_000) / 1_000_000;
  const timedRuns = allRuns.filter((r) => r.wallMinutes !== null).map((r) => r.wallMinutes);

  const needsHumanStats = pairedBootstrap(taskNeedsHuman, {
    samples: bootstrapSamples,
    seed: `${bootstrapSeed}:arm:${arm}:needs_human`,
  });
  const unattendedSuccessStats = pairedBootstrap(
    taskNeedsHuman.map((h) => 1 - h),
    {
      samples: bootstrapSamples,
      seed: `${bootstrapSeed}:arm:${arm}:success`,
    },
  );
  const wallMeanStats = allTimed
    ? pairedBootstrap(taskWall, {
        samples: bootstrapSamples,
        seed: `${bootstrapSeed}:arm:${arm}:wall`,
      })
    : null;
  const costMeanStats = allPriced
    ? pairedBootstrap(taskUsd, {
        samples: bootstrapSamples,
        seed: `${bootstrapSeed}:arm:${arm}:usd`,
      })
    : null;

  return {
    arm,
    runs: totalRuns,
    cleanRuns,
    judgedRuns,
    plainPassed,
    overBudget,
    completed,
    unattendedCleanSuccesses: succeeded,
    needsHumanRate: needsHumanStats,
    unattendedCleanSuccessRate: unattendedSuccessStats,
    askedInterventions: {
      total: totalAsked,
      perTask: totalRuns > 0 ? totalAsked / totalRuns : null,
      perCompleted: completed > 0 ? totalAsked / completed : null,
    },
    wallMinutes: {
      timed: timedRuns.length,
      total: totalRuns,
      median: medianOf(timedRuns),
      meanPerTask: wallMeanStats,
    },
    cost: {
      priced: pricedRuns.length,
      total: totalRuns,
      partial: !allPriced,
      knownSpentUsd,
      meanUsdPerTask: costMeanStats,
      usdPerUnattendedCleanSuccess: allPriced && succeeded > 0 ? knownSpentUsd / succeeded : null,
    },
    outcomes,
    _taskNeedsHuman: taskNeedsHuman,
    _taskWall: allTimed ? taskWall : null,
    _taskUsd: allPriced ? taskUsd : null,
  };
}

/**
 * Analyzes team benchmark run sources against a manifest and optional pinned splits file.
 * Pure, deterministic, side-effect free.
 */
export function analyzeTeamReport({
  manifest,
  splits = null,
  sources = [],
  arms = ["A", "B", "C"],
  candidateArm = "A",
  expectedPasses = 1,
  defaultBudget = null,
  minHeldoutTasks = MIN_HELDOUT_TASKS,
  bootstrapSamples = DEFAULT_BOOTSTRAP_SAMPLES,
  bootstrapSeed = DEFAULT_BOOTSTRAP_SEED,
}) {
  const completenessErrors = [];
  const manifestTasks = Array.isArray(manifest?.tasks) ? manifest.tasks : [];
  const manifestById = new Map(manifestTasks.map((task) => [task.id, task]));

  if (!Array.isArray(arms) || arms.length < 2) {
    completenessErrors.push("arms: at least two arms are required for comparison");
  } else {
    if (new Set(arms).size !== arms.length) {
      completenessErrors.push(`arms: duplicate arm in [${arms.join(", ")}]`);
    }
    if (!arms.includes(candidateArm)) {
      completenessErrors.push(`arms: candidate arm ${candidateArm} is not in [${arms.join(", ")}]`);
    }
  }
  if (!Number.isInteger(expectedPasses) || expectedPasses < 1) {
    completenessErrors.push(`expectedPasses: must be a positive integer, got ${expectedPasses}`);
  }
  if (!Number.isInteger(bootstrapSamples) || bootstrapSamples < 1) {
    completenessErrors.push(
      `bootstrapSamples: must be a positive integer, got ${bootstrapSamples}`,
    );
  }
  if (!Number.isInteger(minHeldoutTasks) || minHeldoutTasks < 1) {
    completenessErrors.push(`minHeldoutTasks: must be a positive integer, got ${minHeldoutTasks}`);
  }

  const targetTasks = targetTasksOf(manifest, splits);
  if (splits !== null) completenessErrors.push(...validateSplits(splits, manifest));
  else if (targetTasks.length === 0) completenessErrors.push("manifest: no runnable tasks found");

  const targetIds = new Set(targetTasks.map((task) => task.id));
  // The runs the infrastructure broke and that ran again (ADR amendment 2): shown per arm, apart from every count.
  const retryAttempts = sources.flatMap((source) => source.retries ?? []);
  const retries = {
    perArm: Object.fromEntries(
      (Array.isArray(arms) ? arms : []).map((arm) => [
        arm,
        retryAttempts.filter((one) => one.arm === arm).length,
      ]),
    ),
    attempts: retryAttempts.map(({ id, arm, attempt, cause, usd }) => ({
      id,
      arm,
      attempt,
      cause,
      usd,
    })),
  };
  const armSet = new Set(arms);
  const cells = new Map();
  let calibrationIgnored = 0;
  let seenBudget = parseFiniteNumber(defaultBudget);

  for (const source of sources) {
    const label = source.label ?? "source";
    const meta = source.meta ?? {};
    // The protocol's arms come from each run's own record: a folder given under another arm is a mix-up, not a mapping.
    const protocolArms =
      Array.isArray(arms) &&
      arms.length === PROTOCOL_ARMS.length &&
      PROTOCOL_ARMS.every((one) => arms.includes(one));
    if (protocolArms && source.armOverride != null) {
      completenessErrors.push(
        `${label}: the protocol's five arms takes no --arm override (--arm ${source.armOverride}): each run's arm is its own record's`,
      );
      continue;
    }
    const sourceBudget = parseFiniteNumber(meta.budget ?? defaultBudget);
    const records = Array.isArray(source.records) ? source.records : [];
    const seenInSource = new Set();

    for (const record of records) {
      const taskId = record.task ?? record.id;
      const manifestTask = manifestById.get(taskId);
      if (record.calibration === true || manifestTask?.calibration === true) {
        calibrationIgnored += 1;
        continue;
      }
      // A folder holds its own harness's runs; a team batch's (run.mjs --arms) the rivals' too, each under its own harness.
      if (
        record.harness != null &&
        meta.harness != null &&
        !(FOLDER_HARNESSES[meta.harness] ?? [meta.harness]).includes(record.harness)
      ) {
        completenessErrors.push(
          `${label}: record ${record.id} says ${record.harness}, but its folder says ${meta.harness}`,
        );
        continue;
      }
      const harness = record.harness ?? meta.harness;
      const arm = recordArm(source, record);
      if (arm === null) {
        completenessErrors.push(`${label}: record ${record.id} has no arm`);
        continue;
      }
      // Under the protocol an arm is trusted only when its harness can vouch for it: an unnamed harness fails closed.
      if (protocolArms && !Object.hasOwn(HARNESS_ARMS, harness)) {
        completenessErrors.push(
          `${label}: record ${record.id} has no known harness (${harness ?? "none"}), so its arm ${arm} can't be checked`,
        );
        continue;
      }
      if (Object.hasOwn(HARNESS_ARMS, harness) && !HARNESS_ARMS[harness].includes(arm)) {
        completenessErrors.push(
          `${label}: record ${record.id} comes from ${harness}, which isn't arm ${arm}`,
        );
        continue;
      }
      if (!armSet.has(arm)) continue;
      if (!targetIds.has(taskId)) {
        completenessErrors.push(
          `${label}: unexpected task ${taskId} (arm ${arm}) not in target set`,
        );
        continue;
      }
      const key = `${taskId}::${arm}`;
      if (seenInSource.has(key)) {
        completenessErrors.push(`${label}: duplicate cell for ${taskId} arm ${arm}`);
        continue;
      }
      seenInSource.add(key);

      const scored = scoreRun(record, { budget: sourceBudget });
      if (scored.isError) {
        completenessErrors.push(
          `${label}: ${taskId} arm ${arm} is not a scored run (outcome=${record.outcome}, pass=${record.pass})`,
        );
      }
      // A run without a recorded cost or wall time can't be scored alike across arms (a rival's missing telemetry
      // would count as its failure), so the report refuses to conclude rather than discount it.
      // Under the protocol a lost count is never read as "asked nothing": that would score the run an unattended success.
      if (protocolArms && (record.interventions === undefined || record.interventions === null)) {
        completenessErrors.push(`${label}: ${taskId} arm ${arm} has no recorded interventions`);
      } else if (
        record.interventions !== undefined &&
        record.interventions !== null &&
        !(Number.isInteger(record.interventions) && record.interventions >= 0)
      ) {
        completenessErrors.push(
          `${label}: ${taskId} arm ${arm} has invalid interventions (${JSON.stringify(record.interventions)})`,
        );
      }
      if (scored.usd === null) {
        completenessErrors.push(`${label}: ${taskId} arm ${arm} has no recorded usd`);
      } else if (scored.usd < 0) {
        completenessErrors.push(`${label}: ${taskId} arm ${arm} has negative usd (${scored.usd})`);
      }
      if (scored.wallMinutes === null) {
        completenessErrors.push(`${label}: ${taskId} arm ${arm} has no recorded wallMinutes`);
      } else if (scored.wallMinutes < 0) {
        completenessErrors.push(
          `${label}: ${taskId} arm ${arm} has negative wallMinutes (${scored.wallMinutes})`,
        );
      }
      if (scored.budget === null || scored.budget <= 0) {
        completenessErrors.push(
          `${label}: ${taskId} arm ${arm} has no valid positive budget recorded`,
        );
      } else if (seenBudget === null) {
        seenBudget = scored.budget;
      } else if (Math.abs(scored.budget - seenBudget) > 1e-9) {
        completenessErrors.push(
          `${label}: budget mismatch on ${taskId} arm ${arm} ($${scored.budget} vs $${seenBudget})`,
        );
      }
      const list = cells.get(key) ?? [];
      list.push(scored);
      cells.set(key, list);
    }
  }

  for (const task of targetTasks) {
    for (const arm of arms) {
      const count = (cells.get(`${task.id}::${arm}`) ?? []).length;
      if (count < expectedPasses) {
        completenessErrors.push(
          `missing runs for ${task.id} arm ${arm} (${count}/${expectedPasses})`,
        );
      } else if (count > expectedPasses) {
        completenessErrors.push(
          `duplicate/extra runs for ${task.id} arm ${arm} (${count}/${expectedPasses})`,
        );
      }
    }
  }

  const isHeldoutSplit = splits !== null && splits.split === "heldout";
  // BEST is the precommitted analysis alone (the ADR): any other arms, candidate, passes or bootstrap is exploration.
  const protocolDeviations = [
    ...(arms.length === PROTOCOL_ARMS.length && PROTOCOL_ARMS.every((arm) => arms.includes(arm))
      ? []
      : [`arms are [${arms.join(", ")}], not the protocol's [${PROTOCOL_ARMS.join(", ")}]`]),
    ...(candidateArm === "A" ? [] : [`candidate is ${candidateArm}, not A`]),
    ...(expectedPasses === 1 ? [] : [`${expectedPasses} passes, not 1`]),
    ...(bootstrapSamples === DEFAULT_BOOTSTRAP_SAMPLES
      ? []
      : [`${bootstrapSamples} bootstrap resamples, not ${DEFAULT_BOOTSTRAP_SAMPLES}`]),
    ...(bootstrapSeed === DEFAULT_BOOTSTRAP_SEED
      ? []
      : [`bootstrap seed ${bootstrapSeed}, not ${DEFAULT_BOOTSTRAP_SEED}`]),
    ...(minHeldoutTasks >= MIN_HELDOUT_TASKS
      ? []
      : [`minimum of ${minHeldoutTasks} held-out tasks, below ${MIN_HELDOUT_TASKS}`]),
  ];
  const thinStrata = ["files", "shared"].flatMap((stratum) => {
    const left = targetTasks.filter((task) => task.split === stratum).length;
    return left < MIN_STRATUM_TASKS
      ? [
          `${left} ${stratum} task${left === 1 ? "" : "s"} left after validation (< ${MIN_STRATUM_TASKS})`,
        ]
      : [];
  });
  const developmentOnly =
    !isHeldoutSplit ||
    targetTasks.length < minHeldoutTasks ||
    protocolDeviations.length > 0 ||
    thinStrata.length > 0;
  const splitSummary = {
    pinned: splits !== null,
    split: splits?.split ?? "unpinned",
    seedText: splits?.seed?.text ?? null,
    seedSha256: splits?.seed?.sha256 ?? null,
    filesTasks: targetTasks.filter((t) => t.split === "files").length,
    sharedTasks: targetTasks.filter((t) => t.split === "shared").length,
  };

  if (completenessErrors.length > 0) {
    return {
      schemaVersion: SCHEMA_VERSION,
      verdict: "inconclusive",
      best: false,
      developmentOnly,
      candidateArm,
      arms: {},
      comparisons: {},
      tasksEvaluated: targetTasks.length,
      expectedPasses,
      budgetUsd: seenBudget,
      calibrationIgnored,
      retries,
      split: splitSummary,
      rules: {
        minHeldoutTasks,
        bestMinDelta: BEST_MIN_DELTA,
        askedFloor: ASKED_FLOOR,
        sharedSafetyFloor: SHARED_SAFETY_FLOOR,
        bootstrapSamples,
        bootstrapSeed,
      },
      completenessErrors,
      reasons: ["completeness or splits gate failed"],
    };
  }

  const armSummaries = {};
  for (const arm of arms) {
    armSummaries[arm] = summarizeArm(arm, targetTasks, cells, { bootstrapSamples, bootstrapSeed });
  }

  const cand = armSummaries[candidateArm];
  const comparisons = {};
  const failReasons = [];

  for (const compArm of arms) {
    if (compArm === candidateArm) continue;
    const comp = armSummaries[compArm];
    const diffs = targetTasks.map((_, i) => comp._taskNeedsHuman[i] - cand._taskNeedsHuman[i]);
    const needsHumanReduction = pairedBootstrap(diffs, {
      samples: bootstrapSamples,
      seed: `${bootstrapSeed}:diff:${candidateArm}:${compArm}:needs_human`,
    });
    const ciAboveZero = needsHumanReduction.ci.lo > EPS;
    const meanMeetsBar = needsHumanReduction.mean >= BEST_MIN_DELTA - EPS;

    const aPerTask = cand.askedInterventions.perTask;
    const kPerTask = comp.askedInterventions.perTask;
    const perTaskOk =
      aPerTask !== null && kPerTask !== null && aPerTask <= Math.max(kPerTask, ASKED_FLOOR) + EPS;

    const aPerCompleted = cand.askedInterventions.perCompleted;
    const kPerCompleted = comp.askedInterventions.perCompleted;
    const perCompletedOk =
      cand.completed > 0 &&
      aPerCompleted <= Math.max(comp.completed === 0 ? 0 : kPerCompleted, ASKED_FLOOR) + EPS;
    const askedNonRegression = {
      passes: perTaskOk && perCompletedOk,
      perTaskOk,
      perCompletedOk,
      candidatePerTask: aPerTask,
      comparatorPerTask: kPerTask,
      candidatePerCompleted: aPerCompleted,
      comparatorPerCompleted: kPerCompleted,
    };

    const filesDiffs = targetTasks.flatMap((t, i) => (t.split === "files" ? [diffs[i]] : []));
    const sharedDiffs = targetTasks.flatMap((t, i) => (t.split === "shared" ? [diffs[i]] : []));
    const filesSubgroup = {
      tasks: filesDiffs.length,
      delta:
        filesDiffs.length > 0 ? filesDiffs.reduce((s, v) => s + v, 0) / filesDiffs.length : null,
      ci:
        filesDiffs.length >= 2
          ? pairedBootstrap(filesDiffs, {
              samples: bootstrapSamples,
              seed: `${bootstrapSeed}:files:${candidateArm}:${compArm}`,
            }).ci
          : null,
    };
    const sharedDelta =
      sharedDiffs.length > 0 ? sharedDiffs.reduce((s, v) => s + v, 0) / sharedDiffs.length : null;
    const sharedSafety = {
      tasks: sharedDiffs.length,
      delta: sharedDelta,
      ci:
        sharedDiffs.length >= 2
          ? pairedBootstrap(sharedDiffs, {
              samples: bootstrapSamples,
              seed: `${bootstrapSeed}:shared:${candidateArm}:${compArm}`,
            }).ci
          : null,
      passes: sharedDelta === null || sharedDelta >= SHARED_SAFETY_FLOOR - EPS,
    };

    const wallMinutesDiff =
      cand._taskWall !== null && comp._taskWall !== null
        ? pairedBootstrap(
            targetTasks.map((_, i) => cand._taskWall[i] - comp._taskWall[i]),
            {
              samples: bootstrapSamples,
              seed: `${bootstrapSeed}:wall:${candidateArm}:${compArm}`,
            },
          )
        : null;
    const usdDiff =
      cand._taskUsd !== null && comp._taskUsd !== null
        ? pairedBootstrap(
            targetTasks.map((_, i) => cand._taskUsd[i] - comp._taskUsd[i]),
            {
              samples: bootstrapSamples,
              seed: `${bootstrapSeed}:usd:${candidateArm}:${compArm}`,
            },
          )
        : null;

    const passes = ciAboveZero && meanMeetsBar && askedNonRegression.passes && sharedSafety.passes;
    const reasons = [];
    if (!ciAboveZero)
      reasons.push(
        `vs ${compArm}: paired 95% CI lower bound (${needsHumanReduction.ci.lo.toFixed(4)}) <= 0`,
      );
    if (!meanMeetsBar)
      reasons.push(
        `vs ${compArm}: mean needs_human reduction (${needsHumanReduction.mean.toFixed(4)}) < ${BEST_MIN_DELTA.toFixed(2)}`,
      );
    if (!askedNonRegression.passes)
      reasons.push(
        `vs ${compArm}: asked-intervention non-regression failed (perTask ${aPerTask.toFixed(3)} vs ${kPerTask.toFixed(3)}, perCompleted ${aPerCompleted === null ? "n/a" : aPerCompleted.toFixed(3)} vs ${kPerCompleted === null ? "n/a" : kPerCompleted.toFixed(3)})`,
      );
    if (!sharedSafety.passes)
      reasons.push(
        `vs ${compArm}: shared-split safety failed (delta ${sharedDelta.toFixed(4)} < ${SHARED_SAFETY_FLOOR.toFixed(2)})`,
      );
    failReasons.push(...reasons);

    comparisons[compArm] = {
      comparator: compArm,
      passes,
      ciAboveZero,
      meanMeetsBar,
      needsHumanReduction,
      askedNonRegression,
      filesSubgroup,
      sharedSafety,
      wallMinutesDiff,
      usdDiff,
      reasons,
    };
  }

  // Strip internal scratch vectors before returning.
  const publicArms = {};
  for (const arm of arms) {
    const { _taskNeedsHuman, _taskWall, _taskUsd, ...rest } = armSummaries[arm];
    publicArms[arm] = rest;
  }

  let verdict;
  let best = false;
  const reasons = [];
  if (developmentOnly) {
    verdict = "development-only";
    if (!isHeldoutSplit) {
      reasons.push(`split is ${splitSummary.split}, not a pinned held-out split`);
    }
    if (targetTasks.length < minHeldoutTasks) {
      reasons.push(`only ${targetTasks.length} tasks evaluated (< ${minHeldoutTasks} minimum)`);
    }
    reasons.push(...protocolDeviations.map((deviation) => `not the protocol: ${deviation}`));
    reasons.push(...thinStrata);
  } else if (failReasons.length === 0) {
    verdict = "BEST";
    best = true;
  } else {
    verdict = "NOT BEST";
    reasons.push(...failReasons);
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    verdict,
    best,
    developmentOnly,
    candidateArm,
    arms: publicArms,
    comparisons,
    tasksEvaluated: targetTasks.length,
    expectedPasses,
    budgetUsd: seenBudget,
    calibrationIgnored,
    retries,
    split: splitSummary,
    rules: {
      minHeldoutTasks,
      bestMinDelta: BEST_MIN_DELTA,
      askedFloor: ASKED_FLOOR,
      sharedSafetyFloor: SHARED_SAFETY_FLOOR,
      bootstrapSamples,
      bootstrapSeed,
    },
    completenessErrors: [],
    reasons,
  };
}

const fmtPct = (v) => `${(v * 100).toFixed(1)}%`;
const fmtCiPct = (stat) =>
  stat === null ? "n/a" : `${fmtPct(stat.mean)} [${fmtPct(stat.ci.lo)}, ${fmtPct(stat.ci.hi)}]`;
const fmtSignedPct = (stat) =>
  stat === null
    ? "n/a"
    : `${stat.mean >= 0 ? "+" : ""}${fmtPct(stat.mean)} [${stat.ci.lo >= 0 ? "+" : ""}${fmtPct(stat.ci.lo)}, ${stat.ci.hi >= 0 ? "+" : ""}${fmtPct(stat.ci.hi)}]`;
const fmtUsdCi = (stat) =>
  stat === null
    ? "n/a"
    : `$${stat.mean.toFixed(3)} [$${stat.ci.lo.toFixed(3)}, $${stat.ci.hi.toFixed(3)}]`;
const fmtSignedUsdCi = (stat) =>
  stat === null
    ? "n/a (partial coverage)"
    : `${stat.mean >= 0 ? "+" : "-"}$${Math.abs(stat.mean).toFixed(3)} [${stat.ci.lo >= 0 ? "+" : "-"}$${Math.abs(stat.ci.lo).toFixed(3)}, ${stat.ci.hi >= 0 ? "+" : "-"}$${Math.abs(stat.ci.hi).toFixed(3)}]`;
const fmtMinCi = (stat) =>
  stat === null
    ? "n/a"
    : `${stat.mean.toFixed(1)}m [${stat.ci.lo.toFixed(1)}, ${stat.ci.hi.toFixed(1)}]`;
const fmtSignedMinCi = (stat) =>
  stat === null
    ? "n/a"
    : `${stat.mean >= 0 ? "+" : ""}${stat.mean.toFixed(1)}m [${stat.ci.lo >= 0 ? "+" : ""}${stat.ci.lo.toFixed(1)}, ${stat.ci.hi >= 0 ? "+" : ""}${stat.ci.hi.toFixed(1)}]`;

/** Renders a human-readable Markdown report from analyzeTeamReport's output. */
export function formatMarkdown(report) {
  const lines = [
    `# Team Benchmark Report`,
    "",
    `- Verdict: **${report.verdict}**`,
    `- Split: ${report.split.split} (${report.tasksEvaluated} tasks: ${report.split.filesTasks} files, ${report.split.sharedTasks} shared; ${report.expectedPasses} pass${report.expectedPasses === 1 ? "" : "es"}/task; budget ${report.budgetUsd === null ? "unknown" : `$${report.budgetUsd}`})`,
    `- Calibration records excluded: ${report.calibrationIgnored}`,
    `- Runs again after the infrastructure broke them (ADR amendment 2): ${Object.entries(
      report.retries.perArm,
    )
      .map(([arm, count]) => `${arm} ${count}`)
      .join(", ")}`,
    `- Bootstrap: ${report.rules.bootstrapSamples} task-level paired resamples (seed \`${report.rules.bootstrapSeed}\`), 95% CI; bar: \`lo > 0\`, \`Δ >= ${fmtPct(report.rules.bestMinDelta)}\`, asked non-regression (floor ${fmtPct(report.rules.askedFloor)}), shared safety \`Δ >= ${fmtPct(report.rules.sharedSafetyFloor)}\``,
  ];
  if (report.split.seedText !== null) {
    lines.push(`- Split seed: \`${report.split.seedText}\` (\`${report.split.seedSha256}\`)`);
  }
  if (report.completenessErrors.length > 0) {
    lines.push("", "## Completeness / Validation Errors", "");
    for (const err of report.completenessErrors) lines.push(`- ${err}`);
    return `${lines.join("\n")}\n`;
  }
  if (report.reasons.length > 0) {
    lines.push("", "## Notes / Blocking Conditions", "");
    for (const reason of report.reasons) lines.push(`- ${reason}`);
  }

  lines.push(
    "",
    "## Per-Arm Summary",
    "",
    "| Arm | Unattended clean success (95% CI) | needs_human (95% CI) | Plain pass | Over budget | Asked / task | Asked / completed | Median wall | Mean wall (95% CI) | Cost / task (95% CI) | $ / clean success |",
    "|---|---|---|---|---|---|---|---|---|---|---|",
  );
  for (const arm of Object.values(report.arms)) {
    const costCell = arm.cost.partial
      ? `partial coverage (${arm.cost.priced}/${arm.cost.total}, >= $${arm.cost.knownSpentUsd.toFixed(3)})`
      : fmtUsdCi(arm.cost.meanUsdPerTask);
    const costPerSuccess = arm.cost.partial
      ? "n/a (partial coverage)"
      : arm.cost.usdPerUnattendedCleanSuccess === null
        ? "n/a"
        : `$${arm.cost.usdPerUnattendedCleanSuccess.toFixed(3)}`;
    lines.push(
      `| ${arm.arm} | ${arm.unattendedCleanSuccesses}/${arm.runs} (${fmtCiPct(arm.unattendedCleanSuccessRate)}) | ${fmtCiPct(arm.needsHumanRate)} | ${arm.plainPassed}/${arm.runs} | ${arm.overBudget} | ${arm.askedInterventions.perTask === null ? "n/a" : arm.askedInterventions.perTask.toFixed(3)} | ${arm.askedInterventions.perCompleted === null ? "n/a" : arm.askedInterventions.perCompleted.toFixed(3)} | ${arm.wallMinutes.median === null ? "n/a" : `${arm.wallMinutes.median.toFixed(1)}m`} | ${fmtMinCi(arm.wallMinutes.meanPerTask)} | ${costCell} | ${costPerSuccess} |`,
    );
  }

  lines.push(
    "",
    `## Paired Comparisons (${report.candidateArm} vs Comparators)`,
    "",
    `| Comparator | Pass? | needs_human reduction Δ (95% CI) | Asked non-reg | files Δ | shared Δ (safety >= -10%) | Wall Δ (${report.candidateArm} - K, 95% CI) | Cost Δ (${report.candidateArm} - K, 95% CI) |`,
    "|---|---|---|---|---|---|---|---|",
  );
  for (const cmp of Object.values(report.comparisons)) {
    const filesText =
      cmp.filesSubgroup.delta === null
        ? "n/a"
        : `${cmp.filesSubgroup.delta >= 0 ? "+" : ""}${fmtPct(cmp.filesSubgroup.delta)} (n=${cmp.filesSubgroup.tasks})`;
    const sharedText =
      cmp.sharedSafety.delta === null
        ? "n/a"
        : `${cmp.sharedSafety.delta >= 0 ? "+" : ""}${fmtPct(cmp.sharedSafety.delta)} (n=${cmp.sharedSafety.tasks}, ${cmp.sharedSafety.passes ? "ok" : "FAIL"})`;
    lines.push(
      `| ${cmp.comparator} | ${cmp.passes ? "PASS" : "FAIL"} | ${fmtSignedPct(cmp.needsHumanReduction)} | ${cmp.askedNonRegression.passes ? "ok" : "FAIL"} | ${filesText} | ${sharedText} | ${fmtSignedMinCi(cmp.wallMinutesDiff)} | ${fmtSignedUsdCi(cmp.usdDiff)} |`,
    );
  }

  return `${lines.join("\n")}\n`;
}

function loadReportSource(target, armOverride = null) {
  const reportFile =
    NodeFS.existsSync(target) && NodeFS.statSync(target).isDirectory()
      ? NodePath.join(target, "report.json")
      : target;
  const parsed = JSON.parse(NodeFS.readFileSync(reportFile, "utf8"));
  return {
    label: target,
    file: reportFile,
    meta: parsed.meta ?? {},
    records: Array.isArray(parsed.records) ? parsed.records : [],
    retries: Array.isArray(parsed.retries) ? parsed.retries : [],
    armOverride,
  };
}

function parseCli(argv) {
  const opts = {
    manifest: null,
    splits: null,
    runs: [],
    armRuns: [],
    arms: null,
    candidateArm: "A",
    expectedPasses: 1,
    defaultBudget: null,
    minHeldoutTasks: MIN_HELDOUT_TASKS,
    bootstrapSamples: DEFAULT_BOOTSTRAP_SAMPLES,
    bootstrapSeed: DEFAULT_BOOTSTRAP_SEED,
    jsonOut: null,
    mdOut: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      const value = argv[++i];
      if (value === undefined) throw new Error(`missing value for ${arg}`);
      return value;
    };
    if (arg === "--manifest") opts.manifest = next();
    else if (arg === "--splits") opts.splits = next();
    else if (arg === "--run") opts.runs.push(next());
    else if (arg === "--arm") {
      const raw = next();
      const eq = raw.indexOf("=");
      if (eq <= 0 || eq === raw.length - 1)
        throw new Error(`--arm expects <ARM>=<path>, got ${raw}`);
      opts.armRuns.push({ arm: raw.slice(0, eq), path: raw.slice(eq + 1) });
    } else if (arg === "--arms")
      opts.arms = next()
        .split(",")
        .map((a) => a.trim())
        .filter(Boolean);
    else if (arg === "--candidate") opts.candidateArm = next();
    else if (arg === "--passes") {
      opts.expectedPasses = Number(next());
      if (!Number.isInteger(opts.expectedPasses) || opts.expectedPasses < 1) {
        throw new Error(`--passes expects a positive integer, got ${opts.expectedPasses}`);
      }
    } else if (arg === "--budget") {
      opts.defaultBudget = Number(next());
      if (!Number.isFinite(opts.defaultBudget) || opts.defaultBudget <= 0) {
        throw new Error(`--budget expects a positive number, got ${opts.defaultBudget}`);
      }
    } else if (arg === "--min-heldout") {
      opts.minHeldoutTasks = Number(next());
      if (!Number.isInteger(opts.minHeldoutTasks) || opts.minHeldoutTasks < 1) {
        throw new Error(`--min-heldout expects a positive integer, got ${opts.minHeldoutTasks}`);
      }
    } else if (arg === "--bootstrap") {
      opts.bootstrapSamples = Number(next());
      if (!Number.isInteger(opts.bootstrapSamples) || opts.bootstrapSamples < 1) {
        throw new Error(`--bootstrap expects a positive integer, got ${opts.bootstrapSamples}`);
      }
    } else if (arg === "--seed") opts.bootstrapSeed = next();
    else if (arg === "--json") opts.jsonOut = next();
    else if (arg === "--causes") opts.causes = true;
    else if (arg === "--md") opts.mdOut = next();
    else throw new Error(`unknown argument: ${arg}`);
  }
  return opts;
}

/**
 * Where two reports differ: the path of the first number apart by more than 1e-12, or of any other value not the same;
 * null where they agree.
 */
export function reportsDisagree(a, b, path = "report") {
  if (typeof a === "number" && typeof b === "number")
    return Object.is(a, b) || Math.abs(a - b) <= 1e-12 ? null : `${path}: ${a} against ${b}`;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object")
    return Object.is(a, b) ? null : `${path}: ${JSON.stringify(a)} against ${JSON.stringify(b)}`;
  if (Array.isArray(a) !== Array.isArray(b)) return `${path}: an array against an object`;
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])];
  for (const key of keys) {
    const found = reportsDisagree(a[key], b[key], `${path}.${key}`);
    if (found !== null) return found;
  }
  return null;
}

// A protocol verdict stands only where the same report, computed again under --jitless, agrees: on 10 Dec V8's optimized
// code gave one bootstrap's interval another's bound (Node 26.8.1, test order dependent), and a JIT's quiet wrong
// number would be a wrong verdict.
const RECHECK_ENV = "TEAM_REPORT_JITLESS_RECHECK";
function jitlessReport(argv) {
  const child = NodeChildProcess.spawnSync(
    process.execPath,
    ["--jitless", import.meta.filename, ...argv],
    {
      encoding: "utf8",
      env: { ...process.env, [RECHECK_ENV]: "1" },
      maxBuffer: 1024 * 1024 * 1024,
    },
  );
  if (child.status !== 0)
    throw new Error(
      `the --jitless recheck exited ${child.status ?? child.signal}: ${child.stderr.trim()}`,
    );
  return JSON.parse(child.stdout);
}

function main() {
  let opts;
  try {
    opts = parseCli(process.argv.slice(2));
  } catch (error) {
    console.error(String(error.message ?? error));
    console.error(
      "usage: team-report.mjs --manifest <file> [--splits <file>] --run <dir> [--arm D=<dir>] [--arms A,B,C,D,E] [--passes 1] [--budget <usd>] [--min-heldout 15] [--bootstrap 10000] [--seed <str>] [--json <file>] [--md <file>] [--causes]",
    );
    process.exitCode = 2;
    return;
  }
  if (!opts.manifest || (opts.runs.length === 0 && opts.armRuns.length === 0)) {
    console.error("requires --manifest and at least one --run or --arm <ARM>=<dir>");
    process.exitCode = 2;
    return;
  }
  const manifest = JSON.parse(NodeFS.readFileSync(opts.manifest, "utf8"));
  const splits = opts.splits ? JSON.parse(NodeFS.readFileSync(opts.splits, "utf8")) : null;
  const sources = [
    ...opts.runs.map((target) => loadReportSource(target, null)),
    ...opts.armRuns.map(({ arm, path }) => loadReportSource(path, arm)),
  ];
  const arms = opts.arms ?? (Array.isArray(splits?.arms) ? splits.arms : ["A", "B", "C"]);
  const report = analyzeTeamReport({
    manifest,
    splits,
    sources,
    arms,
    candidateArm: opts.candidateArm,
    expectedPasses: opts.expectedPasses,
    defaultBudget: opts.defaultBudget,
    minHeldoutTasks: opts.minHeldoutTasks,
    bootstrapSamples: opts.bootstrapSamples,
    bootstrapSeed: opts.bootstrapSeed,
  });
  // Why runs needed a person, by arm and cause (read-only: the verdict above is unchanged).
  if (opts.causes)
    report.causes = causeTable({
      manifest,
      splits,
      sources,
      arms,
      defaultBudget: opts.defaultBudget,
    });
  // The recheck's own run: the report alone, written nowhere.
  if (process.env[RECHECK_ENV] === "1") {
    process.stdout.write(JSON.stringify(report));
    return;
  }
  const markdown = opts.causes
    ? `${formatMarkdown(report)}\n${formatCauses(report.causes)}`
    : formatMarkdown(report);
  const inputs = [opts.manifest, opts.splits, ...sources.map((source) => source.file)].filter(
    Boolean,
  );
  const same = (a, b) => NodePath.resolve(a) === NodePath.resolve(b);
  const outputs = [opts.jsonOut, opts.mdOut].filter(Boolean);
  const clash = outputs.find(
    (out, index) =>
      inputs.some((input) => same(out, input)) ||
      outputs.slice(index + 1).some((other) => same(out, other)),
  );
  if (clash !== undefined) {
    console.error(`${clash}: an output may not overwrite an input or the other output`);
    process.exitCode = 2;
    return;
  }
  // Exploration (development-only) and an inconclusive report need no recheck: neither is a verdict.
  if (report.verdict === "BEST" || report.verdict === "NOT BEST") {
    let disagreement;
    try {
      // Each as JSON carries it (NaN as null), the recheck's through its stdout.
      disagreement = reportsDisagree(
        JSON.parse(JSON.stringify(report)),
        jitlessReport(process.argv.slice(2)),
      );
    } catch (error) {
      disagreement = String(error.message ?? error);
    }
    if (disagreement !== null) {
      console.error(`the bootstrap disagreed with itself: no verdict (${disagreement})`);
      process.exitCode = 1;
      return;
    }
  }
  if (opts.jsonOut) NodeFS.writeFileSync(opts.jsonOut, `${JSON.stringify(report, null, 2)}\n`);
  if (opts.mdOut) NodeFS.writeFileSync(opts.mdOut, markdown);
  process.stdout.write(markdown);
  if (report.verdict === "inconclusive") process.exitCode = 1;
}

if (import.meta.main) main();
