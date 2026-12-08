// The team's spend (TEAM.md, "Spend"): before each turn the team or one of its parts starts, what every thread of the
// run has used is added up, and no turn starts past a budget. The run's threads are listed in the workflow store, so a
// part counts its siblings' too. Only the team asks a person; a part stops. Only a workflow imports it (its globals).
import {
  budgetReached,
  ceilingQuestion,
  pastCeilings,
  raiseBudget,
  shareOf,
  spendQuestion,
  spentOf,
} from "./team.mjs";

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
});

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

// The budget, and what each of the run's listed threads has used; for inside a step.
const readUsed = (team) =>
  Effect.gen(function* () {
    const budget = Option.getOrElse(yield* budgetOf(team).get, () => ({}));
    const listed = yield* T3.store.entries(`${under(team)}threads/`, Thread);
    const used = yield* Effect.forEach(listed, ({ key, value }) =>
      T3.threads.usage(value).pipe(
        Effect.orElseSucceed(() => UNREAD),
        Effect.map((usage) => ({ who: key.slice(`${under(team)}threads/`.length), usage })),
      ),
    );
    return { budget, used };
  });

// What the run's listed threads have used, each part's whose threads' names start with one of `parts`, and the
// budget; for inside a step.
const readSpend = (team, parts = []) =>
  Effect.gen(function* () {
    const { budget, used } = yield* readUsed(team);
    return {
      total: spentOf(used.map((one) => one.usage)),
      parts: parts.map((part) =>
        spentOf(used.filter((one) => one.who.startsWith(part)).map((one) => one.usage)),
      ),
      budget,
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
 * start with `part`) reached. It asks no one: a part that may not go on stops.
 */
export function spendRead(name, { team, part }) {
  return Effect.map(
    T3.step(name, { returns: Read }, readSpend(team, [part])),
    (read) => reachedOf(read) === null,
  );
}

/**
 * The team's look before a turn, and before it goes on with stopped parts: the run's budget, and those of `parts` (the
 * stopped parts' thread prefixes). Reached, it asks a person once: adding raises the budget reached by what it was at
 * `start`; giving up, or no answer, stops the run. It returns `{ go, asked }`.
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

// A thread's spend ceiling (TEAM.md, "Spend"), kept while the run goes on: `live` while its thread may turn again.
const Ceiling = Schema.Struct({ usd: Schema.Number, live: Schema.Boolean });
const ceilingAt = (team, who) => T3.store.entry(`${under(team)}ceilings/${who}`, Ceiling);
// Each ceiling, with what its thread has spent: one not listed yet has spent nothing.
const readCeilings = (team, used) =>
  Effect.map(T3.store.entries(`${under(team)}ceilings/`, Ceiling), (entries) =>
    entries.map(({ key, value }) => {
      const who = key.slice(`${under(team)}ceilings/`.length);
      const spent = spentOf(used.filter((one) => one.who === who).map((one) => one.usage));
      return { who, ...value, spent };
    }),
  );

/**
 * Ceilings for `whos`, threads about to start together: each a share of what the run's budget leaves, split `parties`
 * ways (team.mjs `shareOf`), and a part's (`part-<n>-…`) at most what its own leaves. One at a time, so two never share
 * out the same money. Each in USD, 0 when nothing is left, null without a budget.
 */
export function holdCeilings(name, team, whos, parties = whos.length) {
  const hold = T3.step(
    name,
    { returns: Schema.Array(Schema.NullOr(Schema.Number)) },
    Effect.gen(function* () {
      const { budget, used } = yield* readUsed(team);
      const total = spentOf(used.map((one) => one.usage));
      const ceilings = yield* readCeilings(team, used);
      const share = shareOf({
        totalUsd: budget.totalUsd,
        spent: total,
        ceilings,
        parties,
      });
      const held = [];
      for (const who of whos) {
        const part = /^part-\d+-/.exec(who)?.[0];
        const own =
          part === undefined || budget.partUsd === undefined
            ? null
            : shareOf({
                totalUsd: budget.partUsd,
                spent: spentOf(
                  used.filter((one) => one.who.startsWith(part)).map((one) => one.usage),
                ),
                ceilings: [],
                parties: 1,
              });
        const usd = share === null ? own : own === null ? share : Math.min(share, own);
        if (usd !== null && usd > 0) yield* ceilingAt(team, who).set({ usd, live: true });
        held.push(usd);
      }
      return held;
    }),
  );
  return T3.within(`team-ceilings:${team}`, { limit: 1 }, hold);
}

/**
 * `who`'s thread won't turn again: what its ceiling still holds goes back to what the budget leaves. Under the holds' own
 * lock, so a hold never reads usage from before a retirement with the ledger from after it.
 */
export function retireCeiling(name, team, who) {
  const retire = T3.step(
    name,
    { returns: Schema.Boolean },
    Effect.as(
      ceilingAt(team, who).update((current) =>
        Option.match(current, {
          onNone: () => undefined,
          onSome: (one) => ({ ...one, live: false }),
        }),
      ),
      true,
    ),
  );
  return T3.within(`team-ceilings:${team}`, { limit: 1 }, retire);
}

/** What the run's threads spent past their ceilings, read as it ends: the lines for its result. */
export function ceilingsPassed(name, team) {
  return T3.step(
    name,
    { returns: Schema.Array(Schema.String) },
    Effect.gen(function* () {
      const { used } = yield* readUsed(team);
      return pastCeilings(yield* readCeilings(team, used));
    }),
  );
}

/**
 * The team's look at parts a failed turn stopped on threads with spend ceilings (`stopped`: `{ id, who, ceilingUsd }`,
 * `who` naming the thread): it asks a person once, with each one's spend against its share. Adding raises the run's
 * budget by what it was at `start`, or each part's when only parts have one; giving up, or no answer, stops the run. It
 * returns whether to go on.
 */
export function ceilingAsk(name, { team, stopped, start }) {
  const { step, ask } = T3;
  return Effect.gen(function* () {
    const spent = yield* step(
      name,
      { returns: Schema.Array(Spent) },
      Effect.map(readUsed(team), ({ used }) =>
        stopped.map(({ who }) =>
          spentOf(used.filter((one) => one.who === who).map((one) => one.usage)),
        ),
      ),
    );
    const whose = start.totalUsd !== undefined ? "run" : "part";
    const adds = (whose === "run" ? start.totalUsd : start.partUsd) ?? 0;
    const answer = yield* ask(`${name}/ask`, {
      kind: "spend",
      title: ceilingQuestion(
        stopped.map((one, at) => ({ id: one.id, spent: spent[at], ceilingUsd: one.ceilingUsd })),
        adds,
        whose,
      ),
      choices: ["add", "give up"],
      timeout: "3 days",
    });
    if (Option.isNone(answer) || answer.value.choice !== "add") return false;
    yield* step(
      `${name}/add`,
      { returns: Schema.Boolean },
      Effect.as(
        budgetOf(team).update((current) =>
          raiseBudget(
            Option.getOrElse(current, () => start),
            whose,
            adds,
          ),
        ),
        true,
      ),
    );
    return true;
  });
}

/** The run's entries in the store, gone as it ends: for `onEnd`. */
export function clearTeam(team) {
  return Effect.gen(function* () {
    const entries = yield* T3.store.entries(under(team), Schema.Unknown);
    for (const { key } of entries) yield* T3.store.entry(key, Schema.Unknown).delete;
  });
}
