import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";

// Skills installed once for every agent on a server: copied into each agent's own skills folder
// (apps/server/src/fork/skillInstaller.ts).

/** Where skills come from: a git URL (`ref` a branch or tag) or a folder on the server's machine. */
export const SkillInstallSource = Schema.Struct({
  location: TrimmedNonEmptyString.check(Schema.isMaxLength(2000)),
  ref: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(200))),
  /** A folder inside the source holding the skill or skills, such as `skills/pdf`. */
  subpath: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(500))),
});
export type SkillInstallSource = typeof SkillInstallSource.Type;

/** A skills folder that agents read, and which agents read it. */
export const SkillInstallFolder = Schema.Struct({
  directory: Schema.String,
  agents: Schema.String,
});
export type SkillInstallFolder = typeof SkillInstallFolder.Type;

/**
 * `conflict`: the folder holds a skill of that name that Invincible didn't install, so it was left alone.
 * `missing`: Invincible installed it there, but it's gone or was changed by hand into another skill.
 */
export const SkillInstallFolderState = Schema.Literals(["installed", "missing", "conflict"]);
export type SkillInstallFolderState = typeof SkillInstallFolderState.Type;

export const InstalledSkill = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  source: SkillInstallSource,
  installedAt: Schema.String,
  folders: Schema.Array(
    Schema.Struct({ ...SkillInstallFolder.fields, state: SkillInstallFolderState }),
  ),
});
export type InstalledSkill = typeof InstalledSkill.Type;

export const SkillInstallsListInput = Schema.Struct({});
export const SkillInstallsListResult = Schema.Struct({
  skills: Schema.Array(InstalledSkill),
  /** Every folder an install writes to on this server. */
  folders: Schema.Array(SkillInstallFolder),
});
export type SkillInstallsListResult = typeof SkillInstallsListResult.Type;

export const SkillInstallsInstallInput = SkillInstallSource;
export const SkillInstallsInstallResult = Schema.Struct({ skills: Schema.Array(InstalledSkill) });
export type SkillInstallsInstallResult = typeof SkillInstallsInstallResult.Type;

/** Fetches the skill again from where it came from. */
export const SkillInstallsUpdateInput = Schema.Struct({ name: TrimmedNonEmptyString });
export const SkillInstallsUpdateResult = Schema.Struct({ skill: InstalledSkill });
export type SkillInstallsUpdateResult = typeof SkillInstallsUpdateResult.Type;

export const SkillInstallsRemoveInput = Schema.Struct({ name: TrimmedNonEmptyString });
export const SkillInstallsRemoveResult = Schema.Struct({ removed: Schema.Boolean });
export type SkillInstallsRemoveResult = typeof SkillInstallsRemoveResult.Type;

export class SkillInstallError extends Schema.TaggedError<SkillInstallError>()(
  "SkillInstallError",
  { message: Schema.String },
) {}
