// The checks gate: the repository's own checks, run before an agent's work counts as done, with a bounded fix loop.
// Install it and lib/ in <T3 home>/workflows, Workflows on. A pass certifies its head on a clean tree; nothing else passes.
// A person starts one with a full-access session and a new key (a key used before gives back that run):
//   invapp workflow start checks-gate --key <key> --input '{"thread":{"threadId":"…"},"cwd":"…","command":"vp run check:changed"}'
// With `alchemi`, Alchemi reviews each commit beside the command, or alone when there is none (ALCHEMI.md):
//   … --input '{"thread":{"threadId":"…"},"cwd":"…","alchemi":{"base":"origin/main"}}'
import { AlchemiSettings, Decision, outcome, outcomeFields, startOf } from "./lib/alchemi-gate.mjs";
import { CHANGE } from "./lib/alchemi.mjs";
import { bounds } from "./lib/checks.mjs";
import { ChecksResult, gate } from "./lib/gate.mjs";

const { workflow, title } = T3;

const ChecksPayload = Schema.Struct({
  /** The agent's thread, which a failure wakes to fix it. */
  thread: Schema.Struct({ threadId: Schema.String, environment: Schema.optional(Schema.String) }),
  /** Its worktree, where the checks run. */
  cwd: Schema.String.check(Schema.isPattern(/^\//)),
  /** The repository's own checks, as the caller names them. A blank one would pass on nothing. */
  command: Schema.optional(Schema.String.check(Schema.isPattern(/\S/))),
  name: Schema.optional(Schema.String),
  attempts: Schema.optional(Schema.Number),
  timeoutMinutes: Schema.optional(Schema.Number),
  alchemi: Schema.optional(
    Schema.Struct({
      ...AlchemiSettings.fields,
      /** The branch or commit the work started from. */
      base: Schema.String.check(Schema.isPattern(/^[^-\s]\S*$/)),
      /** Who answers for the work, in its findings; `change`. */
      owner: Schema.optional(Schema.String.check(Schema.isPattern(/\S/))),
      /** The `decision` of a run before on the same work, whose findings this one follows. */
      prior: Schema.optional(Decision),
    }).annotate({
      description: '{"base":"origin/main"} has Alchemi review each commit too.',
    }),
  ),
}).check(
  Schema.makeFilter(({ command, alchemi }) => command !== undefined || alchemi !== undefined, {
    expected: "a command, or alchemi, or both",
  }),
);

/**
 * The verdict, and what went wrong beside it that leaves it as it was: its line in checks-gate.jsonl not written. A
 * result kept before `warnings` existed has none, and decodes as if empty, so a parent that invoked one still replays.
 */
const CheckedResult = Schema.Struct({
  ...ChecksResult.fields,
  warnings: Schema.Array(Schema.String).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  ...outcomeFields,
  /** Alchemi's last decision, for a run after this one to go on from. */
  decision: Schema.optional(Decision),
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
    const { alchemi: asked, ...work } = payload;
    if (asked === undefined) {
      const { verdict, warnings } = yield* gate(work, { runId: run.id, home: run.home });
      return { ...verdict, warnings };
    }
    const { base, owner = CHANGE, prior, ...settings } = asked;
    const from = yield* startOf("alchemi/base", { cwd: payload.cwd, base });
    if (from.outcome === "failed") {
      const reason = `Alchemi has nothing to measure from: ${from.reason}`;
      const status = "broken" as const;
      return { status, attempts: 0, exit: null, reason, head: null, clean: false, warnings: [] };
    }
    const {
      verdict,
      warnings,
      alchemi: reviewed,
    } = yield* gate(
      { ...work, alchemi: { settings, base: from.value, owner, prior } },
      { runId: run.id, home: run.home },
    );
    const decision = reviewed?.follows ?? reviewed?.decision ?? undefined;
    const evidence = reviewed?.evidence ?? [];
    return {
      ...verdict,
      warnings,
      ...outcome(settings, [{ of: "The change", decision: reviewed?.decision ?? null }], evidence),
      ...(decision === undefined ? {} : { decision }),
    };
  }),
);
