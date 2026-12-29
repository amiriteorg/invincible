import { findAgentProfile } from "@t3tools/contracts/agentProfiles";
import type { ThreadToolOverrides } from "@t3tools/contracts/agentTools";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import * as Effect from "effect/Effect";

import { resolveRuntimeMode } from "../mcp/delegatedTaskModes.ts";
import type { StartedModes } from "../mcp/McpToolAccess.ts";
import * as ServerSettings from "../serverSettings.ts";
import { profileToolOverrides } from "./agentProfiles.ts";

interface ProfiledLaunch {
  readonly profile?: string | undefined;
  readonly modelSelection?: ModelSelection | undefined;
  readonly runtimeMode?: RuntimeMode | undefined;
}

type Switches = { readonly toolOverrides?: ThreadToolOverrides };

/**
 * `t3_thread_launch` naming an agent profile: the profile fills the model and mode the call leaves out, never broader
 * than the caller's, and marks the thread's switches with it (and its MCP wall, if it has one).
 */
export const withLaunchProfile = Effect.fn("agentProfileLaunch.withLaunchProfile")(function* <
  P extends ProfiledLaunch,
  A,
  E,
  R,
>(
  params: P,
  modes: StartedModes,
  handle: (
    params: P,
    modes: StartedModes,
    switches: (given: Switches) => Switches,
  ) => Effect.Effect<A, E, R>,
) {
  if (params.profile === undefined) return yield* handle(params, modes, (given) => given);
  const settings = yield* ServerSettings.ServerSettingsService.pipe(
    Effect.flatMap((service) => service.getSettings),
    Effect.tapError((cause) => Effect.logWarning("Agent profiles unreadable", { cause })),
    Effect.mapError(
      () =>
        new OrchestratorMcpFailure({
          code: "orchestration_error",
          message: "Couldn't read this environment's agent profiles. No thread was created.",
        }),
    ),
  );
  const profile = findAgentProfile(settings.agentProfiles, params.profile);
  if (profile === undefined)
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: `No agent profile named "${params.profile}". ${
        settings.agentProfiles.length === 0
          ? "This environment has none."
          : `Profiles: ${settings.agentProfiles.map((candidate) => candidate.name).join(", ")}.`
      } No thread was created.`,
    });
  const runtimeMode =
    params.runtimeMode === undefined && profile.runtimeMode !== undefined
      ? yield* resolveRuntimeMode(modes.runtimeMode, profile.runtimeMode)
      : modes.runtimeMode;
  return yield* handle(
    {
      ...params,
      modelSelection: params.modelSelection ?? profile.modelSelection,
      runtimeMode: params.runtimeMode ?? profile.runtimeMode,
    },
    { ...modes, runtimeMode },
    (given) => ({ toolOverrides: profileToolOverrides(settings, profile, given.toolOverrides) }),
  );
});
