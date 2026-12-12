// @effect-diagnostics nodeBuiltinImport:off -- every wall check reads the host's managed MCP config without a service.
import * as NodeFS from "node:fs";
import type { HookCallback, HookJSONOutput } from "@anthropic-ai/claude-agent-sdk";
import type { ThreadToolOverrides } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";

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

// Upstream's paths, as ClaudeHome.ts's hasClaudeManagedMcpConfig reads them.
const managedMcpConfigPath = (platform: string) =>
  platform === "darwin"
    ? "/Library/Application Support/ClaudeCode/managed-mcp.json"
    : platform === "win32"
      ? "C:\\Program Files\\ClaudeCode\\managed-mcp.json"
      : "/etc/claude-code/managed-mcp.json";

/** Whether a managed MCP config is at `path`: only a path that's shown missing isn't, so one it can't read is. */
export function managedMcpConfigAt(path: string): boolean {
  try {
    NodeFS.statSync(path);
    return true;
  } catch (error) {
    const code = (error as { readonly code?: unknown }).code;
    return code !== "ENOENT" && code !== "ENOTDIR";
  }
}

/**
 * Reads whether this server's host has administrator-managed Claude MCP config, which makes Claude reject the strict
 * MCP config a wall needs: there, Claude holds no wall (`enforcesTools`). A function, so every check reads the host
 * again (one stat) and a config added later counts; read on the server's own host, never a client's.
 */
export const ClaudeManagedMcpConfig = Context.Reference<() => boolean>(
  "t3/fork/claudeMcpWall/ManagedMcpConfig",
  {
    defaultValue: () => () =>
      managedMcpConfigAt(managedMcpConfigPath(HostProcess.Platform.defaultValue())),
  },
);
