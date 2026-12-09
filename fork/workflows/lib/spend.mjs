// The team's spend (TEAM.md, "Spend"): before each turn the team or one of its parts starts, what every thread of the
// run has used is added up, and no turn starts past a budget. The run's threads are listed in the workflow store, so a
// part counts its siblings' too. Only the team asks a person; a part stops. Only a workflow imports it (its globals).
import {
  budgetReached,
  ceilingQuestion,
  cents,
  pastCeilings,
  raiseBudget,
  spendQuestion,
  spentOf,
  splitQuestion,
} from "./team.mjs";

const Thread = Schema.Struct({
  threadId: Schema.String,
  environment: Schema.optional(Schema.String),
});
const Budget = Schema.Struct({
  totalUsd: Schema.optional(Schema.Number),
  partUsd: Schema.optional(Schema.Number),
  // Each party's budget (TEAM.md, "Spend"), fixed at the split: as set (`start`), and as adding raised it (`shares`).
  shares: Schema.optional(Schema.Record(Schema.String, Schema.Number)),
  start: Schema.optional(Schema.Record(Schema.String, Schema.Number)),
  // Each party's spend when a person last added to its budget: each thread's priced, and its threads that couldn't be.
  added: Schema.optional(
    Schema.Record(
      Schema.String,
      Schema.Struct({
        threads: Schema.Record(Schema.String, Schema.Number),
        unpriced: Schema.Array(Schema.String),
      }),
    ),
  ),
  // The steps whose raise is in it, each applied once though its step run again.
  applied: Schema.optional(Schema.Array(Schema.String)),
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

// `party`'s threads, and what they have used: `part-2` is every `part-2-…` thread.
const threadsOf = (used, party) =>
  used.filter((one) => one.who === party || one.who.startsWith(`${party}-`));
const spentBy = (used, party) => spentOf(threadsOf(used, party).map((one) => one.usage));

// A part's own budget, its thread names' `prefix` (`part-2-`): its share from the split, else `partUsd`.
const partBudget = (budget, prefix) => {
  const share = budget.shares?.[prefix.replace(/-$/, "")];
  return share === undefined ? budget : { ...budget, partUsd: share };
};

// The budget a turn would start past, the run's before any part's (`prefixes`, as `readSpend` was given), or null.
const reachedOf = (read, prefixes = []) => {
  if (read.parts.length === 0) return budgetReached(read.budget, { total: read.total });
  for (const [at, part] of read.parts.entries()) {
    const reached = budgetReached(partBudget(read.budget, prefixes[at] ?? ""), {
      total: read.total,
      part,
    });
    if (reached !== null) return reached;
  }
  return null;
};

/** What every thread of the run has spent so far, read in a step: for its title and its result. */
export function spentSoFar(name, team) {
  return Effect.map(budgetNow(name, team), (read) => read.total);
}

/** What every thread of the run has spent, and the budget as it stands, raised by any answer to add: for the split. */
export function budgetNow(name, team) {
  return T3.step(name, { returns: Read }, readSpend(team));
}

/**
 * A part's look before a turn: whether it may start, with neither the run's budget nor its own (its threads' names
 * start with `part`) reached. It asks no one: a part that may not go on stops.
 */
export function spendRead(name, { team, part }) {
  return Effect.map(
    T3.step(name, { returns: Read }, readSpend(team, [part])),
    (read) => reachedOf(read, [part]) === null,
  );
}

/**
 * The team's look before a turn of its own: the run's budget. Reached, it asks a person once: adding raises it by what it
 * was at `start`; giving up, or no answer, stops the run. Parts a budget stopped go to `raiseShares`. It returns
 * `{ go, asked }`.
 */
export function spendCheck(name, { team, start }) {
  return Effect.gen(function* () {
    const read = yield* T3.step(name, { returns: Read }, readSpend(team));
    const reached = reachedOf(read);
    if (reached === null) return { go: true, asked: false };
    const adds = start.totalUsd ?? reached.budgetUsd;
    const go = yield* askToRaise(name, { team, title: spendQuestion(reached, adds), adds });
    return { go, asked: true };
  });
}

/**
 * The team's look at a split that gives a party $0 (`why`, team.mjs `splitShort`): no part starts on it. It asks a
 * person once whether to add what the run's budget was at `start`, to split again. Whether to.
 */
export function addForSplit(name, { team, start, why }) {
  return askToRaise(name, {
    team,
    title: splitQuestion(why, start.totalUsd),
    adds: start.totalUsd,
  });
}

// Asks a person once, `title` saying why; adding raises the run's budget by `adds` in one write that names this step,
// so a replay applies it once. Whether to go on.
const askToRaise = (name, { team, title, adds }) =>
  Effect.gen(function* () {
    const answer = yield* T3.ask(`${name}/ask`, {
      kind: "spend",
      title,
      choices: ["add", "give up"],
      timeout: "3 days",
    });
    if (Option.isNone(answer) || answer.value.choice !== "add") return false;
    const key = `${name}/add`;
    yield* T3.step(
      key,
      { returns: Schema.Boolean },
      Effect.as(
        budgetOf(team).update((current) => {
          const budget = Option.getOrElse(current, () => ({}));
          if (budget.applied?.includes(key)) return budget;
          return { ...raiseBudget(budget, "run", adds), applied: [...(budget.applied ?? []), key] };
        }),
        true,
      ),
    );
    return true;
  });

/** Each party's budget, fixed at the split (team.mjs `splitBudget`): a replay keeps what was set. */
export function setShares(name, team, shares) {
  return T3.step(
    name,
    { returns: Schema.Boolean },
    Effect.as(
      budgetOf(team).update((current) => {
        const budget = Option.getOrElse(current, () => ({}));
        return budget.shares === undefined ? { ...budget, shares, start: shares } : budget;
      }),
      true,
    ),
  );
}

// What a person's last add to `party`'s budget has left when some of its spend can't be priced or read: what the add
// gave, less each thread's priced rise since (one's fall never offsets another's). Nothing before an add, or once a
// thread that could be read then, or opened since, can't be: it may have spent all of it.
const addLeft = (budget, party, mine) => {
  const at = budget.added?.[party];
  if (at === undefined) return 0;
  if (mine.some((one) => one.usage.costUsd === null && !at.unpriced.includes(one.who))) return 0;
  const since = mine.reduce(
    (sum, one) => sum + Math.max(0, one.usage.pricedUsd - (at.threads[one.who] ?? 0)),
    0,
  );
  return (budget.start?.[party] ?? 0) - since;
};

/**
 * What `party`'s budget leaves, all its threads' spend taken off, and no more than the run's budget leaves, in whole
 * cents down: a new thread's ceiling. Spend that can't be priced or read is taken as all the party had before a person
 * last added: its new threads hold what that add has left, and nothing before an add. Before the split (the planner),
 * what the run's budget leaves. Null without a budget for it.
 */
export function leftFor(name, { team, party }) {
  return T3.step(
    name,
    { returns: Schema.NullOr(Schema.Number) },
    Effect.map(readUsed(team), ({ budget, used }) => {
      const run =
        budget.totalUsd === undefined
          ? Number.POSITIVE_INFINITY
          : budget.totalUsd - spentOf(used.map((one) => one.usage)).pricedUsd;
      const share = budget.shares?.[party];
      if (share !== undefined) {
        const mine = threadsOf(used, party);
        const spent = spentOf(mine.map((one) => one.usage));
        const known = share - spent.pricedUsd;
        const left = spent.unpriced ? Math.min(known, addLeft(budget, party, mine)) : known;
        return cents(Math.min(left, run));
      }
      if (budget.shares !== undefined || budget.totalUsd === undefined) return null;
      return cents(run);
    }),
  );
}

const ceilingAt = (team, who) => T3.store.entry(`${under(team)}ceilings/${who}`, Schema.Number);

/** The ceiling `who`'s thread started with, kept for the result's `spendNotes`: nothing decides by it. */
export function recordCeiling(name, team, who, usd) {
  return T3.step(name, { returns: Schema.Boolean }, Effect.as(ceilingAt(team, who).set(usd), true));
}

/** What the run's threads spent past their ceilings, read as it ends: the lines for its result. */
export function ceilingsPassed(name, team) {
  return T3.step(
    name,
    { returns: Schema.Array(Schema.String) },
    Effect.gen(function* () {
      const { used } = yield* readUsed(team);
      const ceilings = yield* T3.store.entries(`${under(team)}ceilings/`, Schema.Number);
      return pastCeilings(
        ceilings.map(({ key, value }) => {
          const who = key.slice(`${under(team)}ceilings/`.length);
          const spent = spentOf(used.filter((one) => one.who === who).map((one) => one.usage));
          return { who, usd: value, spent };
        }),
      );
    }),
  );
}

/**
 * The team's look at parts that stopped (`stopped`: `{ id, party }`), on a budget or a ceiling, as `why` says: it asks a
 * person once, with each one's spend against its budget and what adding gives. Adding gives each its budget from the
 * split again, and the run's budget as much in all, keeping each one's spend then (for `leftFor`), in one write that
 * names this step, so a replay applies it once. Whether to go on.
 */
export function raiseShares(name, { team, stopped, why }) {
  const { step, ask } = T3;
  return Effect.gen(function* () {
    const read = yield* step(
      name,
      {
        returns: Schema.Struct({
          parts: Schema.Array(
            Schema.Struct({ spent: Spent, shareUsd: Schema.Number, addUsd: Schema.Number }),
          ),
          // The run's spend against its budget when that budget is spent too: the question names it.
          run: Schema.NullOr(Schema.Struct({ spent: Spent, budgetUsd: Schema.Number })),
        }),
      },
      Effect.map(readUsed(team), ({ budget, used }) => {
        const total = spentOf(used.map((one) => one.usage));
        return {
          parts: stopped.map(({ party }) => ({
            spent: spentBy(used, party),
            shareUsd: budget.shares?.[party] ?? 0,
            addUsd: budget.start?.[party] ?? 0,
          })),
          run:
            budgetReached(budget, { total }) === null
              ? null
              : { spent: total, budgetUsd: budget.totalUsd },
        };
      }),
    );
    const answer = yield* ask(`${name}/ask`, {
      kind: "spend",
      title: ceilingQuestion(
        why,
        stopped.map((one, at) => ({ id: one.id, ...read.parts[at] })),
        read.run,
      ),
      choices: ["add", "give up"],
      timeout: "3 days",
    });
    if (Option.isNone(answer) || answer.value.choice !== "add") return false;
    const key = `${name}/add`;
    yield* step(
      key,
      { returns: Schema.Boolean },
      Effect.gen(function* () {
        const { used } = yield* readUsed(team);
        yield* budgetOf(team).update((current) => {
          const budget = Option.getOrElse(current, () => ({}));
          if (budget.applied?.includes(key)) return budget;
          const shares = { ...budget.shares };
          const added = { ...budget.added };
          let sum = 0;
          for (const { party } of stopped) {
            const more = budget.start?.[party] ?? 0;
            shares[party] = (shares[party] ?? 0) + more;
            sum += more;
            const mine = threadsOf(used, party);
            added[party] = {
              threads: Object.fromEntries(mine.map((one) => [one.who, one.usage.pricedUsd])),
              unpriced: mine.flatMap((one) => (one.usage.costUsd === null ? [one.who] : [])),
            };
          }
          return {
            ...budget,
            shares,
            added,
            ...(budget.totalUsd === undefined ? {} : { totalUsd: budget.totalUsd + sum }),
            applied: [...(budget.applied ?? []), key],
          };
        });
        return true;
      }),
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
