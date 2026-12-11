import type { ThreadToolOverrides } from "@t3tools/contracts";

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
