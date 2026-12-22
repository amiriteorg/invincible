// The spec workflow's own logic (spec.ts, CREW.md): the plan a spec becomes, and what each agent is told.
import { fenced } from "./checks.mjs";
import { bullets, criteriaTable, firstLine, READ_ONLY } from "./crew.mjs";

export const MAX_CARDS = 12;

export const specTitle = (spec, plan) => `Spec: ${firstLine(plan?.title ?? spec)}`;

/** What is wrong with a plan, in words the planner can act on; none when it can be built. */
export function planProblems(plan) {
  const problems = [];
  if (plan.cards.length === 0) problems.push("it has no cards");
  if (plan.cards.length > MAX_CARDS) {
    problems.push(`it has ${plan.cards.length} cards; at most ${MAX_CARDS}`);
  }
  if (plan.criteria.length === 0) problems.push("it has no acceptance criteria");
  const ids = plan.criteria.map((one) => one.id);
  for (const id of new Set(ids.filter((one, at) => ids.indexOf(one) !== at))) {
    problems.push(`two criteria have the id ${id}`);
  }
  const covered = new Set(plan.cards.flatMap((card) => card.criteria));
  for (const id of ids) if (!covered.has(id)) problems.push(`no card covers criterion ${id}`);
  for (const id of covered) {
    if (!ids.includes(id)) problems.push(`a card names criterion ${id}, which isn't there`);
  }
  return problems;
}

export function specPlanBrief({ spec }) {
  return [
    "Turn this spec into a plan that other agents will build in this repository. If it is only the path of a file or the link of an issue, read that first.",
    "",
    fenced("spec", spec),
    "",
    "Read the code it touches before you plan. Then return:",
    bullets([
      "`title`: the change in a few words.",
      "`summary`: what will be different for whom, in a few sentences.",
      "`criteria`: what must be true when it is done, each with a short `id` (`c1`, `c2`, …) and a `text` that someone else can check by running or reading something. Cover everything the spec asks for, and nothing it doesn't.",
      `\`cards\`: the work in order, 1 to ${MAX_CARDS}. Each is one commit-sized piece for one agent, which sees the cards before it done but not this conversation: its \`task\` names the files, the behaviour and the tests. \`criteria\` holds the ids it covers. Tests belong in the card whose behaviour they test, so the repository's checks pass after every card. Use as few cards as the work needs; one is fine.`,
      "`assumptions`: what you decided where the spec is silent or contradicts the code. A person reads these before anything is built.",
      "`leftOut`: what someone might expect that this plan won't do.",
    ]),
    READ_ONLY,
  ].join("\n");
}

/** The plan as the person who approves it reads it. */
export function planText(plan) {
  const part = (name, lines) => (lines.length === 0 ? [] : ["", `**${name}**`, "", ...lines]);
  return [
    plan.summary,
    ...part("Done when", [bullets(plan.criteria.map((one) => one.text))]),
    ...part(
      "Assumed",
      [bullets(plan.assumptions)].filter((text) => text !== ""),
    ),
    ...part(
      "Left out",
      [bullets(plan.leftOut)].filter((text) => text !== ""),
    ),
    ...part(
      "Work",
      plan.cards.map((card, index) => `${index + 1}. ${card.title}: ${card.task}`),
    ),
  ].join("\n");
}

export function specReplanBrief({ problems }) {
  return ["The plan can't be built as it is:", bullets(problems), "", "Return it corrected."].join(
    "\n",
  );
}

export function specReviseBrief({ reason }) {
  return [
    "A person read the plan and wants it changed:",
    fenced("changes", reason),
    "",
    "Return the whole plan again with that done. Leave the rest as it is.",
  ].join("\n");
}

export function specCardBrief({ plan, n, branch }) {
  const card = plan.cards[n - 1];
  const total = plan.cards.length;
  const done = plan.cards.slice(0, n - 1).map((one) => one.title);
  const criteria = plan.criteria.filter((one) => card.criteria.includes(one.id));
  return [
    `This is card ${n} of ${total} of "${plan.title}", in this worktree on the branch ${branch}.`,
    ...(done.length === 0
      ? []
      : [`Done and committed by other agents before you: ${done.join("; ")}.`]),
    "",
    card.task.trim(),
    "",
    "It is done when these hold. Another agent verifies them afterwards by running things, not by reading your reply:",
    bullets(criteria.map((one) => one.text)),
    ...(plan.assumptions.length === 0
      ? []
      : ["", "Already decided for this change:", bullets(plan.assumptions)]),
    "",
    `Do this card only${n === total ? "" : "; the rest is for the cards after it"}. Add or change tests with the behaviour. Commit your work; don't push and don't open a pull request.`,
  ].join("\n");
}

/** The whole task, for the verifier. */
export const specTask = (spec, plan) =>
  [spec.trim(), "", `Planned as: ${plan.summary}`, ...plan.assumptions.map((one) => `- ${one}`)]
    .join("\n")
    .trim();

export function specBody(plan, criteria) {
  return [
    plan.summary,
    "",
    "## Verified by a second agent",
    criteriaTable(criteria),
    ...(plan.assumptions.length === 0 ? [] : ["", "## Assumptions", bullets(plan.assumptions)]),
    ...(plan.leftOut.length === 0 ? [] : ["", "## Left out", bullets(plan.leftOut)]),
  ].join("\n");
}
