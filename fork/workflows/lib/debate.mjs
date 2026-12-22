// The debate workflow's own logic (debate.ts, CREW.md): who sits at the table, what each is told, and when they are done.
import { fenced } from "./checks.mjs";
import { bullets, firstLine, READ_ONLY } from "./crew.mjs";

/** The seats when a run names none: three ways of looking at the same question. */
export const DEFAULT_SEATS = [
  {
    role: "Builder",
    view: "You will have to build and maintain it. Argue for the simplest thing that works, and count the work each option really is.",
  },
  {
    role: "Skeptic",
    view: "You look for how each option fails: security, data loss, cost, load, the day it has to be undone.",
  },
  {
    role: "User",
    view: "You speak for the people who will use it. What do they need, notice and trip over?",
  },
];

export const seatsOf = (seats) => (seats === undefined ? DEFAULT_SEATS : seats);

export const debateTitle = (question) => `Debate: ${firstLine(question)}`;

const asked = (question) => fenced("question", question);

const OPINION = [
  "`position`: what should be done, in one or two sentences. Take one side; `it depends` isn't a position unless you say on what, and which way it falls here.",
  "`reasons`: why, strongest first.",
  "`evidence`: what you read or ran that supports it, naming files, numbers or sources. Leave out what you only assume.",
  "`risks`: what could make this the wrong choice.",
  "`confidence`: `low`, `medium` or `high`.",
];

export function openingBrief({ question, seat, seats }) {
  return [
    `You are one of ${seats} people asked the same question about this repository. You answer alone first; then you will see each other's answers.`,
    "",
    `Your seat: ${seat.role}.${seat.view === undefined ? "" : ` ${seat.view}`}`,
    "",
    asked(question),
    "",
    "Look at the code and whatever else bears on it before you decide.",
    READ_ONLY,
    "",
    "Return:",
    bullets(OPINION),
  ].join("\n");
}

const opinion = (one) =>
  fenced(
    one.role,
    [
      one.position,
      "Reasons:",
      bullets(one.reasons),
      "Evidence:",
      bullets(one.evidence),
      "Risks:",
      bullets(one.risks),
      `Confidence: ${one.confidence}`,
      ...(one.answer ? ["Against the strongest point the other way:", one.answer] : []),
    ].join("\n"),
  );

/** The others' answers, by their seats alone: which model said what would only invite deference. */
export function rebuttalBrief({ others }) {
  return [
    "Here is what the others answered:",
    ...others.map(opinion),
    "",
    "Check the claims that would change your mind, in the code rather than by how well they are put. Change your position when they are right, and keep it when they aren't: agreeing to be agreeable helps nobody.",
    "",
    "Return your answer again as it now stands, with:",
    bullets([
      "`changed`: whether your position is a different one.",
      "`answer`: the strongest point against you, and your answer to it.",
    ]),
  ].join("\n");
}

/** Nobody changed their mind, so another round would only repeat this one. */
export const settled = (opinions) => opinions.every((one) => one.changed !== true);

export function judgeBrief({ question, opinions }) {
  return [
    "These people debated a question about this repository. You took no part. Decide it.",
    "",
    asked(question),
    "",
    "Where each ended up:",
    ...opinions.map(opinion),
    "",
    "Weigh evidence, not votes: one checked fact beats three opinions. Check in the repository any claim the decision rests on. You may decide for something nobody proposed if the evidence points there.",
    READ_ONLY,
    "",
    "Return:",
    bullets([
      "`decision`: what to do, in one or two sentences someone can act on.",
      "`why`: what decided it.",
      "`dissent`: the best argument against it that still stands, and whose it is. An empty string if none does.",
      "`changesIf`: what, if it turned out to be true, would reverse the decision.",
      "`next`: the first steps, in order.",
      "`confidence`: `low`, `medium` or `high`.",
    ]),
  ].join("\n");
}
