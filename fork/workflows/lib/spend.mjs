// The team's spend (TEAM.md, "Spend"): before each turn the team or one of its parts starts, what every thread of the
// run has used is added up, and a turn past a budget asks first. The run's threads are listed in the workflow store, so
// a part counts its siblings' too. It uses the globals a workflow file is handed, so only a workflow imports it.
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
const Read = Schema.Struct({ total: Spent, part: Schema.NullOr(Spent), budget: Budget });

const under = (team) => `team/${team}/`;
const budgetOf = (team) => T3.store.entry(`${under(team)}budget`, Budget);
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

// What the run's listed threads have used, and the part's whose names start with `part`; for inside a step.
const readSpend = (team, part) =>
  Effect.gen(function* () {
    const budget = Option.getOrElse(yield* budgetOf(team).get, () => ({}));
    const listed = yield* T3.store.entries(`${under(team)}threads/`, Thread);
    const used = yield* Effect.forEach(listed, ({ key, value }) =>
      T3.threads.usage(value).pipe(
        Effect.orElseSucceed(() => UNREAD),
        Effect.map((usage) => ({ who: key.slice(`${under(team)}threads/`.length), usage })),
      ),
    );
    const mine = used.filter((one) => part !== undefined && one.who.startsWith(part));
    return {
      total: spentOf(used.map((one) => one.usage)),
      part: part === undefined ? null : spentOf(mine.map((one) => one.usage)),
      budget,
    };
  });

/** What every thread of the run has spent so far, read in a step: for its title and its result. */
export function spentSoFar(name, team) {
  return Effect.map(T3.step(name, { returns: Read }, readSpend(team)), (read) => read.total);
}

/**
 * Before a turn: what the run has spent, and the part whose threads' names start with `part`, if one is given. A turn
 * past a budget asks first. Adding raises the budget reached by what it was at `start` (the run's budget as it began),
 * and the turn goes ahead; giving up, or no answer, stops it. It returns `{ go, asked }`: whether a person was asked.
 */
export function spendCheck(name, { team, part, start }) {
  const { step, ask } = T3;
  return Effect.gen(function* () {
    const read = yield* step(name, { returns: Read }, readSpend(team, part));
    const reached = budgetReached(read.budget, {
      total: read.total,
      part: read.part ?? undefined,
    });
    if (reached === null) return { go: true, asked: false };
    const adds = (reached.budget === "run" ? start.totalUsd : start.partUsd) ?? reached.budgetUsd;
    const answer = yield* ask(`${name}/ask`, {
      kind: "spend",
      title: spendQuestion(reached, adds),
      choices: ["add", "give up"],
      timeout: "3 days",
    });
    if (Option.isNone(answer) || answer.value.choice !== "add") return { go: false, asked: true };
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
