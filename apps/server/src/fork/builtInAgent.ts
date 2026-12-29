/**
 * Invincible-Agent is there from the start, as Codex and Claude are (FORK.md, 11.): each server adds it to its agents
 * once, before its first list of them. Nothing of it is fetched until someone presses Install (invincibleAgentInstall.ts).
 */
import { isManagedDriverAllowed } from "@t3tools/contracts/managedPolicy";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerSettings } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as Settings from "../serverSettings.ts";

export const DRIVER = ProviderDriverKind.make("acpRegistry");
export const AGENT_ID = "invincible-agent";
/** The id Add agent and the first-run page give it. */
const INSTANCE_ID = ProviderInstanceId.make("acpRegistry_invincible_agent");
/** Says it was added once: an owner who removes it keeps it removed. */
const MARKER = "invincible-agent-added";

export const isInvincibleAgent = (
  instance: ServerSettings["providerInstances"][ProviderInstanceId] | undefined,
) => {
  const config = instance?.config as Record<string, unknown> | undefined;
  return instance?.driver === DRIVER && config?.source !== "local" && config?.agentId === AGENT_ID;
};

export const addInvincibleAgent = Effect.fn("BuiltInAgent.addInvincibleAgent")(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const serverSettings = yield* Settings.ServerSettingsService;
  const marker = path.join(stateDir, MARKER);
  if (yield* fileSystem.exists(marker)) return;
  // Asked again at the next start, as a policy can change.
  if (!isManagedDriverAllowed(serverSettings.managedPolicy, DRIVER)) return;
  const { providerInstances } = yield* serverSettings.getSettings;
  if (!Object.values(providerInstances).some(isInvincibleAgent)) {
    yield* serverSettings.updateProviderInstance({
      operation: "create",
      instanceId: INSTANCE_ID,
      instance: {
        driver: DRIVER,
        enabled: true,
        displayName: "Invincible-Agent",
        config: { agentId: AGENT_ID, distribution: "auto" },
      },
    });
  }
  yield* fileSystem.writeFileString(marker, "");
});
