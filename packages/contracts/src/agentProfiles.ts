import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString, TrimmedString } from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";
import { RuntimeMode } from "./providerPolicy.ts";

/**
 * A named way to start a thread: its agent and model, permission mode, the only MCP servers it
 * gets, and instructions it carries on every turn. A field left out keeps the default.
 */
export const AgentProfile = Schema.Struct({
  id: TrimmedNonEmptyString.check(Schema.isMaxLength(100)),
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(80)),
  modelSelection: Schema.optionalKey(ModelSelection),
  runtimeMode: Schema.optionalKey(RuntimeMode),
  mcpServers: Schema.optionalKey(
    Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(200))).check(
      Schema.isMaxLength(100),
    ),
  ),
  instructions: Schema.optionalKey(TrimmedString.check(Schema.isMaxLength(20_000))),
});
export type AgentProfile = typeof AgentProfile.Type;

export const AgentProfiles = Schema.Array(AgentProfile).check(Schema.isMaxLength(50));
export type AgentProfiles = typeof AgentProfiles.Type;

/** The profile a name or id picks: an id first, then a name with case ignored. */
export function findAgentProfile(
  profiles: AgentProfiles,
  idOrName: string,
): AgentProfile | undefined {
  const wanted = idOrName.trim();
  return (
    profiles.find((profile) => profile.id === wanted) ??
    profiles.find((profile) => profile.name.toLowerCase() === wanted.toLowerCase())
  );
}
