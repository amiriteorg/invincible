import * as Schema from "effect/Schema";

import { ThreadId } from "./baseSchemas.ts";

/** What a thread's turns used, priced as the Usage page prices them. */
export const ThreadUsage = Schema.Struct({
  turns: Schema.Number,
  /** Input tokens, cache reads and cache writes apart from the rest. */
  inputTokens: Schema.Number,
  cachedInputTokens: Schema.Number,
  cacheCreationTokens: Schema.Number,
  /** Output tokens, reasoning among them. */
  outputTokens: Schema.Number,
  reasoningTokens: Schema.Number,
  /** Turns whose tokens the provider gave only in part, or not at all. */
  incompleteTurns: Schema.Number,
  /** What the turns cost, in dollars: null unless every turn is complete and every token priced. */
  costUsd: Schema.NullOr(Schema.Number),
  /** What the priced tokens cost, in dollars: an estimate, not a floor; a long-context tier can overprice it. */
  pricedUsd: Schema.Number,
  /** Tokens nothing prices: a model without a rate, or usage reported with no model. */
  unpricedTokens: Schema.Number,
});
export type ThreadUsage = typeof ThreadUsage.Type;

export const ThreadUsageInput = Schema.Struct({ threadId: ThreadId });
export type ThreadUsageInput = typeof ThreadUsageInput.Type;

export class ThreadUsageReadError extends Schema.TaggedError<ThreadUsageReadError>()(
  "ThreadUsageReadError",
  { message: Schema.String },
) {}

/**
 * What a workflow run's agent steps used: their threads' usage summed, each thread once. A thread this server
 * can't read (a linked machine that doesn't report it, or one out of reach) counts in `unreadThreads` and
 * leaves `usage.costUsd` null.
 */
export const WorkflowRunSpend = Schema.Struct({
  usage: ThreadUsage,
  threads: Schema.Number,
  unreadThreads: Schema.Number,
});
export type WorkflowRunSpend = typeof WorkflowRunSpend.Type;

export const WorkflowRunSpendInput = Schema.Struct({ runId: Schema.String });
export type WorkflowRunSpendInput = typeof WorkflowRunSpendInput.Type;
