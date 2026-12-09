// The server's home as its runs see it: where a workflow keeps files of its own, such as a measurement line. It is
// the home the server was configured with, which the definitions folder needn't be in (`T3CODE_WORKFLOWS`).
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";

export class WorkflowHome extends Context.Service<WorkflowHome, { readonly dir: string }>()(
  "t3/workflows/WorkflowHome",
) {}

export const layer = Layer.effect(
  WorkflowHome,
  Effect.map(ServerConfig.ServerConfig, (config) => WorkflowHome.of({ dir: config.baseDir })),
);
