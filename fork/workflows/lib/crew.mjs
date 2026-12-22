// The logic of what the spec, triage and debate workflows share (crew.ts, CREW.md), apart from the engine so
// `node --test` reaches it.
import { fenced } from "./checks.mjs";

/** `text` as one line of a list or a title, cut short. */
export function firstLine(text, length = 60) {
  const line = text.trim().split("\n")[0].trim();
  return line.length > length ? `${line.slice(0, length - 1)}…` : line;
}

export const bullets = (lines) => lines.map((line) => `- ${line}`).join("\n");

const listed = (criteria) => bullets(criteria.map((one) => `${one.id}: ${one.text}`));

/** Said to every agent that is to read and not write. */
export const READ_ONLY =
  "Change no file in this repository and commit nothing: read, search and run what helps. Anything you change is undone.";

/** Sent once to an agent that ended its turn with changes it didn't commit. */
export function commitBrief() {
  return [
    "This worktree has changes you didn't commit, which nobody after you would see.",
    "Commit the ones that belong to this task and undo the rest. Don't push.",
  ].join("\n");
}

/** What the verifier is told: it judges the commits, never the author's word for them. */
export function verifyBrief({ task, criteria, base, head, command }) {
  return [
    `Another agent did the task below in this worktree, as the commits ${base}..${head}. You verify it; you didn't write it.`,
    "",
    fenced("task", task),
    "",
    "Judge each of these on its own:",
    listed(criteria),
    "",
    "For each, find out by reading the change and by running something that would fail if it weren't so: a test, the program itself, a small script outside the repository. A test that exists isn't proof until you have seen it run and it checks the right thing.",
    ...(command === undefined
      ? []
      : [`\`${command}\` already passed on ${head}, so don't spend time running it whole.`]),
    "You may change files to try something, but commit nothing: the worktree is put back when you end.",
    "",
    "Return every criterion by its id, with `met` and, as `evidence`, what you ran or read and what it showed, in one or two sentences. What you couldn't establish isn't met: say what stopped you. For one that isn't met, say what is wrong and where, exactly enough to fix it.",
  ].join("\n");
}

/**
 * The verifier's answer against the criteria it was given: one it left out, or named twice with different answers,
 * isn't met. `unmet` are ids.
 */
export function unmetOf(criteria, answers) {
  const checked = criteria.map(({ id, text }) => {
    const given = answers.filter((answer) => answer.id === id);
    if (given.length === 0) return { id, text, met: false, evidence: "the verifier didn't say" };
    const against = given.find((answer) => !answer.met) ?? given[0];
    return { id, text, met: against.met, evidence: against.evidence };
  });
  return { criteria: checked, unmet: checked.filter((one) => !one.met).map((one) => one.id) };
}

/** What goes back to the worker when a criterion isn't met. */
export function reworkBrief({ criteria }) {
  return [
    "A second agent verified your work and found these not met:",
    bullets(criteria.map((one) => `${one.id}: ${one.text}\n  Found: ${one.evidence}`)),
    "",
    "Fix each one and commit; don't push. If a finding is wrong, change nothing for it, and add a test or a comment in the code that shows why, so the next verification sees it.",
  ].join("\n");
}

/** The criteria as a pull request's body shows them. */
export function criteriaTable(criteria) {
  const cell = (text) =>
    text
      .replaceAll("|", "\\|")
      .replace(/\s*\n\s*/gu, " ")
      .trim();
  return [
    "| Criterion | Met | Evidence |",
    "| --- | --- | --- |",
    ...criteria.map(
      (one) => `| ${cell(one.text)} | ${one.met ? "yes" : "no"} | ${cell(one.evidence)} |`,
    ),
  ].join("\n");
}
