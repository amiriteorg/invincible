import * as Schema from "effect/Schema";

import { ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";

/**
 * A project's memory: facts, decisions and corrections saved by agents or people, shared by every agent that works in
 * the project (apps/server/src/fork/projectMemory.ts).
 */
export const ProjectMemoryKind = Schema.Literals(["fact", "decision", "correction"]);
export type ProjectMemoryKind = typeof ProjectMemoryKind.Type;

export const ProjectMemoryText = TrimmedNonEmptyString.check(Schema.isMaxLength(1000));

export const ProjectMemoryNote = Schema.Struct({
  id: Schema.String,
  kind: ProjectMemoryKind,
  text: Schema.String,
  at: Schema.String,
  /** The thread an agent saved it from; null when a person saved it. */
  threadId: Schema.NullOr(Schema.String),
  /** A secret was taken out of it. */
  redacted: Schema.Boolean,
});
export type ProjectMemoryNote = typeof ProjectMemoryNote.Type;

export const ProjectMemoryListInput = Schema.Struct({ projectId: ProjectId });
export type ProjectMemoryListInput = typeof ProjectMemoryListInput.Type;

export const ProjectMemoryListResult = Schema.Struct({
  /** Newest first. */
  notes: Schema.Array(ProjectMemoryNote),
  /** How many notes a project keeps before the oldest go. */
  cap: Schema.Number,
});
export type ProjectMemoryListResult = typeof ProjectMemoryListResult.Type;

export const ProjectMemorySaveInput = Schema.Struct({
  projectId: ProjectId,
  /** A note to replace; left out, a new note. */
  id: Schema.optional(TrimmedNonEmptyString),
  kind: ProjectMemoryKind,
  text: ProjectMemoryText,
});
export type ProjectMemorySaveInput = typeof ProjectMemorySaveInput.Type;

export const ProjectMemorySaveResult = Schema.Struct({
  /** Null when the text was mostly a secret, so nothing was kept. */
  note: Schema.NullOr(ProjectMemoryNote),
});
export type ProjectMemorySaveResult = typeof ProjectMemorySaveResult.Type;

export const ProjectMemoryDeleteInput = Schema.Struct({
  projectId: ProjectId,
  id: TrimmedNonEmptyString,
});
export type ProjectMemoryDeleteInput = typeof ProjectMemoryDeleteInput.Type;

export const ProjectMemoryDeleteResult = Schema.Struct({ removed: Schema.Boolean });
export type ProjectMemoryDeleteResult = typeof ProjectMemoryDeleteResult.Type;

export class ProjectMemoryError extends Schema.TaggedError<ProjectMemoryError>()(
  "ProjectMemoryError",
  { message: Schema.String },
) {}
