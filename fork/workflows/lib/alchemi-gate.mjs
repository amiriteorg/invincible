// Alchemi's step in the checks gate (fork/workflows/ALCHEMI.md), shared by gate.mjs and the workflows on it. It uses the
// globals a workflow file is handed (T3, Effect, Schema), so only a workflow imports it; alchemi.mjs holds the logic
// node --test reaches.
import {
  UPSTREAM,
  detourText,
  gateArguments,
  outcomeText,
  readDecision,
  reviewTimeoutMs,
  standing,
} from "./alchemi.mjs";
import { runAlchemi } from "./run-checks.mjs";
import { forkPoint, sharedCommit } from "./worktree.mjs";

const Texts = Schema.Array(Schema.String);
const Path = Schema.String.check(Schema.isPattern(/\S/));

/** How the operator who starts a run has Alchemi check it: no agent sets these. */
export const AlchemiSettings = Schema.Struct({
  /** Its absolute path, or a name on the server's PATH; `alchemi`. */
  binary: Schema.optional(Schema.String.check(Schema.isPattern(/^(?:\/.*[^/]|[^/\s]+)$/))),
  /** Folders and files it leaves out, such as vendored code. */
  exclude: Schema.optional(Schema.Array(Path)),
  /** Rules it reports without failing. */
  advisory: Schema.optional(Schema.Array(Path)),
  /** Files and folders no repair may change, such as acceptance tests. */
  protect: Schema.optional(Schema.Array(Path)),
  /** Findings a person lets through, by id. */
  accept: Schema.optional(Schema.Array(Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)))),
  /** For a repository past its usual size. */
  largeSnapshot: Schema.optional(Schema.Boolean),
  /** The absolute path of the socket an `alchemi serve` listens on, for reviews to share the base. */
  server: Schema.optional(Schema.String.check(Schema.isPattern(/^\/.*[^/]$/))),
  /** How long one run of it may take; 10 minutes. */
  timeoutMinutes: Schema.optional(Schema.Number),
}).annotate({ description: "{} has Alchemi review each commit too." });

/** What a team's parts agreed on, as `agreedOn` (alchemi.mjs) takes it from the plan. */
export const Agreed = Schema.Struct({
  contracts: Schema.Array(Schema.Struct({ files: Texts, owner: Schema.String })),
  parts: Schema.Array(
    Schema.Struct({ id: Schema.String, scope: Texts, tests: Schema.Struct({ files: Texts }) }),
  ),
});

const Place = Schema.Struct({ commit: Schema.String, file: Schema.String, line: Schema.Number });
const Finding = Schema.Struct({
  id: Schema.String,
  site: Schema.String,
  rule: Schema.String,
  ruleDigest: Schema.String,
  owner: Schema.String,
  state: Schema.Literals(["open", "refused"]),
  priority: Schema.String,
  file: Schema.String,
  line: Schema.Number,
  title: Schema.String,
  evidence: Schema.String,
  action: Schema.String,
  seen: Place,
  origin: Schema.optional(Place),
  scope: Texts,
  affected: Texts,
  private: Schema.optional(Schema.Struct({ file: Schema.String, names: Schema.optional(Texts) })),
  check: Texts,
  tampered: Schema.optional(
    Schema.Array(
      Schema.Struct({
        file: Schema.String,
        line: Schema.optional(Schema.Number),
        what: Schema.String,
      }),
    ),
  ),
});
const pair = {
  id: Schema.String,
  rule: Schema.String,
  ruleDigest: Schema.String,
  owner: Schema.String,
  before: Schema.Struct({ ...Place.fields, result: Schema.Literal("failed") }),
  after: Schema.Struct({ commit: Schema.String, result: Schema.Literal("passed") }),
};

/** `alchemi gate`'s decision on one commit, version 1 (its docs/gate.md). */
export const Decision = Schema.Struct({
  version: Schema.Literal(1),
  decision: Schema.Literals(["passed", "failed", "broken"]),
  reason: Schema.String,
  baseCommit: Schema.String,
  headCommit: Schema.String,
  scanner: Schema.String,
  policy: Schema.String,
  plan: Schema.optional(Schema.String),
  owner: Schema.String,
  behavior: Schema.String,
  owners: Schema.Record(Schema.String, Schema.Number),
  waiting: Schema.optional(Schema.Record(Schema.String, Schema.Number)),
  tasks: Schema.Array(Finding),
  closed: Schema.Array(Schema.Struct(pair)),
  changed: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      rule: Schema.String,
      owner: Schema.String,
      file: Schema.String,
      line: Schema.Number,
      change: Schema.String,
    }),
  ),
  accepted: Schema.Array(Finding),
  advisories: Schema.Array(Finding),
  existing: Schema.Number,
  coverage: Schema.Struct({ changed: Schema.Number, reviewed: Schema.Number, skipped: Texts }),
  stale: Schema.optional(Schema.Array(Schema.Record(Schema.String, Schema.String))),
  weakened: Schema.optional(
    Schema.Array(
      Schema.Struct({
        file: Schema.String,
        line: Schema.optional(Schema.Number),
        what: Schema.String,
      }),
    ),
  ),
  unchecked: Schema.optional(Texts),
  excluded: Schema.optional(Schema.Array(Schema.Unknown)),
});

/** A finding closed: where its check failed, where it passed, and the run and step whose decision says so. */
export const Evidence = Schema.Struct({ ...pair, run: Schema.String, step: Schema.String });

/** What a gate hands on: its last decision, or null when Alchemi gave none, and every pair its decisions closed. */
export const Reviewed = Schema.Struct({
  decision: Schema.NullOr(Decision),
  evidence: Schema.Array(Evidence),
  /** The decision to go on from, when the last couldn't decide. */
  follows: Schema.optional(Decision),
});

/** A run's result fields: what Alchemi came to as people read it, and the evidence it rests on. */
export const outcomeFields = {
  alchemi: Schema.optional(Schema.String),
  evidence: Schema.optional(Schema.Array(Evidence)),
};

/**
 * Those fields' values for a run started with `settings`, or none: `decisions` are the last of each part, card or whole
 * (`of`), a missing one left out.
 */
export function outcome(settings, decisions, evidence) {
  if (settings === undefined) return {};
  const given = decisions.filter((one) => one.decision !== null);
  const stands = standing(evidence, given);
  return { alchemi: outcomeText(given, stands), evidence: stands };
}

// What one run said: `said` first, as a step's card opens with its first field.
const Said = Schema.Struct({
  said: Schema.String,
  status: Schema.Literals(["passed", "failed", "broken"]),
  reason: Schema.String,
  decision: Schema.NullOr(Decision),
});
const decode = Schema.decodeUnknownSync(Decision);

/**
 * Alchemi run once on the commit `head` in `cwd`, in the step `name`, in `pool`'s places if given. `review` says how:
 * `settings`, the `base` every run of the work is measured from, `owner`, `origins`, `since`, the `plan` of a team's
 * parts, and `upstream`, the base branch, whose own later commits don't count once they're merged in. `prior` is the
 * decision before, whose findings it follows. It needs no lock on the worktree, as it reads commits alone.
 */
export function reviewOnce(name, { cwd, head, review, prior, pool }) {
  const { settings, base, owner, origins, plan, upstream } = review;
  const ran = T3.step.try(
    name,
    { returns: Said },
    Effect.promise(async (signal) => {
      let since = review.since;
      if (upstream !== undefined) {
        const merged = await sharedCommit({
          path: cwd,
          ref: `refs/remotes/origin/${upstream}`,
          head,
          base,
        });
        if (merged !== null) since = { owner: UPSTREAM, commit: merged };
      }
      const answered = await runAlchemi({
        binary: settings.binary ?? "alchemi",
        args: gateArguments({ settings, base, head, owner, origins, since, plan, prior }),
        input: prior ? JSON.stringify(prior) : undefined,
        cwd,
        timeoutMs: reviewTimeoutMs(settings),
        signal,
      });
      const read = readDecision(answered, { base, head }, decode);
      return {
        said: `${read.reason}${read.decision === null ? "" : `, at ${head.slice(0, 10)}`}${detourText(answered)}`,
        ...read,
      };
    }),
  );
  return Effect.map(
    pool === undefined ? ran : T3.within(pool.name, { limit: pool.limit }, ran),
    (tried) =>
      tried.outcome === "done"
        ? tried.value
        : { status: "broken", reason: `Alchemi's step failed: ${tried.reason}`, decision: null },
  );
}

/**
 * The commit a gate started by hand measures from: where `head`'s work left `base`, a branch or a commit. Its outcome,
 * as a base that names nothing ends the gate.
 */
export function startOf(name, { cwd, base }) {
  return T3.step.try(
    name,
    { returns: Schema.String },
    Effect.promise(async () => {
      const commit = await forkPoint({ path: cwd, ref: base });
      if (commit === null) throw new Error("it names no commit this work starts from");
      return commit;
    }),
  );
}

/**
 * Before any agent is paid: Alchemi run on the base alone, so a binary that isn't there, a setting it refuses or a
 * repository past its size ends the run at once. Why it can't be used, or null.
 */
export function unusable(name, { cwd, base, settings }) {
  return Effect.map(
    reviewOnce(name, { cwd, head: base, review: { settings, base, owner: "change" } }),
    (read) => (read.status === "passed" ? null : read.reason),
  );
}
