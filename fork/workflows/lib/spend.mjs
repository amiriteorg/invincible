// The team's spend (TEAM.md, "Spend"): before each turn the team or one of its parts starts, what every thread of the
// run has used is added up, and no turn starts past a budget. The run's threads are listed in the workflow store, so a
// part counts its siblings' too. Only the team asks a person; a part stops. Only a workflow imports it (its globals).
import { budgetReached, raiseBudget, spendQuestion, spentOf } from "./team.mjs";

const Thread = Schema.Struct({
  threadId: Schema.String,
  environment: Schema.optional(Schema.String),
});
const Budget = Schema.Struct({
  totalUsd: Schema.optional(Schema.Number),
  partUsd: Schema.optional(Schema.Number),
});
const Spent = Schema.Struct({ pricedUsd: Schema.Number, unpriced: Schema.Boolean });
const Read = Schema.Struct({
  total: Spent,
  parts: Schema.Array(Spent),
  budget: Budget,
  givenUp: Schema.Boolean,
});

const under = (team) => `team/${team}/`;
const budgetOf = (team) => T3.store.entry(`${under(team)}budget`, Budget);
const givenUpOf = (team) => T3.store.entry(`${under(team)}given-up`, Schema.Boolean);
// A thread nothing can read is counted as unpriced, never as $0.
const UNREAD = { pricedUsd: 0, costUsd: null };

/** The run's budget, set once as the team starts, in the store, where an answer to add raises it. */
export function setBudget(name, team, budget) {
  return T3.step(name, { returns: Schema.Boolean }, Effect.as(budgetOf(team).set(budget), true));
}

/** Lists `thread` under the run as `who` (`planner`, `part-2-1`, …), so every later spend check counts it. */
export function listThread(name, team, who, thread) {
  return T3.step(
    name,
    { returns: Schema.Boolean },
    Effect.as(T3.store.entry(`${under(team)}threads/${who}`, Thread).set(thread), true),
  );
}

// What the run's listed threads have used, each part's whose threads' names start with one of `parts`, the budget, and
// whether a person gave the run up; for inside a step.
const readSpend = (team, parts = []) =>
  Effect.gen(function* () {
    const budget = Option.getOrElse(yield* budgetOf(team).get, () => ({}));
    const givenUp = Option.getOrElse(yield* givenUpOf(team).get, () => false);
    const listed = yield* T3.store.entries(`${under(team)}threads/`, Thread);
    const used = yield* Effect.forEach(listed, ({ key, value }) =>
      T3.threads.usage(value).pipe(
        Effect.orElseSucceed(() => UNREAD),
        Effect.map((usage) => ({ who: key.slice(`${under(team)}threads/`.length), usage })),
      ),
    );
    return {
      total: spentOf(used.map((one) => one.usage)),
      parts: parts.map((part) =>
        spentOf(used.filter((one) => one.who.startsWith(part)).map((one) => one.usage)),
      ),
      budget,
      givenUp,
    };
  });

// The budget a turn would start past, the run's before any part's, or null.
const reachedOf = (read) => {
  for (const part of read.parts.length > 0 ? read.parts : [undefined]) {
    const reached = budgetReached(read.budget, { total: read.total, part });
    if (reached !== null) return reached;
  }
  return null;
};

/** What every thread of the run has spent so far, read in a step: for its title and its result. */
export function spentSoFar(name, team) {
  return Effect.map(T3.step(name, { returns: Read }, readSpend(team)), (read) => read.total);
}

/**
 * A part's look before a turn: whether it may start, with neither the run's budget nor its own (its threads' names
 * start with `part`) reached, and the run not given up. It asks no one: a part that may not go on stops.
 */
export function spendRead(name, { team, part }) {
  return Effect.map(
    T3.step(name, { returns: Read }, readSpend(team, [part])),
    (read) => !read.givenUp && reachedOf(read) === null,
  );
}

/**
 * The team's look before a turn, and before it goes on with stopped parts: the run's budget, and those of `parts` (the
 * stopped parts' thread prefixes). Reached, it asks a person once: adding raises the budget reached by what it was at
 * `start`; giving up, or no answer, gives the run up, which the parts still running read. It returns `{ go, asked }`.
 */
export function spendCheck(name, { team, parts = [], start }) {
  const { step, ask } = T3;
  return Effect.gen(function* () {
    const read = yield* step(name, { returns: Read }, readSpend(team, parts));
    const reached = reachedOf(read);
    if (reached === null) return { go: true, asked: false };
    const adds = (reached.budget === "run" ? start.totalUsd : start.partUsd) ?? reached.budgetUsd;
    const answer = yield* ask(`${name}/ask`, {
      kind: "spend",
      title: spendQuestion(reached, adds),
      choices: ["add", "give up"],
      timeout: "3 days",
    });
    if (Option.isNone(answer) || answer.value.choice !== "add") {
      yield* step(
        `${name}/give-up`,
        { returns: Schema.Boolean },
        Effect.as(givenUpOf(team).set(true), true),
      );
      return { go: false, asked: true };
    }
    yield* step(
      `${name}/add`,
      { returns: Schema.Boolean },
      Effect.as(
        budgetOf(team).update((current) =>
          raiseBudget(
            Option.getOrElse(current, () => read.budget),
            reached.budget,
            adds,
          ),
        ),
        true,
      ),
    );
    return { go: true, asked: true };
  });
}

/** The run's entries in the store, gone as it ends: for `onEnd`. */
export function clearTeam(team) {
  return Effect.gen(function* () {
    const entries = yield* T3.store.entries(under(team), Schema.Unknown);
    for (const { key } of entries) yield* T3.store.entry(key, Schema.Unknown).delete;
  });
}
