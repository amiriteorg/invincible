import type { VcsStatusResult } from "@t3tools/contracts/git";

import type { EnvironmentThreadShell } from "./state/models.ts";

/**
 * The lines a thread's worktree changed: against its base branch when that differs, else its
 * uncommitted work, as the web's Changes row reads them. Null until its status is read.
 */
export function attemptChanges(
  status: Pick<VcsStatusResult, "branchChanges" | "workingTree"> | null,
): { readonly insertions: number; readonly deletions: number } | null {
  if (status === null) return null;
  const branch = status.branchChanges;
  const tree = status.workingTree;
  const selected =
    branch && (branch.insertions > 0 || branch.deletions > 0)
      ? branch
      : tree.insertions > 0 || tree.deletions > 0
        ? tree
        : (branch ?? tree);
  return { insertions: selected.insertions, deletions: selected.deletions };
}

/** How long a thread's latest run took, or null while it runs or before it starts. */
export function lastRunMs(thread: Pick<EnvironmentThreadShell, "latestRun">): number | null {
  const run = thread.latestRun;
  if (run?.startedAt == null || run.completedAt == null) return null;
  const ms = Date.parse(run.completedAt) - Date.parse(run.startedAt);
  return Number.isFinite(ms) ? Math.max(0, ms) : null;
}
