// What a workflow run has cost (FORK.md): its steps' threads' usage summed, each thread once, a linked machine's
// read from that machine. A thread that can't be read is counted, not guessed at, and leaves the total unpriced.
import type { ThreadUsage, WorkflowRunSpend } from "@t3tools/contracts/threadUsage";
import * as Effect from "effect/Effect";
import type * as Option from "effect/Option";

type Step = { readonly threadId: string | null; readonly environmentId: string | null };

const NONE: ThreadUsage = {
  turns: 0,
  inputTokens: 0,
  cachedInputTokens: 0,
  cacheCreationTokens: 0,
  outputTokens: 0,
  reasoningTokens: 0,
  incompleteTurns: 0,
  costUsd: 0,
  pricedUsd: 0,
  unpricedTokens: 0,
};

const add = (sum: ThreadUsage, next: ThreadUsage): ThreadUsage => ({
  turns: sum.turns + next.turns,
  inputTokens: sum.inputTokens + next.inputTokens,
  cachedInputTokens: sum.cachedInputTokens + next.cachedInputTokens,
  cacheCreationTokens: sum.cacheCreationTokens + next.cacheCreationTokens,
  outputTokens: sum.outputTokens + next.outputTokens,
  reasoningTokens: sum.reasoningTokens + next.reasoningTokens,
  incompleteTurns: sum.incompleteTurns + next.incompleteTurns,
  costUsd: sum.costUsd === null || next.costUsd === null ? null : sum.costUsd + next.costUsd,
  pricedUsd: sum.pricedUsd + next.pricedUsd,
  unpricedTokens: sum.unpricedTokens + next.unpricedTokens,
});

export const sum = Effect.fn("workflowRunSpend.sum")(function* (
  steps: ReadonlyArray<Step>,
  /** None for a thread that can't be read. */
  read: (
    threadId: string,
    environmentId: string | null,
  ) => Effect.Effect<Option.Option<ThreadUsage>>,
) {
  const threads = new Map<string, { threadId: string; environmentId: string | null }>();
  for (const { threadId, environmentId } of steps) {
    if (threadId === null) continue;
    threads.set(`${environmentId ?? ""} ${threadId}`, { threadId, environmentId });
  }
  const reads = yield* Effect.forEach(
    threads.values(),
    ({ threadId, environmentId }) => read(threadId, environmentId),
    { concurrency: 4 },
  );
  let usage = NONE;
  let unreadThreads = 0;
  for (const one of reads) {
    if (one._tag === "Some") usage = add(usage, one.value);
    else unreadThreads += 1;
  }
  if (unreadThreads > 0) usage = { ...usage, costUsd: null };
  return { usage, threads: threads.size, unreadThreads } satisfies WorkflowRunSpend;
});
