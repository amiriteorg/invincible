import type { AgentProfile } from "@t3tools/contracts/agentProfiles";
import type { ThreadToolOverrides } from "@t3tools/contracts/agentTools";
import type { ServerSettings } from "@t3tools/contracts/settings";

import { narrowed, onlyMcpServers } from "./botTools.ts";

// Like the MCP wall, a thread's profile lives in its own switches under a name no skill can have, so it travels
// with them to every thread that copies them, and an "on" switch for a skill that doesn't exist changes nothing.
const PROFILE = "*profile:";

/** The profile a thread started with, by id, from its switches. */
export function threadProfileId(overrides: ThreadToolOverrides | undefined): string | undefined {
  const key = Object.keys(overrides?.skills ?? {}).find((name) => name.startsWith(PROFILE));
  return key?.slice(PROFILE.length);
}

/** A new thread's switches under a profile: marked with it, and walled to its MCP servers when it names them. */
export function profileToolOverrides(
  settings: Pick<ServerSettings, "mcpServers">,
  profile: AgentProfile,
  caller: ThreadToolOverrides | undefined,
): ThreadToolOverrides {
  const walled =
    profile.mcpServers === undefined
      ? caller
      : narrowed(caller, onlyMcpServers(settings, profile.mcpServers));
  return {
    ...walled,
    skills: { ...walled?.skills, [`${PROFILE}${profile.id}`]: true },
  };
}

/** The instructions a thread carries on each turn: its profile's, while the profile still has them. */
export function threadProfileInstructions(
  settings: Pick<ServerSettings, "agentProfiles">,
  overrides: ThreadToolOverrides | undefined,
): string | undefined {
  const id = threadProfileId(overrides);
  if (id === undefined) return undefined;
  const instructions = settings.agentProfiles.find((profile) => profile.id === id)?.instructions;
  return instructions === undefined || instructions.length === 0 ? undefined : instructions;
}

/** A new thread's switches under the profile with this id, or nothing when there is no such profile. */
export function launchToolOverrides(
  settings: Pick<ServerSettings, "agentProfiles" | "mcpServers">,
  profileId: string,
): ThreadToolOverrides | undefined {
  const profile = settings.agentProfiles.find((candidate) => candidate.id === profileId);
  return profile === undefined ? undefined : profileToolOverrides(settings, profile, undefined);
}
