// The checks gate: the repository's own checks, run before an agent's work counts as done, with a bounded fix loop.
// Install it and lib/ in a server's <T3 home>/workflows, with Workflows on. The PR loop runs it and opens a PR only on a
// pass. A person starts one with a full-access session and a new key; a key used before gives back that run:
//   invapp workflow start checks-gate --key <key> --input '{"thread":{"threadId":"…"},"cwd":"…","command":"vp run check:changed"}'
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { bounds, classify, fixBrief, runLine, tailOf } from "./lib/checks.mjs";
import { runChecks } from "./lib/run-checks.mjs";

const { workflow, step, agent, ask, title } = T3;

const ChecksPayload = Schema.Struct({
  /** The agent's thread, which a failure wakes to fix it. */
  thread: Schema.Struct({ threadId: Schema.String, environment: Schema.optional(Schema.String) }),
  /** Its worktree, where the checks run. */
  cwd: Schema.String.check(Schema.isPattern(/^\//)),
  /** The repository's own checks, as the caller names them. A blank one would pass on nothing. */
  command: Schema.String.check(Schema.isPattern(/\S/)),
  name: Schema.optional(Schema.String),
  attempts: Schema.optional(Schema.Number),
  timeoutMinutes: Schema.optional(Schema.Number),
  /** A reviewer on another provider once the checks pass, in a new thread of `project`. It never blocks. */
  review: Schema.optional(
    Schema.Struct({ project: Schema.String, instanceId: Schema.String, model: Schema.String }),
  ),
});

const Status = Schema.Literals(["passed", "failed", "broken"]);

const ChecksResult = Schema.Struct({
  status: Status,
  attempts: Schema.Number,
  exit: Schema.NullOr(Schema.Number),
  reason: Schema.String,
});

const Ran = Schema.Struct({
  exitCode: Schema.NullOr(Schema.Number),
  signal: Schema.NullOr(Schema.String),
  timedOut: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  tail: Schema.String,
  durationMs: Schema.Number,
});

// One line a run, for the loop's numbers. Beside the workflows folder, not in it: a change there reloads every workflow.
const LOG = NodePath.join(import.meta.dirname, "..", "checks-gate.jsonl");

const reviewBrief = (cwd: string) =>
  [
    `Review the change in the worktree at ${cwd}: its branch's commits since the merge base with the default branch, and anything uncommitted.`,
    "Look for bugs, missing tests, and anything that weakens a test, a check or a gate. Change no file.",
    "If the branch has an open pull request, post your findings on it as one review with pull_request_review, as a comment,",
    "never an approval. Otherwise say them in your reply.",
  ].join(" ");

export default workflow(
  "checks-gate",
  {
    version: 1,
    payload: ChecksPayload,
    returns: ChecksResult,
    asks: { checks: "Checks that failed or couldn't run" },
  },
  Effect.fn(function* (payload, run) {
    const { attempts, timeoutMs, name } = bounds(payload);
    yield* title(`Checks: ${name}`);
    let tried = 0;
    let spent = 0;
    let verdict: typeof ChecksResult.Type = {
      status: "failed",
      attempts: 0,
      exit: null,
      reason: "",
    };
    // A person may send a round that failed back for another; each round has step names of its own.
    for (let round = 1; ; round += 1) {
      for (let attempt = 1; attempt <= attempts; attempt += 1) {
        const ran = yield* step.try(
          `checks/${round}.${attempt}`,
          { returns: Ran },
          Effect.promise(async (signal) => {
            const result = await runChecks({
              command: payload.command,
              cwd: payload.cwd,
              timeoutMs,
              signal,
            });
            return {
              exitCode: result.exitCode,
              signal: result.signal ?? null,
              timedOut: result.timedOut,
              error: result.error ?? null,
              tail: tailOf(result.output),
              durationMs: result.durationMs,
            };
          }),
        );
        tried += 1;
        if (ran.outcome === "failed") {
          verdict = {
            status: "broken",
            attempts: tried,
            exit: null,
            reason: `the checks step failed: ${ran.reason}`,
          };
          break;
        }
        spent += ran.value.durationMs;
        const classified = classify(ran.value);
        verdict = {
          status: classified.status,
          attempts: tried,
          exit: ran.value.exitCode,
          reason: classified.reason,
        };
        if (classified.status !== "failed" || attempt === attempts) break;
        const fixed = yield* agent.try(`fix/${round}.${attempt}`, {
          thread: payload.thread,
          brief: fixBrief({
            command: payload.command,
            exitCode: ran.value.exitCode,
            tail: ran.value.tail,
            attempt,
            attempts,
          }),
          timeout: "2 hours",
        });
        if (fixed.outcome === "failed") {
          verdict = {
            ...verdict,
            reason: `${verdict.reason}; the agent couldn't take the fix: ${fixed.reason}`,
          };
          break;
        }
      }
      if (verdict.status === "passed") break;
      // Never done on checks that failed or couldn't run: a person says whether to go again.
      const answer = yield* ask(`after/${round}`, {
        kind: "checks",
        title:
          verdict.status === "broken"
            ? `The checks couldn't run (${name}): ${verdict.reason}`
            : `The checks still fail after ${verdict.attempts} attempt${verdict.attempts === 1 ? "" : "s"} (${name}: ${verdict.reason})`,
        choices: ["retry", "give up"],
        timeout: "3 days",
      });
      if (Option.isNone(answer) || answer.value.choice !== "retry") break;
    }
    const final = verdict;
    yield* step.try(
      "record",
      { returns: Schema.Boolean },
      Effect.sync(() => {
        NodeFS.appendFileSync(
          LOG,
          runLine({
            at: new Date().toISOString(),
            run: run.id,
            name,
            status: final.status,
            attempts: final.attempts,
            exit: final.exit,
            durationMs: spent,
          }),
        );
        return true;
      }),
    );
    if (final.status === "passed" && payload.review !== undefined) {
      yield* agent.try("review", {
        project: payload.review.project,
        model: { instanceId: payload.review.instanceId, model: payload.review.model },
        brief: reviewBrief(payload.cwd),
        timeout: "1 hour",
      });
    }
    return final;
  }),
);
