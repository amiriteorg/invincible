// The PR loop: a task taken from a fresh worktree to a pull request ready for a person to merge (v1 stops at ready).
// Install it with checks-gate.ts and lib/ in <T3 home>/workflows; `project` is the repository's root, a project here.
// A person starts one with a full-access session and a new key (a key used before gives back that run):
//   invapp workflow start pr-loop --key <key> --input '{"project":"/…","task":"…","command":"vp run check:changed"}'
import * as NodePath from "node:path";

import {
  AlchemiSettings,
  type Reviewed,
  outcome,
  outcomeFields,
  unusable,
} from "./lib/alchemi-gate.mjs";
import { CHANGE, ledger } from "./lib/alchemi.mjs";
import { askStall, breaker } from "./lib/breaker.mjs";
import { deliver } from "./lib/deliver.mjs";
import { gate } from "./lib/gate.mjs";
import { branchName, loopLine, loopTitle, repositoryOf, workBrief } from "./lib/loop.mjs";
import { appendOnce } from "./lib/record.mjs";
import { readTree } from "./lib/run-checks.mjs";
import { capOf, failingOf, freshStall, stallQuestion } from "./lib/stall.mjs";
import { costLabel, spentOf } from "./lib/team.mjs";
import { addWorktree, originOf, removeWorktree, worktreePool } from "./lib/worktree.mjs";

const { workflow, step, agent, title, threads, ThreadUsage, within } = T3;

const LoopPayload = Schema.Struct({
  /** The repository's root folder, a project of this server; its remote is `origin`. */
  project: Schema.String.check(Schema.isPattern(/^\//)),
  /** What the agent is to do. */
  task: Schema.String.check(Schema.isPattern(/\S/)),
  /** The repository's own checks, as checks-gate takes them. */
  command: Schema.String.check(Schema.isPattern(/\S/)),
  base: Schema.optional(Schema.String),
  branchPrefix: Schema.optional(Schema.String),
  model: Schema.optional(Schema.Struct({ instanceId: Schema.String, model: Schema.String })),
  attempts: Schema.optional(Schema.Number),
  timeoutMinutes: Schema.optional(Schema.Number),
  /** How long reviewers get after a push before the agent reads them; 10 minutes. */
  reviewWaitMinutes: Schema.optional(Schema.Number),
  /** How long the run goes before it asks whether to go on (fork/workflows/TEAM.md, "Stalls"); 240 minutes. */
  capMinutes: Schema.optional(Schema.Number),
  /** Alchemi beside the checks (ALCHEMI.md); left out, it doesn't run. */
  alchemi: Schema.optional(AlchemiSettings),
});

const LoopResult = Schema.Struct({
  status: Schema.Literals(["ready", "failed", "broken", "closed"]),
  pr: Schema.NullOr(Schema.String),
  rounds: Schema.Number,
  asks: Schema.Number,
  reason: Schema.String,
  /** What went wrong beside the run, which leaves how it ended as it was: a measurement line not written. */
  warnings: Schema.Array(Schema.String),
  ...outcomeFields,
});

const Repository = Schema.Struct({ host: Schema.String, repository: Schema.String });

// The loop's worktrees, beside the workflows folder, not in it: a change there reloads them. Its line a run goes in the
// server's home (`run.home`).
const HOME = NodePath.join(import.meta.dirname, "..");
const worktreeOf = (runId: string) => NodePath.join(HOME, "loop", runId);

export default workflow(
  "pr-loop",
  {
    version: 3,
    payload: LoopPayload,
    returns: LoopResult,
    asks: {
      checks: "Checks that failed or couldn't run",
      stall: "Runs that stopped making progress",
      merge: "Pull requests ready to merge",
    },
    concurrency: 2,
    // However the run ends, its worktree goes; the branch, pushed or not, stays.
    onEnd: (payload, end) =>
      Effect.tryPromise({
        try: () => removeWorktree({ project: payload.project, path: worktreeOf(end.id) }),
        catch: (error) => String(error),
      }),
  },
  Effect.fn(function* (payload, run) {
    yield* title(loopTitle(payload.task));
    const project = payload.project;
    const base = payload.base ?? "main";
    const branch = branchName(payload.branchPrefix, run.id);
    const path = worktreeOf(run.id);
    let pr: string | null = null;
    let rounds = 0;
    let asks = 0;
    // The stall breaker (fork/workflows/TEAM.md, "Stalls"): before each turn, no progress in 3 turns, or the run past
    // its time, asks a person once whether it goes on; a second stall ends it. Why the turn can't start, if it can't.
    const started = yield* step("started", { returns: Schema.Number }, Effect.sync(Date.now));
    const cap = capOf(payload);
    let deadline = started + cap;
    let stalled = false;
    let working: { threadId: string; environment?: string | undefined } | null = null;
    const stall = breaker({ cwd: path, record: freshStall() });
    const mayStart = (turn: string, seen?: Record<string, ReadonlyArray<string>>) =>
      Effect.gen(function* () {
        const line: string | null = yield* stall.before(turn, seen, { deadline, cap });
        if (line === null) return null;
        if (stalled) return `stalled again: ${line}`;
        stalled = true;
        asks += 1;
        const used =
          working === null
            ? null
            : yield* step.try(
                `${turn}/stall/cost`,
                { returns: ThreadUsage },
                threads.usage(working),
              );
        const cost =
          used === null
            ? "nothing yet"
            : used.outcome === "done"
              ? costLabel(spentOf([used.value]))
              : "an amount that couldn't be read";
        const at: number | null = yield* askStall(`${turn}/stall/ask`, stallQuestion([line], cost));
        if (at === null) return `stalled: ${line}`;
        deadline = at + cap;
        stall.goOn();
        return null;
      });
    // Lines a run couldn't write: they leave how it ended as it was, but aren't silent.
    const warnings: Array<string> = [];
    // Alchemi's side: the commit the work starts from, and where it stands.
    const { alchemi } = payload;
    let from = "";
    const review = ledger();
    const finish = (status: typeof LoopResult.Type.status, reason: string) =>
      Effect.gen(function* () {
        const recorded = yield* step.try(
          "record",
          { returns: Schema.Boolean },
          Effect.sync(() => {
            if (run.home === undefined) throw new Error("the server names no home");
            const at = new Date().toISOString();
            const line = loopLine({ at, run: run.id, status, pr, rounds, asks });
            appendOnce(NodePath.join(run.home, "pr-loop.jsonl"), line, {
              field: "run",
              value: run.id,
            });
            return true;
          }),
        );
        if (recorded.outcome === "failed") {
          warnings.push(`measurement row not written: ${recorded.reason}`);
        }
        if (warnings.length > 0) {
          yield* title(`${loopTitle(payload.task)} · ${warnings.join("; ")}`);
        }
        const decisions = [{ of: "The change", decision: review.decision }];
        return {
          status,
          pr,
          rounds,
          asks,
          reason,
          warnings,
          ...outcome(alchemi, decisions, review.evidence),
        };
      });
    // The commit the checks passed; a pull request takes no other.
    const checks = (n: number, thread: { threadId: string; environment?: string | undefined }) =>
      Effect.map(
        gate(
          {
            thread,
            cwd: path,
            command: payload.command,
            attempts: payload.attempts,
            timeoutMinutes: payload.timeoutMinutes,
            alchemi:
              alchemi === undefined
                ? undefined
                : {
                    settings: alchemi,
                    base: from,
                    owner: CHANGE,
                    upstream: base,
                    prior: review.prior,
                  },
          },
          {
            runId: run.id,
            home: run.home,
            prefix: `gate/${n}/`,
            beforeFix: (turn: string, verdict: { status: string; exit: number | null }) =>
              mayStart(turn, { checks: failingOf(verdict) }),
          },
        ),
        (gated: {
          verdict: { status: string; reason: string; head: string | null; exit: number | null };
          asks: number;
          warnings: ReadonlyArray<string>;
          alchemi: typeof Reviewed.Type | null;
        }) => {
          asks += gated.asks;
          warnings.push(...gated.warnings);
          review.add(gated.alchemi);
          stall.saw({ checks: failingOf(gated.verdict) });
          return gated.verdict;
        },
      );

    // One at a time a project, as every workflow makes its worktrees (worktreePool).
    const made = yield* within(
      worktreePool(project),
      { limit: 1 },
      step.try(
        "worktree",
        { returns: Schema.Boolean },
        Effect.promise(() => addWorktree({ project, path, branch, base }).then(() => true)),
      ),
    );
    if (made.outcome === "failed") {
      return yield* finish("broken", `the worktree couldn't be made: ${made.reason}`);
    }
    // The repository origin names, read before any agent runs: a pull request anywhere else isn't the loop's.
    const origin = yield* step.try(
      "origin",
      { returns: Repository },
      Effect.promise(async () => {
        const named = repositoryOf(await originOf(path));
        if (named === null) throw new Error("its address names no repository on a host");
        return named;
      }),
    );
    if (origin.outcome === "failed") {
      return yield* finish("broken", `origin can't be read: ${origin.reason}`);
    }
    if (alchemi !== undefined) {
      const start = yield* step.try(
        "alchemi/base",
        { returns: Schema.String },
        Effect.promise(async () => {
          const { head } = await readTree(path);
          if (head === null) throw new Error("the worktree has no commit");
          return head;
        }),
      );
      if (start.outcome === "failed") {
        return yield* finish("broken", `the base can't be read: ${start.reason}`);
      }
      from = start.value;
      const why = yield* unusable("alchemi/ready", { cwd: path, base: from, settings: alchemi });
      if (why !== null) return yield* finish("broken", why);
    }
    const notWorked = yield* mayStart("work");
    if (notWorked !== null) return yield* finish("failed", notWorked);
    const work = yield* agent.try("work", {
      project,
      workspace: { type: "existing_worktree", worktreePath: path, branch },
      ...(payload.model === undefined ? {} : { model: payload.model }),
      brief: workBrief({ task: payload.task, branch, base }),
      timeout: "4 hours",
    });
    if (work.outcome === "failed") {
      return yield* finish("broken", `the agent couldn't take the task: ${work.reason}`);
    }
    const thread = work.thread;
    working = thread;
    const verdict = yield* checks(1, thread);
    if (verdict.status !== "passed")
      return yield* finish(verdict.status as "failed", verdict.reason);
    const delivered: {
      status: typeof LoopResult.Type.status;
      pr: string | null;
      rounds: number;
      asks: number;
      reason: string;
    } = yield* deliver(
      {
        project,
        branch,
        base,
        head: verdict.head!,
        thread,
        origin: origin.value,
        reviewWaitMinutes: payload.reviewWaitMinutes ?? 10,
      },
      { checks: (n: number) => checks(n, thread), beforeTurn: mayStart },
    );
    pr = delivered.pr;
    rounds = delivered.rounds;
    asks += delivered.asks;
    return yield* finish(delivered.status, delivered.reason);
  }),
);
