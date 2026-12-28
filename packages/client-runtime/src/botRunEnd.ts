import type { WorkflowRun } from "@t3tools/contracts";

const ENDS = {
  failed: { word: "Failed", tone: "failed" },
  refused: { word: "Refused", tone: "quiet" },
  stopped: { word: "Stopped", tone: "quiet" },
} as const;

/** How a bot's task went when it ended without its answer: the run itself completes either way. */
export function botRunEnd(run: Pick<WorkflowRun, "workflow" | "status" | "result">) {
  const { workflow, status, result } = run;
  if (workflow !== "bot" || status !== "completed") return null;
  if (typeof result !== "object" || result === null || !("status" in result)) return null;
  const ended = result.status;
  return ended === "failed" || ended === "refused" || ended === "stopped" ? ENDS[ended] : null;
}
