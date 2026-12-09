// The stall breaker's run (TEAM.md, "Stalls"), shared by pr-loop.ts, team.ts and lib/team-part.ts. It uses the globals
// a workflow file is handed (T3, Effect, Schema, Option), so only a workflow imports it; stall.mjs holds the logic
// node --test reaches.
import { looked, noted, resumed, stallLine, started } from "./stall.mjs";
import { headAndTree } from "./worktree.mjs";

/** A worker's record (stall.mjs, `freshStall`), carried from one of its runs to the next. */
export const StallRecord = Schema.Struct({
  turns: Schema.Number,
  trees: Schema.Array(Schema.String),
  failing: Schema.Record(Schema.String, Schema.Array(Schema.String)),
});

const Mark = Schema.Struct({
  head: Schema.NullOr(Schema.String),
  tree: Schema.NullOr(Schema.String),
  at: Schema.Number,
});

/**
 * A worker's breaker on the worktree at `cwd`, from `record`. `saw(seen)` takes checks it read (stall.mjs, `noted`);
 * `before(turn, seen, { deadline, cap })` looks at the worktree in a step before the turn, and gives where the worker
 * stands when it stops (stall.mjs, `stallLine`), or null as the turn starts. `goOn()` takes a person's answer to go on,
 * and `record` is where it stands, for its next run.
 */
export function breaker({ cwd, record }) {
  let now = record;
  return {
    saw(seen) {
      now = noted(now, seen);
    },
    before(turn, seen, { deadline, cap }) {
      const mark = T3.step(
        `${turn}/stall`,
        { returns: Mark },
        Effect.promise(async () => ({
          ...(await headAndTree(cwd).catch(() => ({ head: null, tree: null }))),
          at: Date.now(),
        })),
      );
      return Effect.map(mark, ({ head, tree, at }) => {
        if (seen !== undefined) now = noted(now, seen);
        const look = looked(now, { tree, at, deadline, cap });
        now = look.record;
        if (look.why !== null)
          return stallLine({ why: look.why, turn, head, failing: now.failing });
        now = started(now);
        return null;
      });
    },
    goOn() {
      now = started(resumed(now));
    },
    get record() {
      return now;
    },
  };
}

/**
 * The run's one question when its workers stall (kind `stall`), titled `title`: when a person said to go on, for the
 * run's time to start again from, or null when they gave up or didn't answer.
 */
export function askStall(name, title) {
  return Effect.gen(function* () {
    const answer = yield* T3.ask(name, {
      kind: "stall",
      title,
      choices: ["go on", "give up"],
      timeout: "3 days",
    });
    if (Option.isNone(answer) || answer.value.choice !== "go on") return null;
    return yield* T3.step(`${name}/at`, { returns: Schema.Number }, Effect.sync(Date.now));
  });
}
