// Writes for the memories Invincible keeps (botMemory.ts, projectMemory.ts): secrets are scanned out before a write, and
// a delete or replace leaves the old text in neither the database file nor its log. A leaf module, so the memories can
// import it without importing each other's services.
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { redactSecrets } from "../../../../fork/workflows/lib/bot.mjs";

/** The text with its secrets redacted; dropped when the secrets are more than half of it. */
export const scan = (text: string) => {
  const { text: kept, redactedChars } = redactSecrets(text);
  return { text: kept, redacted: redactedChars > 0, dropped: redactedChars * 2 > text.length };
};

/**
 * Deletes or replaces with secure_delete on, then checkpoints the WAL, so what's gone is overwritten in the file and its
 * log. `walCleared` is false when a reader still held the log (the checkpoint answered busy): its old pages stay there
 * until the next checkpoint, as SQLite's own runs do.
 */
export const overwriting = Effect.fn("memoryWrites.overwriting")(function* <A, E, R>(
  write: Effect.Effect<A, E, R>,
) {
  const sql = yield* SqlClient.SqlClient;
  // secure_delete is a connection's setting: one write transaction holds the writer for the pragma, the write and its
  // reset, so the write runs on the connection the pragma set, and no other statement runs on it between them.
  const value = yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* sql`PRAGMA secure_delete = ON`;
      return yield* write.pipe(
        Effect.ensuring(sql`PRAGMA secure_delete = OFF`.pipe(Effect.ignore)),
      );
    }),
  );
  const checkpoint = yield* sql<{ readonly busy: number }>`PRAGMA wal_checkpoint(TRUNCATE)`;
  return { value, walCleared: checkpoint[0]?.busy === 0 };
});
