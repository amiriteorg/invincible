// A project's memory: notes kept per project, newest first, with secrets redacted, and given to agents as a short
// block after their instructions (RuntimePolicy's use of it is in agentProfiles.test.ts).
import { assert, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ProjectMemoryNote } from "@t3tools/contracts/projectMemory";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectMemory from "./projectMemory.ts";

// A fake token, joined at run time so the repository's secret scan sees no token-shaped literal.
const TOKEN = ["ghp", "abcdefghijklmnopqrstuvwxyz0123456789"].join("_");
const app = ProjectId.make("app");
// A prefix of another project's id: its notes must stay its own.
const appSub = ProjectId.make("app/sub");

const withMemory = <A, E>(use: Effect.Effect<A, E, ProjectMemory.ProjectMemory>) =>
  use.pipe(Effect.provide(ProjectMemory.layer.pipe(Layer.provide(SqlitePersistence.layerMemory))));

it.effect("keeps each project's notes apart, newest first, with secrets taken out", () =>
  withMemory(
    Effect.gen(function* () {
      const memory = yield* ProjectMemory.ProjectMemory;
      const first = yield* memory.save({
        projectId: app,
        kind: "fact",
        text: "Tests run with vp test run.",
        threadId: "thread-1",
      });
      const second = yield* memory.save({
        projectId: app,
        kind: "decision",
        text: `Deploys go through the release workflow on main, which reads ${TOKEN} from the vault; never deploy by hand from a laptop.`,
        threadId: null,
      });
      yield* memory.save({
        projectId: appSub,
        kind: "fact",
        text: "Its own note.",
        threadId: null,
      });
      const dropped = yield* memory.save({
        projectId: app,
        kind: "fact",
        text: TOKEN,
        threadId: null,
      });
      assert.isNull(dropped.note);

      const { notes } = yield* memory.list(app);
      assert.deepEqual(
        notes.map((note) => note.id),
        [second.note!.id, first.note!.id],
      );
      assert.notInclude(notes[0]!.text, TOKEN);
      assert.isTrue(notes[0]!.redacted);
      assert.equal(notes[1]!.threadId, "thread-1");
      assert.deepEqual(
        (yield* memory.list(appSub)).notes.map((note) => note.text),
        ["Its own note."],
      );
    }),
  ),
);

it.effect(
  "an edit replaces its note in place; a removed note is gone; an unknown id is refused",
  () =>
    withMemory(
      Effect.gen(function* () {
        const memory = yield* ProjectMemory.ProjectMemory;
        const { note } = yield* memory.save({
          projectId: app,
          kind: "fact",
          text: "The API listens on 3000.",
          threadId: null,
        });
        yield* memory.save({
          projectId: app,
          id: note!.id,
          kind: "correction",
          text: "The API listens on 3773.",
          threadId: "thread-2",
        });
        const [edited] = (yield* memory.list(app)).notes;
        assert.deepInclude(edited, {
          id: note!.id,
          kind: "correction",
          text: "The API listens on 3773.",
        });

        const refused = yield* memory
          .save({
            projectId: appSub,
            id: note!.id,
            kind: "fact",
            text: "Elsewhere.",
            threadId: null,
          })
          .pipe(Effect.flip);
        assert.equal(refused.message, "No such note.");

        assert.isTrue((yield* memory.remove(app, note!.id)).removed);
        assert.isFalse((yield* memory.remove(app, note!.id)).removed);
        assert.deepEqual((yield* memory.list(app)).notes, []);
      }),
    ),
);

it("an agent is given the newest notes on one line each, or nothing when there are none", () => {
  const note = (index: number): ProjectMemoryNote => ({
    id: String(index),
    kind: "fact",
    text: `Note ${index}\nwith a second line.`,
    at: "2026-12-19T00:00:00.000Z",
    threadId: null,
    redacted: false,
  });
  assert.isUndefined(ProjectMemory.recallText([]));
  const two = ProjectMemory.recallText([note(1), note(2)])!;
  assert.include(two, "t3_project_memory");
  assert.include(two, "- [fact] Note 1 with a second line.");
  assert.notInclude(two, "newest 2");
  const many = ProjectMemory.recallText(Array.from({ length: 60 }, (_, index) => note(index)))!;
  assert.include(many, "These are the newest 40.");
  assert.notInclude(many, "Note 40 ");
});
