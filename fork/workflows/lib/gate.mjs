// The checks gate's run, shared by checks-gate.ts and pr-loop.ts. It uses the globals a workflow file is handed (T3,
// Effect, Schema, Option), so only a workflow imports it; checks.mjs holds the logic node --test reaches.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { reviewOnce } from "./alchemi-gate.mjs";
import {
  LET_THROUGH,
  countsOf,
  findingsAsk,
  findingsBrief,
  joined,
  ledger,
  redaction,
} from "./alchemi.mjs";
import {
  bounds,
  certify,
  checked,
  classify,
  cleanBrief,
  fixBrief,
  runLine,
  tailOf,
} from "./checks.mjs";
import { appendOnce } from "./record.mjs";
import { readTree, runChecks } from "./run-checks.mjs";

/** The gate's verdict: the commit the last run checked, and whether the tree held nothing beside it. */
export const ChecksResult = Schema.Struct({
  status: Schema.Literals(["passed", "failed", "broken"]),
  attempts: Schema.Number,
  exit: Schema.NullOr(Schema.Number),
  reason: Schema.String,
  head: Schema.NullOr(Schema.String),
  clean: Schema.Boolean,
  /** Alchemi's open findings, when it has any: how many, and a mark that changes with which they are. */
  findings: Schema.optional(Schema.String),
});

const Tree = Schema.Struct({ head: Schema.NullOr(Schema.String), clean: Schema.Boolean });
const Ran = Schema.Struct({
  head: Schema.NullOr(Schema.String),
  clean: Schema.Boolean,
  exitCode: Schema.NullOr(Schema.Number),
  signal: Schema.NullOr(Schema.String),
  timedOut: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  tail: Schema.String,
  durationMs: Schema.Number,
});

// The worktree's real path, read in a step so a replay keeps it: the checks run there and lock it, so a path that
// changes its target can't move a run outside its lock. A path that won't resolve runs no checks.
const realWorktree = (name, cwd) =>
  T3.step.try(
    name,
    { returns: Schema.String },
    Effect.sync(() => NodeFS.realpathSync(cwd)),
  );

// The checks run once in `cwd`, under the lock that keeps one run of them a worktree at a time, and in `pool`'s places
// if given. A cancel frees both before the cancelled command has exited: a run started at once can overlap it. The
// output goes into the run's record and on to an agent, so with `secretsOf`, the work's settings for Alchemi and its
// base, the secrets in the work's files are taken out of it first.
const runOnce = (name, { cwd, command, timeoutMs, pool, secretsOf }) => {
  const redact = secretsOf === undefined ? undefined : redaction(secretsOf);
  const ran = T3.step.try(
    name,
    { returns: Ran },
    Effect.promise(async (signal) => {
      const before = await readTree(cwd);
      const result = await runChecks({ command, cwd, timeoutMs, signal, redact });
      return {
        ...checked(before, await readTree(cwd)),
        exitCode: result.exitCode,
        signal: result.signal ?? null,
        timedOut: result.timedOut,
        error: result.error ?? null,
        tail: tailOf(result.output),
        durationMs: result.durationMs,
      };
    }),
  );
  const pooled = pool === undefined ? ran : T3.within(pool.name, { limit: pool.limit }, ran);
  return T3.within(`checks:${cwd}`, { limit: 1 }, pooled);
};

// With no command, Alchemi's alone is the gate: the tree is read as the checks would leave it, for its commit.
const readOnce = (name, cwd) =>
  T3.step.try(
    name,
    { returns: Tree },
    Effect.promise(() => readTree(cwd)),
  );

// What a run that finished comes to, the `attempts`th of the gate's.
const verdictOf = (ran, attempts) => {
  const exit = ran.exitCode ?? null;
  const classified = certify(
    "exitCode" in ran ? classify(ran) : { status: "passed", reason: "" },
    ran,
  );
  return {
    status: classified.status,
    attempts,
    exit,
    reason: classified.reason,
    head: ran.head,
    clean: ran.clean,
  };
};
const broken = (attempts, reason) => ({
  status: "broken",
  attempts,
  exit: null,
  reason,
  head: null,
  clean: false,
});

/**
 * What Alchemi is asked beside the checks (alchemi-gate.mjs, `reviewOnce`), and `prior`, the decision it goes on from.
 * @typedef {{ readonly settings: typeof import("./alchemi-gate.mjs").AlchemiSettings.Type, readonly base: string, readonly owner: string, readonly origins?: ReadonlyArray<{ readonly owner: string, readonly commit: string }> | undefined, readonly since?: { readonly owner: string, readonly commit: string } | undefined, readonly upstream?: string | undefined, readonly prior?: typeof import("./alchemi-gate.mjs").Decision.Type | null | undefined }} GateReview
 * @typedef {typeof import("./alchemi-gate.mjs").Reviewed.Type | null} GateReviewed
 */

// Alchemi's word on the commit the checks saw, joined to theirs. Checks that couldn't run ask a person first.
const reviewed = (name, verdict, { cwd, review, record, runId, pool }) =>
  Effect.gen(function* () {
    if (review === undefined || verdict.status === "broken" || verdict.head === null) {
      return { verdict, tasks: [] };
    }
    const read = yield* reviewOnce(name, {
      cwd,
      head: verdict.head,
      review,
      prior: record.prior,
      pool,
    });
    record.decided(read.decision, { run: runId, step: name });
    return { verdict: joined(verdict, read), tasks: read.decision?.tasks ?? [] };
  });

/**
 * The checks run once on `payload.cwd` (`command`; optional `timeoutMinutes`), under the gate's lock, with no fix and
 * no question: for a caller whose own rounds take their place. `prefix` keeps its step names apart; `pool`
 * (`{ name, limit }`) bounds how many such runs go at once. `payload.alchemi` is as `gate` has it. It returns the
 * verdict and the output's tail, `own`, what the checks alone came to, and `alchemi` (or null).
 */
/**
 * @param {{ readonly cwd: string, readonly command: string, readonly timeoutMinutes?: number | undefined, readonly alchemi?: GateReview | undefined }} payload
 * @param {{ runId?: string | undefined, prefix?: string | undefined, pool?: { name: string, limit: number } | undefined }} options
 * @returns {Effect.Effect<{ verdict: typeof ChecksResult.Type, own: typeof ChecksResult.Type, tail: string, alchemi: GateReviewed }, WorkflowFailure, WorkflowContext>}
 */
export function checkOnce(payload, { runId = "", prefix = "", pool } = {}) {
  const review = payload.alchemi;
  const record = ledger(review?.prior);
  const alchemi = () => (review === undefined ? null : record.reviewed);
  return Effect.gen(function* () {
    const { timeoutMs } = bounds(payload);
    const worktree = yield* realWorktree(`${prefix}worktree`, payload.cwd);
    if (worktree.outcome === "failed") {
      const verdict = broken(0, `the worktree's path can't be resolved: ${worktree.reason}`);
      return { verdict, own: verdict, tail: "", alchemi: alchemi() };
    }
    const ran = yield* runOnce(`${prefix}checks`, {
      cwd: worktree.value,
      command: payload.command,
      timeoutMs,
      pool,
      secretsOf: review,
    });
    if (ran.outcome === "failed") {
      const verdict = broken(1, `the checks step failed: ${ran.reason}`);
      return { verdict, own: verdict, tail: "", alchemi: alchemi() };
    }
    const own = verdictOf(ran.value, 1);
    const { verdict } = yield* reviewed(`${prefix}alchemi`, own, {
      cwd: worktree.value,
      review,
      record,
      runId,
      pool,
    });
    return { verdict, own, tail: ran.value.tail, alchemi: alchemi() };
  });
}

/**
 * The gate's rounds for `payload` (`thread`, `cwd`, `command`; optional `name`, `attempts`, `timeoutMinutes`): checks,
 * fixes, a person's retry or give-up, a line in `<home>/checks-gate.jsonl`. `prefix` keeps step names apart; `pool` is
 * as `checkOnce` has it; `ask: false` leaves a failure to the caller; `beforeFix(turn, verdict)` may refuse a fix;
 * `retry` is the fix turns'. It returns the verdict, its questions, the tail, why it stopped, if a fix failed, warnings.
 *
 * With `alchemi`, Alchemi reviews the commit the checks saw, in a step of its own after them, and both must pass
 * (ALCHEMI.md): its findings go to the same thread, with what the checks failed. `command` may then be left out. What it
 * came to is returned as `alchemi`. `secretsOf` has it take the work's secrets out of the output alone, with no review.
 */
/**
 * @param {{ readonly thread: WorkflowThread, readonly cwd: string, readonly command?: string | undefined, readonly name?: string | undefined, readonly attempts?: number | undefined, readonly timeoutMinutes?: number | undefined, readonly alchemi?: GateReview | undefined, readonly secretsOf?: Pick<GateReview, "settings" | "base"> | undefined }} payload
 * @param {{ runId: string, home: string | undefined, prefix?: string | undefined, ask?: boolean | undefined, beforeFix?: ((turn: string, verdict: typeof ChecksResult.Type) => Effect.Effect<string | null, WorkflowFailure, WorkflowContext>) | undefined, pool?: { name: string, limit: number } | undefined, retry?: boolean | undefined }} options
 * @returns {Effect.Effect<{ verdict: typeof ChecksResult.Type, asks: number, tail: string, stopped: string | null, fixFailed: boolean, warnings: Array<string>, alchemi: GateReviewed }, WorkflowFailure, WorkflowContext>}
 */
export function gate(payload, { runId, home, prefix = "", ask = true, beforeFix, pool, retry }) {
  const { step, agent } = T3;
  const { command } = payload;
  // What a person let through in this gate joins what the operator did.
  const through = [];
  const review = payload.alchemi;
  const secretsOf = review ?? payload.secretsOf;
  const asking = () =>
    review === undefined
      ? undefined
      : {
          ...review,
          settings: {
            ...review.settings,
            accept: [...(review.settings.accept ?? []), ...through],
          },
        };
  const record = ledger(review?.prior);
  return Effect.gen(function* () {
    const { attempts, timeoutMs, name } = bounds(payload);
    let tried = 0;
    let spent = 0;
    let asked = 0;
    let tail = "";
    let stopped = null;
    let fixRefused = false;
    let verdict = {
      status: "failed",
      attempts: 0,
      exit: null,
      reason: "",
      head: null,
      clean: false,
    };
    // What the checks alone came to, and the findings beside them.
    let own = verdict;
    let tasks = [];
    // Checks that couldn't run came to nothing: what the run before them passed or showed isn't theirs.
    const unrun = (reason) => {
      if (own.status === "passed") tail = "";
      verdict = broken(tried, reason);
      own = verdict;
      tasks = [];
    };
    // A person may send a round that failed back for another; each round has step names of its own.
    for (let round = 1; ; round += 1) {
      // Read once a round: a person's retry can follow a path that now resolves.
      const worktree = yield* realWorktree(`${prefix}worktree/${round}`, payload.cwd);
      if (worktree.outcome === "failed") {
        unrun(`the worktree's path can't be resolved: ${worktree.reason}`);
      } else if (command === undefined && review === undefined) {
        verdict = broken(tried, "it was given nothing to check: no command, and no Alchemi");
        break;
      }
      for (let attempt = 1; worktree.outcome === "done" && attempt <= attempts; attempt += 1) {
        const at = `${round}.${attempt}`;
        const cwd = worktree.value;
        const ran = yield* command === undefined
          ? readOnce(`${prefix}tree/${at}`, cwd)
          : runOnce(`${prefix}checks/${at}`, { cwd, command, timeoutMs, pool, secretsOf });
        tried += 1;
        if (ran.outcome === "failed") {
          unrun(`the checks step failed: ${ran.reason}`);
          break;
        }
        spent += ran.value.durationMs ?? 0;
        tail = ran.value.tail ?? "";
        own = verdictOf(ran.value, tried);
        ({ verdict, tasks } = yield* reviewed(`${prefix}alchemi/${at}`, own, {
          cwd,
          review: asking(),
          record,
          runId,
          pool,
        }));
        if (verdict.status !== "failed" || attempt === attempts) break;
        const refused =
          beforeFix === undefined ? null : yield* beforeFix(`${prefix}fix/${at}`, verdict);
        if (refused !== null) {
          verdict = { ...verdict, reason: `${verdict.reason}; ${refused}` };
          stopped = refused;
          break;
        }
        const briefs = [
          own.status === "passed"
            ? null
            : own.exit === 0 || own.exit === null
              ? cleanBrief({ attempt, attempts })
              : fixBrief({ command, exitCode: own.exit, tail, attempt, attempts }),
          tasks.length === 0
            ? null
            : findingsBrief(tasks, { binary: review.settings.binary, attempt, attempts }),
        ];
        const fixed = yield* agent.try(`${prefix}fix/${at}`, {
          thread: payload.thread,
          ...(retry === false ? { retry: false } : {}),
          brief: briefs.filter((one) => one !== null).join("\n\n"),
          timeout: "2 hours",
        });
        if (fixed.outcome === "failed") {
          verdict = {
            ...verdict,
            reason: `${verdict.reason}; the agent couldn't take the fix: ${fixed.reason}`,
          };
          fixRefused = true;
          break;
        }
      }
      if (verdict.status === "passed" || stopped !== null) break;
      if (!ask) {
        if (verdict.status === "failed" && !fixRefused) {
          verdict = { ...verdict, reason: `fix attempts spent: ${verdict.reason}` };
        }
        break;
      }
      // Never done on checks that failed or couldn't run: a person says whether to go again, or lets the findings it
      // shows on passing checks through, and the next round goes as any other with those counted apart.
      asked += 1;
      const { shown, question } = findingsAsk(tasks, own.status === "passed");
      const answer = yield* T3.ask(`${prefix}after/${round}`, {
        kind: "checks",
        title:
          verdict.status === "broken"
            ? `The checks couldn't run (${name}): ${verdict.reason}`
            : `The checks still fail after ${verdict.attempts} attempt${verdict.attempts === 1 ? "" : "s"} (${name}: ${verdict.reason})`,
        ...question,
        timeout: "3 days",
      });
      if (Option.isSome(answer) && answer.value.choice === LET_THROUGH) {
        through.push(...shown.map((task) => task.id));
      } else if (Option.isNone(answer) || answer.value.choice !== "retry") break;
    }
    const final = verdict;
    const recorded = yield* step.try(
      `${prefix}record`,
      { returns: Schema.Boolean },
      Effect.sync(() => {
        if (home === undefined) throw new Error("the server names no home");
        const key = `${runId}/${prefix}`;
        appendOnce(
          NodePath.join(home, "checks-gate.jsonl"),
          runLine({
            at: new Date().toISOString(),
            run: runId,
            key,
            name,
            status: final.status,
            attempts: final.attempts,
            exit: final.exit,
            durationMs: spent,
            head: final.head,
            alchemi: review === undefined ? undefined : countsOf(record.reviewed),
          }),
          { field: "key", value: key },
        );
        return true;
      }),
    );
    // A line that can't be written leaves the verdict as it was, and comes back as a warning.
    const warnings =
      recorded.outcome === "failed" ? [`measurement row not written: ${recorded.reason}`] : [];
    return {
      verdict: final,
      asks: asked,
      // Checks that passed have no failing output to hand on, whatever Alchemi found.
      tail: own.status === "passed" && final.status !== "passed" ? "" : tail,
      stopped,
      fixFailed: fixRefused,
      warnings,
      alchemi: review === undefined ? null : record.reviewed,
    };
  });
}
