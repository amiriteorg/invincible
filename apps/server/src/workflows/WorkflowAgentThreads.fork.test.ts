// An agent step naming its MCP servers (`mcpServers`) launches its new thread with every other server the project has
// turned off (apps/server/src/fork/botTools.ts); one that names none launches as before.
import { DEFAULT_SERVER_SETTINGS, ProjectId } from "@t3tools/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ThreadIssueService from "../orchestration-v2/ThreadIssueService.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import { LIMITED_AT_LAUNCH } from "../fork/botTools.ts";
import * as WorkflowAgentThreads from "./WorkflowAgentThreads.ts";
import { WorkflowAgents } from "./WorkflowAgents.ts";
import { WorkflowForge, unavailable } from "./WorkflowForge.ts";

const projectId = ProjectId.make("project-1");

it.effect(
  "a launch naming its MCP servers turns the project's others off; one naming none doesn't",
  () =>
    Effect.gen(function* () {
      const launched: Array<Record<string, unknown>> = [];
      const layer = WorkflowAgentThreads.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.mock(ThreadManagement.ThreadManagementService)({}),
            Layer.mock(ThreadLaunch.ThreadLaunchService)({
              launch: (input) =>
                Effect.suspend(() => {
                  launched.push({ ...input });
                  return Effect.die(new Error("not launched: the test reads the launch alone"));
                }),
            }),
            Layer.mock(ProjectService.ProjectService)({
              getByWorkspaceRoot: () => Effect.succeedSome({ id: projectId } as never),
              getById: () => Effect.succeedSome({ id: projectId } as never),
            }),
            Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
            Layer.mock(ServerSettings.ServerSettingsService)({
              getSettings: Effect.succeed({
                ...DEFAULT_SERVER_SETTINGS,
                mcpServers: {
                  github: { enabled: true, transport: { type: "stdio", command: "github-mcp" } },
                  search: { enabled: true, transport: { type: "stdio", command: "search-mcp" } },
                  mail: { enabled: false, transport: { type: "stdio", command: "mail-mcp" } },
                },
              } as never),
            }),
            Layer.mock(ServerEnvironment.ServerEnvironment)({
              getEnvironmentId: Effect.succeed("env-a" as never),
            }),
            Layer.mock(PeerLinks.PeerLinks)({ enabled: Effect.succeed(false) }),
            Layer.mock(PeerMcpClient.PeerMcpClient)({}),
            Layer.succeed(WorkflowForge, unavailable),
            Layer.mock(ThreadIssueService.ThreadIssueService)({}),
            NodeCrypto.layer,
          ),
        ),
      );
      const start = (key: string, mcpServers?: ReadonlyArray<string>) =>
        Effect.flatMap(WorkflowAgents, (agents) =>
          agents
            .start({
              key,
              origin: { runId: "run-1", workflow: "bot", step: "thread" },
              title: "@docs: audit",
              prompt: "Open.",
              outputSchema: undefined,
              model: { instanceId: "claudeAgent", model: "claude-sonnet-4-5" },
              project: "/work/app",
              environment: undefined,
              thread: undefined,
              launch: mcpServers === undefined ? { runtimeMode: "full-access" } : { mcpServers },
            })
            .pipe(Effect.exit),
        );
      yield* Effect.provide(
        Effect.all([start("run-1/thread/0", ["github"]), start("run-1/thread/1")]),
        layer,
      );
      assert.deepStrictEqual(launched[0]?.toolOverrides, {
        mcpServers: {
          search: false,
          mail: false,
          [LIMITED_AT_LAUNCH]: false,
          "*allowed:github": true,
        },
      });
      assert.isFalse("toolOverrides" in (launched[1] ?? {}));
    }),
);
