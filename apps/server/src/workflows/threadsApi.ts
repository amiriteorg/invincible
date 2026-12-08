// Agents' threads as a workflow file sees them: calls for inside a step.
import * as Effect from "effect/Effect";

import { WorkflowThreadError, WorkflowThreads } from "./WorkflowThreads.ts";

/** A thread as an agent step returned it. For inside `step` or `onEnd`. */
export const threads = {
  /** The tokens its turns have used so far, and what those that can be priced cost. */
  usage: (thread: { readonly threadId: string; readonly environment?: string | undefined }) =>
    thread.environment === undefined
      ? Effect.flatMap(WorkflowThreads, (all) => all.usage(thread.threadId))
      : Effect.fail(
          new WorkflowThreadError({
            reason:
              "A thread in a linked environment keeps its usage there, out of this server's reach.",
          }),
        ),
};
