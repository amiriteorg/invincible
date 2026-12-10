// The globals the server hands a workflow file (`evaluate` in apps/server/src/workflows/WorkflowRuntime.ts), typed from
// the server's own API, for fork/workflows/tsconfig.json alone: nothing loads this file at runtime. A .ts file, not a
// .d.ts, so skipLibCheck can't pass over an import of the server's that no longer resolves.
import * as Api from "../../../apps/server/src/workflows/api.ts";
import type {
  InRun,
  StepFailed,
  WorkflowStop,
} from "../../../apps/server/src/workflows/workflow.ts";

declare global {
  export import Duration = Api.Duration;
  export import Effect = Api.Effect;
  export import Option = Api.Option;
  export import Schedule = Api.Schedule;
  export import Schema = Api.Schema;
  const T3: Omit<typeof Api, "Duration" | "Effect" | "Option" | "Schedule" | "Schema">;

  // For the JSDoc of the fork's JavaScript helpers: what a run's steps may fail with and need, and an agent's thread.
  type WorkflowFailure = StepFailed | WorkflowStop;
  type WorkflowContext = InRun;
  type WorkflowThread = { readonly threadId: string; readonly environment?: string | undefined };
}
