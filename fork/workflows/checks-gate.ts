// The checks gate: the repository's own checks, run before an agent's work counts as done, with a bounded fix loop.
// Install it and lib/ in a server's <T3 home>/workflows, with Workflows on. The PR loop opens a PR only for the head it
// passed, clean. A person starts one with a full-access session and a new key; a key used before gives back that run:
//   invapp workflow start checks-gate --key <key> --input '{"thread":{"threadId":"…"},"cwd":"…","command":"vp run check:changed"}'
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { bounds, classify, fixBrief, runLine, tailOf } from "./lib/checks.mjs";
import { readTree, runChecks } from "./lib/run-checks.mjs";

const { workflow, step, agent, ask, title, within } = T3;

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
});

const Status = Schema.Literals(["passed", "failed", "broken"]);

const ChecksResult = Schema.Struct({
  status: Status,
  attempts: Schema.Number,
  exit: Schema.NullOr(Schema.Number),
  reason: Schema.String,
  /** The commit the last run checked, and whether the tree held nothing beside it. */
  head: Schema.NullOr(Schema.String),
  clean: Schema.Boolean,
});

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

// One line a run, for the loop's numbers. Beside the workflows folder, not in it: a change there reloads every workflow.
const LOG = NodePath.join(import.meta.dirname, "..", "checks-gate.jsonl");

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
      head: null,
      clean: false,
    };
    // Runs on one worktree check it one at a time, by its real path, read once so a replay keeps the same lock: a
    // cancelled run's check runs on until it ends, and holds the lock till then.
    const worktree = yield* step.try(
      "worktree",
      { returns: Schema.String },
      Effect.sync(() => NodeFS.realpathSync(payload.cwd)),
    );
    const lock = `checks:${worktree.outcome === "done" ? worktree.value : payload.cwd}`;
    // A person may send a round that failed back for another; each round has step names of its own.
    for (let round = 1; ; round += 1) {
      for (let attempt = 1; attempt <= attempts; attempt += 1) {
        const ran = yield* within(
          lock,
          { limit: 1 },
          step.try(
            `checks/${round}.${attempt}`,
            { returns: Ran },
            Effect.promise(async (signal) => {
              const tree = await readTree(payload.cwd);
              const result = await runChecks({
                command: payload.command,
                cwd: payload.cwd,
                timeoutMs,
                signal,
              });
              return {
                ...tree,
                exitCode: result.exitCode,
                signal: result.signal ?? null,
                timedOut: result.timedOut,
                error: result.error ?? null,
                tail: tailOf(result.output),
                durationMs: result.durationMs,
              };
            }),
          ),
        );
        tried += 1;
        if (ran.outcome === "failed") {
          verdict = {
            status: "broken",
            attempts: tried,
            exit: null,
            reason: `the checks step failed: ${ran.reason}`,
            head: null,
            clean: false,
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
          head: ran.value.head,
          clean: ran.value.clean,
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
            head: final.head,
          }),
        );
        return true;
      }),
    );
    return final;
  }),
);
