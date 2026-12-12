import type { HookCallback, HookJSONOutput } from "@anthropic-ai/claude-agent-sdk";
import type { ThreadToolOverrides } from "@t3tools/contracts";

// Servers given to the query through its `mcpServers` option report these sources; anything else came from config.
const PASSED_BY_T3 = new Set(["dynamic", "sdk"]);

const deny = (reason: string): HookJSONOutput => ({
  hookSpecificOutput: {
    hookEventName: "PreToolUse",
    permissionDecision: "deny",
    permissionDecisionReason: reason,
  },
});

/**
 * A PreToolUse hook for a thread launched with a narrowed MCP list: an MCP tool runs only when its server is one of
 * `wall`, the names T3 passed the query at runtime, and T3 passed it. Anything it can't place is denied, and an empty
 * wall denies every MCP tool. In bypassPermissions canUseTool is never consulted, so this is the check that holds.
 */
export function claudeMcpWallHook(wall: ReadonlyArray<string>): HookCallback {
  const allowed = new Set(wall);
  return (input) => {
    if (input.hook_event_name !== "PreToolUse") return Promise.resolve({});
    const server = input.mcp_server;
    if (server === undefined && !input.tool_name.startsWith("mcp__")) return Promise.resolve({});
    // A call without provenance is placed by its `mcp__<server>__<tool>` name, and counts as T3's only by that name.
    const name = server?.name ?? input.tool_name.slice(5, input.tool_name.indexOf("__", 5));
    const fromT3 = server === undefined || PASSED_BY_T3.has(server.source);
    return Promise.resolve(
      name !== "" && allowed.has(name) && fromT3
        ? {}
        : deny(`This thread's MCP servers are limited to: ${[...allowed].join(", ") || "none"}.`),
    );
  };
}

/**
 * The servers a Claude thread is walled to, or undefined when it isn't walled. Any `mcpServers` override walls it, a
 * single per-server switch-off too: accepted, as that drops the user's own MCP config, the safe direction.
 */
export function claudeMcpWall(
  toolOverrides: ThreadToolOverrides | undefined,
  passed: Readonly<Record<string, unknown>> | undefined,
): ReadonlyArray<string> | undefined {
  return toolOverrides?.mcpServers === undefined ? undefined : Object.keys(passed ?? {});
}
