import { OrchestratorMcpFailure, type ThreadToolOverrides } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

/**
 * Marks a thread whose servers were limited at launch. No server can have this name (they start with a letter), so
 * tool resolution skips it; it travels with the switches to the threads that inherit them.
 */
export const LIMITED_AT_LAUNCH = "*limited-at-launch";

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
    mcpServers: {
      ...Object.fromEntries(
        Object.keys(settings.mcpServers)
          .filter((name) => !names.includes(name))
          .map((name) => [name, false]),
      ),
      [LIMITED_AT_LAUNCH]: false,
    },
  };
}

/**
 * A thread whose servers were limited at launch changes no environment settings: adding a server under a new name
 * would give it one its launch never named. A thread with a server switched off by hand is not limited so.
 */
export const refuseLimitedThread = (
  thread: { readonly toolOverrides?: ThreadToolOverrides | undefined } | undefined,
) =>
  thread?.toolOverrides?.mcpServers?.[LIMITED_AT_LAUNCH] === false
    ? Effect.fail(
        new OrchestratorMcpFailure({
          code: "capability_denied",
          message:
            "This thread's MCP servers were limited when it started, so it can't change this environment's settings.",
        }),
      )
    : Effect.void;
