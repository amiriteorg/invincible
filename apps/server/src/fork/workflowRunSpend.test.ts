import { assert, it } from "@effect/vitest";
import type { ThreadUsage } from "@t3tools/contracts/threadUsage";
import * as Effect from "effect/Effect";

import * as WorkflowRunSpend from "./workflowRunSpend.ts";

const used = (costUsd: number | null, pricedUsd: number): ThreadUsage => ({
  turns: 1,
  inputTokens: 100,
  cachedInputTokens: 0,
  cacheCreationTokens: 0,
  outputTokens: 10,
  reasoningTokens: 0,
  incompleteTurns: 0,
  costUsd,
  pricedUsd,
  unpricedTokens: 0,
});

it.effect("sums each thread once, here and on a linked machine", () =>
  Effect.gen(function* () {
    const asked: Array<string> = [];
    const spend = yield* WorkflowRunSpend.sum(
      [
        { threadId: "a", environmentId: null },
        { threadId: "a", environmentId: null },
        { threadId: null, environmentId: null },
        { threadId: "a", environmentId: "peer" },
      ],
      (threadId, environmentId) => {
        asked.push(`${environmentId}:${threadId}`);
        return Effect.succeedSome(environmentId === null ? used(0.5, 0.5) : used(0.25, 0.25));
      },
    );
    assert.deepStrictEqual(asked, ["null:a", "peer:a"]);
    assert.strictEqual(spend.threads, 2);
    assert.strictEqual(spend.unreadThreads, 0);
    assert.strictEqual(spend.usage.turns, 2);
    assert.strictEqual(spend.usage.costUsd, 0.75);
  }),
);

it.effect("counts a thread it can't read and leaves the total unpriced", () =>
  Effect.gen(function* () {
    const spend = yield* WorkflowRunSpend.sum(
      [
        { threadId: "a", environmentId: null },
        { threadId: "b", environmentId: "gone" },
      ],
      (_threadId, environmentId) =>
        environmentId === null ? Effect.succeedSome(used(0.5, 0.5)) : Effect.succeedNone,
    );
    assert.strictEqual(spend.unreadThreads, 1);
    assert.strictEqual(spend.usage.costUsd, null);
    assert.strictEqual(spend.usage.pricedUsd, 0.5);
  }),
);

it.effect("leaves the total unpriced when one thread's is", () =>
  Effect.gen(function* () {
    const spend = yield* WorkflowRunSpend.sum(
      [
        { threadId: "a", environmentId: null },
        { threadId: "b", environmentId: null },
      ],
      (threadId) => Effect.succeedSome(threadId === "a" ? used(0.5, 0.5) : used(null, 0.1)),
    );
    assert.strictEqual(spend.usage.costUsd, null);
    assert.strictEqual(spend.usage.pricedUsd, 0.6);
  }),
);
