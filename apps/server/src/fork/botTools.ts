import type { ThreadToolOverrides } from "@t3tools/contracts";

import { enforcesTools, toolsRefusal } from "../../../../fork/workflows/lib/bot.mjs";

/**
 * A thread launched naming the MCP servers it gets: every other server the project has is turned off. One it names
 * follows settings, so a server turned off there stays off. Worked out at launch, from the settings then: a server
 * added to the project later has no entry here and follows its settings.
 */
export function onlyMcpServers(
  settings: { readonly mcpServers: Readonly<Record<string, unknown>> },
  names: ReadonlyArray<string>,
): ThreadToolOverrides {
  return {
    mcpServers: Object.fromEntries(
      Object.keys(settings.mcpServers)
        .filter((name) => !names.includes(name))
        .map((name) => [name, false]),
    ),
  };
}

/**
 * Why a launch naming its MCP servers can't run on this agent, or null when it can: the agent must take its MCP servers
 * from T3 alone (`enforcesTools`), or the narrowed list would be a wall with a hole in it.
 */
export function mcpServersRefusal(
  instanceId: string,
  providers: ReadonlyArray<{ readonly driver: string; readonly instanceId: string }>,
  providerInstances: Readonly<Record<string, { readonly config?: unknown } | undefined>>,
): string | null {
  const provider = providers.find((candidate) => String(candidate.instanceId) === instanceId);
  if (provider === undefined) return `agent "${instanceId}" is not configured on this server`;
  const config = providerInstances[instanceId]?.config as
    | { readonly source?: unknown; readonly agentId?: unknown }
    | undefined;
  const acpAgentId =
    provider.driver === "acpRegistry" &&
    config?.source !== "local" &&
    typeof config?.agentId === "string"
      ? config.agentId.trim() || null
      : null;
  return enforcesTools({ driver: provider.driver, acpAgentId })
    ? null
    : toolsRefusal(
        instanceId,
        String(provider.driver),
        "drop `mcpServers` or run the step on Invincible-Agent",
      );
}
