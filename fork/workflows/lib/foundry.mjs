// Who does what in a contest once agents take part (RESEARCH.md, "Roles"): a model given one role for one run, from a list
// its owner wrote, only when the server can hold it to what the role allows. Plain Node, and nothing here starts an agent.
// The evaluator is the fork's own code (evidence.mjs, ADAPTERS), so it is no role here and no model can be given it.
import { fenced } from "./checks.mjs";
import { CONTESTANTS, digestOf, ENDED, FIELDS } from "./evidence.mjs";

const { ID, listOf, oneOf, record, text, whole } = FIELDS;
const SLOTS = CONTESTANTS.filter((one) => one !== "baseline");

/** What a role may need an agent held to. A brief that asks for it doesn't count. */
export const NEEDS = Object.freeze({
  apart: "it can't reach the evaluator, a held-out answer or the other candidate",
  forgets:
    "no note another agent left reaches it, and it leaves none (a project's memory is shared)",
  reads: "it can change nothing",
  checkout: "it can change its own checkout and nothing else",
});

/** Each role: what it is given, by name, what it is held to, and what it is told. New words take a new version. */
export const ROLES = Object.freeze({
  planner: Object.freeze({
    receives: ["task", "examples", "limits"],
    needs: ["apart", "forgets", "reads"],
    version: 1,
    told: "Plan one change that would do the task below. Change nothing. Give your hypothesis, the effect you predict in numbers, and the case in which it would fail.",
  }),
  implementer: Object.freeze({
    receives: ["task", "plan", "limits"],
    needs: ["apart", "forgets", "checkout"],
    version: 1,
    told: "Carry out the plan below in this checkout, in the files its limits allow, and commit it. Then say which tests you ran and what they showed.",
  }),
  critic: Object.freeze({
    receives: ["task", "patch", "checks"],
    needs: ["apart", "forgets", "reads"],
    version: 1,
    told: "Find an input for which the patch below gives a wrong answer. Change nothing. Give the input, what comes out, what should, and the steps that show it. If you find none, say what you tried. Give no score: you don't decide.",
  }),
});

/**
 * What each agent, by its driver, was shown to hold, as the launch options that hold it to that. None has been: every
 * agent on the server's machine can read what the server's user can, and is given its project's memory. A line goes in
 * with the run that showed it, never from an agent's documentation.
 */
export const HOLDS = Object.freeze({});

const OPTION = record({
  id: text(128),
  value: (value, at) => (typeof value === "boolean" ? [] : text(256)(value, at)),
});
const MODEL = { instanceId: text(256), model: text(256) };
const PROFILE = record({
  id: ID,
  roles: listOf(oneOf(Object.keys(ROLES))),
  model: (value, at) =>
    record(
      value !== null && typeof value === "object" && Object.hasOwn(value, "options")
        ? { ...MODEL, options: listOf(OPTION) }
        : MODEL,
    )(value, at),
  // The most one turn of it may cost, in the budget's smallest unit.
  most: whole(),
});

/** What is wrong with an owner's list of models and the roles each may take, a line each. */
export function profilesProblems(profiles) {
  const problems = listOf(PROFILE)(profiles, "profiles");
  if (problems.length > 0) return problems;
  const ids = profiles.map((one) => one.id);
  return ids
    .filter((id, index) => ids.indexOf(id) !== index)
    .map((id) => `profiles has ${id} twice`);
}

/**
 * How a launch holds an agent of `driver` to all of `needs`: its options, or the first need it doesn't meet. One whose
 * option another need sets otherwise isn't met, as only one of the two would count.
 */
function heldTo(needs, driver, holds) {
  const held = Object.hasOwn(holds, driver) ? holds[driver] : {};
  const launch = {};
  for (const need of needs) {
    if (!Object.hasOwn(held, need)) return { open: need, launch: null };
    for (const [option, value] of Object.entries(held[need])) {
      if (Object.hasOwn(launch, option) && digestOf(launch[option]) !== digestOf(value)) {
        return { open: need, launch: null };
      }
      launch[option] = value;
    }
  }
  return { open: null, launch };
}

/** Why `profile` can't take `role` now, as a word, or null. */
function unfit(profile, { role, agents, left, holds }) {
  if (!profile.roles.includes(role)) return "role_not_allowed";
  const agent = Object.hasOwn(agents, profile.model.instanceId)
    ? agents[profile.model.instanceId]
    : null;
  if (agent === null) return "agent_missing";
  if (!agent.models.includes(profile.model.model)) return "model_missing";
  if (!(profile.most <= left)) return "over_budget";
  const { open } = heldTo(ROLES[role].needs, agent.driver, holds);
  return open === null ? null : `not_held:${open}`;
}

/**
 * The model that takes `role` for candidate `slot` of the run: `wanted`, or the first that fits in the order of their ids.
 * When `wanted` doesn't fit, another takes its place only if `fallback` is true, and the assignment says so. `agents` are
 * the server's now, each `{ driver, models }` by its instance, and `left` the budget. `refused` says why nobody does.
 */
export function assign(ask) {
  const { runId, slot, role, profiles, agents, at, minutes, wanted = null, fallback = false } = ask;
  const { left, holds = HOLDS } = ask;
  const no = (refused) => ({ assignment: null, refused });
  if (!Object.hasOwn(ROLES, role)) return no(`${role} isn't a role a model can take`);
  if (!SLOTS.includes(slot)) return no(`${slot} isn't a candidate`);
  const problems = profilesProblems(profiles);
  if (problems.length > 0) return no(problems.join("; "));
  if (!Number.isSafeInteger(left)) return no("what is left of the budget isn't known");
  const until = [at, minutes].every(Number.isSafeInteger) ? at + minutes * 60_000 : null;
  if (!Number.isSafeInteger(until)) return no("when the role would end isn't known");

  const byId = profiles.toSorted((a, b) => (a.id < b.id ? -1 : 1));
  const first = wanted === null ? [] : byId.filter((one) => one.id === wanted);
  if (wanted !== null && first.length === 0) return no(`${wanted} isn't on the list`);
  const others = wanted === null || fallback ? byId.filter((one) => one.id !== wanted) : [];
  const passed = [];
  for (const profile of [...first, ...others]) {
    const why = unfit(profile, { role, agents, left, holds });
    if (why !== null) {
      passed.push({ profile: profile.id, why });
      continue;
    }
    const { needs, version } = ROLES[role];
    const { launch } = heldTo(needs, agents[profile.model.instanceId].driver, holds);
    return {
      refused: null,
      // A copy, so that nothing done with it, or to the owner's list later, changes the other.
      assignment: structuredClone({
        id: `${runId}/${slot}/${role}`,
        slot,
        role,
        profile: profile.id,
        model: profile.model,
        most: profile.most,
        launch,
        policyDigest: digestOf({ needs, launch }),
        version,
        fallback: wanted === null || profile.id === wanted ? null : passed[0],
        until,
        retired: null,
      }),
    };
  }
  const reasons = passed.map((one) => `${one.profile}: ${one.why}`);
  return no(`nobody can be the ${role}${reasons.map((one) => `; ${one}`).join("")}`);
}

/**
 * What the agent is told. `parts` are `{ name, slot, value }`, `slot` null for what both candidates may see. One that the
 * role isn't given, or that is the other candidate's, is an error and not left out: whoever passed it has it wrong.
 */
export function briefOf(assignment, parts, at) {
  const { role, slot, version } = assignment;
  if (assignment.retired !== null) throw new Error(`${assignment.id} is retired`);
  if (!(Number.isSafeInteger(at) && at < assignment.until))
    throw new Error(`${assignment.id} has expired`);
  const { receives, told, version: now } = ROLES[role];
  if (version !== now) throw new Error(`${assignment.id} was made for other instructions`);
  for (const part of parts) {
    if (!receives.includes(part.name)) throw new Error(`the ${role} isn't given ${part.name}`);
    if (part.slot !== null && part.slot !== slot) {
      throw new Error(`${part.name} is candidate ${part.slot}'s, and ${slot} may not see it`);
    }
  }
  const values = receives.map((name) => {
    const found = parts.filter((part) => part.name === name);
    if (found.length !== 1) throw new Error(`the ${role} needs one ${name}, not ${found.length}`);
    return fenced(name, found[0].value);
  });
  return [told, ...values].join("\n\n");
}

/** The assignments with each ended, as its run ended (`how`). Safe to repeat: the first end stays. */
export function retire(assignments, how, at) {
  if (!ENDED.includes(how)) throw new Error(`${how} isn't how a run ends`);
  return assignments.map((one) => (one.retired === null ? { ...one, retired: { how, at } } : one));
}

/** What a report may say of an assignment: not the owner's name for the agent, nor how it was launched. */
export const provenanceOf = ({ slot, role, profile, model, policyDigest, version, fallback }) => ({
  slot,
  role,
  profile,
  model: model.model,
  policyDigest,
  version,
  fallback,
});
