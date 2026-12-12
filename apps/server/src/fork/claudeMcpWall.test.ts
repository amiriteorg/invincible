// A Claude Code thread launched with a narrowed MCP list (toolOverrides.mcpServers) gets a wall: strictMcpConfig drops
// the project's and the user's own MCP config, and a PreToolUse hook denies any MCP tool whose server isn't on the
// list T3 passed. In bypassPermissions, which T3 runs full-access threads in, canUseTool is never consulted; the hook is.
import type { HookCallback, HookInput } from "@anthropic-ai/claude-agent-sdk";
import { ProviderInstanceId, type ModelSelection } from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";

import * as ClaudeAdapterV2 from "../orchestration-v2/Adapters/ClaudeAdapterV2.ts";
import { claudeMcpWall, claudeMcpWallHook } from "./claudeMcpWall.ts";

const call = (
  hook: HookCallback,
  toolName: string,
  server?: { readonly name: string; readonly source: string },
) =>
  hook(
    {
      hook_event_name: "PreToolUse",
      tool_name: toolName,
      tool_input: {},
      tool_use_id: "use-1",
      ...(server === undefined ? {} : { mcp_server: server }),
    } as unknown as HookInput,
    "use-1",
    { signal: new AbortController().signal },
  );

const denied = (output: unknown) =>
  (output as { readonly hookSpecificOutput?: { readonly permissionDecision?: string } })
    .hookSpecificOutput?.permissionDecision === "deny";

describe("the MCP wall's hook", () => {
  // Names as T3 passes them at runtime; nothing here names T3's own server, which the release rebrand renames.
  const hook = claudeMcpWallHook(["github", "orchestration"]);

  it("lets a tool through only when its server is on the wall and came from T3", async () => {
    assert.isFalse(
      denied(await call(hook, "mcp__github__search", { name: "github", source: "dynamic" })),
    );
    assert.isFalse(
      denied(
        await call(hook, "mcp__orchestration__t", { name: "orchestration", source: "dynamic" }),
      ),
    );
    assert.isTrue(denied(await call(hook, "mcp__mail__send", { name: "mail", source: "dynamic" })));
    // A plugin's or the project's own server, even one that shares a wall name, isn't T3's.
    assert.isTrue(
      denied(await call(hook, "mcp__github__search", { name: "github", source: "plugin" })),
    );
    assert.isTrue(
      denied(await call(hook, "mcp__github__search", { name: "github", source: "project" })),
    );
  });

  it("denies an MCP tool it can't place, and leaves other tools alone", async () => {
    assert.isTrue(denied(await call(hook, "mcp__mail__send")));
    assert.isFalse(denied(await call(hook, "mcp__github__search")));
    assert.isTrue(denied(await call(hook, "mcp__")));
    assert.isFalse(denied(await call(hook, "Bash")));
  });

  it("with no wall to read, denies every MCP tool", async () => {
    const empty = claudeMcpWallHook([]);
    assert.isTrue(
      denied(await call(empty, "mcp__github__search", { name: "github", source: "dynamic" })),
    );
    assert.isFalse(denied(await call(empty, "Read")));
  });
});

describe("which Claude threads are walled", () => {
  const passed = { github: {}, orchestration: {} };

  it("any MCP override walls the thread to the servers passed, a single switch-off too", () => {
    // Accepted, safe direction: a per-server switch-off also drops the user's own project and user MCP config.
    assert.deepStrictEqual(claudeMcpWall({ mcpServers: {} }, passed), ["github", "orchestration"]);
    assert.deepStrictEqual(claudeMcpWall({ mcpServers: { mail: false } }, passed), [
      "github",
      "orchestration",
    ]);
    assert.deepStrictEqual(claudeMcpWall({ mcpServers: { mail: false } }, undefined), []);
  });

  it("a thread without an MCP override isn't walled", () => {
    assert.isUndefined(claudeMcpWall(undefined, passed));
    assert.isUndefined(claudeMcpWall({ skills: { review: false } }, passed));
  });
});

describe("a Claude launch's MCP wall", () => {
  const modelSelection = {
    instanceId: ProviderInstanceId.make(ClaudeAdapterV2.CLAUDE_PROVIDER),
    model: "claude-sonnet-4-6",
  } satisfies ModelSelection;
  const options = (mcpWall?: ReadonlyArray<string>) =>
    ClaudeAdapterV2.makeClaudeQueryOptions({
      modelSelection,
      nativeThreadId: "native-wall",
      resume: false,
      cwd: "/workspace",
      permissionMode: "bypassPermissions",
      ...(mcpWall === undefined ? {} : { mcpWall }),
    });

  it("a narrowed launch is strict about MCP config and checks every MCP call", async () => {
    const narrowed = options(["github"]);
    assert.strictEqual(narrowed.strictMcpConfig, true);
    const hooks = narrowed.hooks?.PreToolUse?.flatMap((matcher) => matcher.hooks) ?? [];
    assert.strictEqual(hooks.length, 1);
    assert.isTrue(
      denied(await call(hooks[0]!, "mcp__mail__send", { name: "mail", source: "dynamic" })),
    );
  });

  it("a launch that isn't narrowed loads its MCP config as before", () => {
    const plain = options();
    assert.isUndefined(plain.strictMcpConfig);
    assert.isUndefined(plain.hooks?.PreToolUse);
  });
});
