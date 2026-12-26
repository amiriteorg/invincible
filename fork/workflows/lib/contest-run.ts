// A contest (RESEARCH.md): two candidates change a project, each apart, and both are measured against it unchanged. It
// ends with a verdict and its evidence. It merges nothing, pushes nothing and opens no pull request. rival.ts is one a
// person starts, and a campaign (dreamstack.ts) starts its own: each defines it under a name of its own, as two files
// can't define one workflow.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  capture,
  close,
  measure,
  prepare,
  readConfig,
  SLOTS,
  stage,
  takeTurn,
  tidy,
  timeLeft,
} from "./contest.mjs";
import { branchName } from "./loop.mjs";
import { ContestPayload, ContestResult } from "./research.ts";
import { addWorktreeAt, worktreePool } from "./worktree.mjs";

const { workflow, step, title, within } = T3;

/** The server's home: this file is in its workflows/lib. */
export const HOME = NodePath.join(import.meta.dirname, "..", "..");
/** One contest at a time on this server, started by whomever: another beside it would spoil both their times. */
export const alone = <A, E, R>(body: Effect.Effect<A, E, R>) =>
  within("research", { limit: 1 }, body);

export const evidenceOf = (runId: string) => NodePath.join(HOME, "research", runId);
const placesOf = (runId: string) => {
  const folder = NodePath.join(HOME, "rival", runId);
  return {
    folder,
    // The evaluator's copies of the project, apart from both worktrees.
    work: NodePath.join(folder, "work"),
    evidence: evidenceOf(runId),
    treeOf: (slot: string) => ({
      path: NodePath.join(folder, slot),
      branch: `${branchName("rival", runId)}-${slot}`,
    }),
  };
};

const Prepared = Schema.Struct({
  refused: Schema.NullOr(Schema.String),
  begun: Schema.NullOr(
    Schema.Struct({
      project: Schema.String,
      baseCommit: Schema.String,
      candidates: Schema.Record(Schema.String, Schema.String),
      rounds: Schema.Number,
      candidateMinutes: Schema.Number,
      tools: Schema.String,
    }),
  ),
});
const Turn = Schema.Struct({ failure: Schema.NullOr(Schema.String), late: Schema.Boolean });

// What goes on outside the engine now, for any contest or campaign of this server. A run gives its place in the pool back
// as it ends, and what it started can take seconds more to stop. Each workflow file has a copy of this module of its own,
// so it is kept where they all find it.
const WORKING = Symbol.for("invincible/research/working");
const working = ((globalThis as { [WORKING]?: Set<object> })[WORKING] ??= new Set());
const tracked = async <A>(action: () => Promise<A>) => {
  const mark = {};
  working.add(mark);
  try {
    return await action();
  } finally {
    working.delete(mark);
  }
};
/** Nothing of another contest goes on any more. */
const quiet = Effect.sync(() => working.size === 0).pipe(
  Effect.repeat({ schedule: Schedule.spaced("100 millis"), until: (is) => is }),
);

/**
 * A step of the run `runId` of `name` that works outside the engine. The engine lets a step finish once its run is
 * cancelled, so it looks for that itself, and ends only after what it started has.
 */
export const stepOf = (name: string, runId: string) => {
  const cancelled = T3.runs({ workflow: name, status: "cancelled" }).pipe(
    Effect.map((found) => found.some((one) => one.id === runId)),
    Effect.repeat({ schedule: Schedule.spaced("1 second"), until: (is) => is }),
  );
  return <A>(what: string, returns: Schema.Codec<A>, action: (signal: AbortSignal) => Promise<A>) =>
    step(
      what,
      { returns },
      Effect.raceFirst(
        Effect.callback<A, string>((resume, signal) => {
          const done = tracked(() => action(signal)).then(
            (value) => resume(Effect.succeed(value)),
            (error) => resume(Effect.fail(String(error))),
          );
          return Effect.promise(() => done);
        }),
        Effect.andThen(cancelled, Effect.fail("the run was cancelled")),
      ),
    );
};

/** What the run made on this machine, taken away again. Safe to repeat. */
const tidied = (runId: string) => {
  const { folder, work, evidence, treeOf } = placesOf(runId);
  const { project, run } = JSON.parse(
    NodeFS.readFileSync(NodePath.join(evidence, "run.json"), "utf8"),
  );
  return tidy({ project, baseCommit: run.baseCommit, folder, work, trees: SLOTS.map(treeOf) });
};

/** What a step's code may ask of the engine. */
type InStep = Effect.Services<Parameters<typeof step>[2]>;
/**
 * The contest as the workflow `name`. One that a campaign starts has the machine already, as its campaign holds it:
 * `isHeld` says whether the run is such a one, and any other is refused.
 */
export const contest = <E = never>(
  name: string,
  isHeld?: (runId: string) => Effect.Effect<boolean, E, InStep>,
) =>
  workflow(
    name,
    {
      version: 2,
      payload: ContestPayload,
      returns: ContestResult,
      onEnd: (_payload, end) =>
        Effect.tryPromise({
          try: () =>
            tracked(async () => {
              const { evidence } = placesOf(end.id);
              // Refused before it began: nothing was made.
              if (!NodeFS.existsSync(NodePath.join(evidence, "run.json"))) return;
              try {
                if (end.outcome !== "completed") {
                  await close(evidence, end.outcome === "cancelled" ? "cancelled" : "failed");
                }
              } finally {
                // A report that can't be written leaves no worktree behind for it.
                await tidied(end.id);
              }
            }),
          catch: String,
        }),
    },
    Effect.fn(function* (payload, run) {
      yield* title(`Contest: ${String(payload.task).split("\n")[0]!.slice(0, 80)}`);
      if (
        isHeld !== undefined &&
        !(yield* step("held", { returns: Schema.Boolean }, isHeld(run.id)))
      ) {
        return yield* T3.stop("only a campaign starts this one: by hand, start rival");
      }
      const { evidence, work, treeOf } = placesOf(run.id);
      // A step on the run's files, which ends as they say when it's run again.
      const doing = stepOf(name, run.id);

      const readBegun = () =>
        JSON.parse(NodeFS.readFileSync(NodePath.join(evidence, "run.json"), "utf8"));
      const body = Effect.gen(function* () {
        yield* step("quiet", { returns: Schema.Boolean }, quiet);
        // A request that can't be taken won't be on a later try either: it ends the run, with the reason.
        const { refused, begun } = yield* doing("prepare", Prepared, async () => {
          try {
            const config = readConfig(HOME);
            NodeFS.mkdirSync(evidence, { recursive: true, mode: 0o700 });
            await prepare(evidence, { payload, config, runId: run.id, requestKey: run.id });
          } catch (error) {
            return { refused: error instanceof Error ? error.message : String(error), begun: null };
          }
          const { project, run: record, candidates, policy, tools } = readBegun();
          const { rounds, candidateMinutes } = policy;
          const { baseCommit } = record;
          return {
            refused: null,
            begun: { project, baseCommit, candidates, rounds, candidateMinutes, tools },
          };
        });
        if (begun === null) return yield* T3.stop(refused ?? "the request couldn't be taken");
        const { project, baseCommit, candidateMinutes } = begun;
        const evaluator = { tools: begun.tools, adapter: payload.adapter as string };

        let late = false;
        // One that fails keeps its reason and leaves the other's work alone.
        for (const slot of SLOTS) {
          const tree = treeOf(slot);
          const role = begun.candidates[slot]!;
          yield* within(
            worktreePool(project),
            { limit: 1 },
            doing(`candidate/${slot}/tree`, Schema.Null, async () => {
              await addWorktreeAt({ project, ...tree, commit: baseCommit });
              return null;
            }),
          );
          const turn = yield* doing(`candidate/${slot}/turn/1`, Turn, (signal) => {
            const request = { step: "candidate", tree: tree.path, patch: role, baseCommit };
            return takeTurn(evidence, {
              evaluator,
              slot,
              request,
              minutes: candidateMinutes,
              signal,
            });
          });
          late = turn.late;
          if (late) break;
          const { failure } = turn;
          yield* doing(`candidate/${slot}/captured`, Schema.Array(Schema.String), async () => {
            const kept = await capture(evidence, { slot, role, tree, baseCommit, failure });
            return kept.refused;
          });
        }

        if (!late) {
          yield* doing("judge/stage", Schema.NullOr(Schema.String), async (signal) => {
            const timeoutMs = await timeLeft(evidence, "stage", candidateMinutes);
            const input = { evaluator, begun: readBegun(), work, timeoutMs, signal };
            return (await stage(evidence, input)).failure;
          });
        }
        for (let round = 1; round <= begun.rounds && !late; round += 1) {
          late = yield* doing(`judge/round/${round}`, Schema.Boolean, async (signal) => {
            const input = { evaluator, begun: readBegun(), work, round, signal };
            return (await measure(evidence, input)).late;
          });
        }

        // While it still has its place. What fails here is tried again as the run ends.
        yield* doing("tidy", Schema.Null, () =>
          tidied(run.id).then(
            () => null,
            () => null,
          ),
        );
        const state = late ? ("timed_out" as const) : ("completed" as const);
        return yield* doing("evidence/final", ContestResult, async () => {
          const { verdict, synthetic } = await close(evidence, state);
          return {
            state,
            winner: verdict?.winner ?? null,
            standing: verdict?.standing ?? null,
            reasons: verdict?.reasons ?? [],
            failedGates: verdict?.failedGates ?? [],
            synthetic,
            evidence,
          };
        });
      });
      return yield* isHeld === undefined ? alone(body) : body;
    }),
  );
