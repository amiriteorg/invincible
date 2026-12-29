import type { WorkflowRun } from "@t3tools/contracts/workflow";

const ENDS = {
  failed: { word: "Failed", tone: "failed" },
  refused: { word: "Refused", tone: "quiet" },
  stopped: { word: "Stopped", tone: "quiet" },
} as const;

type Fields = Readonly<Record<string, unknown>>;
const fieldsOf = (value: unknown): Fields | null =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Fields) : null;
const textOf = (value: unknown) =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : null;
const countOf = (value: unknown) => (typeof value === "number" ? value : 0);
const isEmpty = (value: unknown) => Array.isArray(value) && value.length === 0;

/** How a bot's task went when it ended without its answer: the run itself completes either way. */
export function botRunEnd(run: Pick<WorkflowRun, "workflow" | "status" | "result">) {
  const { workflow, status, result } = run;
  if (workflow !== "bot" || status !== "completed") return null;
  const ended = fieldsOf(result)?.status;
  return ended === "failed" || ended === "refused" || ended === "stopped" ? ENDS[ended] : null;
}

/** The bot whose task a run is; null for any other run. */
export function botOfRun(run: Pick<WorkflowRun, "workflow" | "tags">): string | null {
  if (run.workflow !== "bot") return null;
  return run.tags?.find((tag) => tag.startsWith("bot:"))?.slice("bot:".length) ?? null;
}

/** Whether a run is told by what it came to, its steps a tap away: a bot's, unless it is resumed from its steps. */
export const botRunFoldsSteps = (run: Pick<WorkflowRun, "workflow" | "status">): boolean =>
  run.workflow === "bot" && run.status !== "paused";

/** What a bot's ended task cost, as far as it could be priced; null when it doesn't say. */
export function botRunCost(run: Pick<WorkflowRun, "result">) {
  const cost = fieldsOf(fieldsOf(run.result)?.cost);
  return typeof cost?.pricedUsd === "number"
    ? { pricedUsd: cost.pricedUsd, unpriced: cost.unpriced === true }
    : null;
}

/** A room's run that only passed a message on to its bots, whose own runs tell the rest. */
export function isPassedOn(run: Pick<WorkflowRun, "workflow" | "status" | "result">): boolean {
  if (run.workflow !== "room" || run.status !== "completed") return false;
  const result = fieldsOf(run.result);
  return (
    Array.isArray(result?.started) &&
    result.started.length > 0 &&
    isEmpty(result.stopped) &&
    isEmpty(result.unknown)
  );
}

export interface BotOutcome {
  /** Its answer, or why there is none. */
  readonly said: string | null;
  readonly facts: ReadonlyArray<{
    readonly label: string;
    readonly value: string;
    readonly url: string | null;
  }>;
}

/** What a bot's ended task came to, in words; null for any other run and for a task under way. */
export function botOutcome(
  run: Pick<WorkflowRun, "workflow" | "status" | "result">,
): BotOutcome | null {
  const result = fieldsOf(run.result);
  if (run.workflow !== "bot" || run.status !== "completed" || result === null) return null;
  const pr = textOf(result.pr);
  const branch = textOf(result.branch);
  const handoff = fieldsOf(result.handoff);
  const refused = textOf(handoff?.refused);
  const to = textOf(handoff?.to);
  const memory = fieldsOf(result.memory);
  const added = countOf(memory?.added);
  const forgotten = countOf(memory?.forgotten);
  const kept = [
    ...(added > 0 ? [`${added} ${added === 1 ? "thing" : "things"} remembered`] : []),
    ...(forgotten > 0 ? [`${forgotten} forgotten`] : []),
  ].join(", ");
  const fact = (label: string, value: string | null, url: string | null = null) =>
    value === null || value === "" ? [] : [{ label, value, url }];
  return {
    said: textOf(result.answer) ?? textOf(result.reason),
    facts: [
      ...fact("Pull request", pr, pr !== null && /^https?:\/\//iu.test(pr) ? pr : null),
      ...(pr === null ? fact("Branch", branch) : []),
      ...(refused === null
        ? fact("Handed to", to === null ? null : `@${to}`)
        : fact("Not handed on", refused)),
      ...fact("Memory", kept),
    ],
  };
}
