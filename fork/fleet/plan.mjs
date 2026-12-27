// A plan: the steps a job on several machines would take, as data (fork/adr/0012). Here it is read, put in one order,
// given the digest an approval names, and compared with another. Nothing here starts anything.
import { canonical, digestOf, FIELDS } from "../workflows/lib/evidence.mjs";
import { COMMIT, DIGEST, REPOSITORY } from "./receipt.mjs";

const { ID, listOf, oneOf, record, whole } = FIELDS;
const orNull = (check) => (value, at) => (value === null ? [] : check(value, at));

/** The most a plan may be or ask for. A pool may well have less (schedule.mjs). */
export const LIMITS = Object.freeze({
  bytes: 64 * 1024,
  nodes: 32,
  needs: 64,
  maxWriters: 4,
  maxGuests: 16,
  maxMinutes: 480,
  maxPaidCents: 10_000,
  ttlMinutes: 120,
});

const KIND = oneOf(["brief", "patch", "verify", "preview", "review"]);
const COMMON = { id: ID, kind: KIND, needs: listOf(ID) };
const KINDS = {
  brief: record(COMMON),
  patch: record({ ...COMMON, pool: ID }),
  verify: record({ ...COMMON, pool: ID }),
  preview: record({ ...COMMON, pool: ID, ttlMinutes: whole(1, LIMITS.ttlMinutes) }),
  review: record(COMMON),
};

const repeated = (ids) => [...new Set(ids.filter((id, index) => ids.indexOf(id) !== index))];
const nameOf = (node, index) =>
  ID(node?.id, "").length === 0 ? `node ${node.id}` : `node number ${index + 1}`;
const nodeProblems = (node) => {
  const problems = KIND(node?.kind, "kind");
  return problems.length > 0 ? problems : KINDS[node.kind](node, "");
};

/** The nodes, each after all it needs and otherwise by id, and those left over because they wait for each other. */
function inOrder(nodes) {
  const left = nodes.toSorted((a, b) => (a.id < b.id ? -1 : 1));
  const ordered = [];
  const placed = new Set();
  for (;;) {
    const next = left.findIndex((node) => node.needs.every((id) => placed.has(id)));
    if (next === -1) return { ordered, left };
    const [node] = left.splice(next, 1);
    ordered.push(node);
    placed.add(node.id);
  }
}

/** One circle among nodes that all wait: each needs another of them, so following the needs comes back round. */
function circleIn(waiting) {
  const byId = new Map(waiting.map((node) => [node.id, node]));
  const path = [];
  for (let id = waiting[0].id; ; id = byId.get(id).needs.find((need) => byId.has(need))) {
    if (path.includes(id)) return [...path.slice(path.indexOf(id)), id];
    path.push(id);
  }
}

function nodesProblems(nodes, at) {
  if (!Array.isArray(nodes)) return [`${at} isn't a list`];
  if (nodes.length < 1 || nodes.length > LIMITS.nodes) {
    return [`${at} holds ${nodes.length}, and takes 1 to ${LIMITS.nodes}`];
  }
  const each = nodes.flatMap((node, index) =>
    nodeProblems(node).map((problem) => `${nameOf(node, index)}: ${problem}`),
  );
  if (each.length > 0) return each;
  const needs = nodes.flatMap((node) => node.needs).length;
  if (needs > LIMITS.needs) return [`${at} have ${needs} needs, and take ${LIMITS.needs} at most`];
  const ids = nodes.map((node) => node.id);
  const problems = [
    ...repeated(ids).map((id) => `node ${id} is there twice`),
    ...nodes.flatMap((node) => [
      ...repeated(node.needs).map((id) => `node ${node.id} needs ${id} twice`),
      ...node.needs
        .filter((id) => id === node.id || !ids.includes(id))
        .map(
          (id) => `node ${node.id} needs ${id === node.id ? "itself" : `${id}, which isn't there`}`,
        ),
    ]),
  ];
  if (problems.length > 0) return problems;
  const { left } = inOrder(nodes);
  return left.length === 0
    ? []
    : [`nodes need each other in a circle: ${circleIn(left).join(" needs ")}`];
}

const PLAN = record({
  version: oneOf([1]),
  id: ID,
  // A preview is only looked at, and a fixture's steps are made up (claims.mjs). There is none for real work yet.
  mode: oneOf(["preview", "fixture"]),
  source: record({ repository: REPOSITORY, revision: COMMIT, build: ID, job: whole(1, 1000) }),
  limits: record({
    maxWriters: whole(1, LIMITS.maxWriters),
    maxGuests: whole(1, LIMITS.maxGuests),
    maxMinutes: whole(1, LIMITS.maxMinutes),
    maxPaidCents: whole(0, LIMITS.maxPaidCents),
  }),
  nodes: nodesProblems,
});

/** A problem fit to print: a field's name is whatever a file says, so what nobody could see in it is spelled out. */
export const onOneLine = (problem) => {
  const line = problem.replaceAll(
    /(?! )[\p{C}\p{Z}\p{DI}]/gu,
    (one) => `\\u{${one.codePointAt(0).toString(16)}}`,
  );
  // What is wrong stands at the end, after the name.
  return line.length > 300 ? `${line.slice(0, 200)}...${line.slice(-90)}` : line;
};
const planProblems = (plan) => PLAN(plan, "plan").map(onOneLine);

/**
 * Where a person reading `json` could see another plan than JSON.parse, which keeps the last of a key written twice and
 * rounds a number. As it is JSON, its strings, numbers, brackets, colons and line ends are all there is to look at.
 */
function readsOtherwise(json) {
  const open = [];
  const problems = new Set();
  let line = 1;
  let string = "";
  const say = (problem) => problems.add(onOneLine(`line ${line}: ${problem}`));
  for (const [token] of json.matchAll(
    /"[^"\\]*(?:\\.[^"\\]*)*"|-?\d[^\s,\]}]*|\r\n|[{}[\]:\r\n]/gu,
  )) {
    if (token === "\n" || token === "\r\n") line += 1;
    else if (token === "\r") say("a carriage return lets what follows cover what came before");
    else if (token === "{" || token === "[") open.push(new Set());
    else if (token === "}" || token === "]") open.pop();
    else if (token === ":") {
      const key = JSON.parse(string);
      if (open.at(-1).has(key)) say(`${key} is written twice`);
      open.at(-1).add(key);
    } else if (token.startsWith('"')) string = token;
    else if (!/^(?:0|[1-9]\d*)$/u.test(token)) say(`${token} isn't a plain whole number`);
  }
  return [...problems];
}

/** The plan `json` says, or null and what is wrong with it, a line each. */
export function readPlan(json) {
  const refused = (problems) => ({ plan: null, problems });
  if (typeof json !== "string") return refused(["the plan isn't text"]);
  if (Buffer.byteLength(json) > LIMITS.bytes) {
    return refused([`the plan is over ${LIMITS.bytes / 1024} KiB`]);
  }
  let plan;
  try {
    plan = JSON.parse(json);
  } catch (error) {
    return refused([onOneLine(`the plan isn't JSON: ${error.message}`)]);
  }
  const problems = [...readsOtherwise(json), ...planProblems(plan)];
  return problems.length > 0 ? refused(problems) : { plan, problems };
}

/** The plan with its nodes and their needs in one order, whatever order they were written in. It throws for a bad one. */
export function normalPlan(plan) {
  const problems = planProblems(plan);
  if (problems.length > 0) throw new Error(problems.join("; "));
  const nodes = inOrder(plan.nodes).ordered.map((node) => ({
    ...node,
    needs: node.needs.toSorted(),
  }));
  return { ...plan, nodes };
}

const BOUND = record({
  targetRepository: orNull(REPOSITORY),
  targetSha: orNull(COMMIT),
  // The work package's digest: what the job is, word for word.
  workDigest: orNull(DIGEST),
  policy: orNull(ID),
  // The machines allowed, by name. What they are doing has no field, as it changes while an approval stands.
  machines: orNull((value, at) => {
    const problems = listOf(ID)(value, at);
    if (problems.length > 0) return problems;
    return repeated(value).map((id) => `${at}: ${id} is there twice`);
  }),
  toolchainDigest: orNull(DIGEST),
});
/** What a plan is bound to while none of it is known, as when it is only looked at. */
export const UNBOUND = Object.freeze({
  targetRepository: null,
  targetSha: null,
  workDigest: null,
  policy: null,
  machines: null,
  toolchainDigest: null,
});

/** The digest an approval names: the plan and what it is bound to. It throws for either being wrong. */
export function planDigest(plan, bound) {
  const problems = BOUND(bound, "bound").map(onOneLine);
  if (problems.length > 0) throw new Error(problems.join("; "));
  const machines = bound.machines?.toSorted() ?? null;
  return digestOf({ plan: normalPlan(plan), bound: { ...bound, machines } });
}

const partsOf = (plan) => {
  const { nodes, limits, source, ...rest } = normalPlan(plan);
  return new Map([
    ["plan", rest],
    ["source", source],
    ["limits", limits],
    ...nodes.map((node) => [`node ${node.id}`, node]),
  ]);
};

/**
 * What an edit did to a plan: the parts added and removed, each field changed, and whether its digest did, which ends
 * every approval of the plan before. What a plan is bound to isn't in it: that is for `approvalProblems` to compare.
 */
export function diffPlans(before, after) {
  const [was, now] = [partsOf(before), partsOf(after)];
  const changed = [...now].flatMap(([part, fields]) => {
    const old = was.get(part);
    if (old === undefined) return [];
    return [...new Set([...Object.keys(old), ...Object.keys(fields)])]
      .map((field) => ({ part, field, was: old[field] ?? null, now: fields[field] ?? null }))
      .filter((one) => canonical(one.was) !== canonical(one.now));
  });
  return {
    added: [...now.keys()].filter((part) => !was.has(part)),
    removed: [...was.keys()].filter((part) => !now.has(part)),
    changed,
    digestChanged: planDigest(before, UNBOUND) !== planDigest(after, UNBOUND),
  };
}

const APPROVAL = record({ actor: ID, digest: DIGEST, expiresAt: whole() });
/** Why an approval doesn't cover the plan with this digest now, a line each; none for one that does. */
export function approvalProblems(approval, { digest, now }) {
  const problems = APPROVAL(approval, "approval").map(onOneLine);
  if (problems.length > 0) return problems;
  return [
    ...(approval.digest === digest ? [] : ["the approval is for another plan"]),
    // `null < 1` holds, so a time that isn't a number has to be past it.
    ...(Number.isFinite(now) && now < approval.expiresAt ? [] : ["the approval has run out"]),
  ];
}
