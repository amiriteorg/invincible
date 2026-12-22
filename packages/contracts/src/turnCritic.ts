import * as Schema from "effect/Schema";

import { ThreadId, TrimmedNonEmptyString, TrimmedString } from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";

// Fork: a second model reviews each finished turn of a thread and can send the agent back to it
// (apps/server/src/fork/turnCritic.ts).
export const TurnCriticConfig = Schema.Struct({
  /** What done means, in the person's words; empty judges the request alone. */
  goal: TrimmedString.check(Schema.isMaxLength(2000)),
  /** How many times the critic may send the agent back for one message of the person's. */
  maxRounds: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(5)),
  /** Null: a model from another vendor than the thread's agent, picked when a turn is reviewed. */
  model: Schema.NullOr(ModelSelection),
  /** Files or folders of the repository Alchemi's checks leave out, such as vendored code. */
  skipPaths: Schema.optional(
    Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(500))).check(
      Schema.isMaxLength(20),
    ),
  ),
  /** Save what the agent had to be corrected on to the project's memory, once the critic passes the fix. */
  learn: Schema.optional(Schema.Boolean),
});
export type TurnCriticConfig = typeof TurnCriticConfig.Type;

export const TurnCriticState = Schema.Struct({
  config: TurnCriticConfig,
  /** Times the agent was sent back since the person's last message. */
  rounds: Schema.Int,
});
export type TurnCriticState = typeof TurnCriticState.Type;

export const TurnCriticGetInput = Schema.Struct({ threadId: ThreadId });
export const TurnCriticGetResult = Schema.Struct({ critic: Schema.NullOr(TurnCriticState) });

export const TurnCriticSetInput = Schema.Struct({ threadId: ThreadId, config: TurnCriticConfig });
export const TurnCriticSetResult = Schema.Struct({ critic: TurnCriticState });

export const TurnCriticClearInput = Schema.Struct({ threadId: ThreadId });
export const TurnCriticClearResult = Schema.Struct({ cleared: Schema.Boolean });

export class TurnCriticError extends Schema.TaggedError<TurnCriticError>()("TurnCriticError", {
  message: Schema.String,
}) {}
