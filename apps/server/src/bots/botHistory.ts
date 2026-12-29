import type { WorkflowRun } from "../workflows/WorkflowStore.ts";

const SAID_CHARS = 240;

/** The start of an answer as one line of words, for a list: its headings, emphasis and code marks are for its own page. */
function startOf(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const line = value
    .slice(0, SAID_CHARS * 4)
    .replace(/^\s*(?:#{1,6}|[-*>]|\d+\.)\s+/gmu, "")
    .replace(/\*\*|__|`/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
  return line.length > SAID_CHARS ? `${line.slice(0, SAID_CHARS - 1).trimEnd()}…` : line;
}

/** A bot's task as its history lists it (`bots.history`): its result only as far as a list shows it. */
export function listedTask(run: WorkflowRun): WorkflowRun {
  const { result } = run;
  if (typeof result !== "object" || result === null || Array.isArray(result)) return run;
  const { status = null, pr = null, cost = null, answer, reason } = result as Record<string, never>;
  return { ...run, result: { status, pr, cost, answer: startOf(answer), reason: startOf(reason) } };
}
