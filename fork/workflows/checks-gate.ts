// The checks gate: the repository's own checks, run before an agent's work counts as done, with a bounded fix loop.
// Install it and lib/ in <T3 home>/workflows, Workflows on. A pass certifies its head on a clean tree; nothing else passes.
// A person starts one with a full-access session and a new key (a key used before gives back that run):
//   invapp workflow start checks-gate --key <key> --input '{"thread":{"threadId":"…"},"cwd":"…","command":"vp run check:changed"}'
import { bounds } from "./lib/checks.mjs";
import { ChecksResult, gate } from "./lib/gate.mjs";

const { workflow, title } = T3;

const ChecksPayload = Schema.Struct({
  /** The agent's thread, which a failure wakes to fix it. */
  thread: Schema.Struct({ threadId: Schema.String, environment: Schema.optional(Schema.String) }),
  /** Its worktree, where the checks run. */
  cwd: Schema.String.check(Schema.isPattern(/^\//)),
  /** The repository's own checks, as the caller names them. A blank one would pass on nothing. */
  command: Schema.String.check(Schema.isPattern(/\S/)),
  name: Schema.optional(Schema.String),
  attempts: Schema.optional(Schema.Number),
  timeoutMinutes: Schema.optional(Schema.Number),
});

/**
 * The verdict, and what went wrong beside it that leaves it as it was: its line in checks-gate.jsonl not written. A
 * result kept before `warnings` existed has none, and decodes as if empty, so a parent that invoked one still replays.
 */
const CheckedResult = Schema.Struct({
  ...ChecksResult.fields,
  warnings: Schema.Array(Schema.String).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
});

export default workflow(
  "checks-gate",
  {
    version: 1,
    payload: ChecksPayload,
    returns: CheckedResult,
    asks: { checks: "Checks that failed or couldn't run" },
  },
  Effect.fn(function* (payload, run) {
    yield* title(`Checks: ${bounds(payload).name}`);
    const { verdict, warnings } = yield* gate(payload, { runId: run.id, home: run.home });
    return { ...verdict, warnings };
  }),
);
