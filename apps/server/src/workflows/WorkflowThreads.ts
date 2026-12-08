// An agent's thread as a workflow step reads it: the tokens its turns used, priced as the Usage page prices them.
import {
  type OrchestrationV2ProviderTurn,
  ThreadId,
  type UsageTokenTotals,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as UsageService from "../usage/UsageService.ts";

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

export class WorkflowThreadError extends Schema.TaggedError<WorkflowThreadError>()(
  "WorkflowThreadError",
  { reason: Schema.String },
) {}

export class WorkflowThreads extends Context.Service<
  WorkflowThreads,
  {
    readonly usage: (threadId: string) => Effect.Effect<ThreadUsage, WorkflowThreadError>;
  }
>()("t3/workflows/WorkflowThreads") {}

type Price = (model: string, totals: UsageTokenTotals) => Effect.Effect<number | null>;

/** The turns' tokens added up, each turn's priced by the model it reports. */
export const sumUsage = Effect.fn("WorkflowThreads.sumUsage")(function* (
  turns: ReadonlyArray<OrchestrationV2ProviderTurn>,
  price: Price,
) {
  const usage = {
    turns: turns.length,
    inputTokens: 0,
    cachedInputTokens: 0,
    cacheCreationTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    incompleteTurns: 0,
    pricedUsd: 0,
    unpricedTokens: 0,
  };
  for (const turn of turns) {
    const reported = turn.turnTokenUsage;
    if (reported === undefined || reported.usageStatus !== "complete") usage.incompleteTurns += 1;
    // A local command's counters describe its result, not model work.
    if (reported === undefined || reported.localCommand === true) continue;
    const cached = reported.cachedInputTokens ?? 0;
    const written = reported.cacheCreationTokens ?? 0;
    const totals: UsageTokenTotals = {
      uncachedInputTokens: Math.max(0, (reported.inputTokens ?? 0) - cached - written),
      cachedInputTokens: cached,
      cacheCreationTokens: written,
      outputTokens: reported.outputTokens ?? 0,
      reasoningTokens: reported.reasoningTokens ?? 0,
    };
    usage.inputTokens += totals.uncachedInputTokens;
    usage.cachedInputTokens += cached;
    usage.cacheCreationTokens += written;
    usage.outputTokens += totals.outputTokens;
    usage.reasoningTokens += totals.reasoningTokens;
    const tokens = totals.uncachedInputTokens + cached + written + totals.outputTokens;
    const model = turn.model ?? (reported.models?.length === 1 ? reported.models[0] : undefined);
    const cost = model === undefined ? null : yield* price(model, totals);
    if (cost === null) usage.unpricedTokens += tokens;
    else usage.pricedUsd += cost;
    // Subagents' and compaction's tokens come with no model to price them by.
    if (reported.otherUsage !== undefined) {
      usage.inputTokens += reported.otherUsage.inputTokens;
      usage.outputTokens += reported.otherUsage.outputTokens;
      usage.unpricedTokens += reported.otherUsage.inputTokens + reported.otherUsage.outputTokens;
    }
  }
  const known = usage.incompleteTurns === 0 && usage.unpricedTokens === 0;
  return { ...usage, costUsd: known ? usage.pricedUsd : null } satisfies ThreadUsage;
});

export const make = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const usage = yield* UsageService.UsageService;
  return WorkflowThreads.of({
    usage: Effect.fn("WorkflowThreads.usage")(function* (threadId) {
      const { providerTurns } = yield* threads
        .getThreadRecords(ThreadId.make(threadId), ["providerTurns"])
        .pipe(
          Effect.mapError(
            (error) =>
              new WorkflowThreadError({ reason: `The thread can't be read: ${error.message}` }),
          ),
        );
      return yield* sumUsage(providerTurns, (model, totals) =>
        usage.priceTokens({ model, totals }),
      );
    }),
  });
});

export const layer = Layer.effect(WorkflowThreads, make);

/** For an engine with no threads behind it: every read says so. */
export const unavailable = WorkflowThreads.of({
  usage: Effect.fn("WorkflowThreads.usage")(function* () {
    return yield* new WorkflowThreadError({
      reason: "Threads are not available to workflows on this server.",
    });
  }),
});
