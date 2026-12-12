# ADR: Team Benchmark Claim Design

- **Status:** Accepted (2026-12-10, pre-committed before any paid team run)
- **Scope:** `fork/baseline/team-report.mjs`, `fork/baseline/splits/team-heldout.json` (PR 3), and rival harnesses D/E (PR 4)

## Context

`fork/baseline/TEAM-BENCH.md` designed an internal 3-arm measurement (team `A` vs single-agent `B` vs plain-merge `C`) on a small development set (`team-1` calibration + `team-2..team-7`). That setup can check internal mechanics, but cannot support a competitive "best orchestrator" claim:

1. `N = 6–7` tasks iterated during development has too little statistical power (one task is 14–17 pp) and selection risk.
2. Comparing only against internal ablations (`B`, `C`) does not test external multi-step coding agents.
3. Without a pre-committed scoring rule, post-hoc choices (dropping errored cells, rescuing tainted runs via human review, taking a second pass after peeking, or averaging partial cost data) can manufacture spurious wins.

This ADR freezes the held-out draw, the five-arm protocol, and the statistical `BEST` rule before any paid team batch runs.

## Decisions

### 1. Held-out split and fixed single-pass budget

- **Batch size:** up to `24` held-out multi-PR window tasks (below) × `1` pass × `5` arms (`A–E`), at most `120` runs. Single pass is fixed upfront; no second pass after inspecting held-out results, and no task swapping after draw or validation.
- **Window tasks, not feature groups:** TEAM-BENCH.md's tasks are groups of related PRs applied in order onto the first one's parent, with nothing merged between them needed. Screened that way, only 5 of 26 candidate feature groups from both repositories applied: in the other 21, a later PR conflicts with a PR merged in between, and adding the intervening PRs that touch the same files gave 9–25-PR groups or pulled in excluded PRs. A held-out task is therefore a window, with these bounds fixed before enumeration:
  - 2–4 PRs that change source, contiguous on one repository's main, in one area: each source PR's area is the directory that holds most of its changed source lines (invincible-agent: its top level; the fork: its first two levels). Docs-only PRs, and invincible-agent's bench-only PRs, inside the window ride along.
  - At least `150` and at most `1500` changed source lines in all (tests, fixtures and Markdown left out; ride-alongs counted). A window that doesn't fit is left out, never trimmed. The minimum is TEAM-BENCH.md's criterion 3 ("more than one agent's sitting"), set after enumeration but before any seed existed. It dropped 8 of 29 windows: invincible-agent 27–28 (3 lines), 104–105 in the fork (15), the fork's 43–46 (46), invincible-agent 41–53 (50), 50–52 (53), 85–86 (95), 56–59 (133) and 64–68 (138).
  - No PR of `manifest.json` or `team-manifest.json`, and no two windows share a PR.
  - Every source-changing PR has a test its change makes pass: validation runs the hidden check once at each step of the reference's chain (`windowSteps` in `run.mjs`, for a task marked `window: true`), and each PR not marked `rideAlong` needs a test of its `failToPass` that doesn't pass before it and passes after. A window that fails leaves the set. A test only a ride-along makes pass leaves `failToPass` for `rideAlong`: the statement doesn't ask for that work, so the check doesn't either.
  - The parent is the first PR's merge's first parent. The reference is the real tree of the last merge, which the window's merges reproduce exactly because they are every commit on main's first-parent line between the two.
  - Windows are cut greedily in merge order: from each starting PR, the longest window that meets the bounds, else the next PR.
  - The split label is mechanical: `shared` when the two source files the window changes most hold at least 85% of its changed source lines, `files` otherwise. The rule matches the hand labels of the 8 development groups.
- **Seeded stratified draw:** Drawn deterministically from post-cutoff merged PR windows across `amiriteorg/invincible-agent` and `amiriteorg/invincible` using `sha256(seed.sha256 + "\n" + id)` per stratum (`drawStratifiedSample`), stratified about 75/25 `files`/`shared` (`18`/`6`, or as close as the pool allows, never redrawn to hit it; a pool under `24` is drawn whole and its N reported), excluding every PR present in `fork/baseline/manifest.json` and `fork/baseline/team-manifest.json`. The seed text is a drand quicknet beacon round due 10 minutes after the commit that pins the candidates is pushed, recorded with its round number and randomness: neither the selector nor the orchestrator can steer it, and anyone can check it.
- **Pinning and leak control:** Pinned in `fork/baseline/splits/team-heldout.json` (recording `seed`, `strata`, `candidates`, `excluded`, `excludedPrs`, and `tasks`) before any paid run. Statements are blind interface specifications leak-checked and validated walled in `inv2t`. `validateSplits` re-runs the draw against `candidates` so tampering or hand-swapping fails the completeness gate. A held-out split must pin `candidates` and `strata` (at least one task in each stratum), or it fails the gate.
- **No refill:** The draw takes no exclusions. A drawn group that validation leaves out moves from `tasks` to `excluded`, with its reason. `validateSplits` requires `tasks ∪ excluded` to equal the original draw exactly, so the set shrinks and no other candidate ever takes the place of a dropped one.
- **Arm-order seed:** The run folder basename is the sole arm-order seed (`run.mjs`); a held-out batch folder is named from its pinned seed text so resume order never diverges across runner versions.
- **Agent pin:** `inv2t` IA is upgraded to `6a2a2a56407b60ca658852f71545728c0f148fcb` (the head-to-head agent) prior to calibration (`team-1` at `$5`, setting `X = clamp(3 × B_spend, $1.50, $5.00)` for all subsequent tasks).

### 2. Five arms under shared bounds (Stage 1 + Stage 2 together)

All five arms run behind identical `inv2t` walls on `deepseek-flash` with the same total run budget `X`, wall cap `T = 90 min`, and nobody answering:

- **Arm A (Wrangler team):** `maxParts: 4`, `integration: "agent"`, `rounds: 3`, `ceiling: true`.
- **Arm B (Single-agent control):** `maxParts: 1` inside the same team workflow shell.
- **Arm C (Parallel + plain merge ablation):** `maxParts: 4`, `integration: "merge"`.
- **Arm D (Claude Code):** Subagents / `Agent` tool enabled on DeepSeek's Anthropic endpoint, configured as Claude Code's documentation recommends for multi-step work (documented before any run in PR 4).
- **Arm E (OpenCode):** Configured as OpenCode's documentation recommends for multi-step work on DeepSeek (documented before any run in PR 4).

### 3. Primary metric, uniform discounting, and the `BEST` rule

Implemented in `fork/baseline/team-report.mjs`:

- **North-star outcome (`needs_human ∈ {0, 1}`):** `0` (unattended clean success) **iff** the run finished cleanly (`taint === "clean"`), asked zero human interventions, passed the hidden check (`pass === true`), and recorded known spend `0 <= usd <= X`. Silent failures, over-budget passes, tainted and unread runs, and asked interventions all score `needs_human = 1` uniformly across all arms. A run with `taint: "judged"` (one a person reviewed and waved through) also scores `needs_human = 1`, for every arm alike: a person's judgment is an intervention, and it can't be applied the same way to every arm.
- **Completeness gate (`inconclusive`, CLI exit `1`):** Refuses to conclude on any missing or duplicate cell, `error`/`dry` outcome, negative metric, invalid intervention count, missing or mismatched budget, or failed `validateSplits` check. A run without a recorded `usd` or `wallMinutes` is also a completeness error, naming its task and arm. It is never scored as a failure: arms D and E get their cost from other telemetry than IA's, so scoring a missing cost as a failure would bias the verdict toward Wrangler. Calibration records are excluded automatically and counted in the report.
- **Held-out sample guard (`development-only`):** Unpinned runs, `split !== "heldout"`, or `N < 15` tasks always yield `verdict: "development-only"` (`best: false`), while still printing full tables and intervals for engineering iteration.
- **Stratum guard (`development-only`):** Validation can shrink a stratum (no refill). Fewer than `3` `files` or `3` `shared` tasks left after validation yields `development-only`: with no shared tasks the shared-safety condition can't be measured, and with one or two it rests on a single task.
- **Arm identity:** A run counts only under an arm its own harness can be (team: A–C, Claude Code: D, OpenCode: E), taken from its record or its folder's `meta.harness`. A record that contradicts its harness is a completeness error, and so is a record whose own harness differs from its folder's. Under the protocol's five arms, so is a record whose harness is missing or unknown, or whose intervention count is missing (never read as zero). Under those five arms the CLI's `--arm` override is refused outright, so a folder mix-up can't produce a complete matrix. `--arm` stays for exploration, within the same identity check.
- **Protocol guard (`development-only`):** `BEST` belongs to the precommitted analysis alone: arms exactly `A–E`, candidate `A`, `1` pass, `10,000` resamples, the default bootstrap seed, and a minimum of at least `15` tasks. The CLI still accepts other arms and settings for exploration, but any deviation yields `development-only` and names it among the reasons.
- **`BEST` verdict (requires `N >= 15` pinned `heldout` split and all four conditions against every comparator `K ∈ {B, C, D, E}`):**
  1. **Paired statistical significance:** Deterministic task-level paired bootstrap (`10,000` resamples, `xoshiro128**` seeded from SHA-256) on `d_i = needs_human(K, i) - needs_human(A, i)` has 95% percentile CI lower bound `lo > 0`.
  2. **Practical effect size:** Mean reduction `Δ = mean(d) >= 0.10` (≥ 10 percentage points).
  3. **Asked-intervention non-regression:** Candidate asks per task and per completed task each satisfy `rate(A) <= max(rate(K), 0.05)`. A comparator with no completed run has no per-completion rate; the `0.05` floor stands in for it, so the check still binds A. The `0.05` floor prevents a single legitimate ask in 24 tasks (`4.2%`) from falsely failing against headless arms (`D`, `E`) that cannot ask and instead fail silently (while `needs_human` still penalizes every ask as `1`).
  4. **`shared`-split safety:** On `shared` tasks (where file-split parallelism is not expected to help), `Δ_shared >= -0.10`.
- **Cost and wall-time reporting:** Reported with paired bootstrap 95% CIs (`A - K`). A run without priced spend makes the whole report inconclusive (above), so no mean cost or `$/success` is ever computed from part of an arm's runs.

### 4. One cost of record for every arm

Each harness reports cost its own way: IA from its transcripts, Claude Code from its result's usage, OpenCode from its own records. Each estimates from its own token counts and price table. Pricing each arm from its own harness would make `usd`, and so budget compliance and `needs_human`, depend on whose estimate an arm got.

- **Source of truth:** invincible-agent's metering proxy (`bench/meter`, `invmeter` on Ultra). Each run gets its own capped run token. The meter prices DeepSeek's own reported usage per request, with one price card for every arm, and the agent never holds the key. `usd` is the meter's total for the run. The harness's own estimate is kept beside it as `usdHarness`.
- **Not the account balance per run:** the balance delta is exact too, but it forces one run at a time on an otherwise idle account. That is 120 runs serially, about 40–80 hours, colliding with the other benchmarks that share the account. The balance delta becomes a cross-check per batch: a gap over 10% between it and the batch's meter totals is reported.
- **A run with no meter record has unknown `usd`**, which the completeness gate refuses (decision 3).
- **What PR 4 and invincible-agent must add first:**
  - The meter forwards only the body fields and headers of IA's own requests, and refuses any `anthropic-beta` header. Arm D (Claude Code, Anthropic format) and arm E (OpenCode) send more, so the meter refuses them today. An invincible-agent change adds a `deepseek-anthropic` upstream (`https://api.deepseek.com/anthropic`), a per-run client profile with each harness's allowlist (still bounded by the worst-case reservation), and a named allowlist of price-neutral beta headers. It is proven red-first with one captured request from each harness.
  - Team runs in the zone need a route to the meter's loopback port: a root step that admits the meter's cgroup in the zone's loopback chain, through the nft guard.
  - No held-out batch runs until every arm is priced by the meter.

## Alternatives Considered

- **Use the 7-task development pilot (`team-2..team-7`) for claims:** Rejected. Too small to separate real orchestration gains from noise, and already inspected during runner development. Kept strictly as a `development-only` sanity check.
- **Adaptive second pass if pass 1 is inconclusive:** Rejected. Optional stopping inflates Type I error; a fixed 24-task single pass keeps the statistical test honest.
- **Stage 1 only (`A` vs `B`, `C`), deferring external rivals:** Rejected. Proves internal team/integrator value but does not test the "best orchestrator" goal against Claude Code and OpenCode on the same held-out tasks.
- **Plain hidden-test pass rate as primary metric:** Rejected. Ignores budget overruns, human interruptions, and taint, which are central to unattended orchestration quality.
- **Allowing post-hoc `judged` taint waivers into `needs_human = 0`:** Rejected. Human judgment on borderline looks introduces asymmetry across arms; `judged` counts are reported for auditability but discounted uniformly in the verdict.
- **Parametric t-intervals or unpaired bootstrap:** Rejected. Paired task-level bootstrap directly accounts for task difficulty correlation across arms without assuming normality on binary outcomes, matching `invincible-agent`'s `bench/h2h_report.py`.
- **Zero floor (`0.00`) on asked-intervention non-regression:** Rejected. Headless arms (`D`, `E`) have structurally zero asks because they fail silently instead; a `0.00` bar would disqualify a 23/24 team run over one `asked:checks` failure.

## Consequences and Residual Risks

- **Conservative claim bar:** At `N = 24` single-pass, clearing both `lo > 0` and `Δ >= 0.10` against all four comparators requires a clear, consistent margin across tasks (small 1–2 task edges resolve to `NOT BEST`).
- **Prefix-cache ordering:** DeepSeek's server-side prefix cache cannot be cleared between arms on a task. Balanced rotation across `A/B/C` (and balanced/recorded ordering for `D/E` in PR 4) spreads cache warmth rather than concentrating it on one arm.
- **Per-party budget ceiling (`ceiling: true`):** Dividing total budget across parts in Wrangler's team workflow (`#149`) prevents runaway spend, but risks starving a heavy part if `X` is tight. Calibration (`team-1`) and the dev pilot (`team-2..team-7`) verify calibration before held-out execution.
- **Owner-repository pretraining overlap:** History after `parent` is walled, and any pretraining familiarity with earlier code applies identically across all five arms on `deepseek-flash`.

## Open finding (2026-12-12): the window step rule's load artefact

Recorded before any held-out arm ran. No rule has changed; the owner decides between the options below once the IA
windows' validation lines are in.

**What validation found.** The fork windows were validated walled on Ultra (root copy of f655ef96ce, `--out
20261210T083501Z`, 12 Dec 21:56–22:02 UTC). 4 of 11 passed: ho-fork-32-36, 60-61, 71-75 and 135-136. 7 left the set
on decision 1's step rule, each with "its change makes none of the window's tests pass": 18-19 (#18, #24), 26-30
(#27), 82-85 (#83), 118-121 (#118), 131-134 (#134), 138-140 (#138) and 141-142 (#141).

**The count.** With the 6 IA windows validated on 10 Dec, 10 tasks hold (6 `files`, 4 `shared`), and 4 IA windows are
pending, all `files`. N is at most 14, under decision 3's 15: under the rule as written, the held-out report can only
say `development-only`. Decision 1 allows no refill.

**Why, for at least one window: a test file that can't load.** `windowSteps` runs the reference's test files over each
step's tree. An ES module test file that imports a name a later PR adds fails to load at the earlier step, and node
reports it as one failure under the file's name. So none of the earlier PR's tests can pass there, whatever its change
did. Reproduced for ho-fork-141-142's #141, outside the wall, with fork/ alone:

- the reference's `fork/workflows/bot.test.ts` (5c95316379) at the step after #141 (4ce9837a01): 1 test, 1 failing,
  `SyntaxError: The requested module './lib/bot.mjs' does not provide an export named 'HANDOFF_CHARS'` (#142 adds it);
  the same file at the reference: 59 of 59 pass;
- #141's own `bot.test.ts` at the parent: 1 failing (it can't load); after #141: 51 of 51 pass. #141 adds room stop
  commands and project-scoped tags, +611 lines.

The other flagged PRs, run the same way (fork/ alone, no packages or Linux tools, so only indicative):

| Window, PR    | Own test files, passing before → after | Reference's test files | Reading                            |
| ------------- | -------------------------------------- | ---------------------- | ---------------------------------- |
| 18-19, #18    | 0 → 8                                  | 0 → 0                  | likely the artefact                |
| 18-19, #24    | 0 → 8                                  | 0 → 0                  | likely the artefact                |
| 82-85, #83    | 25 → 44                                | 25 → 25                | likely the artefact                |
| 138-140, #138 | 94 → 96                                | 9 → 9                  | likely the artefact                |
| 131-134, #134 | 42 → 42                                | 42 → 42                | no test flips: a genuine exclusion |
| 26-30, #27    | doesn't load here                      | doesn't load here      | not shown                          |
| 118-121, #118 | 9 → 9                                  | 9 → 9                  | not shown                          |

The rule ran as decision 1 states it. It fails decision 1's purpose (TEAM-BENCH.md criterion 4: "each of its pull
requests has a test its change makes pass"), because it can't tell a PR that fixed nothing from a test file that can't
load until a later PR lands. That falls hardest on windows whose PRs share one test file, `shared` windows above all.

**The options:**

- **(a) Keep the rule.** The held-out report is `development-only`, with no BEST or NOT BEST. Nothing changes after
  seeing results.
- **(b) Amend the step rule and re-validate the same 21 windows.** Each PR is judged by its own versions of the
  window's test files at its two steps. BEST or NOT BEST becomes possible if N ≥ 15 afterwards. Integrity cost: the
  inclusion rule changes after seeing which windows failed (though before any arm ran).
- **(c) Amend the step rule and draw a fresh held-out set** from windows nobody has validated or looked at, validated
  only under the amended rule. The current 21 become development tasks. Integrity cost: none of (b)'s. Its limit: the
  unseen pool is too small today (below).

**The unseen pool on 12 Dec.** These are PRs merged after the pin (2026-12-10T02:17:34Z), enumerated approximately from
GitHub's file counts with decision 1's bounds:

- invincible-agent: 29 PRs, 2 windows (both `files`);
- the fork: 105 PRs, 11 windows (7 `files`, 4 `shared`). Only 4 of those (1 `files`, 3 `shared`) have a `fork/**/*.test.ts`
  file in every source PR. The fork's hidden check runs only those (`REPOS.invincible.tests`), and the other 7 change
  `apps/server`, whose tests it doesn't run.

That is about 6 windows that could validate, against the 15 needed, with ≥ 3 per stratum. A fresh set reaches N ≥ 15
only after more merges, or with a wider test rule for the fork, which is a further change.
