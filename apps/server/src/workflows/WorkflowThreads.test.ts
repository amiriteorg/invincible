import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  NodeId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ProviderTurn,
  ProviderThreadId,
  ProviderTurnId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as UsageService from "../usage/UsageService.ts";
import * as WorkflowThreads from "./WorkflowThreads.ts";

let ordinal = 0;
const turn = (over: Partial<OrchestrationV2ProviderTurn>): OrchestrationV2ProviderTurn => {
  ordinal += 1;
  return {
    id: ProviderTurnId.make(`turn-${ordinal}`),
    providerThreadId: ProviderThreadId.make("provider-thread"),
    nodeId: NodeId.make("node"),
    runAttemptId: null,
    nativeTurnRef: null,
    ordinal,
    status: "completed",
    startedAt: null,
    completedAt: null,
    ...over,
  };
};
const used = (
  inputTokens: number,
  outputTokens: number,
  more: Partial<NonNullable<OrchestrationV2ProviderTurn["turnTokenUsage"]>> = {},
) =>
  ({
    usageScope: "main_agent",
    hasSubagents: false,
    usageStatus: "complete",
    inputTokens,
    outputTokens,
    ...more,
  }) as NonNullable<OrchestrationV2ProviderTurn["turnTokenUsage"]>;
// A dollar a token for "priced", nothing listed for the rest.
const price = (model: string, totals: { readonly uncachedInputTokens: number }) =>
  Effect.succeed(model === "priced" ? totals.uncachedInputTokens : null);

it.effect(
  "adds up a thread's turns, prices each by its own model, and counts what nothing prices",
  () =>
    Effect.gen(function* () {
      const usage = yield* WorkflowThreads.sumUsage(
        [
          // Input counts its cache reads and writes; only the rest is priced as input.
          turn({
            model: "priced",
            turnTokenUsage: used(1000, 50, { cachedInputTokens: 200, cacheCreationTokens: 100 }),
          }),
          // The model's only report is the usage's own; one the table lacks leaves its tokens unpriced.
          turn({ turnTokenUsage: used(400, 20, { models: ["unlisted"] }) }),
          // Two models and no root one: no single rate fits.
          turn({ turnTokenUsage: used(10, 1, { models: ["priced", "other"] }) }),
          // Subagents' tokens come with no model.
          turn({
            model: "priced",
            turnTokenUsage: used(5, 2, { otherUsage: { inputTokens: 80, outputTokens: 7 } }),
          }),
          // A local command's counters aren't model work.
          turn({ model: "priced", turnTokenUsage: used(9_999, 9_999, { localCommand: true }) }),
          turn({
            model: "priced",
            turnTokenUsage: {
              usageScope: "main_agent",
              hasSubagents: false,
              usageStatus: "partial",
              outputTokens: 3,
            },
          }),
          turn({ status: "running" }),
        ],
        price,
      );
      assert.deepStrictEqual(usage, {
        turns: 7,
        inputTokens: 700 + 400 + 10 + 5 + 80,
        cachedInputTokens: 200,
        cacheCreationTokens: 100,
        outputTokens: 50 + 20 + 1 + 2 + 7 + 3,
        reasoningTokens: 0,
        incompleteTurns: 2,
        costUsd: null,
        pricedUsd: 700 + 5,
        unpricedTokens: 420 + 11 + 87,
      });
    }),
);

it.effect(
  "never reads usage it couldn't see or price as $0, and keeps what it could price apart",
  () =>
    Effect.gen(function* () {
      const seen = turn({ model: "priced", turnTokenUsage: used(30, 1) });
      const unseen = yield* WorkflowThreads.sumUsage(
        [
          turn({
            model: "priced",
            turnTokenUsage: {
              usageScope: "main_agent",
              hasSubagents: false,
              usageStatus: "unavailable",
            },
          }),
          turn({ model: "priced" }),
        ],
        price,
      );
      assert.include(unseen, { incompleteTurns: 2, costUsd: null, pricedUsd: 0 });
      const partly = yield* WorkflowThreads.sumUsage(
        [seen, turn({ model: "priced", turnTokenUsage: used(12, 1, { usageStatus: "partial" }) })],
        price,
      );
      assert.include(partly, { incompleteTurns: 1, costUsd: null, pricedUsd: 42 });
      const unpriced = yield* WorkflowThreads.sumUsage(
        [seen, turn({ model: "unlisted", turnTokenUsage: used(5, 1) })],
        price,
      );
      assert.include(unpriced, { incompleteTurns: 0, costUsd: null, pricedUsd: 30 });
      const whole = yield* WorkflowThreads.sumUsage([seen], price);
      assert.include(whole, { costUsd: 30, pricedUsd: 30 });
    }),
);

it.effect("reads a thread's turns through the server, and says so when it can't", () =>
  Effect.gen(function* () {
    const service = yield* WorkflowThreads.make;
    const usage = yield* service.usage("thread-1");
    assert.strictEqual(usage.costUsd, 2);
    const missing = yield* Effect.flip(service.usage("gone"));
    assert.include(missing.reason, "The thread can't be read");
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Layer.mock(ThreadManagement.ThreadManagementService)({
          getThreadRecords: (threadId: string) =>
            threadId === "thread-1"
              ? Effect.succeed({
                  providerTurns: [turn({ model: "priced", turnTokenUsage: used(2, 1) })],
                } as never)
              : Effect.fail(new Error("no such thread") as never),
        }),
        Layer.mock(UsageService.UsageService)({
          priceTokens: ({ model, totals }) =>
            Effect.succeed(model === "priced" ? totals.uncachedInputTokens : null),
        }),
        Layer.mock(EventSink.EventSinkV2)({}),
        NodeCrypto.layer,
      ),
    ),
  ),
);

it.effect(
  "posts run-less user and assistant messages idempotently via EventSink without starting turns",
  () =>
    Effect.gen(function* () {
      const written: Array<ReadonlyArray<OrchestrationV2DomainEvent>> = [];
      const storedMessageIds = new Set<string>();
      const service = yield* WorkflowThreads.make.pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.mock(ThreadManagement.ThreadManagementService)({
              getThreadShell: (threadId: string) =>
                Effect.succeed(
                  threadId === "room-1"
                    ? ({ id: threadId, deletedAt: null } as never)
                    : threadId === "deleted-room"
                      ? ({ id: threadId, deletedAt: "2026-12-09T00:00:00.000Z" } as never)
                      : null,
                ),
              getMessagesById: (_threadId, ids) =>
                Effect.succeed(
                  new Map(
                    ids.filter((id) => storedMessageIds.has(id)).map((id) => [id, { id } as never]),
                  ),
                ),
            }),
            Layer.mock(UsageService.UsageService)({}),
            Layer.mock(EventSink.EventSinkV2)({
              write: (input) =>
                Effect.gen(function* () {
                  if (input.onlyIf !== undefined && !(yield* input.onlyIf)) {
                    return [];
                  }
                  written.push(input.events);
                  for (const event of input.events) {
                    if (event.type === "message.updated") storedMessageIds.add(event.payload.id);
                  }
                  return [];
                }),
            }),
            NodeCrypto.layer,
          ),
        ),
      );

      yield* service.post({
        threadId: "room-1",
        key: "room-run-1/owner",
        text: "@docs check setup",
        role: "user",
      });
      // Re-posting the same key is a no-op (deterministic idempotency on retry).
      yield* service.post({
        threadId: "room-1",
        key: "room-run-1/owner",
        text: "@docs check setup",
        role: "user",
      });
      yield* service.post({
        threadId: "room-1",
        key: "bot-run-1/report",
        text: "[bot report] @docs: Looks good. · /workflows?run=bot-run-1",
        role: "assistant",
      });

      assert.strictEqual(written.length, 2);
      const [ownerBatch, reportBatch] = written;
      assert.strictEqual(ownerBatch?.[0]?.type, "message.updated");
      assert.strictEqual(ownerBatch?.[1]?.type, "turn-item.updated");
      if (ownerBatch?.[0]?.type === "message.updated") {
        assert.strictEqual(ownerBatch[0].payload.role, "user");
        assert.strictEqual(ownerBatch[0].payload.createdBy, "user");
        assert.strictEqual(ownerBatch[0].payload.runId, null);
        assert.strictEqual(ownerBatch[0].payload.text, "@docs check setup");
      }
      if (ownerBatch?.[1]?.type === "turn-item.updated") {
        assert.strictEqual(ownerBatch[1].payload.type, "user_message");
        assert.strictEqual(ownerBatch[1].payload.runId, null);
      }
      if (reportBatch?.[0]?.type === "message.updated") {
        assert.strictEqual(reportBatch[0].payload.role, "assistant");
        assert.strictEqual(reportBatch[0].payload.createdBy, "agent");
        assert.strictEqual(reportBatch[0].payload.runId, null);
        assert.include(reportBatch[0].payload.text, "[bot report] @docs:");
      }
      if (reportBatch?.[1]?.type === "turn-item.updated") {
        assert.strictEqual(reportBatch[1].payload.type, "assistant_message");
        assert.strictEqual(reportBatch[1].payload.runId, null);
      }

      const missing = yield* Effect.flip(
        service.post({ threadId: "gone", key: "k", text: "hi", role: "assistant" }),
      );
      assert.include(missing.reason, "no longer exists");
      const deleted = yield* Effect.flip(
        service.post({ threadId: "deleted-room", key: "k", text: "hi", role: "assistant" }),
      );
      assert.include(deleted.reason, "no longer exists");
      const blank = yield* Effect.flip(
        service.post({ threadId: "room-1", key: "k", text: "   ", role: "assistant" }),
      );
      assert.include(blank.reason, "empty");
    }),
);
