// The machine a linked environment launches on (Bots v2, V2): `t3_thread_launch_scoped` gives the thread only the MCP
// servers it names, worked out from this machine's settings, refuses a name it doesn't have, and refuses everything
// `t3_thread_launch` refuses, the same way, since it is that tool.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProjectId,
  type Project as ProjectRecord,
  ProviderInstanceId,
  type RuntimeMode,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { McpSchema, McpServer } from "effect/ai";

import * as ServerConfig from "../config.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as ThreadImportService from "../orchestration-v2/ThreadImportService.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as HandoffImport from "../peer/handoff/HandoffImport.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProjectCloneTracker from "../project/ProjectCloneTracker.ts";
import * as Project from "../project/ProjectService.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Repositories from "../sourceControl/SourceControlRepositoryService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as LaunchToolScope from "./launchToolScope.ts";

const projectId = ProjectId.make("project:scoped");
const http = { type: "http", url: "https://mcp.invalid", headers: [] } as const;

/** This machine: three servers, one of them off, and a project whose launches are recorded. */
const machine = (launched: Array<ThreadLaunch.ThreadLaunchInput>) =>
  Layer.mergeAll(
    McpHttpServer.layerProjectRegistration,
    McpHttpServer.layerScopedLaunchToolkit,
  ).pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provide(
      Layer.mergeAll(
        ServerSettings.layerTest({
          mcpServers: {
            github: { enabled: true, transport: http },
            // Only this machine has it: the linked environment can't name it to turn it off.
            mail: { enabled: true, transport: http },
            off: { enabled: false, transport: http },
          },
        }),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.succeed([]),
          refreshWorkspaceSnapshot: () => Effect.succeed([]),
        }),
        Layer.mock(ThreadManagement.ThreadManagementService)({
          getThreadShell: () => Effect.succeed(null),
        }),
        Layer.mock(ThreadLaunch.ThreadLaunchService)({
          checkWorktreeBase: () => Effect.void,
          launch: (launch) => {
            launched.push(launch);
            return Effect.succeed({
              threadId: launch.threadId,
              projection: {
                thread: {
                  id: launch.threadId,
                  projectId: launch.projectId,
                  title: launch.title,
                  modelSelection: launch.modelSelection,
                },
                runs: [],
              },
              resumed: false,
            } as unknown as ThreadLaunch.ThreadLaunchResult);
          },
        }),
        Layer.mock(Project.ProjectService)({
          getById: (id) =>
            Effect.succeed(
              id === projectId
                ? Option.some({ id, workspaceRoot: "/projects/scoped" } as unknown as ProjectRecord)
                : Option.none(),
            ),
          workspaceScanDirectory: Effect.succeed,
        }),
        Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
          namedProjectsRoot: "/projects",
          isScratchProject: () => Effect.succeed(false),
        }),
        Layer.mock(PeerForwarding.PeerForwarding)({}),
        Layer.mock(ThreadImportService.ThreadImportService)({}),
        Layer.mock(HandoffImport.HandoffImport)({}),
        Layer.mock(ProjectCloneTracker.ProjectCloneTracker)({}),
        Layer.mock(Repositories.SourceControlRepositoryService)({}),
        DocumentText.layer.pipe(Layer.provideMerge(NodeServices.layer)),
      ).pipe(
        Layer.provideMerge(GitVcsDriver.layer),
        Layer.provideMerge(VcsProcess.layer),
        Layer.provideMerge(
          ServerConfig.layerTest(process.cwd(), { prefix: "t3-scoped-launch-" }).pipe(
            Layer.provide(NodeServices.layer),
          ),
        ),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  );

const caller = (
  access: RuntimeMode | "read-only",
  options: { readonly linked?: boolean; readonly orchestration?: boolean } = {},
): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("env-b"),
  requestNamespace: "client:link-session",
  thread: undefined,
  client: { sessionId: "link-session", label: "env-a", access, linked: options.linked ?? true },
  issuedAt: 0,
  capabilities: new Set(options.orchestration === false ? [] : ["orchestration" as const]),
});

const mcpClient = McpSchema.McpServerClient.of({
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
});

const call = (
  scope: McpInvocationContext.McpInvocationScope,
  name: string,
  args: Record<string, unknown>,
) =>
  McpServer.McpServer.pipe(
    Effect.flatMap((server) => server.callTool({ name, arguments: args })),
    Effect.map((result) => {
      const text = result.content.map((part) => (part.type === "text" ? part.text : "")).join("");
      return result.isError === true
        ? { refused: JSON.parse(text) as { code: string; message: string } }
        : { launched: result.structuredContent };
    }),
    Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
    Effect.provideService(McpSchema.McpServerClient, mcpClient),
  );

const model = { instanceId: ProviderInstanceId.make("claudeAgent"), model: "claude-opus" };
const launch = { projectId, title: "Audit", message: "Audit it.", modelSelection: model };
const scoped = (args: Record<string, unknown>, names: ReadonlyArray<string> = ["github"]) => ({
  launch: args,
  toolScope: { mcpServersOnly: names },
});

it.effect("a server only this machine has stays off; a named one follows its settings", () => {
  const launched: Array<ThreadLaunch.ThreadLaunchInput> = [];
  return Effect.gen(function* () {
    const result = yield* call(
      caller("full-access"),
      LaunchToolScope.SCOPED_LAUNCH_TOOL,
      scoped(launch),
    );
    assert.isDefined(result.launched);
    assert.strictEqual(launched.length, 1);
    assert.deepStrictEqual(launched[0]?.toolOverrides, { mcpServers: { mail: false, off: false } });
    // The thread is stamped with the link, as a launch over a link is.
    assert.strictEqual(launched[0]?.linkOrigin?.sessionId, "link-session");
  }).pipe(Effect.provide(machine(launched)));
});

it.effect("a name this machine doesn't have, or has turned off, refuses the launch", () => {
  const launched: Array<ThreadLaunch.ThreadLaunchInput> = [];
  return Effect.gen(function* () {
    for (const names of [["github", "nope"], ["off"]]) {
      const result = yield* call(
        caller("full-access"),
        LaunchToolScope.SCOPED_LAUNCH_TOOL,
        scoped(launch, names),
      );
      assert.strictEqual(result.refused?.code, "invalid_request");
      assert.include(result.refused?.message, JSON.stringify(names.at(-1)));
    }
    assert.deepStrictEqual(launched, []);
  }).pipe(Effect.provide(machine(launched)));
});

it.effect("whatever t3_thread_launch refuses, the scoped launch refuses the same way", () => {
  const launched: Array<ThreadLaunch.ThreadLaunchInput> = [];
  const cases: ReadonlyArray<{
    readonly why: string;
    readonly scope: McpInvocationContext.McpInvocationScope;
    readonly args: Record<string, unknown>;
  }> = [
    {
      why: "a project this machine doesn't have",
      scope: caller("full-access"),
      args: { ...launch, projectId: ProjectId.make("project:other") },
    },
    {
      why: "a mode above the link's cap",
      scope: caller("auto-accept-edits"),
      args: { ...launch, runtimeMode: "full-access" },
    },
    { why: "a read-only link", scope: caller("read-only"), args: launch },
    {
      why: "a credential that can't control threads",
      scope: caller("full-access", { orchestration: false }),
      args: launch,
    },
    {
      why: "no project named",
      scope: caller("full-access"),
      args: { title: "Audit", message: "Audit it." },
    },
    {
      why: "scratch and a project",
      scope: caller("full-access"),
      args: { ...launch, scratch: true },
    },
    {
      why: "an outputSchema without a message",
      scope: caller("full-access"),
      args: { projectId, title: "Audit", outputSchema: { type: "object" } },
    },
  ];
  return Effect.gen(function* () {
    for (const { why, scope, args } of cases) {
      const plain = yield* call(scope, "t3_thread_launch", args);
      const narrowed = yield* call(scope, LaunchToolScope.SCOPED_LAUNCH_TOOL, scoped(args));
      assert.isDefined(plain.refused, why);
      assert.deepStrictEqual(narrowed.refused, plain.refused, why);
    }
    assert.deepStrictEqual(launched, []);
  }).pipe(Effect.provide(machine(launched)));
});

it.effect("only a link is offered it, and it never passes the names on to another machine", () => {
  const launched: Array<ThreadLaunch.ThreadLaunchInput> = [];
  return Effect.gen(function* () {
    const outside = yield* Effect.flip(
      call(
        caller("full-access", { linked: false }),
        LaunchToolScope.SCOPED_LAUNCH_TOOL,
        scoped(launch),
      ),
    );
    assert.include(outside.message, "not found");
    const onward = yield* call(
      caller("full-access"),
      LaunchToolScope.SCOPED_LAUNCH_TOOL,
      scoped({ ...launch, environmentId: "env-c" }),
    );
    assert.strictEqual(onward.refused?.code, "invalid_request");
    assert.deepStrictEqual(launched, []);
  }).pipe(Effect.provide(machine(launched)));
});
