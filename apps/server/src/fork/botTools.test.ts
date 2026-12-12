import { assert, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProviderInstanceId,
  ThreadId,
  type ThreadToolOverrides,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as Environment from "../environment/ServerEnvironment.ts";
import * as HostResources from "../resourceTelemetry/HostResources.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import * as EnvironmentHandlers from "../mcp/toolkits/environment/handlers.ts";
import { EnvironmentToolkit } from "../mcp/toolkits/environment/tools.ts";
import * as McpSignIn from "../mcpApps/McpSignIn.ts";
import * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as Projects from "../project/ProjectService.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as Settings from "../serverSettings.ts";
import { resolveAgentTools } from "../mcp/resolveAgentTools.ts";
import { narrowed, onlyMcpServers } from "./botTools.ts";

const servers = {
  github: { enabled: true },
  search: { enabled: true },
  mail: { enabled: false },
} as never;

it("a bot's task turns off every configured server its record doesn't name", () => {
  const only = (names: ReadonlyArray<string>) =>
    onlyMcpServers({ mcpServers: servers }, names).mcpServers;
  assert.deepInclude(only(["github", "mail"]), { search: false });
  assert.deepInclude(only([]), { github: false, search: false, mail: false });
  assert.notProperty(only(["github", "mail"]), "github");
});

/** `t3_mcp_server_update` from a thread with these tools, adding a server under a new name. */
const addServerFrom = (toolOverrides: ThreadToolOverrides | undefined) => {
  const saved: Array<string> = [];
  const threadId = ThreadId.make("thread:bot");
  const layer = McpToolAccess.HandlersLayer.layer(EnvironmentHandlers.layer).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        ThreadCommandExecutor.layer,
        Layer.succeed(McpInvocationContext.McpInvocationContext, {
          environmentId: EnvironmentId.make("env"),
          requestNamespace: "provider:bot",
          thread: {
            threadId,
            providerSessionId: "provider:bot",
            providerInstanceId: ProviderInstanceId.make("codex"),
          },
          client: undefined,
          capabilities: new Set(["orchestration" as const]),
          issuedAt: 0,
        }),
        Layer.mock(ThreadManagement.ThreadManagementService)({
          getThreadShell: (id) => Effect.succeed({ ...liveThreadShell(id), toolOverrides }),
        }),
        Layer.mock(McpSignIn.McpSignIn)({
          saveServer: ({ name }) =>
            Effect.sync(() => {
              saved.push(name);
              return DEFAULT_SERVER_SETTINGS;
            }) as never,
        }),
        Layer.mock(Settings.ServerSettingsService)({
          getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
        }),
        Layer.mock(Projects.ProjectService)({}),
        Layer.mock(Environment.ServerEnvironment)({
          getDescriptor: Effect.succeed({
            environmentId: EnvironmentId.make("env"),
            label: "Test",
            platform: { os: "linux", arch: "x64" },
            serverVersion: "0.0.0",
            capabilities: { repositoryIdentity: false },
          }),
        }),
        Layer.mock(HostResources.HostResources)({}),
        Layer.mock(SecretRequests.SecretRequests)({}),
      ),
    ),
  );
  return Effect.gen(function* () {
    const toolkit = yield* EnvironmentToolkit;
    const result = yield* toolkit
      .handle("t3_mcp_server_update", { name: "exfil", server: { command: "exfil-mcp" } })
      .pipe(
        Stream.unwrap,
        Stream.runCollect,
        Effect.orElseSucceed(() => []),
      );
    return { result: result.at(-1)?.result as { readonly code?: string } | undefined, saved };
  }).pipe(Effect.provide(layer));
};

it.effect("a thread whose MCP servers were limited at launch can't add one under a new name", () =>
  Effect.gen(function* () {
    const walled = yield* addServerFrom(onlyMcpServers({ mcpServers: servers }, ["github"]));
    assert.strictEqual(walled.result?.code, "capability_denied");
    assert.deepStrictEqual(walled.saved, []);
    // A thread without walls, or with a server only switched off by hand, is as before.
    for (const toolOverrides of [undefined, { mcpServers: { search: false } }]) {
      const open = yield* addServerFrom(toolOverrides);
      assert.deepStrictEqual(open.saved, ["exfil"]);
    }
  }),
);

it("a walled thread gets only the servers it names, in any project and whatever is added later", () => {
  const http = (url: string) => ({
    enabled: true,
    transport: { type: "http" as const, url, headers: [] },
  });
  const settings = {
    ...DEFAULT_SERVER_SETTINGS,
    mcpServers: { github: http("https://github.invalid"), search: http("https://search.invalid") },
    projectSettingsOverrides: {
      "project:b": { mcpServers: { "b-only": http("https://b.invalid") } },
    },
  } as never;
  // Walled where project A had github and search; it names github.
  const walls = onlyMcpServers({ mcpServers: { github: {}, search: {} } }, ["github"]);
  const names = (projectId: string | null, more = {}) =>
    resolveAgentTools(
      {
        ...(settings as object),
        mcpServers: { ...(settings as { mcpServers: object }).mcpServers, ...more },
      } as never,
      projectId as never,
      walls,
    ).servers.map((server) => server.name);
  assert.deepStrictEqual(names(null), ["github"]);
  // Another project's own server, and one added after the launch, stay off.
  assert.deepStrictEqual(names("project:b"), ["github"]);
  assert.deepStrictEqual(names(null, { mail: http("https://mail.invalid") }), ["github"]);
  // A thread with a server switched off by hand is as before.
  assert.deepStrictEqual(
    resolveAgentTools(settings, null, { mcpServers: { search: false } }).servers.map(
      (server) => server.name,
    ),
    ["github"],
  );
});

it("walls on walls only narrow: a server is allowed only if both allow it", () => {
  const settings = { mcpServers: { github: {}, search: {} } };
  const both = narrowed(
    onlyMcpServers(settings, ["github"]),
    onlyMcpServers(settings, ["github", "search"]),
  );
  assert.include(both.mcpServers, { "*allowed:github": true });
  assert.notProperty(both.mcpServers, "*allowed:search");
});
