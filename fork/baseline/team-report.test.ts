// Run: node --test fork/baseline/team-report.test.ts
// Deterministic paired-bootstrap reporter for the team benchmark (fork/baseline/team-report.mjs):
// N >= 15 pinned held-out guard, completeness gate, uniform clean+within-budget discounting,
// needs_human BEST rule, asked-intervention non-regression, shared-split safety, cost/wall CIs.
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";
import * as NodeURL from "node:url";

import {
  BEST_MIN_DELTA,
  MIN_HELDOUT_TASKS,
  analyzeTeamReport,
  drawStratifiedSample,
  formatMarkdown,
  pairedBootstrap,
  reportsDisagree,
  scoreRun,
  validateSplits,
  causeTable,
  formatCauses,
  runCause,
} from "./team-report.mjs";

const REPORT_CLI = NodePath.join(import.meta.dirname, "team-report.mjs");

function sha256(text: string): string {
  return NodeCrypto.createHash("sha256").update(text).digest("hex");
}

function makeManifest(count: number, { sharedCount = Math.floor(count / 4) } = {}) {
  const tasks = Array.from({ length: count }, (_, idx) => {
    const num = idx + 1;
    const isShared = idx >= count - sharedCount;
    return {
      id: `held-${String(num).padStart(2, "0")}`,
      repo: num % 2 === 0 ? "invincible" : "invincible-agent",
      title: `Task ${num}`,
      calibration: false,
      split: isShared ? "shared" : "files",
      prs: [
        { pr: 200 + idx * 2, merge: "a".repeat(40) },
        { pr: 201 + idx * 2, merge: "b".repeat(40) },
      ],
      parent: "1".repeat(40),
      parentTime: "2026-12-09T00:00:00Z",
      command: "npm test",
      statement: "x".repeat(100),
      tests: {
        files: ["test/a.test.ts"],
        failToPass: ["test/a.test.ts > works"],
        passToPass: [],
      },
    };
  });
  return { version: 1, tasks };
}

function makeSplits(
  manifest: ReturnType<typeof makeManifest>,
  {
    split = "heldout",
    seedText = "team-heldout-2026-12-10",
    excluded = {} as Record<string, string[]>,
    excludedPrs = ["invincible-agent#5", "invincible#8"],
  } = {},
) {
  return {
    version: 1,
    split,
    date: "2026-12-10",
    seed: {
      text: seedText,
      sha256: sha256(seedText),
    },
    // The whole manifest is the pool and every task is drawn, so the pinned draw checks out.
    strata: {
      files: manifest.tasks.filter((t) => t.split === "files").length,
      shared: manifest.tasks.filter((t) => t.split === "shared").length,
    },
    candidates: manifest.tasks.map((t) => ({ id: t.id, split: t.split })),
    excluded,
    excludedPrs,
    tasks: manifest.tasks.map((t) => t.id),
  };
}

function makeRecord(
  task: { id: string; split: string },
  arm: string,
  overrides: Record<string, unknown> = {},
) {
  const isWorkflow = ["A", "B", "C"].includes(arm);
  return {
    id: `${task.id}-${arm.toLowerCase()}`,
    task: task.id,
    arm,
    split: task.split,
    budget: 2.5,
    outcome: "finished",
    ...(isWorkflow ? { result: { status: "tested" } } : { runStatus: "completed" }),
    pass: true,
    taint: "clean",
    interventions: 0,
    usd: 0.5,
    wallMinutes: 12,
    ...overrides,
  };
}

function makeDataset(
  manifest: ReturnType<typeof makeManifest>,
  arms: readonly string[],
  spec: (
    taskIdx: number,
    task: { id: string; split: string },
    arm: string,
    passIdx: number,
  ) => Record<string, unknown>,
  passes = 1,
) {
  // As the runs make them: A-C in the team harness's folder, D in Claude Code's and E in OpenCode's.
  const harnessOf = (arm: string) =>
    arm === "D" ? "claude-code" : arm === "E" ? "opencode" : "team";
  const sources = [];
  for (let passIdx = 0; passIdx < passes; passIdx += 1) {
    for (const harness of ["team", "claude-code", "opencode"]) {
      const records = [];
      for (let i = 0; i < manifest.tasks.length; i += 1) {
        const task = manifest.tasks[i]!;
        for (const arm of arms.filter((one) => harnessOf(one) === harness)) {
          records.push(makeRecord(task, arm, spec(i, task, arm, passIdx)));
        }
      }
      if (records.length === 0) continue;
      sources.push({
        label: `${harness}-pass-${passIdx + 1}`,
        meta: { harness, budget: "2.5", seed: `seed-${passIdx + 1}` },
        records,
      });
    }
  }
  return sources;
}

NodeTest.test("scoreRun enforces uniform clean, 0-ask, pass, and within-budget discounting", () => {
  const ok = scoreRun(makeRecord({ id: "t1", split: "files" }, "A"), { budget: 2.5 });
  NodeAssert.equal(ok.needsHuman, 0);
  NodeAssert.equal(ok.unattendedCleanSuccess, true);
  NodeAssert.equal(ok.completed, true);

  // Silent failure (0 asks, pass=false) still needs a human.
  const silentFail = scoreRun(makeRecord({ id: "t1", split: "files" }, "B", { pass: false }), {
    budget: 2.5,
  });
  NodeAssert.equal(silentFail.needsHuman, 1);
  NodeAssert.equal(silentFail.askedInterventions, 0);

  // A run stopped at its cap (or one that failed) didn't finish, whatever its leftover patch scores: a person takes it
  // from there. Its hidden-check pass stays visible on its own.
  for (const [arm, stopped] of [
    ["D", { outcome: "over the cap", runStatus: "completed" }],
    ["E", { outcome: "finished", runStatus: "failed" }],
    ["A", { outcome: "over the cap", result: { status: "tested" } }],
    ["B", { outcome: "finished", result: { status: "stopped" } }],
  ] as const) {
    const scored = scoreRun(makeRecord({ id: "t1", split: "files" }, arm, stopped), {
      budget: 2.5,
    });
    NodeAssert.equal(scored.completed, false, JSON.stringify(stopped));
    NodeAssert.equal(scored.passed, true, JSON.stringify(stopped));
    NodeAssert.equal(scored.needsHuman, 1, JSON.stringify(stopped));
  }

  // Tainted, unread, and post-hoc judged runs are discounted uniformly.
  for (const taint of ["tainted", "unread", "judged"]) {
    const scored = scoreRun(makeRecord({ id: "t1", split: "files" }, "A", { taint }), {
      budget: 2.5,
    });
    NodeAssert.equal(scored.needsHuman, 1, taint);
    NodeAssert.equal(scored.clean, false, taint);
  }

  // Over-budget or unknown-cost pass is not an unattended clean success.
  NodeAssert.equal(
    scoreRun(makeRecord({ id: "t1", split: "files" }, "A", { usd: 2.51 }), { budget: 2.5 })
      .needsHuman,
    1,
  );
  NodeAssert.equal(
    scoreRun(makeRecord({ id: "t1", split: "files" }, "A", { usd: null }), { budget: 2.5 })
      .needsHuman,
    1,
  );

  // Asked intervention counts as needsHuman=1 even if the branch happened to pass.
  const asked = scoreRun(
    makeRecord({ id: "t1", split: "files" }, "A", {
      outcome: "asked:checks",
      result: { status: "cancelled" },
      interventions: 1,
      pass: true,
    }),
    { budget: 2.5 },
  );
  NodeAssert.equal(asked.needsHuman, 1);
  NodeAssert.equal(asked.askedInterventions, 1);
  NodeAssert.equal(asked.completed, false);

  // Team workflow record with result: null must not fall back to runStatus === "completed".
  const nullResult = scoreRun(
    makeRecord({ id: "t1", split: "files" }, "A", {
      outcome: "finished",
      runStatus: "completed",
      result: null,
    }),
    { budget: 2.5 },
  );
  NodeAssert.equal(nullResult.completed, false);

  // Negative cost or non-positive budget is never withinBudget.
  NodeAssert.equal(
    scoreRun(makeRecord({ id: "t1", split: "files" }, "A", { usd: -0.1 }), { budget: 2.5 })
      .withinBudget,
    false,
  );
  NodeAssert.equal(
    scoreRun(makeRecord({ id: "t1", split: "files" }, "A", { budget: 0, usd: 0 })).withinBudget,
    false,
  );
});

NodeTest.test("BEST verdict on 24 held-out tasks x 1 pass x 5 arms (A-E) with intervals", () => {
  const manifest = makeManifest(24, { sharedCount: 6 });
  const splits = makeSplits(manifest);
  const arms = ["A", "B", "C", "D", "E"] as const;
  // A succeeds on 23/24 (1 ask on files task 0: 1/24=0.042 <= 0.05 floor vs headless D/E);
  // B, C, D, E fail on 8-12 tasks across files and shared splits.
  const sources = makeDataset(manifest, arms, (i, _t, arm) => {
    if (arm === "A") {
      if (i === 0)
        return {
          outcome: "asked:checks",
          result: { status: "cancelled" },
          interventions: 1,
          pass: false,
          usd: 1.2,
          wallMinutes: 18,
        };
      return { usd: 0.9, wallMinutes: 10 };
    }
    if (arm === "B") return { pass: i >= 10, usd: 0.5, wallMinutes: 22 };
    if (arm === "C")
      return {
        outcome: i < 12 ? "asked:conflict" : "finished",
        result: { status: i < 12 ? "cancelled" : "tested" },
        interventions: i < 12 ? 1 : 0,
        pass: i >= 12,
        usd: 0.8,
        wallMinutes: 14,
      };
    if (arm === "D") return { pass: i >= 9, usd: 0.7, wallMinutes: 20 };
    return { pass: i >= 11, usd: 0.6, wallMinutes: 25 };
  });

  const report = analyzeTeamReport({
    manifest,
    splits,
    sources,
    arms: [...arms],
    expectedPasses: 1,
  });
  NodeAssert.equal(report.verdict, "BEST");
  NodeAssert.equal(report.best, true);
  NodeAssert.equal(report.developmentOnly, false);
  NodeAssert.equal(report.tasksEvaluated, 24);
  NodeAssert.equal(BEST_MIN_DELTA, 0.1);
  NodeAssert.equal(MIN_HELDOUT_TASKS, 15);
  for (const comp of ["B", "C", "D", "E"]) {
    const cmp = report.comparisons[comp]!;
    NodeAssert.equal(cmp.passes, true, comp);
    NodeAssert.ok(cmp.needsHumanReduction.ci.lo > 0, `${comp} lo=${cmp.needsHumanReduction.ci.lo}`);
    NodeAssert.ok(cmp.needsHumanReduction.mean >= 0.1, comp);
    NodeAssert.equal(cmp.askedNonRegression.passes, true, comp);
    NodeAssert.equal(cmp.sharedSafety.passes, true, comp);
    NodeAssert.ok(cmp.wallMinutesDiff.ci.hi < 0, `${comp} wall diff should show A faster`);
    NodeAssert.equal(typeof cmp.usdDiff?.mean, "number", comp);
  }
  const md = formatMarkdown(report);
  NodeAssert.match(md, /Verdict:\s+\*\*BEST\*\*/u);
  NodeAssert.match(md, /95% CI/u);
});

/** Frozen through: a report that writes into what it was given throws, where it would have changed a later report. */
function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const key of Object.keys(value)) deepFreeze((value as Record<string, unknown>)[key]);
    Object.freeze(value);
  }
  return value;
}

/** Every task's A needs a person on 2 of 10 passes and B on 3: the report the determinism tests compute, inputs frozen. */
function exactReport() {
  const manifest = deepFreeze(makeManifest(20, { sharedCount: 4 }));
  const sources = deepFreeze(
    makeDataset(
      manifest,
      ["A", "B"],
      (_i, _t, arm, passIdx) => ({ pass: arm === "A" ? passIdx >= 2 : passIdx >= 3 }),
      10,
    ),
  );
  return analyzeTeamReport({
    manifest,
    splits: deepFreeze(makeSplits(manifest)),
    sources,
    arms: ["A", "B"],
    expectedPasses: 10,
    bootstrapSamples: 1000,
    bootstrapSeed: "fixed-seed",
  });
}
// Before any test runs, so the file's last test can ask for the same report once the others have shaped the JIT (10 Dec:
// V8's optimized code gave one bootstrap's interval another's bound, only after the tests before it had run).
const FIRST_REPORT = exactReport();

NodeTest.test(
  "reportsDisagree: numbers to 1e-12, everything else exactly, with the first path apart",
  () => {
    const report = {
      verdict: "BEST",
      arms: { A: { rate: { mean: 0.2, ci: { lo: 0.1, hi: 0.3 } } } },
      reasons: ["x"],
    };
    NodeAssert.equal(reportsDisagree(report, structuredClone(report)), null);
    const near = structuredClone(report);
    near.arms.A.rate.ci.lo = 0.1 + 1e-13;
    NodeAssert.equal(reportsDisagree(report, near), null);
    const apart = structuredClone(report);
    apart.arms.A.rate.ci.lo = 0.8;
    NodeAssert.equal(reportsDisagree(report, apart), "report.arms.A.rate.ci.lo: 0.1 against 0.8");
    NodeAssert.match(
      reportsDisagree(report, { ...report, verdict: "NOT BEST" }) ?? "",
      /^report\.verdict: /u,
    );
    NodeAssert.match(
      reportsDisagree(report, { ...report, reasons: [] }) ?? "",
      /^report\.reasons\.0: /u,
    );
    NodeAssert.match(reportsDisagree({ a: Number.NaN }, { a: Number.NaN }) ?? "none", /none/u);
  },
);

NodeTest.test(
  "paired bootstrap is deterministic and enforces exact 0.10 boundary and lo > 0",
  () => {
    const manifest = makeManifest(20, { sharedCount: 4 });
    const splits = makeSplits(manifest);
    // 10 passes where every task has exact mean diff = 0.10 (A: 0.20 needs_human, B: 0.30 needs_human => 0.3 - 0.2 = 0.09999999999999998 in IEEE-754).
    const exactSources = makeDataset(
      manifest,
      ["A", "B"],
      (_i, _t, arm, passIdx) => ({
        pass: arm === "A" ? passIdx >= 2 : passIdx >= 3,
      }),
      10,
    );
    const exact1 = analyzeTeamReport({
      manifest,
      splits,
      sources: exactSources,
      arms: ["A", "B"],
      expectedPasses: 10,
      bootstrapSamples: 1000,
      bootstrapSeed: "fixed-seed",
    });
    const exact2 = analyzeTeamReport({
      manifest,
      splits,
      sources: exactSources,
      arms: ["A", "B"],
      expectedPasses: 10,
      bootstrapSamples: 1000,
      bootstrapSeed: "fixed-seed",
    });
    NodeAssert.deepEqual(exact1, exact2);
    NodeAssert.equal(
      exact1.comparisons.B!.passes,
      true,
      "exact 0.10 diff with lo > 0 clears >= 0.10 bar",
    );
    NodeAssert.equal(exact1.verdict, "development-only");
    NodeAssert.ok(
      exact1.reasons.some((r: string) => /not the protocol: arms are \[A, B\]/u.test(r)),
    );

    // Just below 0.10 (1/20 = 0.05 on every task via 20 tasks where 1/10 vs 1/10 except 1): build 20 tasks x 10 passes with diff 0.095.
    const belowSources = makeDataset(
      manifest,
      ["A", "B"],
      (i, _t, arm, passIdx) => ({
        pass: arm === "A" ? passIdx >= 2 : i === 0 ? passIdx >= 2 : passIdx >= 3,
      }),
      10,
    );
    const below = analyzeTeamReport({
      manifest,
      splits,
      sources: belowSources,
      arms: ["A", "B"],
      expectedPasses: 10,
      bootstrapSamples: 1000,
    });
    NodeAssert.equal(below.comparisons.B!.passes, false);
    NodeAssert.equal(below.comparisons.B!.meanMeetsBar, false);

    // Mean >= 0.10, but high variance causes paired bootstrap 95% CI lo <= 0 => NOT BEST.
    const noisySources = makeDataset(manifest, ["A", "B"], (i, _t, arm) => {
      // A wins on 5 tasks (0..4), loses on 3 tasks (5..7), ties on 12 tasks => mean = +2/20 = 0.10, wide CI crossing 0.
      if (arm === "A") return { pass: !(i >= 5 && i <= 7) };
      return { pass: !(i <= 4) };
    });
    const noisy = analyzeTeamReport({
      manifest,
      splits,
      sources: noisySources,
      arms: ["A", "B"],
      expectedPasses: 1,
      bootstrapSamples: 2000,
    });
    NodeAssert.equal(noisy.comparisons.B!.passes, false);
    NodeAssert.ok(noisy.comparisons.B!.needsHumanReduction.ci.lo <= 0);
    NodeAssert.equal(noisy.comparisons.B!.ciAboveZero, false);

    // Direct pairedBootstrap sanity on constant vector.
    const constCi = pairedBootstrap([0.25, 0.25, 0.25, 0.25], { samples: 500, seed: "s" });
    NodeAssert.equal(constCi.mean, 0.25);
    NodeAssert.equal(constCi.ci.lo, 0.25);
    NodeAssert.equal(constCi.ci.hi, 0.25);
  },
);

NodeTest.test(
  "NOT BEST when failing any single comparator, asked-intervention non-regression, or shared-split safety",
  () => {
    const manifest = makeManifest(20, { sharedCount: 4 });
    const splits = makeSplits(manifest);

    // 1. Beats B clearly, ties C => NOT BEST.
    const tieC = analyzeTeamReport({
      manifest,
      splits,
      sources: makeDataset(manifest, ["A", "B", "C"], (i, _t, arm) => ({
        pass: arm === "B" ? i >= 12 : true,
      })),
      arms: ["A", "B", "C"],
      expectedPasses: 1,
      bootstrapSamples: 1000,
    });
    NodeAssert.equal(tieC.comparisons.B!.passes, true);
    NodeAssert.equal(tieC.comparisons.C!.passes, false);

    // 2. Beats B on needs_human, but asks too often (> 0.05 and > B's asks) => NOT BEST.
    const chattyA = analyzeTeamReport({
      manifest,
      splits,
      sources: makeDataset(manifest, ["A", "B"], (i, _t, arm) => {
        if (arm === "A") {
          if (i < 2)
            return {
              outcome: "asked:checks",
              result: { status: "cancelled" },
              interventions: 1,
              pass: false,
            };
          return { pass: true };
        }
        return { pass: i >= 12, interventions: 0 };
      }),
      arms: ["A", "B"],
      expectedPasses: 1,
      bootstrapSamples: 1000,
    });
    NodeAssert.equal(chattyA.comparisons.B!.passes, false);
    NodeAssert.equal(chattyA.comparisons.B!.askedNonRegression.passes, false);

    // 3. Crushes B on files tasks (16/16 vs 4/16), but regresses on shared tasks (2/4 vs 4/4, delta = -0.50 < -0.10) => NOT BEST.
    const badShared = analyzeTeamReport({
      manifest,
      splits,
      sources: makeDataset(manifest, ["A", "B"], (i, t, arm) => {
        if (t.split === "shared") return { pass: arm === "A" ? i >= 18 : true };
        return { pass: arm === "A" ? true : i >= 12 };
      }),
      arms: ["A", "B"],
      expectedPasses: 1,
      bootstrapSamples: 1000,
    });
    NodeAssert.equal(badShared.comparisons.B!.passes, false);
    NodeAssert.equal(badShared.comparisons.B!.ciAboveZero, true);
    NodeAssert.equal(badShared.comparisons.B!.meanMeetsBar, true);
    NodeAssert.equal(badShared.comparisons.B!.sharedSafety.passes, false);
    NodeAssert.equal(badShared.comparisons.B!.sharedSafety.delta, -0.5);
  },
);

NodeTest.test(
  "development-only when N < 15, when splits.split is dev, or when no pinned splits file is given",
  () => {
    // 6-task dev pilot (like team-2..team-7): even a 6/6 vs 0/6 sweep is development-only.
    const small = makeManifest(6, { sharedCount: 2 });
    const smallReport = analyzeTeamReport({
      manifest: small,
      splits: makeSplits(small),
      sources: makeDataset(small, ["A", "B"], (_i, _t, arm) => ({ pass: arm === "A" })),
      arms: ["A", "B"],
      expectedPasses: 1,
      bootstrapSamples: 500,
    });
    NodeAssert.equal(smallReport.verdict, "development-only");
    NodeAssert.equal(smallReport.best, false);
    NodeAssert.equal(smallReport.developmentOnly, true);

    // N = 20 without --splits => development-only.
    const big = makeManifest(20, { sharedCount: 4 });
    const unpinned = analyzeTeamReport({
      manifest: big,
      splits: null,
      sources: makeDataset(big, ["A", "B"], (_i, _t, arm) => ({ pass: arm === "A" })),
      arms: ["A", "B"],
      expectedPasses: 1,
      bootstrapSamples: 500,
    });
    NodeAssert.equal(unpinned.verdict, "development-only");
    NodeAssert.equal(unpinned.best, false);

    // N = 20 with splits.split === "dev" => development-only.
    const devSplit = analyzeTeamReport({
      manifest: big,
      splits: makeSplits(big, { split: "dev" }),
      sources: makeDataset(big, ["A", "B"], (_i, _t, arm) => ({ pass: arm === "A" })),
      arms: ["A", "B"],
      expectedPasses: 1,
      bootstrapSamples: 500,
    });
    NodeAssert.equal(devSplit.verdict, "development-only");
  },
);

NodeTest.test(
  "a run with unknown usd or wall time leaves the report inconclusive, never BEST",
  () => {
    const manifest = makeManifest(24, { sharedCount: 6 });
    const splits = makeSplits(manifest);
    const arms = ["A", "B", "C", "D", "E"] as const;
    // A wins clearly; D's one passing run with no recorded cost would otherwise score needs_human = 1 for D.
    const spec = (missing: Record<string, unknown>) => (i: number, _t: unknown, arm: string) => {
      if (arm === "A") return { usd: 0.9, wallMinutes: 10 };
      if (arm === "D" && i === 20) return { pass: true, usd: 0.7, wallMinutes: 20, ...missing };
      return { pass: i >= 12, usd: 0.7, wallMinutes: 20 };
    };
    const analyze = (missing: Record<string, unknown>) =>
      analyzeTeamReport({
        manifest,
        splits,
        sources: makeDataset(manifest, arms, spec(missing)),
        arms: [...arms],
        expectedPasses: 1,
      });
    NodeAssert.equal(analyze({}).verdict, "BEST");
    const id = manifest.tasks[20]!.id;
    for (const missing of [{ usd: null }, { usd: undefined }, { wallMinutes: null }]) {
      const report = analyze(missing);
      NodeAssert.equal(report.verdict, "inconclusive");
      NodeAssert.equal(report.best, false);
      NodeAssert.ok(
        report.completenessErrors.some((e: string) =>
          new RegExp(`${id} arm D has (?:no recorded usd|no recorded wallMinutes)`, "u").test(e),
        ),
        JSON.stringify(report.completenessErrors),
      );
    }
  },
);

NodeTest.test(
  "invalid inputs never score as success: negative asks, a comparator with no completions, an unpinned draw",
  () => {
    const manifest = makeManifest(24, { sharedCount: 6 });
    const splits = makeSplits(manifest);
    const arms = ["A", "B", "C", "D", "E"] as const;

    // A negative intervention count is invalid input, not a zero-ask run.
    const negative = analyzeTeamReport({
      manifest,
      splits,
      sources: makeDataset(manifest, arms, (i, _t, arm) =>
        arm === "A" && i === 3 ? { interventions: -1 } : { pass: arm === "A" || i >= 12 },
      ),
      arms: [...arms],
      expectedPasses: 1,
    });
    NodeAssert.equal(negative.verdict, "inconclusive");
    NodeAssert.ok(
      negative.completenessErrors.some((e: string) => /invalid interventions \(-1\)/u.test(e)),
    );

    // D completes nothing and asks nothing: its missing rate is the 5% floor, which A's 1 ask in 19 completions exceeds.
    const noCompletions = analyzeTeamReport({
      manifest,
      splits,
      sources: makeDataset(manifest, arms, (i, _t, arm) => {
        if (arm === "A") {
          if (i === 0)
            return {
              outcome: "asked:checks",
              result: { status: "cancelled" },
              interventions: 1,
              pass: false,
            };
          if (i <= 4) return { result: { status: "failed" }, pass: false };
          return {};
        }
        if (arm === "D") return { runStatus: "timeout", pass: false };
        return { pass: i >= 20 };
      }),
      arms: [...arms],
      expectedPasses: 1,
    });
    NodeAssert.equal(noCompletions.arms.D!.completed, 0);
    NodeAssert.equal(noCompletions.comparisons.D!.askedNonRegression.perCompletedOk, false);
    NodeAssert.equal(noCompletions.comparisons.D!.passes, false);
    NodeAssert.notEqual(noCompletions.verdict, "BEST");

    // A held-out split must pin its pool and strata, and draw shared tasks; a dev split need not.
    const { candidates: _c, ...noPool } = splits;
    NodeAssert.ok(validateSplits(noPool, manifest).some((e) => /pins its candidate pool/u.test(e)));
    const noShared = { ...splits, strata: { files: 18, shared: 0 } };
    NodeAssert.ok(validateSplits(noShared, manifest).some((e) => /strata\.shared/u.test(e)));
    NodeAssert.deepEqual(
      validateSplits({ ...noPool, split: "dev", strata: undefined }, manifest),
      [],
    );
  },
);

NodeTest.test(
  "a held-out set that validation thinned below 3 tasks in a stratum is development-only",
  () => {
    const manifest = makeManifest(24, { sharedCount: 6 });
    const arms = ["A", "B", "C", "D", "E"] as const;
    const shared = manifest.tasks.filter((t) => t.split === "shared").map((t) => t.id);
    const analyze = (dropped: string[]) => {
      const splits = makeSplits(manifest);
      const kept = { ...splits, tasks: splits.tasks.filter((id) => !dropped.includes(id)) };
      kept.excluded = Object.fromEntries(dropped.map((id) => [id, ["failed validation"]]));
      return analyzeTeamReport({
        manifest,
        splits: kept,
        sources: makeDataset(
          { ...manifest, tasks: manifest.tasks.filter((t) => !dropped.includes(t.id)) },
          arms,
          (_i, _t, arm) => ({ pass: arm === "A" }),
        ),
        arms: [...arms],
        expectedPasses: 1,
      });
    };
    NodeAssert.equal(analyze(shared.slice(0, 3)).verdict, "BEST");
    for (const dropped of [shared.slice(0, 4), shared]) {
      const report = analyze(dropped);
      NodeAssert.equal(report.verdict, "development-only");
      NodeAssert.ok(
        report.reasons.some((r: string) => /shared tasks? left after validation/u.test(r)),
      );
    }
  },
);

NodeTest.test(
  "a run is counted only under the arm its own harness is, and the protocol takes no --arm override",
  () => {
    const manifest = makeManifest(24, { sharedCount: 6 });
    const splits = makeSplits(manifest);
    const arms = ["A", "B", "C", "D", "E"] as const;
    const sources = makeDataset(manifest, arms, (_i, _t, arm) => ({ pass: arm === "A" }));
    const rival = (harness: string) => sources.find((source) => source.meta.harness === harness)!;
    const strip = (source: (typeof sources)[number]) => ({
      ...source,
      records: source.records.map(({ arm: _arm, ...rest }) => rest),
    });
    const analyze = (given: unknown[], arms_: readonly string[] = arms) =>
      analyzeTeamReport({
        manifest,
        splits,
        sources: given as never,
        arms: [...arms_],
        expectedPasses: 1,
      });
    NodeAssert.equal(analyze(sources).verdict, "BEST");
    // OpenCode's folder given as D and Claude Code's as E: a folder mix-up, never a complete matrix.
    const swapped = [
      ...sources.filter((source) => source.meta.harness === "team"),
      { ...strip(rival("opencode")), armOverride: "D" },
      { ...strip(rival("claude-code")), armOverride: "E" },
    ];
    const mixed = analyze(swapped, ["A", "B", "C", "D"]);
    NodeAssert.equal(mixed.verdict, "inconclusive");
    NodeAssert.ok(
      mixed.completenessErrors.some((e: string) =>
        /comes from opencode, which isn't arm D/u.test(e),
      ),
    );
    // Under the protocol's five arms, any --arm override is refused, even one that agrees.
    const agreeing = [
      ...sources.filter((source) => source.meta.harness !== "claude-code"),
      { ...strip(rival("claude-code")), armOverride: "D" },
    ];
    const overridden = analyze(agreeing);
    NodeAssert.equal(overridden.verdict, "inconclusive");
    NodeAssert.ok(
      overridden.completenessErrors.some((e: string) => /takes no --arm override/u.test(e)),
    );
    // A record that says it is another harness's arm is refused too, override or not.
    const lying = sources.map((source) =>
      source.meta.harness === "opencode"
        ? { ...source, records: source.records.map((record) => ({ ...record, arm: "D" })) }
        : source,
    );
    NodeAssert.ok(
      analyze(lying).completenessErrors.some((e: string) =>
        /comes from opencode, which isn't arm D/u.test(e),
      ),
    );
  },
);

NodeTest.test(
  "under the protocol's five arms, a run whose harness is missing or unknown is never counted",
  () => {
    const manifest = makeManifest(24, { sharedCount: 6 });
    const splits = makeSplits(manifest);
    const arms = ["A", "B", "C", "D", "E"] as const;
    const sources = makeDataset(manifest, arms, (_i, _t, arm) => ({ pass: arm === "A" }));
    const analyze = (given: unknown[]) =>
      analyzeTeamReport({
        manifest,
        splits,
        sources: given as never,
        arms: [...arms],
        expectedPasses: 1,
      });
    NodeAssert.equal(analyze(sources).verdict, "BEST");
    // Claude Code's folder with its harness left out (or misspelt): its records' own "D" can't be checked, so it isn't trusted.
    for (const harness of [undefined, "claude"]) {
      const given = sources.map((source) =>
        source.meta.harness === "claude-code"
          ? { ...source, meta: { ...source.meta, harness } }
          : source,
      );
      const result = analyze(given);
      NodeAssert.equal(result.verdict, "inconclusive", `harness ${harness}`);
      NodeAssert.ok(
        result.completenessErrors.some((e: string) => /no known harness/u.test(e)),
        `harness ${harness}: ${result.completenessErrors.join("; ")}`,
      );
    }
    // A record that names one harness inside a folder made by another is a mix-up: neither declaration is trusted.
    const contradicted = sources.map((source) =>
      source.meta.harness === "claude-code"
        ? {
            ...source,
            meta: { ...source.meta, harness: "opencode" },
            records: source.records.map((record) => ({ ...record, harness: "claude-code" })),
          }
        : source,
    );
    const conflict = analyze(contradicted);
    NodeAssert.equal(conflict.verdict, "inconclusive");
    NodeAssert.ok(
      conflict.completenessErrors.some((e: string) =>
        /says claude-code, but its folder says opencode/u.test(e),
      ),
      conflict.completenessErrors.join("; "),
    );
    // A protocol run that lost its intervention count isn't scored as an unattended success: the count is required.
    for (const lost of [undefined, null]) {
      const unrecorded = sources.map((source) =>
        source.meta.harness === "team"
          ? {
              ...source,
              records: source.records.map((record, i) =>
                record.arm === "A" && i < 3 ? { ...record, interventions: lost } : record,
              ),
            }
          : source,
      );
      const result = analyze(unrecorded);
      NodeAssert.equal(result.verdict, "inconclusive", `interventions ${lost}`);
      NodeAssert.ok(
        result.completenessErrors.some((e: string) => /has no recorded interventions/u.test(e)),
        `interventions ${lost}: ${result.completenessErrors.join("; ")}`,
      );
    }
  },
);

NodeTest.test(
  "a five-arm batch's one folder holds the rivals' runs beside the team's, each under its own harness",
  () => {
    const manifest = makeManifest(24, { sharedCount: 6 });
    const splits = makeSplits(manifest);
    const arms = ["A", "B", "C", "D", "E"] as const;
    const harnessOf = (arm: string) =>
      arm === "D" ? "claude-code" : arm === "E" ? "opencode" : "team";
    // As run.mjs writes a held-out batch (--arms A,B,C,D,E): one folder, the team's, each record naming its own harness.
    const records = manifest.tasks.flatMap((task) =>
      arms.map((arm) => makeRecord(task, arm, { harness: harnessOf(arm), pass: arm === "A" })),
    );
    const batch = { label: "batch", meta: { harness: "team", budget: "2.5" }, records };
    const report = analyzeTeamReport({
      manifest,
      splits,
      sources: [batch],
      arms: [...arms],
      expectedPasses: 1,
    });
    NodeAssert.equal(report.verdict, "BEST", report.completenessErrors.join("; "));
    // A rival's run still counts under its own harness alone: one claiming arm A in the batch's folder is refused.
    const claimed = {
      ...batch,
      records: records.map((record) =>
        record.arm === "D" && record.task === manifest.tasks[0]!.id
          ? { ...record, arm: "A" }
          : record,
      ),
    };
    NodeAssert.ok(
      analyzeTeamReport({
        manifest,
        splits,
        sources: [claimed],
        arms: [...arms],
        expectedPasses: 1,
      }).completenessErrors.some((e: string) =>
        /comes from claude-code, which isn't arm A/u.test(e),
      ),
    );
    // A rival's own folder holds its runs alone: a team run in it is refused, as before.
    const mixed = {
      label: "claude",
      meta: { harness: "claude-code", budget: "2.5" },
      records: [makeRecord(manifest.tasks[0]!, "A", { harness: "team" })],
    };
    NodeAssert.ok(
      analyzeTeamReport({
        manifest,
        splits,
        sources: [mixed],
        arms: [...arms],
        expectedPasses: 1,
      }).completenessErrors.some((e: string) =>
        /says team, but its folder says claude-code/u.test(e),
      ),
    );
  },
);

NodeTest.test("partial cost coverage refuses to emit any mean cost or cost-per-success", () => {
  const manifest = makeManifest(16, { sharedCount: 4 });
  const splits = makeSplits(manifest);
  const sources = makeDataset(manifest, ["A", "B"], (i, _t, arm) => ({
    pass: arm === "A" ? true : i >= 8,
    usd: arm === "B" && i === 0 ? null : 0.6,
    wallMinutes: 10,
  }));
  const report = analyzeTeamReport({
    manifest,
    splits,
    sources,
    arms: ["A", "B"],
    expectedPasses: 1,
    bootstrapSamples: 500,
  });
  // An unpriced run is a completeness error: no mean cost or cost per success is emitted at all, biased or not.
  NodeAssert.equal(report.verdict, "inconclusive");
  NodeAssert.ok(
    report.completenessErrors.some((e: string) => /arm B has no recorded usd/u.test(e)),
  );
  NodeAssert.equal(report.arms?.B?.cost, undefined);
  NodeAssert.doesNotMatch(formatMarkdown(report), /\$\/success|meanUsd/u);
});

NodeTest.test(
  "completeness gate and splits validation refuse to conclude (inconclusive) on missing, duplicate, errored, or tampered inputs",
  () => {
    const manifest = makeManifest(16, { sharedCount: 4 });
    const splits = makeSplits(manifest);

    // 1. Missing cell.
    const missingSources = makeDataset(manifest, ["A", "B"], () => ({}));
    missingSources[0]!.records.pop();
    const missing = analyzeTeamReport({
      manifest,
      splits,
      sources: missingSources,
      arms: ["A", "B"],
      expectedPasses: 1,
    });
    NodeAssert.equal(missing.verdict, "inconclusive");
    NodeAssert.ok(missing.completenessErrors.some((e) => /missing/iu.test(e)));

    // 2. Duplicate cell inside one source.
    const dupSources = makeDataset(manifest, ["A", "B"], () => ({}));
    dupSources[0]!.records.push({ ...dupSources[0]!.records[0]! });
    const dup = analyzeTeamReport({
      manifest,
      splits,
      sources: dupSources,
      arms: ["A", "B"],
      expectedPasses: 1,
    });
    NodeAssert.equal(dup.verdict, "inconclusive");
    NodeAssert.ok(dup.completenessErrors.some((e) => /duplicate/iu.test(e)));

    // 3. Runner error or dry run in a target cell.
    for (const bad of [
      { outcome: "error", pass: null },
      { outcome: "dry", pass: null },
    ]) {
      const errSources = makeDataset(manifest, ["A", "B"], (i, _t, arm) =>
        i === 0 && arm === "A" ? bad : {},
      );
      const res = analyzeTeamReport({
        manifest,
        splits,
        sources: errSources,
        arms: ["A", "B"],
        expectedPasses: 1,
      });
      NodeAssert.equal(res.verdict, "inconclusive", bad.outcome);
    }

    // 4. Budget mismatch across runs.
    const budgetSources = makeDataset(manifest, ["A", "B"], (i, _t, arm) =>
      i === 0 && arm === "B" ? { budget: 5 } : { budget: 2.5 },
    );
    const budgetMismatch = analyzeTeamReport({
      manifest,
      splits,
      sources: budgetSources,
      arms: ["A", "B"],
      expectedPasses: 1,
    });
    NodeAssert.equal(budgetMismatch.verdict, "inconclusive");
    NodeAssert.ok(budgetMismatch.completenessErrors.some((e) => /budget/iu.test(e)));

    // 5. Splits validation errors: bad seed sha256, excluded task in sample, excluded PR used in task.
    NodeAssert.ok(
      validateSplits({ ...splits, seed: { text: "x", sha256: "0".repeat(64) } }, manifest).length >
        0,
    );
    NodeAssert.ok(
      validateSplits({ ...splits, excluded: { "held-01": ["already read"] } }, manifest).length > 0,
    );
    NodeAssert.ok(
      validateSplits({ ...splits, excludedPrs: ["invincible-agent#200"] }, manifest).length > 0,
    );

    // 6. Seeded draw reproducibility: genuine draw passes; swapping one task fails validation.
    const bigManifest = makeManifest(28, { sharedCount: 8 });
    const candidates = bigManifest.tasks.map((t) => ({ id: t.id, split: t.split }));
    const seedText = "team-heldout-draw-test";
    const seedSha256 = sha256(seedText);
    const drawn = drawStratifiedSample(candidates, {
      seedSha256,
      strata: { files: 18, shared: 6 },
    });
    NodeAssert.equal(drawn.length, 24);
    const validDrawnSplit = {
      version: 1,
      split: "heldout",
      date: "2026-12-10",
      seed: { text: seedText, sha256: seedSha256 },
      strata: { files: 18, shared: 6 },
      candidates,
      excluded: {},
      excludedPrs: [],
      tasks: drawn,
    };
    NodeAssert.deepEqual(validateSplits(validDrawnSplit, bigManifest), []);
    const swappedOut = drawn.find(
      (id) => bigManifest.tasks.find((t) => t.id === id)?.split === "files",
    )!;
    const swappedIn = bigManifest.tasks.find(
      (t) => t.split === "files" && !drawn.includes(t.id),
    )!.id;

    // A drawn group validation leaves out shrinks the set: it moves to `excluded` with its reason, and nothing replaces it.
    const shrunk = {
      ...validDrawnSplit,
      excluded: { [swappedOut]: ["no test fails at the parent and passes on the reference"] },
      tasks: drawn.filter((id) => id !== swappedOut),
    };
    NodeAssert.deepEqual(validateSplits(shrunk, bigManifest), []);
    const refilled = { ...shrunk, tasks: [...shrunk.tasks, swappedIn] };
    NodeAssert.ok(
      validateSplits(refilled, bigManifest).some((e) => /does not match seeded draw/u.test(e)),
    );
    const excludedUndrawn = { ...validDrawnSplit, excluded: { [swappedIn]: ["left out"] } };
    NodeAssert.ok(
      validateSplits(excludedUndrawn, bigManifest).some((e) =>
        /does not match seeded draw/u.test(e),
      ),
    );
    const tamperedSplit = {
      ...validDrawnSplit,
      tasks: drawn.map((id) => (id === swappedOut ? swappedIn : id)),
    };
    NodeAssert.ok(
      validateSplits(tamperedSplit, bigManifest).some((e) => /does not match seeded draw/u.test(e)),
    );

    // 7. Duplicate arms, negative usd/wallMinutes, and duplicate/mismatched candidates fail completeness/splits gates.
    const dupArms = analyzeTeamReport({
      manifest,
      splits,
      sources: makeDataset(manifest, ["A", "B"], () => ({})),
      arms: ["A", "B", "B"],
      expectedPasses: 1,
    });
    NodeAssert.equal(dupArms.verdict, "inconclusive");
    NodeAssert.ok(dupArms.completenessErrors.some((e) => /duplicate arm/iu.test(e)));

    const negMetrics = analyzeTeamReport({
      manifest,
      splits,
      sources: makeDataset(manifest, ["A", "B"], (i, _t, arm) =>
        i === 0 && arm === "A" ? { usd: -0.5, wallMinutes: -1 } : {},
      ),
      arms: ["A", "B"],
      expectedPasses: 1,
    });
    NodeAssert.equal(negMetrics.verdict, "inconclusive");
    NodeAssert.ok(negMetrics.completenessErrors.some((e) => /negative/iu.test(e)));

    const dupCandidate = {
      ...validDrawnSplit,
      candidates: [...candidates, candidates[0]!],
    };
    NodeAssert.ok(
      validateSplits(dupCandidate, bigManifest).some((e) => /duplicate candidate/iu.test(e)),
    );
    const mismatchedCandidate = {
      ...validDrawnSplit,
      candidates: candidates.map((c, idx) =>
        idx === 0 ? { ...c, split: c.split === "files" ? "shared" : "files" } : c,
      ),
    };
    NodeAssert.ok(
      validateSplits(mismatchedCandidate, bigManifest).some((e) =>
        /disagrees with manifest/iu.test(e),
      ),
    );
  },
);

NodeTest.test(
  "CLI reads unified --run and external --arm folders, ignores calibration, and exits 0 or 1 by verdict",
  (t) => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "team-report-cli-"));
    t.after(() => NodeFS.rmSync(dir, { recursive: true, force: true }));
    const manifest = makeManifest(16, { sharedCount: 4 });
    const manifestWithCal = {
      version: 1,
      tasks: [{ ...manifest.tasks[0]!, id: "cal-1", calibration: true }, ...manifest.tasks],
    };
    const splits = makeSplits(manifest);
    const manifestFile = NodePath.join(dir, "manifest.json");
    const splitsFile = NodePath.join(dir, "splits.json");
    NodeFS.writeFileSync(manifestFile, JSON.stringify(manifestWithCal, null, 2));
    NodeFS.writeFileSync(splitsFile, JSON.stringify(splits, null, 2));

    // Unified A/B/C team run folder (includes calibration records that must be separated out).
    const teamDir = NodePath.join(dir, "team-run");
    const claudeDir = NodePath.join(dir, "claude-run");
    NodeFS.mkdirSync(teamDir);
    NodeFS.mkdirSync(claudeDir);
    const abcRecords = [
      makeRecord({ id: "cal-1", split: "files" }, "A", { calibration: true }),
      ...manifest.tasks.flatMap((task, i) => [
        makeRecord(task, "A", { pass: true, usd: 0.8, wallMinutes: 10 }),
        makeRecord(task, "B", { pass: i >= 8, usd: 0.5, wallMinutes: 18 }),
        makeRecord(task, "C", { pass: i >= 10, usd: 0.7, wallMinutes: 12 }),
      ]),
    ];
    NodeFS.writeFileSync(
      NodePath.join(teamDir, "report.json"),
      JSON.stringify({ meta: { harness: "team", budget: "2.5" }, records: abcRecords }),
    );
    // Separate headless Claude Code run folder mapped to Arm D (records carry task id in `id`, no `arm` field).
    const dRecords = manifest.tasks.map((task, i) => ({
      id: task.id,
      repo: task.repo,
      outcome: "finished",
      runStatus: "completed",
      pass: i >= 8,
      taint: "clean",
      interventions: 0, // as run.mjs's headless() records it: nobody can answer a headless run
      usd: 0.6,
      wallMinutes: 16,
    }));
    NodeFS.writeFileSync(
      NodePath.join(claudeDir, "report.json"),
      JSON.stringify({ meta: { harness: "claude-code", budget: "2.5" }, records: dRecords }),
    );
    // Arm E from its harness's name alone (opencode), as the protocol's fifth arm.
    const opencodeDir = NodePath.join(dir, "opencode-run");
    NodeFS.mkdirSync(opencodeDir);
    NodeFS.writeFileSync(
      NodePath.join(opencodeDir, "report.json"),
      JSON.stringify({
        meta: { harness: "opencode", budget: "2.5" },
        records: dRecords.map((record, i) => ({ ...record, pass: i >= 9 })),
      }),
    );

    const outJson = NodePath.join(dir, "out.json");
    const outMd = NodePath.join(dir, "out.md");
    const ok = NodeChildProcess.spawnSync(
      process.execPath,
      [
        REPORT_CLI,
        "--manifest",
        manifestFile,
        "--splits",
        splitsFile,
        "--run",
        teamDir,
        "--run",
        claudeDir,
        "--run",
        opencodeDir,
        "--arms",
        "A,B,C,D,E",
        "--json",
        outJson,
        "--md",
        outMd,
      ],
      { encoding: "utf8" },
    );
    NodeAssert.equal(ok.status, 0, ok.stdout + ok.stderr);
    const json = JSON.parse(NodeFS.readFileSync(outJson, "utf8"));
    NodeAssert.equal(json.verdict, "BEST");
    NodeAssert.equal(json.tasksEvaluated, 16);
    NodeAssert.equal(json.calibrationIgnored, 1);
    NodeAssert.match(NodeFS.readFileSync(outMd, "utf8"), /Verdict:\s+\*\*BEST\*\*/u);

    // The report holds nothing of the run (no time, no path of its own, no process's state): a second protocol run, in
    // a process of its own, writes the same JSON byte for byte, or the --jitless recheck would refuse every verdict.
    const againJson = NodePath.join(dir, "again.json");
    const again = NodeChildProcess.spawnSync(
      process.execPath,
      [
        REPORT_CLI,
        "--manifest",
        manifestFile,
        "--splits",
        splitsFile,
        "--run",
        teamDir,
        "--run",
        claudeDir,
        "--run",
        opencodeDir,
        "--arms",
        "A,B,C,D,E",
        "--json",
        againJson,
      ],
      { encoding: "utf8" },
    );
    NodeAssert.equal(again.status, 0, again.stdout + again.stderr);
    NodeAssert.equal(NodeFS.readFileSync(againJson, "utf8"), NodeFS.readFileSync(outJson, "utf8"));

    // A verdict stands only where a --jitless recheck agrees: the main process skewed (every numeric sort reversed, so
    // each interval's ends swap, through a preload the recheck doesn't get) gives no verdict, and writes nothing.
    const skew = NodePath.join(dir, "skew.mjs");
    NodeFS.writeFileSync(
      skew,
      "for (const proto of [Array.prototype, Float64Array.prototype]) {\n" +
        "  const sort = proto.sort;\n" +
        "  proto.sort = function (...args) {\n" +
        "    const sorted = sort.apply(this, args);\n" +
        '    return typeof sorted[0] === "number" ? sorted.reverse() : sorted;\n' +
        "  };\n}\n",
    );
    const protocolArgs = [
      REPORT_CLI,
      "--manifest",
      manifestFile,
      "--splits",
      splitsFile,
      "--run",
      teamDir,
      "--run",
      claudeDir,
      "--run",
      opencodeDir,
      "--arms",
      "A,B,C,D,E",
    ];
    const skewedJson = NodePath.join(dir, "skewed.json");
    const skewedMd = NodePath.join(dir, "skewed.md");
    const skewed = NodeChildProcess.spawnSync(
      process.execPath,
      [
        "--import",
        NodeURL.pathToFileURL(skew).href,
        ...protocolArgs,
        "--json",
        skewedJson,
        "--md",
        skewedMd,
      ],
      { encoding: "utf8" },
    );
    NodeAssert.equal(skewed.status, 1, skewed.stdout + skewed.stderr);
    NodeAssert.match(
      skewed.stderr,
      /^the bootstrap disagreed with itself: no verdict \(report\.arms\.[A-E]\..*\)$/mu,
    );
    NodeAssert.equal(skewed.stdout, "", "no verdict printed");
    NodeAssert.ok(
      !NodeFS.existsSync(skewedJson) && !NodeFS.existsSync(skewedMd),
      "nothing written",
    );
    // Exploration takes no recheck: skewed alike, it still prints its development-only report.
    const exploredSkewed = NodeChildProcess.spawnSync(
      process.execPath,
      ["--import", NodeURL.pathToFileURL(skew).href, ...protocolArgs, "--bootstrap", "500"],
      { encoding: "utf8" },
    );
    NodeAssert.equal(exploredSkewed.status, 0, exploredSkewed.stdout + exploredSkewed.stderr);
    NodeAssert.match(exploredSkewed.stdout, /development-only/u);

    // The same runs without arm E, or with fewer resamples, are exploration: development-only, never BEST.
    for (const off of [
      ["--arms", "A,B,C,D"],
      ["--arms", "A,B,C,D,E", "--bootstrap", "500"],
    ]) {
      const explored = NodeChildProcess.spawnSync(
        process.execPath,
        [REPORT_CLI, "--manifest", manifestFile, "--splits", splitsFile, "--run", teamDir].concat([
          "--run",
          claudeDir,
          "--run",
          opencodeDir,
          ...off,
        ]),
        { encoding: "utf8" },
      );
      NodeAssert.equal(explored.status, 0, explored.stdout + explored.stderr);
      NodeAssert.match(explored.stdout, /development-only/u);
      NodeAssert.match(explored.stdout, /not the protocol/u);
    }

    // --arm maps a folder for exploration, only onto its own harness's arm; the protocol's five arms take none.
    const viaArm = (arms: string) =>
      NodeChildProcess.spawnSync(
        process.execPath,
        [REPORT_CLI, "--manifest", manifestFile, "--splits", splitsFile, "--run", teamDir].concat([
          "--arm",
          `D=${claudeDir}`,
          "--run",
          opencodeDir,
          "--arms",
          arms,
        ]),
        { encoding: "utf8" },
      );
    const mapped = viaArm("A,B,C,D");
    NodeAssert.equal(mapped.status, 0, mapped.stdout + mapped.stderr);
    NodeAssert.match(mapped.stdout, /development-only/u);
    const refusedArm = viaArm("A,B,C,D,E");
    NodeAssert.equal(refusedArm.status, 1, refusedArm.stdout + refusedArm.stderr);
    NodeAssert.match(refusedArm.stdout, /takes no --arm override/u);

    // An output never overwrites an input or the other output: refused before anything is written.
    const teamReport = NodePath.join(teamDir, "report.json");
    const before = NodeFS.readFileSync(teamReport, "utf8");
    for (const clash of [
      ["--json", teamReport],
      ["--md", splitsFile],
      ["--json", outJson, "--md", outJson],
    ]) {
      const refused = NodeChildProcess.spawnSync(
        process.execPath,
        [REPORT_CLI, "--manifest", manifestFile, "--splits", splitsFile, "--run", teamDir]
          .concat(["--run", claudeDir, "--run", opencodeDir, "--arms", "A,B,C,D,E"])
          .concat(clash),
        { encoding: "utf8" },
      );
      NodeAssert.equal(refused.status, 2, refused.stdout + refused.stderr);
      NodeAssert.match(refused.stderr, /may not overwrite/u);
    }
    NodeAssert.equal(NodeFS.readFileSync(teamReport, "utf8"), before);

    // Missing Arm E => inconclusive and exit 1.
    const bad = NodeChildProcess.spawnSync(
      process.execPath,
      [
        REPORT_CLI,
        "--manifest",
        manifestFile,
        "--splits",
        splitsFile,
        "--run",
        teamDir,
        "--run",
        claudeDir,
        "--arms",
        "A,B,C,D,E",
        "--bootstrap",
        "200",
      ],
      { encoding: "utf8" },
    );
    NodeAssert.equal(bad.status, 1, bad.stdout + bad.stderr);
    NodeAssert.match(bad.stdout + bad.stderr, /inconclusive/iu);
  },
);

NodeTest.test(
  "--causes: each needs-human run gets its first cause, in order, and A is paired with B task by task",
  () => {
    const manifest = makeManifest(4, { sharedCount: 1 });
    const [t1, t2, t3, t4] = manifest.tasks;
    const done = { state: "done", id: "p", attempts: 1, rounds: 1 };
    const tested = (extra: Record<string, unknown> = {}) => ({
      status: "tested",
      parts: [done],
      conflicts: 0,
      scopeViolations: 0,
      reason: "",
      ...extra,
    });
    // One record per cause, first match wins: a tainted run that also asked is "tainted…", never "asked".
    const cases: [Record<string, unknown>, string][] = [
      [{ outcome: "error", pass: null }, "runner error"],
      [
        { taint: "tainted", outcome: "asked:checks", interventions: 1 },
        "tainted, unread or judged",
      ],
      [{ taint: "judged" }, "tainted, unread or judged"],
      [{ outcome: "asked:conflict", interventions: 1, result: tested() }, "asked: conflict"],
      [{ outcome: "asked:spend", interventions: 1, result: tested() }, "asked: spend"],
      [{ outcome: "over the cap", result: { ...tested(), status: "failed" } }, "over T"],
      [
        {
          result: tested({
            status: "failed",
            parts: [done, { ...done, state: "broken" }],
            reason: "part p2 ended broken twice",
          }),
        },
        "team failed: a part",
      ],
      [{ result: tested({ status: "failed", conflicts: 2 }) }, "team failed: a conflict left"],
      [{ result: tested({ status: "broken", scopeViolations: 1 }) }, "team failed: out of scope"],
      [{ result: tested({ status: "broken", reason: "no plan" }) }, "team failed: other"],
      [{ usd: 2.6, pass: true, result: tested() }, "over budget"],
      [{ pass: false, result: tested() }, "wrong change"],
    ];
    for (const [extra, cause] of cases) {
      const run = makeRecord(t1!, "A", { result: tested(), ...extra });
      NodeAssert.equal(
        runCause(run, { budget: 2.5, command: t1!.command })?.cause,
        cause,
        JSON.stringify(extra),
      );
    }
    // A clean success has no cause.
    NodeAssert.equal(
      runCause(makeRecord(t1!, "A", { result: tested() }), { budget: 2.5, command: t1!.command }),
      null,
    );
    // A rival's own failure: a headless run that failed or didn't complete.
    NodeAssert.equal(
      runCause(makeRecord(t1!, "D", { runStatus: "failed", runError: "exit 1" }), {
        budget: 2.5,
        command: t1!.command,
      })?.cause,
      "rival failed",
    );
    // A wrong change says whether the team's own checks ran anything beyond the repository's suite.
    NodeAssert.equal(
      runCause(makeRecord(t1!, "A", { pass: false, result: tested() }), {
        budget: 2.5,
        command: t1!.command,
      })?.beyondSuite,
      false,
    );
    NodeAssert.equal(
      runCause(
        makeRecord(t1!, "A", {
          pass: false,
          result: tested(),
          gateCommand: `${t1!.command} && node acceptance.mjs`,
        }),
        {
          budget: 2.5,
          command: t1!.command,
        },
      )?.beyondSuite,
      true,
    );

    // The table: counts by arm and cause, and A against B on each task.
    const records = [
      makeRecord(t1!, "A", { pass: false, result: tested() }),
      makeRecord(t1!, "B", { pass: false, result: tested() }),
      makeRecord(t2!, "A", { outcome: "asked:stall", interventions: 1, result: tested() }),
      makeRecord(t2!, "B", { result: tested() }),
      makeRecord(t3!, "A", { result: tested() }),
      makeRecord(t3!, "B", { pass: false, result: tested() }),
      makeRecord(t4!, "A", { pass: false, result: tested() }),
    ];
    const table = causeTable({
      manifest,
      sources: [{ label: "pilot", meta: { harness: "team", budget: "2.5" }, records }],
      arms: ["A", "B"],
    });
    NodeAssert.deepEqual(table.byArm.A, { "wrong change": 2, "asked: stall": 1 });
    NodeAssert.deepEqual(table.byArm.B, { "wrong change": 2 });
    NodeAssert.deepEqual(table.ranked.A, [
      ["wrong change", 2],
      ["asked: stall", 1],
    ]);
    NodeAssert.deepEqual(
      table.pairs.map((pair) => [pair.task, pair.a.causes, pair.b.causes, pair.b.runs]),
      [
        [t1!.id, ["wrong change"], ["wrong change"], 1],
        [t2!.id, ["asked: stall"], [], 1],
        [t3!.id, [], ["wrong change"], 1],
        [t4!.id, ["wrong change"], [], 0],
      ],
    );
    NodeAssert.match(formatCauses(table), /\| wrong change \| 2 \| 2 \|/u);
    NodeAssert.match(
      formatCauses(table),
      /A needed a person on more of its runs than B on 1 task, B on more than A on 1, as many on 1; 1 task without both arms/u,
    );
  },
);

NodeTest.test(
  "--causes reads the report's tasks: an excluded task or one outside --splits is never missing",
  () => {
    const manifest = makeManifest(4, { sharedCount: 1 });
    const [t1, t2, t3, t4] = manifest.tasks;
    const excluded = {
      ...manifest,
      tasks: manifest.tasks.map((task) =>
        task === t4 ? { ...task, excluded: "failed validation" } : task,
      ),
    };
    const records = [t1!, t2!, t3!].flatMap((task) => [
      makeRecord(task, "A", { pass: false }),
      makeRecord(task, "B"),
    ]);
    const source = { label: "pilot", meta: { harness: "team", budget: "2.5" }, records };
    const pairs = (table: ReturnType<typeof causeTable>) => table.pairs.map((pair) => pair.task);
    NodeAssert.deepEqual(
      pairs(causeTable({ manifest: excluded, sources: [source], arms: ["A", "B"] })),
      [t1!.id, t2!.id, t3!.id],
    );
    // A pinned split's tasks alone: t3 and t4 aren't the split's, so neither is missing or counted.
    const splits = { ...makeSplits(manifest), tasks: [t1!.id, t2!.id] };
    const table = causeTable({ manifest, splits, sources: [source], arms: ["A", "B"] });
    NodeAssert.deepEqual(pairs(table), [t1!.id, t2!.id]);
    NodeAssert.deepEqual(table.byArm.A, { "wrong change": 2 });
    NodeAssert.match(formatCauses(table), /; 0 tasks without both arms/u);
  },
);

NodeTest.test(
  "--causes resolves each run's arm as the report does: --arm's folder, then the record's, then its harness's",
  () => {
    const manifest = makeManifest(2, { sharedCount: 1 });
    const [t1, t2] = manifest.tasks;
    const armless = (record: Record<string, unknown>) => {
      const { arm: _arm, ...rest } = record;
      return rest;
    };
    const table = causeTable({
      manifest,
      sources: [
        {
          label: "a",
          meta: { harness: "team" },
          records: [t1!, t2!].map((task) => makeRecord(task, "A")),
        },
        // --arm B=<folder>: its records name no arm.
        {
          label: "b",
          meta: { harness: "team" },
          armOverride: "B",
          records: [armless(makeRecord(t1!, "B", { pass: false })), armless(makeRecord(t2!, "B"))],
        },
        // A rival's folder: no arm on the record, its harness's own.
        {
          label: "d",
          meta: { harness: "claude-code" },
          records: [armless(makeRecord(t1!, "D", { harness: "claude-code", runStatus: "failed" }))],
        },
      ],
      arms: ["A", "B", "D"],
    });
    NodeAssert.deepEqual(table.byArm.B, { "wrong change": 1 });
    NodeAssert.deepEqual(table.byArm.D, { "rival failed": 1 });
    NodeAssert.match(formatCauses(table), /; 0 tasks without both arms/u);
  },
);

NodeTest.test(
  "--causes decides over budget on the budget the report scores with: the run's, its folder's, then --budget",
  () => {
    const manifest = makeManifest(2, { sharedCount: 1 });
    const [t1, t2] = manifest.tasks;
    const unbudgeted = (record: Record<string, unknown>) => {
      const { budget: _budget, ...rest } = record;
      return rest;
    };
    const sources = [
      {
        label: "pilot",
        meta: { harness: "team" },
        records: [
          unbudgeted(makeRecord(t1!, "A", { usd: 0.5 })),
          unbudgeted(makeRecord(t2!, "A", { usd: 2.6 })),
          unbudgeted(makeRecord(t1!, "B", { usd: 0.5 })),
          unbudgeted(makeRecord(t2!, "B", { usd: 0.5 })),
        ],
      },
    ];
    const table = causeTable({ manifest, sources, arms: ["A", "B"], defaultBudget: 2.5 });
    NodeAssert.deepEqual(table.byArm.A, { "over budget": 1 });
    NodeAssert.deepEqual(table.byArm.B, {});
    const report = analyzeTeamReport({ manifest, sources, arms: ["A", "B"], defaultBudget: 2.5 });
    NodeAssert.equal(report.arms.A.overBudget, 1, "the report scores the same run over budget");
  },
);

NodeTest.test(
  "--causes with --passes 2 counts every run, and pairs A with B per task by how many of each arm's runs needed a person",
  () => {
    const manifest = makeManifest(3, { sharedCount: 1 });
    const [t1, t2, t3] = manifest.tasks;
    const pass = (n: number, records: Record<string, unknown>[]) => ({
      label: `pass-${n}`,
      meta: { harness: "team", budget: "2.5" },
      records,
    });
    const table = causeTable({
      manifest,
      sources: [
        // Pass 1: A fails t1 and t2; B fails t2.
        pass(1, [
          makeRecord(t1!, "A", { pass: false }),
          makeRecord(t1!, "B"),
          makeRecord(t2!, "A", { pass: false }),
          makeRecord(t2!, "B", { pass: false }),
          makeRecord(t3!, "A"),
          makeRecord(t3!, "B"),
        ]),
        // Pass 2: a later clean A on t1 doesn't erase the first; B asks on t3.
        pass(2, [
          makeRecord(t1!, "A"),
          makeRecord(t1!, "B"),
          makeRecord(t2!, "A", { pass: false }),
          makeRecord(t2!, "B"),
          makeRecord(t3!, "A"),
          makeRecord(t3!, "B", { outcome: "asked:stall", interventions: 1 }),
        ]),
      ],
      arms: ["A", "B"],
    });
    NodeAssert.deepEqual(table.byArm.A, { "wrong change": 3 });
    NodeAssert.deepEqual(table.byArm.B, { "wrong change": 1, "asked: stall": 1 });
    NodeAssert.deepEqual(table.wrongChange, { runs: 4, beyondSuite: 0 });
    NodeAssert.deepEqual(
      table.pairs.map((pair) => [
        pair.task,
        pair.a.needsHuman,
        pair.a.runs,
        pair.b.needsHuman,
        pair.b.runs,
      ]),
      [
        [t1!.id, 1, 2, 0, 2],
        [t2!.id, 2, 2, 1, 2],
        [t3!.id, 0, 2, 1, 2],
      ],
    );
    NodeAssert.match(
      formatCauses(table),
      /A needed a person on more of its runs than B on 2 tasks, B on more than A on 1, as many on 0; 0 tasks without both arms/u,
    );
  },
);

NodeTest.test(
  "--causes counts a task both arms finished unattended as one where they needed a person as often",
  () => {
    const manifest = makeManifest(3, { sharedCount: 1 });
    const [t1, t2, t3] = manifest.tasks;
    const table = causeTable({
      manifest,
      sources: [
        {
          label: "pilot",
          meta: { harness: "team", budget: "2.5" },
          records: [
            makeRecord(t1!, "A", { pass: false }),
            makeRecord(t1!, "B"),
            makeRecord(t2!, "A"),
            makeRecord(t2!, "B"),
            makeRecord(t3!, "A", { pass: false }),
            makeRecord(t3!, "B", { pass: false }),
          ],
        },
      ],
      arms: ["A", "B"],
    });
    NodeAssert.deepEqual(
      table.pairs.map((pair) => [pair.task, pair.a.needsHuman, pair.b.needsHuman]),
      [
        [t1!.id, 1, 0],
        [t2!.id, 0, 0],
        [t3!.id, 1, 1],
      ],
    );
    NodeAssert.match(
      formatCauses(table),
      /A needed a person on more of its runs than B on 1 task, B on more than A on 0, as many on 2; 0 tasks without both arms/u,
    );
  },
);

NodeTest.test(
  "the CLI's --causes adds the table to the Markdown and the JSON, and changes no verdict",
  (t) => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "team-causes-"));
    t.after(() => NodeFS.rmSync(dir, { recursive: true, force: true }));
    const manifest = makeManifest(3, { sharedCount: 1 });
    NodeFS.writeFileSync(NodePath.join(dir, "manifest.json"), JSON.stringify(manifest));
    const run = NodePath.join(dir, "run");
    NodeFS.mkdirSync(run);
    const records = manifest.tasks.flatMap((task, i) => [
      makeRecord(task, "A", {
        pass: i !== 0,
        result: { status: "tested", parts: [], conflicts: 0 },
      }),
      makeRecord(task, "B", { result: { status: "tested", parts: [], conflicts: 0 } }),
    ]);
    NodeFS.writeFileSync(
      NodePath.join(run, "report.json"),
      JSON.stringify({ meta: { harness: "team", budget: "2.5" }, records }),
    );
    const cli = (more: string[]) =>
      NodeChildProcess.spawnSync(
        process.execPath,
        [
          REPORT_CLI,
          "--manifest",
          NodePath.join(dir, "manifest.json"),
          "--run",
          run,
          "--arms",
          "A,B",
          ...more,
        ],
        { encoding: "utf8" },
      );
    const plain = cli(["--json", NodePath.join(dir, "plain.json")]);
    const withCauses = cli(["--causes", "--json", NodePath.join(dir, "causes.json")]);
    NodeAssert.equal(withCauses.status, plain.status, withCauses.stderr);
    NodeAssert.match(withCauses.stdout, /## Why runs needed a person/u);
    NodeAssert.match(withCauses.stdout, /\| wrong change \| 1 \| 0 \|/u);
    NodeAssert.doesNotMatch(plain.stdout, /Why runs needed a person/u);
    const a = JSON.parse(NodeFS.readFileSync(NodePath.join(dir, "plain.json"), "utf8"));
    const b = JSON.parse(NodeFS.readFileSync(NodePath.join(dir, "causes.json"), "utf8"));
    NodeAssert.deepEqual(b.causes.byArm.A, { "wrong change": 1 });
    delete b.causes;
    NodeAssert.deepEqual(b, a, "the report is otherwise the same");
  },
);

NodeTest.test(
  "the report on frozen inputs is the same twice at the end of the file as before any test ran",
  () => {
    const again = exactReport();
    NodeAssert.deepEqual(again, FIRST_REPORT);
    NodeAssert.deepEqual(exactReport(), FIRST_REPORT);
    // Its known bounds: every task's needs-human share is 0.2, so every resample's mean is too.
    NodeAssert.ok(Math.abs(again.arms.A!.needsHumanRate.ci.lo - 0.2) < 1e-12);
    NodeAssert.ok(Math.abs(again.arms.A!.unattendedCleanSuccessRate.ci.lo - 0.8) < 1e-12);
  },
);

// ADR-team-benchmark.md, amendment 2: a harness that needed many runs again after the infrastructure broke them shows.
NodeTest.test(
  "the report counts each arm's runs set aside after the infrastructure broke them, apart from every score",
  () => {
    const manifest = makeManifest(4);
    const source = (retries: ReadonlyArray<Record<string, unknown>>) => ({
      label: "team-run",
      meta: { harness: "team", budget: "2.5" },
      records: manifest.tasks.flatMap((task) => [makeRecord(task, "A"), makeRecord(task, "B")]),
      retries,
    });
    const attempts = [
      {
        id: `${manifest.tasks[0]!.id}-b`,
        arm: "B",
        attempt: 1,
        cause: "the runner's error",
        usd: 0.25,
      },
      {
        id: `${manifest.tasks[0]!.id}-b`,
        arm: "B",
        attempt: 2,
        cause: "the meter's slots were full",
        usd: 0.1,
      },
    ];
    const report = analyzeTeamReport({ manifest, sources: [source(attempts)], arms: ["A", "B"] });
    NodeAssert.deepEqual(report.retries.perArm, { A: 0, B: 2 });
    NodeAssert.deepEqual(report.retries.attempts, attempts);
    NodeAssert.match(
      formatMarkdown(report),
      /- Runs again after the infrastructure broke them \(ADR amendment 2\): A 0, B 2\n/u,
    );
    // The same runs scored with no attempts set aside: no number but the retries' moves.
    const plain = analyzeTeamReport({ manifest, sources: [source([])], arms: ["A", "B"] });
    NodeAssert.deepEqual({ ...report, retries: null }, { ...plain, retries: null });
  },
);
