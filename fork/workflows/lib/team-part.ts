// A team's part (fork/workflows/TEAM.md, "3. Parts"): one agent's part of a team's task, in a worktree of its own from
// the parts' base, checked by its own tests and its scope; or a fix the team routes to it, in that worktree. team.ts
// invokes it and removes its worktrees. It is in lib/ because a file defines every workflow it imports: beside team.ts,
// it would be defined twice.
import * as NodePath from "node:path";

import { Agreed, AlchemiSettings, Decision, Reviewed } from "./alchemi-gate.mjs";
import { findingsBrief, ledger } from "./alchemi.mjs";
import { breaker, StallRecord } from "./breaker.mjs";
import { gate } from "./gate.mjs";
import { readTree } from "./run-checks.mjs";
import { leftFor, listThread, recordCeiling, spendRead } from "./spend.mjs";
import { failingOf, freshStall } from "./stall.mjs";
import {
  ceilingStop,
  commitBrief,
  costLabel,
  modelFor,
  outOfScope,
  partBranch,
  partBrief,
  partFixBrief,
  resumeBrief,
  scopeBrief,
  spentOf,
  teamFolder,
} from "./team.mjs";
import { addWorktreeAt, attach, changedFiles, worktreePool } from "./worktree.mjs";

const { workflow, step, agent, title, threads, ThreadUsage, within } = T3;

export const Model = Schema.Struct({
  instanceId: Schema.String,
  model: Schema.String,
  /** It holds a spend ceiling (Claude, or invincible-agent through ACP), so under a run budget its parts go at once. */
  ceiling: Schema.optional(Schema.Boolean),
  options: Schema.optional(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        value: Schema.Union([Schema.String, Schema.Number, Schema.Boolean]),
      }),
    ),
  ),
});

export const Contract = Schema.Struct({
  name: Schema.String,
  kind: Schema.String,
  files: Schema.Array(Schema.String),
  shape: Schema.String,
  owner: Schema.String,
});

export const Part = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  scope: Schema.Array(Schema.String),
  provides: Schema.Array(Schema.String),
  uses: Schema.Array(Schema.String),
  acceptance: Schema.Array(Schema.String),
  tests: Schema.Struct({
    files: Schema.Array(Schema.String),
    command: Schema.optional(Schema.String),
  }),
});

export const Notes = Schema.Struct({
  summary: Schema.String,
  outOfScope: Schema.Array(Schema.String),
  contractChanges: Schema.Array(Schema.String),
});

export const Thread = Schema.Struct({
  threadId: Schema.String,
  environment: Schema.optional(Schema.String),
});

/** A failure the team's checks found, with its owner: a part's id, or `integration`. */
export const Failure = Schema.Struct({
  owner: Schema.String,
  summary: Schema.String,
  files: Schema.Array(Schema.String),
});

export const Budget = Schema.Struct({
  /** $5 when left out (`DEFAULT_TOTAL_USD`, lib/team.mjs); `"none"` is no run budget. */
  totalUsd: Schema.optional(Schema.Union([Schema.Number, Schema.Literal("none")])),
  partUsd: Schema.optional(Schema.Number),
});

const PartPayload = Schema.Struct({
  /** The repository's root folder, a project of this server. */
  project: Schema.String.check(Schema.isPattern(/^\//)),
  /** The team's run: it names the part's worktree and branch, and keeps the run's spend. */
  team: Schema.String,
  index: Schema.Number,
  of: Schema.Number,
  /** 1, or 2 for the retry of a part whose first attempt failed. */
  attempt: Schema.Number,
  task: Schema.String,
  part: Part,
  contracts: Schema.Array(Contract),
  /** The parts' base: the scaffold's commit, or the base's. */
  base: Schema.String,
  branchPrefix: Schema.optional(Schema.String),
  /** Left out, the part has the project's default agent. */
  agent: Schema.optional(Model),
  /** The spend ceiling the thread it continues (`fix.thread`) holds (TEAM.md, "Spend"). */
  ceilingUsd: Schema.optional(Schema.Number),
  timeoutMinutes: Schema.optional(Schema.Number),
  /** For a retry: how the first attempt ended, its notes and its failing output. */
  retry: Schema.optional(
    Schema.Struct({ state: Schema.String, notes: Notes, failing: Schema.String }),
  ),
  /**
   * For a fix the team routes to the part, done before: its failures, to the part's own thread in its worktree. With
   * `resume`, the part stopped when a budget was spent and a person added to it, or stalled (`stalled`, where it stood)
   * and a person said to go on: its thread goes on where it left off, given a routed fix's failures again, and its own
   * tests' output (`failing`) when it stopped at their fix. Without `thread`, a new one in its worktree takes it up.
   */
  fix: Schema.optional(
    Schema.Struct({
      round: Schema.Number,
      thread: Schema.optional(Thread),
      failures: Schema.Array(Failure),
      resume: Schema.optional(Schema.Boolean),
      failing: Schema.optional(Schema.String),
      stalled: Schema.optional(Schema.String),
    }),
  ),
  /**
   * Alchemi beside its own checks (ALCHEMI.md): the run's settings and its base, which every review is measured from,
   * what the plan says of every part, and the decision it goes on from: the part's last, or the whole's for a fix the
   * team routes. The part's findings in that one are its to repair.
   */
  alchemi: Schema.optional(
    Schema.Struct({
      settings: AlchemiSettings,
      base: Schema.String,
      plan: Agreed,
      prior: Schema.optional(Decision),
    }),
  ),
  /** The run's time (TEAM.md, "Stalls"): no turn of the part's starts past `deadline`; `cap` is how long it was. */
  clock: Schema.optional(Schema.Struct({ deadline: Schema.Number, cap: Schema.Number })),
  /** Where this attempt's turns stood when its last run ended, for them to count on from there. */
  stall: Schema.optional(StallRecord),
});

export const PartResult = Schema.Struct({
  id: Schema.String,
  /**
   * `stopped`: a budget reached before a turn; `stalled`: no progress in 3 turns, or the run's time up (TEAM.md,
   * "Stalls"). Either way its branch and thread are kept for the team.
   */
  state: Schema.Literals(["done", "failed", "broken", "stopped", "stalled"]),
  branch: Schema.String,
  /** The commit its checks saw, or the one it returned when it names no checks; null when it made none. */
  head: Schema.NullOr(Schema.String),
  thread: Schema.NullOr(Thread),
  /** Null for the project's default agent. */
  agent: Schema.NullOr(Model),
  notes: Notes,
  /** Files still changed outside its scope after it was sent back once: for the integrator. */
  outside: Schema.Array(Schema.String),
  usage: Schema.NullOr(ThreadUsage),
  /** The output's tail when its checks failed, for a retry to start from. */
  failing: Schema.String,
  reason: Schema.String,
  /** Where its turns stand, for its next run on this attempt. */
  stall: StallRecord,
  /** What went wrong beside it, which leaves how it ended as it was: its tests' line in checks-gate.jsonl not written. */
  warnings: Schema.Array(Schema.String),
  /** The spend ceiling its thread holds, or null. */
  ceilingUsd: Schema.NullOr(Schema.Number),
  /** What Alchemi came to in this run of it, when the team's run has it. */
  alchemi: Schema.optional(Reviewed),
});

const Scoped = Schema.Struct({
  head: Schema.String,
  clean: Schema.Boolean,
  outside: Schema.Array(Schema.String),
});

const SPENT = "the budget is spent";

const worktreeOf = (team: string, index: number, attempt: number) =>
  NodePath.join(teamFolder(team), `part-${index}-${attempt}`);

export default workflow(
  "team-part",
  {
    version: 4,
    payload: PartPayload,
    returns: PartResult,
  },
  Effect.fn(function* (payload, run) {
    const { part, agent: model, fix } = payload;
    // The spend ceiling its thread holds (TEAM.md, "Spend"): one it continues was given it, a new one's is what its
    // budget leaves. A turn on it that dies isn't tried again, and any that fails stops the part, its worktree kept.
    let ceiling: number | null = fix?.thread === undefined ? null : (payload.ceilingUsd ?? null);
    const once = () => (ceiling === null ? {} : { retry: false });
    // Before a new thread: its ceiling, from the part's budget, or why it can't start.
    const opening = (turn: string) =>
      Effect.gen(function* () {
        if (model?.ceiling !== true) return null;
        const left: number | null = yield* leftFor(`${turn}/ceiling`, {
          team: payload.team,
          party: `part-${payload.index}`,
        });
        if (left !== null && left <= 0) return SPENT;
        ceiling = left;
        return null;
      });
    const branch = partBranch(payload.branchPrefix, payload.team, payload.index, payload.attempt);
    const path = worktreeOf(payload.team, payload.index, payload.attempt);
    const by = model?.model ?? "default agent";
    const named = `Team part ${payload.index}/${payload.of}: ${part.title} · ${by}${fix === undefined ? "" : ` · ${fix.resume === true ? "resumed" : "fix"} ${fix.round}`}`;
    yield* title(named);
    let notes: typeof Notes.Type = { summary: "", outOfScope: [], contractChanges: [] };
    let thread: typeof Thread.Type | null = fix?.thread ?? null;
    let head: string | null = null;
    let outside: ReadonlyArray<string> = [];
    let usage: typeof ThreadUsage.Type | null = null;
    let turns = 0;
    const warnings: Array<string> = [];
    const stall = breaker({ cwd: path, record: payload.stall ?? freshStall() });
    // Alchemi's side: what the part answers for, from the run's base, with the scaffold's findings the integration's.
    const { alchemi } = payload;
    const reviews = ledger(alchemi?.prior);
    const review = () =>
      alchemi === undefined
        ? undefined
        : {
            settings: alchemi.settings,
            base: alchemi.base,
            plan: alchemi.plan,
            owner: part.id,
            prior: reviews.prior,
            ...(payload.base === alchemi.base
              ? {}
              : { since: { owner: "scaffold", commit: payload.base } }),
          };
    // Its open findings as a brief, or nothing.
    const findings = () => {
      const tasks = (reviews.prior?.tasks ?? []).filter((task) => task.owner === part.id);
      return tasks.length === 0
        ? ""
        : findingsBrief(tasks, { binary: alchemi!.settings.binary ?? "alchemi" });
    };
    // After each turn the title shows what the part has cost so far, never $0 for what can't be priced.
    const retitle = Effect.gen(function* () {
      turns += 1;
      const read = yield* step.try(
        `usage/${turns}`,
        { returns: ThreadUsage },
        threads.usage(thread!),
      );
      if (read.outcome === "done") usage = read.value;
      yield* title(`${named} · ${usage === null ? "unpriced" : costLabel(spentOf([usage]))}`);
    });
    const end = (
      state: typeof PartResult.Type.state,
      reason: string,
      failing = "",
    ): Effect.Effect<typeof PartResult.Type> =>
      Effect.succeed({
        id: part.id,
        state,
        branch,
        head,
        thread,
        agent: model ?? null,
        notes,
        outside,
        usage,
        failing,
        reason,
        stall: stall.record,
        warnings,
        ceilingUsd: ceiling,
        ...(alchemi === undefined ? {} : { alchemi: reviews.reviewed }),
      });
    const atCeiling = () =>
      end("stopped", ceilingStop(spentOf(usage === null ? [] : [usage]), ceiling!));
    // Before each turn: the run's spend and this part's, both attempts', against their budgets, then the stall breaker
    // (TEAM.md, "Stalls"). A part asks no one: one that may not go on ends stopped or stalled, its branch and thread
    // kept, and the team asks. Why it can't, if it can't.
    const clock = payload.clock ?? { deadline: Number.POSITIVE_INFINITY, cap: 0 };
    let halt: "stopped" | "stalled" = "stopped";
    const mayStart = (turn: string, seen?: Record<string, ReadonlyArray<string>>) =>
      Effect.gen(function* () {
        const own = `part-${payload.index}-`;
        if (!(yield* spendRead(`${turn}/spend`, { team: payload.team, part: own }))) {
          halt = "stopped";
          return SPENT;
        }
        const line: string | null = yield* stall.before(turn, seen, clock);
        if (line !== null) halt = "stalled";
        return line;
      });
    // The part's own tests, when the plan names a command for them, and Alchemi, when the run has it: the gate's fix
    // loop wakes this part's thread, and asks no person. Its attempts spent, the part ends failed, and the team's fresh
    // retry takes over.
    const checks = (n: number) =>
      gate(
        {
          thread: thread!,
          cwd: path,
          command: part.tests.command,
          timeoutMinutes: payload.timeoutMinutes,
          alchemi: review(),
        },
        {
          runId: run.id,
          home: run.home,
          prefix: `gate/${n}/`,
          ask: false,
          ...once(),
          beforeFix: (turn: string, verdict: { status: string; exit: number | null }) =>
            mayStart(turn, { checks: failingOf(verdict) }),
        },
      );
    // The head, whether the tree holds nothing beside it, and the files it changed since the base outside the scope.
    const scoped = (name: string) =>
      step.try(
        name,
        { returns: Scoped },
        Effect.promise(async () => {
          const tree = await readTree(path);
          if (tree.head === null) throw new Error("the worktree has no commit");
          // A turn may leave the worktree detached or on a branch of its own: the part's branch follows its head.
          await attach({ path, branch, commit: tree.head });
          return {
            head: tree.head,
            clean: tree.clean,
            outside: outOfScope(
              await changedFiles({ path, base: payload.base, head: tree.head }),
              part.scope,
            ),
          };
        }),
      );

    if (fix === undefined) {
      // The team's parts start at once: their worktrees are made one at a time, as every workflow's are (worktreePool).
      const made = yield* within(
        worktreePool(payload.project),
        { limit: 1 },
        step.try(
          "worktree",
          { returns: Schema.Boolean },
          Effect.promise(() =>
            addWorktreeAt({ project: payload.project, path, branch, commit: payload.base }).then(
              () => true,
            ),
          ),
        ),
      );
      if (made.outcome === "failed") {
        return yield* end("broken", `the worktree couldn't be made: ${made.reason}`);
      }
      const notWorked = yield* mayStart("work");
      if (notWorked !== null) return yield* end(halt, notWorked);
      const notOpened = yield* opening("work");
      if (notOpened !== null) return yield* end("stopped", notOpened);
      const work = yield* agent.try("work", {
        project: payload.project,
        workspace: { type: "existing_worktree", worktreePath: path, branch },
        ...(model === undefined ? {} : { model: modelFor(model, ceiling ?? undefined) }),
        ...once(),
        brief: partBrief({
          task: payload.task,
          part,
          contracts: payload.contracts,
          branch,
          base: payload.base,
          retry: payload.retry,
        }),
        returns: Notes,
        timeout: `${payload.timeoutMinutes ?? 240} minutes`,
      });
      // Listed for the run's spend, even when the turn failed: it still cost what it used.
      if (work.thread !== undefined) {
        thread = work.thread;
        yield* listThread(
          "thread",
          payload.team,
          `part-${payload.index}-${payload.attempt}`,
          thread,
        );
        if (ceiling !== null) {
          yield* recordCeiling(
            "work/ceiling/kept",
            payload.team,
            `part-${payload.index}-${payload.attempt}`,
            ceiling,
          );
        }
      }
      if (work.outcome === "failed") {
        if (thread !== null) yield* retitle;
        if (ceiling !== null) return yield* atCeiling();
        return yield* end("broken", `the agent couldn't take the part: ${work.reason}`);
      }
      notes = work.value;
    } else {
      const notFixed = yield* mayStart("fix");
      if (notFixed !== null) return yield* end(halt, notFixed);
      if (fix.thread === undefined) {
        const notOpened = yield* opening("fix");
        if (notOpened !== null) return yield* end("stopped", notOpened);
      }
      const brief =
        fix.resume === true
          ? resumeBrief({
              failures: fix.failures,
              failing: fix.failing ?? "",
              stalled: fix.stalled,
              findings: findings(),
            })
          : partFixBrief({ failures: fix.failures, findings: findings() });
      const fixed = yield* agent.try(
        "fix",
        fix.thread === undefined
          ? {
              project: payload.project,
              workspace: { type: "existing_worktree", worktreePath: path, branch },
              ...(model === undefined ? {} : { model: modelFor(model, ceiling ?? undefined) }),
              ...once(),
              brief: `${partBrief({
                task: payload.task,
                part,
                contracts: payload.contracts,
                branch,
                base: payload.base,
                retry: payload.retry,
              })}\n\n${brief}`,
              returns: Notes,
              timeout: "2 hours",
            }
          : { thread: fix.thread, ...once(), brief, returns: Notes, timeout: "2 hours" },
      );
      if (fix.thread === undefined && fixed.thread !== undefined) {
        thread = fixed.thread;
        yield* listThread(
          "fix/thread",
          payload.team,
          `part-${payload.index}-${payload.attempt}-${fix.round}`,
          thread,
        );
        if (ceiling !== null) {
          yield* recordCeiling(
            "fix/ceiling/kept",
            payload.team,
            `part-${payload.index}-${payload.attempt}-${fix.round}`,
            ceiling,
          );
        }
      }
      if (fixed.outcome === "failed") {
        if (thread !== null) yield* retitle;
        if (ceiling !== null) return yield* atCeiling();
        return yield* end("broken", `the agent couldn't take the fix: ${fixed.reason}`);
      }
      notes = fixed.value;
    }
    yield* retitle;

    // Its tests, then its tree read, each problem sent back to the agent once: changes left uncommitted, to commit;
    // files outside the scope, to undo. A head the tests didn't see is tested, so the head returned is one they saw.
    type Tested = {
      verdict: { status: string; reason: string; head: string | null; exit: number | null };
      tail: string;
      stopped: string | null;
      fixFailed: boolean;
      warnings: ReadonlyArray<string>;
      alchemi: typeof Reviewed.Type | null;
    };
    let tested: Tested | null = null;
    let runs = 0;
    const test = Effect.gen(function* () {
      runs += 1;
      const ran: Tested = yield* checks(runs);
      tested = ran;
      warnings.push(...ran.warnings);
      reviews.add(ran.alchemi);
      stall.saw({ checks: failingOf(ran.verdict) });
      yield* retitle;
      return ran;
    });
    const failed = (ran: Tested) =>
      ran.stopped !== null
        ? end(halt, ran.stopped, ran.tail)
        : ceiling !== null && ran.fixFailed
          ? end("stopped", ceilingStop(spentOf(usage === null ? [] : [usage]), ceiling!), ran.tail)
          : end(
              ran.verdict.status === "broken" ? "broken" : "failed",
              ran.verdict.reason,
              ran.tail,
            );
    if (part.tests.command !== undefined || alchemi !== undefined) {
      const ran = yield* test;
      if (ran.verdict.status !== "passed") return yield* failed(ran);
    }
    let toCommit = true;
    let toScope = true;
    for (let n = 1; ; n += 1) {
      const scope = yield* scoped(`scope/${n}`);
      if (scope.outcome === "failed") {
        return yield* end("broken", `the part's changes couldn't be read: ${scope.reason}`);
      }
      const read = scope.value;
      if (!read.clean) {
        if (!toCommit) return yield* end("failed", "the part left changes it didn't commit");
        toCommit = false;
        const notCommitted = yield* mayStart("commit");
        if (notCommitted !== null) return yield* end(halt, notCommitted);
        const back = yield* agent.try("commit", {
          thread: thread!,
          ...once(),
          brief: commitBrief(),
          returns: Notes,
          timeout: "1 hour",
        });
        yield* retitle;
        if (back.outcome === "failed") {
          if (ceiling !== null) return yield* atCeiling();
          return yield* end("broken", `the agent couldn't commit its work: ${back.reason}`);
        }
        notes = back.value;
        continue;
      }
      if (read.outside.length > 0 && toScope) {
        toScope = false;
        const notScoped = yield* mayStart("scope");
        if (notScoped !== null) return yield* end(halt, notScoped);
        const back = yield* agent.try("scope", {
          thread: thread!,
          ...once(),
          brief: scopeBrief({ files: read.outside, scope: part.scope }),
          returns: Notes,
          timeout: "1 hour",
        });
        yield* retitle;
        if (back.outcome === "failed") {
          if (ceiling !== null) return yield* atCeiling();
          return yield* end("broken", `the agent couldn't take its scope back: ${back.reason}`);
        }
        notes = back.value;
        continue;
      }
      if (tested !== null && read.head !== (tested as Tested).verdict.head) {
        if (runs === 3) return yield* end("failed", "its head moved after its tests, three times");
        const ran = yield* test;
        if (ran.verdict.status !== "passed") return yield* failed(ran);
        continue;
      }
      head = read.head;
      outside = read.outside;
      return yield* end("done", "");
    }
  }),
);
