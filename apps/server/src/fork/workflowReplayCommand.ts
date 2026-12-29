// `workflow replay <run>` (FORK.md): replays a past run's trace with the workflow's code as it is now.
// It reads files and runs nothing, so it needs no running server and changes nothing.
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as References from "effect/References";
import * as Runtime from "effect/Runtime";
import * as Schema from "effect/Schema";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";

import { projectLocationFlags, resolveCliAuthConfig } from "../cli/config.ts";
import { jsonFlag, printJson, reportThreadErrors, ThreadUsageError } from "../cli/thread.ts";
import type { WorkflowDefinition } from "../workflows/workflow.ts";
import { TRACE_DIR } from "./workflowTrace.ts";

// The files WorkflowRuntime loads from a workflows folder.
const DEFINITION_FILE = /^[A-Za-z0-9_][\w.-]*\.(ts|mts|js|mjs)$/;

/** Exits 1 once the report is printed: the new code acts differently. */
class ReplayDiffers extends Schema.TaggedError<ReplayDiffers>()("ReplayDiffers", {}) {
  override readonly [Runtime.errorReported] = false;
}

/** The newest version of `name` the files define, and the files that failed to load on the way. */
const definitionOf = Effect.fn("cli.workflow.replay.definition")(function* (
  name: string,
  files: ReadonlyArray<string>,
) {
  const { loadDefinitions } = yield* Effect.promise(
    () => import("../workflows/WorkflowRuntime.ts"),
  );
  const found: Array<WorkflowDefinition> = [];
  for (const file of files) {
    const loaded = yield* Effect.result(loadDefinitions(file));
    if (loaded._tag === "Failure") {
      yield* Console.error(`Skipped ${file}: ${loaded.failure.message}`);
      continue;
    }
    found.push(...loaded.success.filter((definition) => definition.name === name));
  }
  return found.toSorted((left, right) => right.version - left.version)[0];
});

const filesIn = Effect.fn("cli.workflow.replay.files")(function* (where: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (!(yield* fs.exists(where))) return [];
  if ((yield* fs.stat(where)).type !== "Directory") return [where];
  return (yield* fs.readDirectory(where))
    .filter((entry) => DEFINITION_FILE.test(entry))
    .toSorted()
    .map((entry) => path.join(where, entry));
});

export const replayCommand = Command.make("replay", {
  ...projectLocationFlags,
  run: Argument.String("run").pipe(Argument.withDescription("Run id.")),
  file: Flag.String("file").pipe(
    Flag.withDescription(
      "A file that defines the workflow, to replay with instead of the server's workflows folder.",
    ),
    Flag.optional,
  ),
  json: jsonFlag,
}).pipe(
  Command.withDescription(
    "Run a workflow's current code against a past run, answering every step from that run's trace, and say where the code now acts differently. Nothing runs: no agent, command or change. Exits 1 when it differs.",
  ),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      // Loaded here, so the other workflow commands don't load the engine's modules.
      const { readTrace, replay, reportLines, traceWorkflowName } = yield* Effect.promise(
        () => import("./workflowReplay.ts"),
      );
      const { definitionsOverride } = yield* Effect.promise(
        () => import("../workflows/WorkflowRuntime.ts"),
      );
      const path = yield* Path.Path;
      // Upstream's reading of the home and its variables, which the build renames as it does the server's.
      const config = yield* resolveCliAuthConfig({ baseDir: flags.baseDir }, Option.none(), {
        quietLogs: true,
        prepareDirectories: false,
      });
      const trace = yield* readTrace(path.join(config.baseDir, TRACE_DIR), flags.run).pipe(
        Effect.mapError((error) => new ThreadUsageError({ detail: error.message })),
      );
      const name = traceWorkflowName(trace);
      const override = yield* definitionsOverride;
      const where = Option.match(flags.file, {
        onSome: (file) => path.resolve(file),
        onNone: () => Option.getOrElse(override, () => config.workflowsDir),
      });
      const definition = yield* definitionOf(name, yield* filesIn(where));
      if (definition === undefined) {
        return yield* new ThreadUsageError({
          detail: `No workflow named ${name} is defined in ${where}.`,
        });
      }
      const report = yield* replay(definition, trace);
      if (flags.json) yield* printJson(report);
      else for (const line of reportLines(report)) yield* Console.log(line);
      if (!report.same) return yield* new ReplayDiffers();
    }).pipe(
      reportThreadErrors,
      // The scratch database's migrations log as the server's do; here they'd bury the report.
      Effect.provideService(References.MinimumLogLevel, "Error"),
    ),
  ),
);
