// An agent step's `mcpServers` (fork/botTools.ts) sets a thread's tools. A thread on a linked machine gets them only
// from a machine that says it applies them (`launchToolScope`): started anywhere else, it would get every MCP server
// the project has there, and an older machine may drop a field it doesn't know, which is never trusted.
import { EnvironmentId } from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as PeerLinks from "../peer/PeerLinks.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import * as WorkflowAgentLinks from "./WorkflowAgentLinks.ts";

/** The other machine, played by the test: what it advertises, and every call made to it. */
const peer = (capabilities: { readonly launchToolScope?: boolean }) => {
  const calls: Array<{ readonly tool: string; readonly arguments: Record<string, unknown> }> = [];
  const answers: Record<string, unknown> = {
    t3_project_list: {
      projects: [{ id: "project-b", workspaceRoot: "/work/app" }],
      nextCursor: null,
    },
    t3_thread_launch_scoped: { threadId: "thread-b", projectId: "project-b", runId: "turn-1" },
  };
  const layer = Layer.merge(
    Layer.succeed(
      PeerMcpClient.PeerMcpClient,
      PeerMcpClient.PeerMcpClient.of({
        call: (input) =>
          Effect.sync(() => {
            calls.push({ tool: input.tool, arguments: input.arguments });
            return answers[input.tool] as never;
          }),
      }),
    ),
    Layer.mock(PeerLinks.PeerLinks)({
      enabled: Effect.succeed(true),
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

const start = (
  layer: Layer.Layer<PeerLinks.PeerLinks | PeerMcpClient.PeerMcpClient>,
  launch: { readonly mcpServers?: ReadonlyArray<string> },
) =>
  Effect.provide(
    Effect.flatMap(WorkflowAgentLinks.make, (links) =>
      links.start(
        {
          key: "run-1/thread/0",
          origin: { runId: "run-1", workflow: "bot", step: "thread" },
          title: "@docs: audit",
          prompt: "Open.",
          outputSchema: undefined,
          model: undefined,
          project: "/work/app",
          environment: "env-b",
          thread: undefined,
          launch,
        },
        "env-b",
        "workflow:k",
        EnvironmentId.make("env-a"),
      ),
    ),
    layer,
  );

it.effect(
  "a launch naming its MCP servers is refused on a linked machine without launchToolScope, and nothing starts there",
  () =>
    Effect.gen(function* () {
      const { calls, layer } = peer({});
      const refused = yield* Effect.flip(start(layer, { mcpServers: ["github"] }));
      assert.include(refused.reason, "mcpServers");
      assert.deepStrictEqual(calls, []);
    }),
);

it.effect(
  "a machine with launchToolScope is asked for the scoped launch alone, with the names to check there",
  () =>
    Effect.gen(function* () {
      const { calls, layer } = peer({ launchToolScope: true });
      const started = yield* start(layer, { mcpServers: ["github"] });
      assert.deepStrictEqual(started, {
        threadId: "thread-b",
        turnId: "turn-1",
        environment: "env-b",
      });
      assert.deepStrictEqual(
        calls.map((call) => call.tool),
        ["t3_project_list", "t3_thread_launch_scoped"],
      );
      const scoped = calls[1]!.arguments as {
        readonly launch: Record<string, unknown>;
        readonly toolScope: unknown;
      };
      assert.deepStrictEqual(scoped.toolScope, { mcpServersOnly: ["github"] });
      assert.strictEqual(scoped.launch.projectId, "project-b");
      assert.strictEqual(scoped.launch.message, "Open.");
    }),
);
