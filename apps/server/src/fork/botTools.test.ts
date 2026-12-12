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
import * as OrchestratorHandlers from "../mcp/toolkits/orchestrator/handlers.ts";
import { OrchestratorToolkit } from "../mcp/toolkits/orchestrator/tools.ts";
import * as ProjectHandlers from "../mcp/toolkits/project/handlers.ts";
import { ProjectToolkit } from "../mcp/toolkits/project/tools.ts";
import * as OrchestratorMcpService from "../mcp/OrchestratorMcpService.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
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

/** The orchestrator's and project's tools, called from a thread with these switches; what reached the services. */
const fromThread = (toolOverrides: ThreadToolOverrides | undefined) => {
  const reached: Array<string> = [];
  const threadId = ThreadId.make("thread:bot");
  const record = (what: string) => () => Effect.sync(() => void reached.push(what)) as never;
  const layer = Layer.mergeAll(
    McpToolAccess.HandlersLayer.layer(OrchestratorHandlers.layer),
    McpToolAccess.HandlersLayer.layer(ProjectHandlers.layer),
  ).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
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
        Layer.mock(OrchestratorMcpService.OrchestratorMcpService)({
          scheduleTask: record("schedule"),
          updateScheduledTask: record("update"),
          delegateTask: record("delegate"),
        }),
        Layer.mock(PeerForwarding.PeerForwarding)({
          call: () =>
            Effect.sync(() => {
              reached.push("forward");
              return { threadId: "thread-there" };
            }) as never,
        }),
      ),
    ),
  );
  const call = (toolkit: "orchestrator" | "project", name: string, args: object) => {
    // Typed as run: the tools declare services these calls never reach, and one reached unprovided dies the test.
    const handled = (toolkit === "orchestrator"
      ? Effect.flatMap(OrchestratorToolkit, (tools) =>
          tools.handle(name as "schedule_task", args as never),
        )
      : Effect.flatMap(ProjectToolkit, (tools) =>
          tools.handle(name as "t3_thread_launch", args as never),
        )) as unknown as Effect.Effect<Stream.Stream<{ readonly result: unknown }, Error>, Error>;
    return handled.pipe(
      Effect.flatMap((stream) => Stream.runCollect(stream)),
      Effect.map(
        (results) => (results.at(-1)?.result as { readonly code?: string } | undefined)?.code,
      ),
      Effect.orElseSucceed(() => undefined),
      Effect.provide(layer),
    );
  };
  return { reached, call };
};

it.effect("a walled thread starts nothing that would run without its wall", () =>
  Effect.gen(function* () {
    const hourly = { prompt: "Check.", schedule: { type: "interval", everyMs: 3_600_000 } };
    const elsewhere = "env-other";
    const walled = fromThread(onlyMcpServers({ mcpServers: servers }, ["github"]));
    const refused = [
      yield* walled.call("orchestrator", "schedule_task", {
        ...hourly,
        bindToCurrentThread: false,
      }),
      yield* walled.call("orchestrator", "schedule_task", {
        scheduledTaskId: "task-1",
        prompt: "Widen.",
      }),
      yield* walled.call("orchestrator", "delegate_task", {
        task: "Go.",
        target: { environmentId: elsewhere },
      }),
      yield* walled.call("project", "t3_thread_launch", {
        title: "Go",
        message: "Go.",
        environmentId: elsewhere,
      }),
    ];
    assert.deepStrictEqual(refused, Array(4).fill("capability_denied"));
    // Work that keeps the wall goes ahead: a task bound to the thread, a child here.
    yield* walled.call("orchestrator", "schedule_task", hourly);
    yield* walled.call("orchestrator", "delegate_task", { task: "Go." });
    assert.deepStrictEqual(walled.reached, ["schedule", "delegate"]);
    // A thread without a wall is as before.
    const open = fromThread(undefined);
    yield* open.call("orchestrator", "schedule_task", { ...hourly, bindToCurrentThread: false });
    yield* open.call("orchestrator", "schedule_task", {
      scheduledTaskId: "task-1",
      prompt: "Widen.",
    });
    yield* open.call("orchestrator", "delegate_task", {
      task: "Go.",
      target: { environmentId: elsewhere },
    });
    yield* open.call("project", "t3_thread_launch", {
      title: "Go",
      message: "Go.",
      environmentId: elsewhere,
    });
    assert.deepStrictEqual(open.reached, ["schedule", "update", "delegate", "forward"]);
  }),
);
