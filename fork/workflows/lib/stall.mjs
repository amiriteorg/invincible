// The stall breaker's own logic (TEAM.md, "Stalls"), apart from the workflows so node --test reaches it
// (fork/workflows/stall.test.ts). A worker that has gone 3 turns without progress, or a run past its time, stops
// before its next turn, and its run asks a person, once, whether it goes on.

/** Turns in a row without progress before a worker stops. */
export const STALL_TURNS = 3;

/**
 * How long a run goes before it asks whether to go on: whole minutes, 1 to 1440 (240), in milliseconds.
 * @param {{ readonly capMinutes?: number | undefined }} payload
 * @returns {number}
 */
export function capOf({ capMinutes }) {
  const minutes = Number.isFinite(capMinutes) ? Math.floor(capMinutes) : 240;
  return Math.min(1440, Math.max(1, minutes)) * 60_000;
}

/**
 * A worker's record before its first turn: its turns since it last made progress, the trees its commits have had,
 * and what its checks last failed, by source (`checks`, `ci`).
 */
export function freshStall() {
  return { turns: 0, trees: [], failing: {} };
}

/**
 * What a run of checks failed, for the record: nothing when it passed, else how it ended, and which of Alchemi's
 * findings are open (`findings`), so closing one is progress.
 */
export function failingOf(verdict) {
  if (verdict.status === "passed") return [];
  const ended = verdict.exit === null ? verdict.status : `exit ${verdict.exit}`;
  if (verdict.findings === undefined) return [ended];
  return verdict.exit === null || verdict.exit === 0
    ? [verdict.findings]
    : [ended, verdict.findings];
}

const sameSet = (a, b) => a.length === b.length && a.every((one) => b.includes(one));

/**
 * The record once checks are read: `seen` gives each source's failures. A change from its last reading is progress,
 * a check that now passes among them; a first reading is no change.
 */
export function noted(record, seen) {
  const failing = { ...record.failing };
  let changed = false;
  for (const [source, list] of Object.entries(seen)) {
    const now = [...list].toSorted();
    if (failing[source] !== undefined && !sameSet(failing[source], now)) changed = true;
    failing[source] = now;
  }
  return { ...record, turns: changed ? 0 : record.turns, failing };
}

const span = (ms) => {
  const minutes = Math.round(ms / 60_000);
  const [count, unit] = minutes % 60 === 0 ? [minutes / 60, "hour"] : [minutes, "minute"];
  return `${count} ${unit}${count === 1 ? "" : "s"}`;
};

/**
 * A look before a turn at the worktree's `tree` (null when it can't be read), at the time `at`, against the run's
 * `deadline` and its `cap`: a tree the worker hasn't had is progress. The record, and why the worker stops or null.
 */
export function looked(record, { tree, at, deadline, cap }) {
  const fresh = tree !== null && !record.trees.includes(tree);
  const now = fresh ? { ...record, turns: 0, trees: [...record.trees, tree] } : record;
  if (now.turns >= STALL_TURNS) return { record: now, why: `no progress in ${now.turns} turns` };
  if (at >= deadline) return { record: now, why: `the run's time is up (${span(cap)})` };
  return { record: now, why: null };
}

/** The record as a turn starts: one more without progress, until a look or a reading shows some. */
export function started(record) {
  return { ...record, turns: record.turns + 1 };
}

/** The record once a person says to go on: its turns count from none again. */
export function resumed(record) {
  return { ...record, turns: 0 };
}

/** Where a stopped worker stands: why, before which turn, at which commit, and what its checks fail. */
export function stallLine({ why, turn, head, failing }) {
  const fails = Object.entries(failing)
    .filter(([, list]) => list.length > 0)
    .map(([source, list]) => `${source} (${list.join(", ")})`);
  return [
    `${why} before ${turn}`,
    `at ${head === null ? "no commit" : head.slice(0, 10)}`,
    ...(fails.length === 0 ? [] : [`failing ${fails.join(" and ")}`]),
  ].join(", ");
}

/** The run's one question when its workers stop: where each stands, what the run has cost, go on or give up. */
export function stallQuestion(lines, cost) {
  return `Stalled: ${lines.join("; ")}. It has cost ${cost}. Go on, or give up?`;
}
