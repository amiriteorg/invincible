import type { HookCallback, HookJSONOutput } from "@anthropic-ai/claude-agent-sdk";
import type { ThreadToolOverrides } from "@t3tools/contracts";

import { isLimitedAtLaunch } from "./botTools.ts";

// Servers given to the query through its `mcpServers` option report these sources; anything else came from config.
const PASSED_BY_T3 = new Set(["dynamic", "sdk"]);

const deny = (reason: string): HookJSONOutput => ({
  hookSpecificOutput: {
    hookEventName: "PreToolUse",
    permissionDecision: "deny",
    permissionDecisionReason: reason,
  },
});

// Built-in tools that reach an MCP server named in their input rather than through an `mcp__*` tool.
const RESOURCE_TOOLS = new Set([
  "ListMcpResourcesTool",
  "ReadMcpResourceTool",
  "ReadMcpResourceDirTool",
]);

/**
 * A PreToolUse hook for a walled thread: an MCP tool runs only when its provenance says T3 passed its server, one of
 * `wall` (the names passed at runtime), and a resource tool only for a server on `wall` it names. The SDK keys trust on
 * `source`, never the name, so a call without provenance is denied; bad input throws, which the matcher blocks.
 */
export function claudeMcpWallHook(wall: ReadonlyArray<string>): HookCallback {
  const allowed = new Set(wall);
  const refuse = deny(
    `This thread's MCP servers are limited to: ${[...allowed].join(", ") || "none"}.`,
  );
  return async (input) => {
    if (input.hook_event_name !== "PreToolUse") return {};
    const tool: string = input.tool_name;
    // Provenance first, whatever the tool's name: a call served by an MCP server is judged by that server alone.
    const provenance = input.mcp_server;
    if (provenance !== undefined) {
      return allowed.has(provenance.name) && PASSED_BY_T3.has(provenance.source) ? {} : refuse;
    }
    if (RESOURCE_TOOLS.has(tool)) {
      const server = (input.tool_input as { readonly server?: unknown } | null)?.server;
      return typeof server === "string" && allowed.has(server) ? {} : refuse;
    }
    return tool.startsWith("mcp__") ? refuse : {};
  };
}

/**
 * The servers a Claude thread is walled to, or undefined when it isn't walled: walled by the launch wall's marker
 * (`isLimitedAtLaunch`), the one definition the fork's other checks use. Plain MCP switches, `{}` included, are no wall.
 */
export function claudeMcpWall(
  toolOverrides: ThreadToolOverrides | undefined,
  passed: Readonly<Record<string, unknown>> | undefined,
): ReadonlyArray<string> | undefined {
  return isLimitedAtLaunch(toolOverrides) ? Object.keys(passed ?? {}) : undefined;
}
