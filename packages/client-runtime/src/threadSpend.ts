/* oxlint-disable t3code/no-untranslated-copy -- the fork's words, in English until it translates them (FORK.md) */
import type { ThreadUsage, WorkflowRunSpend } from "@t3tools/contracts/threadUsage";

/**
 * A thread's spend as the server priced it (`threads.getUsage`): exact when every turn is complete
 * and priced, else an estimate. Null before any turn or any priced work, so a fresh thread shows nothing. A
 * cheap model's thread costs a fraction of a cent, so below $1 it keeps two significant digits.
 */
export function threadSpend(
  spend: Pick<ThreadUsage, "turns" | "costUsd" | "pricedUsd"> | null,
  locale?: string,
): { readonly text: string; readonly estimate: boolean } | null {
  if (spend === null || spend.turns === 0) return null;
  const estimate = spend.costUsd === null;
  const amount = spend.costUsd ?? spend.pricedUsd;
  if (estimate && amount <= 0) return null;
  const size = Math.abs(amount);
  const maximumFractionDigits =
    size > 0 && size < 1 ? Math.min(20, Math.max(2, 1 - Math.floor(Math.log10(size)))) : 2;
  const text = new Intl.NumberFormat(locale, {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits,
  }).format(amount);
  return { text, estimate };
}

/** "1 turn", "12 turns": the fork's copy is English until it joins the catalogs. */
export function turnCount(turns: number, locale?: string): string {
  return `${turns.toLocaleString(locale)} ${turns === 1 ? "turn" : "turns"}`;
}

const threadCount = (threads: number, locale?: string) =>
  `${threads.toLocaleString(locale)} ${threads === 1 ? "thread" : "threads"}`;

/**
 * A workflow run's spend (`workflows.getSpend`) as one sentence, and the threads it couldn't read. Null when its
 * steps have done no priced work yet.
 */
export function runSpend(
  spend: WorkflowRunSpend | null,
  locale?: string,
): {
  readonly text: string;
  readonly estimate: boolean;
  readonly summary: string;
  readonly unread: string | null;
} | null {
  const spent = spend === null ? null : threadSpend(spend.usage, locale);
  if (spend === null || spent === null) return null;
  return {
    ...spent,
    summary: `${spent.estimate ? "About " : ""}${spent.text} at API list prices across ${threadCount(spend.threads, locale)}, ${turnCount(spend.usage.turns, locale)}`,
    unread:
      spend.unreadThreads === 0
        ? null
        : `${threadCount(spend.unreadThreads, locale)} couldn't be read, so the total is short`,
  };
}
