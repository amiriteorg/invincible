// Guard rules: what a command or file write meets, and what a thread's turns run under. Claude checks each call with
// the rules' hook (claudeMcpWall.adapter.test.ts opens one through the adapter); every other agent asks before each
// action instead.
import { assert, describe, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { GuardRule } from "@t3tools/contracts/guardRules";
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
import { commandParts, describeVerdict, judgeCall } from "./guardRules.ts";

const roots = { cwd: "/work/app", extraRoots: ["/work/docs"], home: "/home/ada" };
const rule = (action: GuardRule["action"], on: GuardRule["on"], pattern: string): GuardRule => ({
  action,
  on,
  pattern,
});
const verdict = (rules: ReadonlyArray<GuardRule>, call: Parameters<typeof judgeCall>[1]) =>
  judgeCall(rules, call, roots)?.action;

describe("a command meets a rule", () => {
  const forcePush = [rule("deny", "command", "git push --force")];

  it("from its start, in any part of a shell line", () => {
    assert.equal(verdict(forcePush, { command: "git push --force origin main" }), "deny");
    assert.equal(verdict(forcePush, { command: "git push   --force" }), "deny");
    assert.equal(verdict(forcePush, { command: "npm test && git push --force" }), "deny");
    assert.equal(verdict(forcePush, { command: "echo $(git push --force)" }), "deny");
    assert.equal(verdict(forcePush, { command: "GIT_TRACE=1 sudo git push --force" }), "deny");
    assert.equal(verdict(forcePush, { command: `bash -c "git push --force"` }), "deny");
    assert.equal(verdict(forcePush, { command: "git push origin main" }), undefined);
    assert.equal(verdict(forcePush, { command: "git push --force-with-lease" }), undefined);
    assert.equal(verdict(forcePush, { command: "echo git push --force" }), undefined);
  });

  it("with * for anything, deny over ask, and only command rules", () => {
    const rules = [
      rule("ask", "command", "git push*"),
      rule("deny", "command", "git push *--force*"),
      rule("deny", "write", "git push*"),
    ];
    assert.equal(verdict(rules, { command: "git push origin main" }), "ask");
    assert.equal(verdict(rules, { command: "git push origin main --force" }), "deny");
    assert.deepEqual(commandParts("a | b; c\nd || (e) & `f`"), ["a", "b", "c", "d", "e", "f"]);
  });
});

describe("a file write meets a rule", () => {
  it("by name anywhere, by path from the project, or from / and ~/", () => {
    const rules = [
      rule("deny", "write", ".env*"),
      rule("ask", "write", "src/**/*.sql"),
      rule("deny", "write", "~/.ssh/"),
      rule("deny", "write", "/etc/**"),
    ];
    assert.equal(verdict(rules, { write: "/work/app/.env" }), "deny");
    assert.equal(verdict(rules, { write: "config/.env.local" }), "deny");
    assert.equal(verdict(rules, { write: "/work/app/src/db/schema.sql" }), "ask");
    assert.equal(verdict(rules, { write: "src/up.sql" }), "ask");
    assert.equal(verdict(rules, { write: "/work/app/lib/schema.sql" }), undefined);
    assert.equal(verdict(rules, { write: "~/.ssh/config" }), "deny");
    assert.equal(verdict(rules, { write: "/home/ada/.ssh/id_ed25519" }), "deny");
    assert.equal(verdict(rules, { write: "/etc/hosts" }), "deny");
    assert.equal(verdict(rules, { write: "/work/app/README.md" }), undefined);
    assert.equal(verdict(rules, { command: "cat .env" }), undefined);
  });

  it("outside the project, where the thread's other folders are inside", () => {
    const outside = [rule("deny", "write", "../**")];
    assert.equal(verdict(outside, { write: "/work/other/x.ts" }), "deny");
    assert.equal(verdict(outside, { write: "/tmp/x" }), "deny");
    assert.equal(verdict(outside, { write: "/work/app/x.ts" }), undefined);
    assert.equal(verdict(outside, { write: "/work/docs/guide.md" }), undefined);
    assert.equal(verdict(outside, { write: "/work/app/../app/x.ts" }), undefined);
  });

  it("names the rule and its reason", () => {
    const judged = judgeCall(
      [{ ...rule("deny", "write", ".env"), reason: "Secrets stay out of reach." }],
      { write: ".env" },
      roots,
    );
    assert.equal(
      judged && describeVerdict(judged),
      "Blocked by a guard rule (write `.env`): Secrets stay out of reach.",
    );
  });
});

const projectId = ProjectId.make("project:guarded");
const otherProjectId = ProjectId.make("project:own-rules");
const claude = ProviderInstanceId.make("claudeAgent");
const codex = ProviderInstanceId.make("codex");
const drivers = new Map([
  [claude, ProviderDriverKind.make("claudeAgent")],
  [codex, ProviderDriverKind.make("codex")],
]);
const serverRules = [rule("deny", "command", "git push --force")];

const layer = RuntimePolicy.layerFromProjectStore.pipe(
  Layer.provide(
    ServerSettings.layerTest({
      guardRules: serverRules,
      projectSettingsOverrides: { [otherProjectId]: { guardRules: [] } },
    }),
  ),
  Layer.provide(AgentSourceControlEnvironment.layerNone),
  // A thread in a worktree, resolved without its folders, reads neither.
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
      getInstance: (instanceId) =>
        Effect.succeed({
          driverKind: drivers.get(instanceId)!,
          snapshot: { getSnapshot: Effect.succeed({} as ServerProvider) },
        } as ProviderInstance),
      listInstances: Effect.succeed([]),
      listUnavailable: Effect.succeed([]),
      streamChanges: Stream.empty,
      subscribeChanges: Effect.never,
    }),
  ),
);

const resolve = (instanceId: ProviderInstanceId, project: ProjectId) =>
  Effect.gen(function* () {
    const policy = yield* RuntimePolicy.RuntimePolicyV2;
    const now = yield* DateTime.now;
    const modelSelection = { instanceId, model: "m" } satisfies ModelSelection;
    const thread = {
      id: ThreadId.make("thread:guarded"),
      projectId: project,
      providerInstanceId: instanceId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      worktreePath: "/work/app",
      createdAt: now,
      updatedAt: now,
    } as OrchestrationV2AppThread;
    return yield* policy.resolve({ thread, modelSelection, includeWorkspace: false });
  });

it.layer(layer)("a guarded thread's turns", (it) => {
  it.effect("carry the server's rules; Claude keeps its mode, other agents ask first", () =>
    Effect.gen(function* () {
      const onClaude = yield* resolve(claude, projectId);
      assert.equal(onClaude.runtimeMode, "full-access");
      assert.deepEqual(onClaude.guardRules, serverRules);
      const onCodex = yield* resolve(codex, projectId);
      assert.equal(onCodex.runtimeMode, "approval-required");
      assert.deepEqual(onCodex.guardRules, serverRules);
    }),
  );

  it.effect("a project's own rules replace the server's, none leaving every agent its mode", () =>
    Effect.gen(function* () {
      const onCodex = yield* resolve(codex, otherProjectId);
      assert.equal(onCodex.runtimeMode, "full-access");
      assert.isUndefined(onCodex.guardRules);
    }),
  );
});
