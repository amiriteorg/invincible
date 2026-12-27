// What a plan would do on these machines: what starts together, where, and what holds the rest back. It works on what
// it is given, reserves nothing and starts nothing, and never says that a step would go well (fork/adr/0012).
import { FIELDS } from "../workflows/lib/evidence.mjs";
import { normalPlan } from "./plan.mjs";
import { onOneLine } from "./receipt.mjs";

const { ID, listOf, matching, oneOf, record, whole } = FIELDS;
// Too short and too plain to pass for a line of the preview, as a digest would where a terminal wraps.
const REASON = matching(
  /^(?=.{1,40}$)[a-z0-9]+(?:[ -][a-z0-9]+)*$/u,
  "a reason of a few plain words",
);
const MACHINES = listOf(
  record({
    id: ID,
    pool: ID,
    places: whole(0, 64),
    ready: oneOf([true, false]),
    // Why it isn't ready, to follow "it is": draining, asleep.
    reason: (value, at) => (value === null ? [] : REASON(value, at)),
  }),
);

export function inventoryProblems(machines) {
  const problems = MACHINES(machines, "inventory").map(onOneLine);
  if (problems.length > 0) return problems;
  const ids = machines.map((machine) => machine.id);
  return machines.flatMap(({ id, ready, reason }, index) => [
    ...(ids.indexOf(id) === index ? [] : [`machine ${id} is there twice`]),
    ...(ready && reason !== null ? [`machine ${id} is ready, but gives a reason`] : []),
    ...(!ready && reason === null ? [`machine ${id} isn't ready, but gives no reason`] : []),
  ]);
}

const total = (machines) => machines.reduce((sum, machine) => sum + machine.places, 0);
const counted = (count, what) => `${count} ${what}${count === 1 ? "" : "s"}`;
const listed = (names) =>
  names.length < 2 ? names.join() : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
const have = (names) => `${listed(names)} ${names.length === 1 ? "has" : "have"}`;

/** Why no machine of a pool can take a node at all, or null when one can. */
function shut(pool, machines) {
  if (machines.length === 0) return `no machine is in ${pool}`;
  if (total(machines) === 0) return `no machine in ${pool} has a place`;
  if (machines.some((machine) => machine.ready && machine.places > 0)) return null;
  const why = machines.map(({ id, ready, reason }) =>
    ready ? `${id} has no place` : `${id} is ${reason}`,
  );
  return `no machine in ${pool} can take it: ${why.join(", ")}`;
}

/** Where a node starts beside those that have, `machine` null for one that needs no guest, or why it waits. */
function place({ kind, pool }, started, { limits, inPool }) {
  if (pool === undefined) return { machine: null };
  const names = (fits) => started.filter(fits).map((one) => one.node.id);
  const writers = names((one) => one.node.kind === "patch");
  if (kind === "patch" && writers.length >= limits.maxWriters) {
    return {
      why: `waits to write: maxWriters is ${limits.maxWriters}, and ${have(writers)} started`,
    };
  }
  const free = inPool(pool).find(
    ({ id, ready, places }) => ready && names((one) => one.machine === id).length < places,
  );
  if (free === undefined) {
    const here = names((one) => one.node.pool === pool);
    const others = inPool(pool).some((one) => !one.ready && one.places > 0);
    const all = others
      ? "every one that is ready"
      : (["the only one", "both"][here.length - 1] ?? `all ${here.length}`);
    return { why: `waits for a place in ${pool}: ${have(here)} ${all}` };
  }
  const guests = names((one) => one.machine !== null);
  if (guests.length >= limits.maxGuests) {
    return {
      why: `waits for a guest: maxGuests is ${limits.maxGuests}, and ${have(guests)} started`,
    };
  }
  return { machine: free.id };
}

/** One round: of the nodes whose needs are over, those that start now, and why each of the others waits. */
function round(open, given) {
  const started = [];
  const waits = [];
  for (const node of open) {
    const { machine, why } = place(node, started, given);
    if (why === undefined) started.push({ node, machine });
    else waits.push({ node: node.id, why });
  }
  const starts = started.map(({ node, machine }) => ({
    node: node.id,
    machine,
    after: node.needs,
  }));
  return { starts, waits };
}

/**
 * What `plan` would do on the machines of `inventory`. `blocked` says why it can't be started, with the node each reason
 * is about, or null for the plan as a whole. `rounds` are then only how far it could go. A round's steps start once
 * those of the round before are over. It throws for a plan or an inventory that is wrong.
 */
export function schedule(plan, inventory) {
  const problems = inventoryProblems(inventory);
  if (problems.length > 0) throw new Error(problems.join("; "));
  const { limits, nodes } = normalPlan(plan);
  const machines = inventory.toSorted((a, b) => (a.id < b.id ? -1 : 1));
  const inPool = (pool) => machines.filter((machine) => machine.pool === pool);

  const blocked = [];
  const pools = [...new Set(nodes.flatMap((node) => node.pool ?? []))].toSorted();
  const ceiling = total(pools.flatMap(inPool));
  if (pools.length > 0 && limits.maxGuests > ceiling) {
    blocked.push({
      node: null,
      why: `the plan asks for ${counted(limits.maxGuests, "guest")} at once, and ${have(pools)} ${counted(ceiling, "place")}`,
    });
  }
  const cannot = new Set();
  for (const { id, needs, pool } of nodes) {
    const missing = needs.filter((need) => cannot.has(need));
    const why =
      missing.length > 0
        ? `needs ${listed(missing)}, which can't run`
        : pool === undefined
          ? null
          : shut(pool, inPool(pool));
    if (why === null) continue;
    cannot.add(id);
    blocked.push({ node: id, why });
  }

  const rounds = [];
  const over = new Set();
  let left = nodes.filter((node) => !cannot.has(node.id));
  while (left.length > 0) {
    const open = left.filter((node) => node.needs.every((need) => over.has(need)));
    const next = round(open, { limits, inPool });
    rounds.push(next);
    for (const { node } of next.starts) over.add(node);
    left = left.filter((node) => !over.has(node.id));
  }
  return { blocked, rounds };
}
