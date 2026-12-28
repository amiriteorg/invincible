// A bot's task on a linked machine (Bots v2, V1): its usage is asked there when that machine says it answers, and
// stays unpriced otherwise, which the bot's day cap still counts as reached (BOTS.md, "Spend").
import {
  EnvironmentId,
  NodeId,
  ProviderThreadId,
  ProviderTurnId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ExecutionEnvironmentCapabilities } from "@t3tools/contracts/environment";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";

import { dayReached } from "../../../../fork/workflows/lib/bot.mjs";
import * as PeerThreadUsage from "../fork/peerThreadUsage.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import * as UsageService from "../usage/UsageService.ts";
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

// The machine the thread is on: `t3_thread_usage` prices its turns there, for a link and no one else.
const served = McpHttpServer.toolkitRegistration(
  PeerThreadUsage.ThreadUsageToolkit,
  PeerThreadUsage.layerHandlers,
).pipe(
  Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
  Layer.provide(
    Layer.mock(ThreadManagement.ThreadManagementService)({
      getThreadShell: (threadId) => Effect.succeed(liveThreadShell(threadId)),
      getProjectThreadRecords: () =>
        Effect.succeed({
          providerThreads: [],
          providerTurns: [
            {
              id: ProviderTurnId.make("turn-1"),
              providerThreadId: ProviderThreadId.make("provider-thread"),
              nodeId: NodeId.make("node"),
              runAttemptId: null,
              nativeTurnRef: null,
              ordinal: 1,
              status: "completed",
              startedAt: null,
              completedAt: null,
              model: "priced",
              turnTokenUsage: {
                usageScope: "main_agent",
                hasSubagents: false,
                usageStatus: "complete",
                inputTokens: 1_000,
                outputTokens: 200,
              },
            },
          ],
        } as never),
    }),
  ),
  // A tenth of a cent a token of input, for the one model priced.
  Layer.provide(
    Layer.mock(UsageService.UsageService)({
      priceTokens: ({ model, totals }) =>
        Effect.succeed(model === "priced" ? totals.uncachedInputTokens / 1_000 : null),
    }),
  ),
);

const caller = (linked: boolean): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("env-b"),
  requestNamespace: "client:session",
  thread: undefined,
  client: { sessionId: "session", label: "env-a", access: "full-access", linked },
  capabilities: new Set(["orchestration"]),
  issuedAt: 0,
});

const callUsage = (scope: McpInvocationContext.McpInvocationScope) =>
  McpServer.McpServer.pipe(
    Effect.flatMap((server) =>
      server.callTool({
        name: PeerThreadUsage.THREAD_USAGE_TOOL,
        arguments: { threadId: ThreadId.make("thread-1") },
      }),
    ),
    Effect.map((result) => ({
      isError: result.isError === true,
      body: JSON.parse(
        result.content.map((part) => (part.type === "text" ? part.text : "")).join(""),
      ),
    })),
    Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
    Effect.provideService(
      McpSchema.McpServerClient,
      McpSchema.McpServerClient.of({
        clientId: 1,
        protocolVersion: "2025-06-18",
        clientCapabilities: {},
        clientInfo: { name: "env-a", version: "1" },
        initializePayload: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "env-a", version: "1" },
        },
        getClient: Effect.die("unused"),
      }),
    ),
  );

it.effect("the thread's machine prices its usage for a link, and offers it to no one else", () =>
  Effect.gen(function* () {
    const linked = yield* callUsage(caller(true));
    assert.isFalse(linked.isError);
    assert.deepStrictEqual(linked.body, { ...SPENT, turns: 1, costUsd: 1, pricedUsd: 1 });
    // Anyone else isn't offered the tool, so a call to it finds none.
    const other = yield* Effect.flip(callUsage(caller(false)));
    assert.include(other.message, "not found");
  }).pipe(Effect.provide(served)),
);

it.effect("a server's capabilities decode with and without `linkThreadUsage`", () =>
  Effect.gen(function* () {
    const decode = Schema.decodeUnknownEffect(ExecutionEnvironmentCapabilities);
    // An older server's, which names no such flag: never asked.
    const older = yield* decode({ repositoryIdentity: true });
    assert.isUndefined(older.linkThreadUsage);
    const newer = yield* decode({ repositoryIdentity: true, linkThreadUsage: true });
    assert.isTrue(newer.linkThreadUsage);
  }),
);
