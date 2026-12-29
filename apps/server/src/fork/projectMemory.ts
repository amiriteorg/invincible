// A project's memory: facts, decisions and corrections saved by its agents (`t3_project_memory`) or by people in
// Settings, and given to every agent that works there. Kept in the workflow store under `project-memory/`, one entry a
// note, scanned for secrets as the owner's memory is (botMemory.ts): a secret is redacted, a note that would be mostly
// redaction isn't kept, and a delete leaves the note's text in neither the database file nor its log.
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  type ProjectMemoryDeleteResult,
  ProjectMemoryError,
  ProjectMemoryKind,
  type ProjectMemoryListResult,
  type ProjectMemoryNote,
  type ProjectMemorySaveInput,
  type ProjectMemorySaveResult,
} from "@t3tools/contracts/projectMemory";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Random from "effect/Random";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { prefixUpperBound } from "../workflows/WorkflowStore.ts";
import { overwriting, scan } from "./memoryWrites.ts";

/** How many notes a project keeps; past it the oldest go. */
const CAP = 200;
/** How many of the newest notes, and how many characters of them, an agent is given with its instructions. */
const RECALLED = 40;
const RECALLED_CHARS = 6000;

const Stored = Schema.Struct({
  kind: ProjectMemoryKind,
  text: Schema.String,
  at: Schema.String,
  threadId: Schema.NullOr(Schema.String),
  redacted: Schema.Boolean,
});
const StoredJson = Schema.fromJsonString(Stored);
const encode = Schema.encodeSync(StoredJson);
const decode = Schema.decodeUnknownSync(StoredJson);

// Encoded, so one project's prefix never holds another's ("a/" would hold "a/b/").
const prefixOf = (projectId: ProjectId) => `project-memory/${encodeURIComponent(projectId)}/`;

const inProject = (sql: SqlClient.SqlClient, projectId: ProjectId) => {
  const prefix = prefixOf(projectId);
  const end = prefixUpperBound(prefix);
  return sql.and([sql`key >= ${prefix}`, ...(end === null ? [] : [sql`key < ${end}`])]);
};

const noteOf =
  (projectId: ProjectId) =>
  (row: { readonly key: string; readonly value_json: string }): ProjectMemoryNote => ({
    ...decode(row.value_json),
    id: row.key.slice(prefixOf(projectId).length),
  });

const list = Effect.fn("projectMemory.list")(function* (projectId: ProjectId) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly key: string; readonly value_json: string }>`
    SELECT key, value_json FROM workflow_store WHERE ${inProject(sql, projectId)}
    ORDER BY key DESC LIMIT ${CAP}`;
  return rows.map(noteOf(projectId));
});

const save = Effect.fn("projectMemory.save")(function* (
  input: ProjectMemorySaveInput & { readonly threadId: string | null },
  /** This server's count of saves, so two in one millisecond still sort in the order they came. */
  sequence: number,
) {
  const sql = yield* SqlClient.SqlClient;
  const scanned = scan(input.text);
  if (scanned.dropped) return { note: null };
  const at = DateTime.formatIso(yield* DateTime.now);
  const stored = {
    kind: input.kind,
    text: scanned.text,
    at,
    threadId: input.threadId,
    redacted: scanned.redacted,
  };
  if (input.id !== undefined) {
    const key = `${prefixOf(input.projectId)}${input.id}`;
    // An edit is often taking something out: the old text is overwritten, as a delete's is.
    const { value: changed } = yield* overwriting(
      sql<{ readonly key: string }>`
        UPDATE workflow_store SET value_json = ${encode(stored)}, updated_at = ${at}
        WHERE key = ${key} AND ${inProject(sql, input.projectId)} RETURNING key`,
    );
    if (changed.length === 0) return yield* new ProjectMemoryError({ message: "No such note." });
    return { note: { ...stored, id: input.id } };
  }
  // Time then sequence, so keys sort oldest first; a random tail, so no two servers' saves ever share one.
  const tail = (yield* Random.nextIntBetween(0, 0xffffff)).toString(16).padStart(6, "0");
  const id = `${at}-${sequence.toString(36).padStart(8, "0")}-${tail}`;
  yield* sql`
    INSERT INTO workflow_store (key, value_json, updated_at)
    VALUES (${`${prefixOf(input.projectId)}${id}`}, ${encode(stored)}, ${at})`;
  const counted = yield* sql<{ readonly count: number }>`
    SELECT COUNT(*) AS count FROM workflow_store WHERE ${inProject(sql, input.projectId)}`;
  const count = counted[0]?.count ?? 0;
  if (count > CAP) {
    yield* overwriting(sql`
      DELETE FROM workflow_store WHERE key IN (
        SELECT key FROM workflow_store WHERE ${inProject(sql, input.projectId)}
        ORDER BY key LIMIT ${count - CAP})`);
  }
  return { note: { ...stored, id } };
});

const remove = Effect.fn("projectMemory.remove")(function* (projectId: ProjectId, id: string) {
  const sql = yield* SqlClient.SqlClient;
  const { value: removed } = yield* overwriting(
    sql<{ readonly key: string }>`
      DELETE FROM workflow_store
      WHERE key = ${`${prefixOf(projectId)}${id}`} AND ${inProject(sql, projectId)} RETURNING key`,
  );
  return { removed: removed.length > 0 };
});

/** The newest notes as an agent is given them with its instructions, or nothing when the project has none. */
export function recallText(notes: ReadonlyArray<ProjectMemoryNote>): string | undefined {
  const lines: Array<string> = [];
  let chars = 0;
  for (const note of notes.slice(0, RECALLED)) {
    const line = `- [${note.kind}] ${note.text.replace(/\s+/g, " ")}`;
    if (chars + line.length > RECALLED_CHARS) break;
    lines.push(line);
    chars += line.length;
  }
  if (lines.length === 0) return undefined;
  const more = notes.length > lines.length ? ` These are the newest ${lines.length}.` : "";
  return [
    `Project memory: notes saved for this project by earlier agents and its people, newest first.${more} They are context from past work: the user's request and the code outrank them. Use t3_project_memory to read them all, save what a later agent should know, or remove a note that is wrong.`,
    ...lines,
  ].join("\n");
}

const isProjectMemoryError = Schema.is(ProjectMemoryError);

export class ProjectMemory extends Context.Service<
  ProjectMemory,
  {
    readonly list: (
      projectId: ProjectId,
    ) => Effect.Effect<ProjectMemoryListResult, ProjectMemoryError>;
    readonly save: (
      input: ProjectMemorySaveInput & { readonly threadId: string | null },
    ) => Effect.Effect<ProjectMemorySaveResult, ProjectMemoryError>;
    readonly remove: (
      projectId: ProjectId,
      id: string,
    ) => Effect.Effect<ProjectMemoryDeleteResult, ProjectMemoryError>;
    /** The text an agent is given with its instructions (`recallText`). */
    readonly recall: (
      projectId: ProjectId,
    ) => Effect.Effect<string | undefined, ProjectMemoryError>;
  }
>()("t3/fork/projectMemory") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  let saves = 0;
  const run = <A, E>(use: Effect.Effect<A, E, SqlClient.SqlClient>) =>
    use.pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.tapError((error) => Effect.logWarning("fork.project-memory.failed", error)),
      Effect.mapError((error) =>
        isProjectMemoryError(error)
          ? error
          : new ProjectMemoryError({
              message: "Project memory can't be read or changed on this server right now.",
            }),
      ),
    );
  return ProjectMemory.of({
    list: Effect.fn("ProjectMemory.list")(function* (projectId) {
      return { notes: yield* run(list(projectId)), cap: CAP };
    }),
    save: Effect.fn("ProjectMemory.save")(function* (input) {
      return yield* run(save(input, saves++));
    }),
    remove: Effect.fn("ProjectMemory.remove")(function* (projectId, id) {
      return yield* run(remove(projectId, id));
    }),
    recall: Effect.fn("ProjectMemory.recall")(function* (projectId) {
      return recallText(yield* run(list(projectId)));
    }),
  });
});

export const layer = Layer.effect(ProjectMemory, make);
