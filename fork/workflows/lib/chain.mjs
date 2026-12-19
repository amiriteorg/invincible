// The chain workflow's own logic (chain.ts, CHAIN.md): cards done one after another, each starting from the last.
import { branchName } from "./loop.mjs";

/** The most cards one chain takes: each is a thread and a worktree, made one after another. */
export const MAX_CARDS = 12;

/** Card `n`'s branch (from 1): the loop's branch for the run, then the card's number. */
export function cardBranch(prefix, runId, n) {
  return `${branchName(prefix ?? "chain", runId)}-${n}`;
}

/** A card's name in lists: its own title, else its task's first line, cut short. */
export function cardTitle(card, n) {
  const named = (card.title ?? "").trim();
  const first = named !== "" ? named : card.task.trim().split("\n")[0].trim();
  return `${n}. ${first.length > 60 ? `${first.slice(0, 59)}…` : first}`;
}

/** The run's name in lists: its first card, and how many there are. */
export function chainTitle(cards) {
  const first = cardTitle(cards[0], 1).replace(/^1\. /u, "");
  return `Chain: ${first}${cards.length > 1 ? ` (+${cards.length - 1})` : ""}`;
}

/**
 * What card `n` of `total` is told. `from` is where its branch starts: `{ base }` for the project's branch, or
 * `{ previous }` for the branch of the card before, which holds every earlier card's commits.
 */
export function cardBrief({ task, n, total, branch, from }) {
  const start =
    from.previous === undefined
      ? `${from.base}`
      : `${from.previous}, the branch of the card before, which holds the earlier cards' commits`;
  return [
    `This is card ${n} of ${total} in a chain. Do this task in this worktree, on the branch ${branch}, which starts from ${start}:`,
    "",
    task.trim(),
    "",
    n === total
      ? "Commit your work as you go. Don't push and don't open a pull request: the chain ends with your branch."
      : "Commit your work as you go. Don't push and don't open a pull request: the next card starts from your last commit.",
  ].join("\n");
}

/** Sent once to a card that ended its turn with changes it didn't commit. */
export function chainCommitBrief() {
  return [
    "Your worktree has changes you didn't commit, which the next card wouldn't see.",
    "Commit the ones that are this card's work and undo the rest; don't push.",
  ].join("\n");
}
