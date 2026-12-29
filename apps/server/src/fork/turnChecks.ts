// What the critic (turnCritic.ts) has besides the request, reply and diff: Alchemi's static checks of the turn, where
// that tool is installed, and the issues linked to the thread. Neither stops a review: one that fails says so.
import type { CheckpointRef } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as IssueService from "../issue/IssueService.ts";
import * as ProcessRunner from "../processRunner.ts";

const MAX_FINDINGS = 20;
const MAX_ISSUES = 3;
const MAX_ISSUE_CHARS = 4_000;

const Report = Schema.fromJsonString(
  Schema.Struct({
    findings: Schema.Array(
      Schema.Struct({
        priority: Schema.String,
        rule: Schema.String,
        file: Schema.String,
        line: Schema.Int,
        title: Schema.String,
        evidence: Schema.String,
        action: Schema.String,
      }),
    ),
    unparsed: Schema.Array(Schema.String),
    impact: Schema.Struct({ changed: Schema.Array(Schema.String) }),
  }),
);
const decodeReport = Schema.decodeUnknownOption(Report);

interface StaticChecks {
  /** For the reviewing model; null when the checks have nothing to tell it. */
  readonly evidence: string | null;
  /** For the person, under the verdict. */
  readonly note: string;
}

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

const didNotRun = (why: string): StaticChecks => ({
  evidence: null,
  note: `Alchemi's checks didn't run: ${why}`,
});

/** Alchemi's exit is 2 both for a review with files it couldn't read, which has a report, and for no review at all. */
function readChecks(output: { readonly stdout: string; readonly stderr: string }): StaticChecks {
  const report = decodeReport(output.stdout);
  if (Option.isNone(report)) {
    if (output.stderr.includes("unexpected argument")) {
      return didNotRun("the installed version is too old.");
    }
    const why = output.stderr
      .trim()
      .split("\n")[0]
      ?.replace(/^alchemi: /, "");
    return didNotRun(why ? `${why.slice(0, 300)}.` : "it gave no report.");
  }
  const { findings, unparsed, impact } = report.value;
  const unread = impact.changed.filter((file) => unparsed.includes(file));
  const shown = findings.slice(0, MAX_FINDINGS);
  return {
    evidence: [
      `${count(findings.length, "new finding")} in ${count(impact.changed.length, "changed source file")}.`,
      ...shown.map(
        (found) =>
          `- [${found.priority}] ${found.rule} at ${found.file}:${found.line}: ${found.title}. ${found.evidence} ${found.action}`,
      ),
      ...(findings.length > shown.length ? [`(${findings.length - shown.length} more)`] : []),
      ...(unread.length > 0 ? [`Changed files it could not read: ${unread.join(", ")}`] : []),
    ].join("\n"),
    note: [
      `Alchemi: ${count(findings.length, "new finding")} in ${count(impact.changed.length, "changed source file")}`,
      ...(unread.length > 0 ? [`, ${unread.length} of them unreadable to it`] : []),
      ".",
    ].join(""),
  };
}

/**
 * Alchemi's review of what changed between two checkpoints, or null where it isn't installed. It reads committed blobs
 * only, so it never runs the project, and later edits to the folder don't change the result.
 */
export const staticChecks = Effect.fn("turnChecks.staticChecks")(function* (input: {
  readonly root: string;
  readonly base: CheckpointRef;
  readonly head: CheckpointRef;
  readonly skipPaths: ReadonlyArray<string>;
}) {
  const runner = yield* ProcessRunner.ProcessRunner;
  return yield* runner
    .run({
      command: "alchemi",
      // The root is an argument, not the working folder: Windows looks for a command in that folder first.
      args: [
        "review",
        input.root,
        "--base",
        input.base,
        "--head",
        input.head,
        "--format",
        "json",
        "--large-snapshot",
        ...input.skipPaths.flatMap((path) => [`--exclude=${path}`]),
      ],
      timeout: "3 minutes",
    })
    .pipe(
      Effect.map(readChecks),
      Effect.catchTags({
        ProcessSpawnError: () => Effect.succeed(null),
        ProcessTimeoutError: () => Effect.succeed(didNotRun("they took more than 3 minutes.")),
      }),
      Effect.catch((cause) =>
        Effect.logWarning("fork.turn-critic.checks-failed", cause).pipe(
          Effect.as(didNotRun("its report could not be read.")),
        ),
      ),
    );
});

/** The issues linked to the thread, as their tracker has them now; an unreadable one keeps the title it had. */
export const linkedIssues = Effect.fn("turnChecks.linkedIssues")(function* (
  links: OrchestrationV2ThreadShell["issues"],
) {
  if (links === undefined || links.length === 0) return null;
  const service = yield* IssueService.IssueService;
  const texts = yield* Effect.forEach(
    links.slice(0, MAX_ISSUES),
    (link) =>
      Effect.gen(function* () {
        const detail = yield* service
          .detail({
            projectId: link.projectId,
            tracker: link.tracker,
            host: link.host,
            scope: link.scope,
            key: link.key,
          })
          .pipe(Effect.timeout("10 seconds"), Effect.option);
        return Option.match(detail, {
          onNone: () => `${link.displayKey}: ${link.title}\n(Its text could not be read.)`,
          onSome: (issue) =>
            `${link.displayKey}: ${issue.title}\n${issue.body.trim().slice(0, MAX_ISSUE_CHARS)}`,
        });
      }),
    { concurrency: "unbounded" },
  );
  return texts.join("\n\n");
});
