// Agent profiles: a thread launched with one carries it in its own switches, walled to its MCP servers when it names
// them, and its turns carry the profile's instructions while the profile has them, then the project's memory. The
// Claude adapter's use of them is in claudeMcpWall.adapter.test.ts.
import { assert, describe, it } from "@effect/vitest";
import type { AgentProfile } from "@t3tools/contracts/agentProfiles";
import type { ThreadToolOverrides } from "@t3tools/contracts/agentTools";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as RuntimePolicy from "../orchestration-v2/RuntimePolicy.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as AgentSourceControlEnvironment from "../sourceControl/AgentSourceControlEnvironment.ts";
import * as WorkspaceFolders from "../workspace/WorkspaceFolders.ts";
import {
  launchToolOverrides,
  threadProfileId,
  threadProfileInstructions,
} from "./agentProfiles.ts";
import { applyThreadToolOverrides, isLimitedAtLaunch } from "./botTools.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectMemory from "./projectMemory.ts";

const reviewer: AgentProfile = {
  id: "profile-reviewer",
  name: "Reviewer",
  runtimeMode: "approval-required",
  instructions: "Review only; change nothing.",
};
const walled: AgentProfile = { id: "profile-walled", name: "Docs", mcpServers: ["docs"] };
const server = (enabled: boolean) => ({
  enabled,
  transport: { type: "http" as const, url: "https://mcp.example.com", headers: [] },
});
const settings = {
  agentProfiles: [reviewer, walled],
  mcpServers: { docs: server(true), mail: server(true) },
};

describe("a thread launched with an agent profile", () => {
  it("carries it in its switches, and the profile's instructions while it has them", () => {
    const switches = launchToolOverrides(settings, reviewer.id);
    assert.equal(threadProfileId(switches), reviewer.id);
    assert.isFalse(isLimitedAtLaunch(switches));
    assert.equal(threadProfileInstructions(settings, switches), "Review only; change nothing.");
    const edited = [{ ...reviewer, instructions: "Review twice." }, walled];
    assert.equal(threadProfileInstructions({ agentProfiles: edited }, switches), "Review twice.");
    assert.isUndefined(threadProfileInstructions({ agentProfiles: [walled] }, switches));
    assert.isUndefined(threadProfileInstructions(settings, undefined));
    assert.isUndefined(launchToolOverrides(settings, "profile-deleted"));
  });

  it("naming MCP servers, gets only those, its marker turning on no skill", () => {
    const switches = launchToolOverrides(settings, walled.id);
    assert.isTrue(isLimitedAtLaunch(switches));
    const tools = applyThreadToolOverrides(
      {
        mcpServers: settings.mcpServers,
        disabledSkills: ["lint"],
      },
      switches,
    );
    assert.deepEqual(tools.mcpServers, { docs: server(true), mail: server(false) });
    assert.deepEqual(tools.disabledSkills, ["lint"]);
  });
});

const projectId = ProjectId.make("project:profiled");
const codex = ProviderInstanceId.make("codex");

const layer = RuntimePolicy.layerFromProjectStore.pipe(
  Layer.provide(ServerSettings.layerTest({ agentProfiles: [reviewer] })),
  Layer.provide(AgentSourceControlEnvironment.layerNone),
  Layer.provide(
    Layer.succeed(
      WorkspaceFolders.WorkspaceFolders,
      {} as WorkspaceFolders.WorkspaceFolders["Service"],
    ),
  ),
  Layer.provide(
    Layer.succeed(ProjectStore.ProjectStoreV2, {} as ProjectStore.ProjectStoreV2["Service"]),
  ),
  Layer.provide(
    Layer.succeed(ProviderInstanceRegistry.ProviderInstanceRegistry, {
      getInstance: () =>
        Effect.succeed({
          driverKind: ProviderDriverKind.make("codex"),
          snapshot: { getSnapshot: Effect.succeed({} as ServerProvider) },
        } as ProviderInstance),
      listInstances: Effect.succeed([]),
      listUnavailable: Effect.succeed([]),
      streamChanges: Stream.empty,
      subscribeChanges: Effect.never,
    }),
  ),
);

const resolve = (toolOverrides: ThreadToolOverrides | undefined) =>
  Effect.gen(function* () {
    const policy = yield* RuntimePolicy.RuntimePolicyV2;
    const now = yield* DateTime.now;
    const modelSelection = { instanceId: codex, model: "m" } satisfies ModelSelection;
    const thread = {
      id: ThreadId.make("thread:profiled"),
      projectId,
      providerInstanceId: codex,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      worktreePath: "/work/app",
      createdAt: now,
      updatedAt: now,
      ...(toolOverrides === undefined ? {} : { toolOverrides }),
    } as OrchestrationV2AppThread;
    return yield* policy.resolve({ thread, modelSelection, includeWorkspace: false });
  });

it.layer(layer)("a profiled thread's turns", (it) => {
  it.effect("carry its profile's instructions; a thread without one carries none", () =>
    Effect.gen(function* () {
      const profiled = yield* resolve(launchToolOverrides({ ...settings }, reviewer.id));
      assert.equal(profiled.instructions, "Review only; change nothing.");
      assert.isUndefined((yield* resolve(undefined)).instructions);
    }),
  );
});

const remembering = layer.pipe(
  Layer.provideMerge(ProjectMemory.layer.pipe(Layer.provide(SqlitePersistence.layerMemory))),
);

it.layer(remembering)("a thread in a project with memory", (it) => {
  it.effect("carries the memory after its profile's instructions, or alone without a profile", () =>
    Effect.gen(function* () {
      const memory = yield* ProjectMemory.ProjectMemory;
      yield* memory.save({
        projectId,
        kind: "fact",
        text: "Tests run with vp test run.",
        threadId: null,
      });
      const recalled = ProjectMemory.recallText((yield* memory.list(projectId)).notes)!;
      assert.include(recalled, "- [fact] Tests run with vp test run.");
      const profiled = yield* resolve(launchToolOverrides({ ...settings }, reviewer.id));
      assert.equal(profiled.instructions, `Review only; change nothing.\n\n${recalled}`);
      assert.equal((yield* resolve(undefined)).instructions, recalled);
    }),
  );
});
