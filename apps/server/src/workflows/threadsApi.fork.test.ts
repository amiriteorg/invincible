// A bot's task on a linked machine (Bots v2, V1): its usage is asked there when that machine says it answers, and
// stays unpriced otherwise, which the bot's day cap still counts as reached (BOTS.md, "Spend").
import { EnvironmentId } from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { dayReached } from "../../../../fork/workflows/lib/bot.mjs";
import * as PeerThreadUsage from "../fork/peerThreadUsage.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import { threads } from "./threadsApi.ts";
import { type ThreadUsage, WorkflowThreads, unavailable } from "./WorkflowThreads.ts";

const SPENT: ThreadUsage = {
  turns: 2,
  inputTokens: 1_000,
  cachedInputTokens: 0,
  cacheCreationTokens: 0,
  outputTokens: 200,
  reasoningTokens: 0,
  incompleteTurns: 0,
  costUsd: 0.12,
  pricedUsd: 0.12,
  unpricedTokens: 0,
};

/** The other machine, played by the test: what it advertises, and the usage it answers with. */
const peer = (capabilities: { readonly linkThreadUsage?: boolean }) => {
  const calls: Array<{ readonly tool: string; readonly arguments: Record<string, unknown> }> = [];
  const layer = Layer.merge(
    Layer.succeed(
      PeerMcpClient.PeerMcpClient,
      PeerMcpClient.PeerMcpClient.of({
        call: (input) =>
          Effect.sync(() => {
            calls.push({ tool: input.tool, arguments: input.arguments });
            return SPENT as never;
          }),
      }),
    ),
    Layer.mock(PeerLinks.PeerLinks)({
      resolve: (environmentId) =>
        Effect.succeed({
          link: { environmentId } as never,
          url: "http://env-b.invalid",
          token: "test-token-not-real",
          capabilities: { repositoryIdentity: false, ...capabilities },
        }),
    }),
  );
  return { calls, layer };
};

// As bot.ts's countSpent reads a thread: a read that fails is unpriced, never $0.
const UNREAD = { pricedUsd: 0, costUsd: null };
const dayAfter = (usage: { readonly pricedUsd: number; readonly costUsd: number | null }) =>
  dayReached({ pricedUsd: usage.pricedUsd, unpriced: usage.costUsd === null, runs: ["run-1"] }, 5);

const readThere = (layer: Layer.Layer<PeerLinks.PeerLinks | PeerMcpClient.PeerMcpClient>) =>
  Effect.gen(function* () {
    const peerUsage = yield* PeerThreadUsage.makePeerUsage;
    return yield* threads
      .usage({ threadId: "thread-1", environment: EnvironmentId.make("env-b") })
      .pipe(
        Effect.provideService(WorkflowThreads, WorkflowThreads.of({ ...unavailable, peerUsage })),
      );
  }).pipe(Effect.provide(layer));

it.effect("a thread on a linked machine that reports usage is priced there", () =>
  Effect.gen(function* () {
    const { calls, layer } = peer({ linkThreadUsage: true });
    const usage = yield* readThere(layer);
    assert.deepStrictEqual(usage, SPENT);
    assert.deepStrictEqual(calls, [
      { tool: PeerThreadUsage.THREAD_USAGE_TOOL, arguments: { threadId: "thread-1" } },
    ]);
    // Priced and under the day's cap: the next task starts without a spend ask.
    assert.isNull(dayAfter(usage));
  }),
);

it.effect(
  "a linked machine that doesn't advertise it is never asked, and its spend stays unpriced",
  () =>
    Effect.gen(function* () {
      const { calls, layer } = peer({});
      const usage = yield* readThere(layer).pipe(Effect.orElseSucceed(() => UNREAD));
      assert.deepStrictEqual(usage, UNREAD);
      assert.deepStrictEqual(calls, []);
      // Unknown spend reaches the day's cap, so the next task still asks first.
      assert.deepStrictEqual(dayAfter(usage), { spentUsd: 0, dayUsd: 5, unknown: true });
    }),
);
