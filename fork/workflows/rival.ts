// A contest (RESEARCH.md): two candidates change a project, each apart, and both are measured against it unchanged. It
// ends with a verdict and its evidence. It merges nothing, pushes nothing and opens no pull request.
//   invapp workflow start rival --key <key> --input '{"project":"/…","baseCommit":"…","task":"…","adapter":"fixture-v1",…}'
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  evaluate,
  capture,
  close,
  measure,
  prepare,
  readConfig,
  SLOTS,
  stage,
  tidy,
} from "./lib/contest.mjs";
import { branchName } from "./lib/loop.mjs";
import { ContestPayload, ContestResult } from "./lib/research.ts";
import { addWorktreeAt, worktreePool } from "./lib/worktree.mjs";

const { workflow, step, title, within } = T3;

const HOME = NodePath.join(import.meta.dirname, "..");
const placesOf = (runId: string) => {
  const folder = NodePath.join(HOME, "rival", runId);
  return {
    folder,
    // The evaluator's copies of the project, apart from both worktrees.
    work: NodePath.join(folder, "work"),
    evidence: NodePath.join(HOME, "research", runId),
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
    }),
  ),
});

export default workflow(
  "rival",
  {
    version: 1,
    payload: ContestPayload,
    returns: ContestResult,
    onEnd: (_payload, end) =>
      Effect.tryPromise({
        try: async () => {
          const places = placesOf(end.id);
          const kept = NodePath.join(places.evidence, "run.json");
          // Refused before it began: nothing was made.
          if (!NodeFS.existsSync(kept)) return;
          try {
            if (end.outcome !== "completed") {
              await close(places.evidence, end.outcome === "cancelled" ? "cancelled" : "failed");
            }
          } finally {
            // A report that can't be written leaves no worktree behind for it.
            const { project, run } = JSON.parse(NodeFS.readFileSync(kept, "utf8"));
            await tidy({
              project,
              baseCommit: run.baseCommit,
              folder: places.folder,
              work: places.work,
              trees: SLOTS.map(places.treeOf),
            });
          }
        },
        catch: String,
      }),
  },
  Effect.fn(function* (payload, run) {
    yield* title(`Contest: ${String(payload.task).split("\n")[0]!.slice(0, 80)}`);
    const { evidence, work, treeOf } = placesOf(run.id);
    const cancelled = T3.runs({ workflow: "rival", status: "cancelled" }).pipe(
      Effect.map((found) => found.some((one) => one.id === run.id)),
      Effect.repeat({ schedule: Schedule.spaced("1 second"), until: (is) => is }),
    );
    // A step on the run's files, which ends as they say when it's run again. The engine lets a step finish once its run
    // is cancelled, so it looks for that itself, and ends only after what it started has.
    const doing = <A>(
      name: string,
      returns: Schema.Codec<A>,
      action: (signal: AbortSignal) => Promise<A>,
    ) =>
      step(
        name,
        { returns },
        Effect.raceFirst(
          Effect.callback<A, string>((resume, signal) => {
            const done = action(signal).then(
              (value) => resume(Effect.succeed(value)),
              (error) => resume(Effect.fail(String(error))),
            );
            return Effect.promise(() => done);
          }),
          Effect.andThen(cancelled, Effect.fail("the run was cancelled")),
        ),
      );

    const readBegun = () =>
      JSON.parse(NodeFS.readFileSync(NodePath.join(evidence, "run.json"), "utf8"));
    // A request that can't be taken won't be on a later try either: it ends the run, with the reason.
    const { refused, begun } = yield* doing("prepare", Prepared, async () => {
      try {
        const config = readConfig(HOME);
        NodeFS.mkdirSync(evidence, { recursive: true, mode: 0o700 });
        await prepare(evidence, { payload, config, runId: run.id, requestKey: run.id });
      } catch (error) {
        return { refused: error instanceof Error ? error.message : String(error), begun: null };
      }
      const { project, run: record, candidates, policy } = readBegun();
      const { rounds, candidateMinutes } = policy;
      const { baseCommit } = record;
      return {
        refused: null,
        begun: { project, baseCommit, candidates, rounds, candidateMinutes },
      };
    });
    if (begun === null) return yield* T3.stop(refused ?? "the request couldn't be taken");
    const { project, baseCommit } = begun;
    const evaluator = () => ({ tools: readConfig(HOME).tools, adapter: payload.adapter as string });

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
      const failure = yield* doing(
        `candidate/${slot}/turn/1`,
        Schema.NullOr(Schema.String),
        async (signal) => {
          const request = { step: "candidate", tree: tree.path, patch: role, baseCommit };
          const timeoutMs = begun.candidateMinutes * 60_000;
          return (await evaluate(evaluator(), request, { timeoutMs, signal })).failure ?? null;
        },
      );
      yield* doing(`candidate/${slot}/captured`, Schema.Array(Schema.String), async () => {
        const kept = await capture(evidence, { slot, role, tree, baseCommit, failure });
        return kept.refused;
      });
    }

    yield* doing("judge/stage", Schema.NullOr(Schema.String), async (signal) => {
      const timeoutMs = begun.candidateMinutes * 60_000;
      const staged = await stage(evidence, {
        evaluator: evaluator(),
        begun: readBegun(),
        work,
        timeoutMs,
        signal,
      });
      return staged.failure;
    });
    let late = false;
    for (let round = 1; round <= begun.rounds && !late; round += 1) {
      late = yield* doing(`judge/round/${round}`, Schema.Boolean, async (signal) => {
        const input = { evaluator: evaluator(), begun: readBegun(), work, round, signal };
        return (await measure(evidence, input)).late;
      });
    }

    const state = late ? "timed_out" : "completed";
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
  }),
);
