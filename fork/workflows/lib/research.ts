// What the research workflows (RESEARCH.md) take, as the schema their Start form is made from. It uses the globals a
// workflow file is handed, so only a workflow imports it; evidence.mjs holds the check itself, and the records.
import { campaignProblems } from "./campaign.mjs";
import { Project } from "./crew.ts";
import { ADAPTERS, payloadProblems, POLICIES } from "./evidence.mjs";

const common = {
  project: Project.annotate({
    description: "The repository to improve, under one of the server's research roots.",
  }),
  baseCommit: Schema.String.annotate({
    description: "The full id of the commit both candidates start from.",
  }),
  adapter: Schema.Literals(Object.keys(ADAPTERS)).annotate({
    description: "The installed evaluator that checks and times the work.",
  }),
  mode: Schema.Literals(["fixture"]).annotate({
    description: "Where the candidates come from. Only prepared patches for now.",
  }),
  policy: Schema.Literals(Object.keys(POLICIES)).annotate({
    description: "The rules the contest is judged by.",
  }),
};
const { project, baseCommit, ...judging } = common;

// A struct alone drops a value it doesn't know in silence; this refuses it, by name.
const checked = <F extends Schema.Struct.Fields>(
  fields: F,
  problemsOf: (payload: unknown) => ReadonlyArray<string>,
) =>
  Schema.StructWithRest(Schema.Struct(fields), [
    Schema.Record(Schema.String, Schema.Unknown),
  ]).check(
    Schema.makeFilter((payload) => {
      const problems = problemsOf(payload);
      return problems.length === 0 ? undefined : problems.join("; ");
    }),
  );

/** A contest's request. */
export const ContestPayload = checked(
  {
    project,
    baseCommit,
    task: Schema.String.annotate({ description: "What to improve, and what must stay as it is." }),
    ...judging,
    seed: Schema.Int.annotate({
      description: "Sets the order the candidates are timed in, such as 41.",
    }),
    candidateCount: Schema.Int.annotate({ description: "How many candidates compete: 2." }),
  },
  payloadProblems,
);

/** How a contest ended. Its evidence is a folder of the server's; `fork/workflows/RESEARCH.md` says how to share it. */
export const ContestResult = Schema.Struct({
  /** `completed` even when nobody won: how it ended isn't who won. */
  state: Schema.Literals(["completed", "timed_out"]),
  winner: Schema.NullOr(Schema.Literals(["A", "B", "tie", "baseline", "inconclusive"])),
  standing: Schema.NullOr(Schema.Literals(["provisional", "reproduced", "final"])),
  reasons: Schema.Array(Schema.String),
  failedGates: Schema.Array(Schema.Struct({ slot: Schema.String, gate: Schema.String })),
  /** Whether its times were made up. */
  synthetic: Schema.Boolean,
  evidence: Schema.String,
});

/** A campaign's request: up to ten contests on one project, in order. */
export const CampaignPayload = checked(
  {
    campaign: Schema.String.annotate({
      description: "A name for it, of letters, digits, - and _.",
    }),
    ...common,
    tasks: Schema.Array(
      Schema.Struct({ id: Schema.String, task: Schema.String, seed: Schema.Int }),
    ).annotate({
      description: 'Up to ten contests, in order, each as { "id": "…", "task": "…", "seed": 41 }.',
    }),
    onFailure: Schema.Literals(["continue", "stop"]).annotate({
      description: "What a contest that fails does to the ones after it.",
    }),
    nightly: Schema.optional(
      Schema.Struct({ night: Schema.String, deadline: Schema.Number }),
    ).annotate({
      description:
        "Set by the nightly schedule: its night and when that is over. No contest begins once it is turned off.",
    }),
  },
  campaignProblems,
);

const Money = { currency: Schema.String, minor: Schema.Number };
const Ledger = Schema.Struct({
  places: Schema.Array(
    Schema.Struct({
      campaign: Schema.String,
      task: Schema.String,
      night: Schema.String,
      at: Schema.Number,
      deadline: Schema.Number,
      settled: Schema.Boolean,
      /** Whose switch it goes by, for one of a night's campaign. */
      nightly: Schema.optional(Schema.NullOr(Schema.String)),
      currency: Schema.NullOr(Schema.String),
      perUsdBp: Schema.NullOr(Schema.Number),
      held: Schema.NullOr(Schema.Number),
      charged: Schema.NullOr(Schema.Number),
      known: Schema.Boolean,
      threads: Schema.Array(Schema.Struct({ key: Schema.String, micros: Schema.Number })),
    }),
  ),
});

/** What every campaign of this server shares (lib/campaign.mjs): whose turn it is, and what was held and spent. */
export const LEDGER = T3.store.entry("research/ledger", Ledger);

/** What a campaign came to. A task that never ran is `deferred`, and was measured no more than one that `failed`. */
export const CampaignResult = Schema.Struct({
  campaign: Schema.String,
  night: Schema.String,
  /** A line for each task. */
  summary: Schema.String,
  tasks: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      state: Schema.Literals(["measured", "timed_out", "failed", "cancelled", "deferred"]),
      /** Why it wasn't measured, or null. */
      reason: Schema.NullOr(Schema.String),
      winner: ContestResult.fields.winner,
      standing: ContestResult.fields.standing,
      reasons: Schema.Array(Schema.String),
      synthetic: Schema.Boolean,
      evidence: Schema.NullOr(Schema.String),
      rerunId: Schema.NullOr(Schema.String),
      /** Why a person has to look at it, or null. */
      review: Schema.NullOr(Schema.String),
    }),
  ),
  /** Null when nothing in it was to be paid for. */
  cost: Schema.NullOr(
    Schema.Struct({
      ...Money,
      original: Schema.Struct(Money),
      perUsdBp: Schema.Number,
      known: Schema.Boolean,
    }),
  ),
});

/** Where the nightly campaign is kept in the workflow store. Anything can be put there, so it's checked as it's read. */
export const NIGHTLY = T3.store.entry("dreamstack/nightly", Schema.Json);

/** A night's report, the same words a person would want of it in the morning. */
export const NightResult = Schema.Struct({
  night: Schema.String,
  summary: Schema.String,
  /** What the campaign came to, or null when it ended without a result. */
  campaign: Schema.NullOr(CampaignResult),
});
