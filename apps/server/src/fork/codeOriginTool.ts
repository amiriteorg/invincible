// Fork: `code_history`, an agent's answer to "why is this code here?": the commits behind the lines (codeOrigin.ts), the
// pull request each came in, and this server's threads linked to it, where the reasoning was written down (FORK.md).
import { ThreadId, TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { PullRequestDetail } from "@t3tools/contracts/pullRequest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { ownPullRequestRepositories } from "../pullRequest/pullRequestSyncKey.ts";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import {
  threadPullRequestKeysEqual,
  visibleThreadPullRequests,
} from "../sourceControl/threadPullRequests.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import { codeOrigin, mergeOf, type OriginCommit, pullRequestNumberOf } from "./codeOrigin.ts";

const MAX_LINES = 400;
const MAX_COMMITS = 8;
const MAX_PULL_REQUESTS = 4;
const MAX_THREADS = 5;
const COMMIT_BODY_CHARS = 800;
const PULL_REQUEST_BODY_CHARS = 1_500;
// A host that doesn't name the merge commit still says when it merged; a squash is committed in the same moment.
const SAME_MOMENT_MS = 5 * 60_000;

const Line = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10_000_000 }));

const CodeHistoryPullRequest = Schema.Struct({
  number: Schema.Int,
  title: Schema.String,
  url: Schema.String,
  body: Schema.String,
  threads: Schema.Array(
    Schema.Struct({ threadId: ThreadId, title: Schema.String, link: Schema.String }),
  ),
});

const CodeHistoryCommit = Schema.Struct({
  sha: Schema.String,
  committedAt: Schema.String,
  author: Schema.String,
  subject: Schema.String,
  body: Schema.optional(Schema.String),
  lines: Schema.Int.annotate({
    description: "How many of the lines it last changed. 0: it changed them earlier.",
  }),
  pullRequest: Schema.optional(CodeHistoryPullRequest),
});

const CodeHistoryTool = Tool.make("code_history", {
  description:
    "Why lines of a file exist, better than git blame: the commits that changed them, through moves and reindents, with each one's PR text and the threads that worked on it.",
  parameters: Schema.Struct({
    path: TrimmedNonEmptyString,
    startLine: Line,
    endLine: Schema.optional(Line.annotate({ description: "Default: startLine." })),
  }),
  success: Schema.Struct({
    commits: Schema.Array(CodeHistoryCommit),
    uncommittedLines: Schema.optional(Schema.Int),
    notes: Schema.optional(Schema.Array(Schema.String)),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    Orchestrator.OrchestratorV2,
    ProjectionStore.ProjectionStoreV2,
    PullRequestService.PullRequestService,
    GitVcsDriver.GitVcsDriver,
    FileSystem.FileSystem,
    Path.Path,
  ],
})
  .annotate(Tool.Title, "Read code history")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(Tool.Meta, { "anthropic/alwaysLoad": true });

export const CodeHistoryToolkit = Toolkit.make(CodeHistoryTool);

const refuse = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
const unreadable = (error: { readonly message: string }) =>
  new OrchestratorMcpFailure({ code: "orchestration_error", message: error.message });

const shortened = (text: string, limit: number) =>
  text.length <= limit ? text : `${text.slice(0, limit).trimEnd()} […]`;

/** Those that last changed the most lines, then where the lines began, then the latest in between. */
export function commitsToShow<C extends { readonly lines: number }>(
  newestFirst: ReadonlyArray<C>,
): ReadonlyArray<C> {
  const earlier = newestFirst.filter((commit) => commit.lines === 0);
  const ranked = [
    ...newestFirst
      .filter((commit) => commit.lines > 0)
      .toSorted((left, right) => right.lines - left.lines)
      .slice(0, earlier.length === 0 ? MAX_COMMITS : MAX_COMMITS - 2),
    ...earlier.slice(-1),
    ...earlier.slice(0, -1),
  ];
  const shown = new Set(ranked.slice(0, MAX_COMMITS));
  return newestFirst.filter((commit) => shown.has(commit));
}

/**
 * Whether the pull request a repository has under a commit's number is the one that commit came from. A fork's history
 * holds its parent's commits, whose numbers name other pull requests in the fork.
 */
export function isPullRequestOf(
  detail: Pick<PullRequestDetail, "title" | "mergedAt" | "mergeCommitSha">,
  commit: Pick<OriginCommit, "sha" | "committedAt" | "subject">,
): boolean {
  if (detail.mergeCommitSha === commit.sha) return true;
  if (commit.subject.replace(/\s*\([^()]*\d+\)\s*$/, "") === detail.title.trim()) return true;
  return (
    detail.mergeCommitSha === undefined &&
    detail.mergedAt !== null &&
    Math.abs(Date.parse(detail.mergedAt) - Date.parse(commit.committedAt)) <= SAME_MOMENT_MS
  );
}

export const layer = McpToolAccess.toLayer(CodeHistoryToolkit, {
  code_history: McpToolAccess.readsHistory((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const engine = yield* Orchestrator.OrchestratorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const pullRequests = yield* PullRequestService.PullRequestService;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;

      const endLine = input.endLine ?? input.startLine;
      if (endLine < input.startLine || endLine - input.startLine >= MAX_LINES)
        return yield* refuse(`endLine must be from startLine to ${MAX_LINES - 1} lines after it.`);
      if (scope.thread === undefined)
        return yield* new OrchestratorMcpFailure({
          code: "thread_credential_required",
          message: "This tool reads the calling thread's checkout, and this client has no thread.",
        });
      const thread = yield* engine
        .getThreadShell(scope.thread.threadId)
        .pipe(Effect.mapError(unreadable));
      if (thread === null)
        return yield* new OrchestratorMcpFailure({
          code: "thread_not_found",
          message: "The calling thread was not found.",
        });
      const project = yield* pullRequests
        .addressedProject(thread.projectId)
        .pipe(Effect.mapError(unreadable));
      const checkout = thread.worktreePath ?? project?.workspaceRoot;
      if (checkout === undefined) return yield* refuse("The calling thread has no checkout.");

      const missing = () => refuse(`${input.path} is not a file in this thread's checkout.`);
      const top = yield* fileSystem.realPath(checkout).pipe(Effect.mapError(missing));
      const file = yield* fileSystem
        .realPath(path.resolve(checkout, input.path))
        .pipe(Effect.mapError(missing));
      const within = path.relative(top, file);
      if (within === "" || within.startsWith("..") || path.isAbsolute(within))
        return yield* missing();

      const origin = yield* codeOrigin({
        folder: path.dirname(file),
        file: path.basename(file),
        startLine: input.startLine,
        endLine,
      }).pipe(Effect.mapError(unreadable));
      const shown = commitsToShow(origin.commits);
      const notes: Array<string> = [];
      if (shown.length < origin.commits.length)
        notes.push(`${origin.commits.length - shown.length} more commits changed these lines.`);
      if (!origin.complete)
        notes.push("Not every line was followed to its first commit; ask about fewer lines.");

      const repositories = ownPullRequestRepositories(project?.repositoryIdentity).map(
        ({ key }) => key,
      );
      const readPullRequest = Effect.fnUntraced(function* (commit: OriginCommit) {
        let carrier = commit;
        let number = pullRequestNumberOf(commit.subject);
        if (number === null) {
          const merge = yield* mergeOf(origin.root, commit.sha);
          if (merge === null) return null;
          carrier = merge;
          number = pullRequestNumberOf(merge.subject);
          if (number === null) return null;
        }
        const failures: Array<string> = [];
        for (const repository of repositories) {
          const detail = yield* pullRequests
            .detail({ projectId: thread.projectId, ...repository, number })
            .pipe(Effect.catch((error) => Effect.sync(() => void failures.push(error.message))));
          if (detail !== undefined && isPullRequestOf(detail, carrier))
            return { ...repository, detail };
        }
        if (failures[0] !== undefined) notes.push(`PR #${number} was not read: ${failures[0]}`);
        return null;
      });
      // The commits whose lines are there now come first, then the first one: it says what the code was for.
      const asked = new Set(
        repositories.length === 0
          ? []
          : [
              ...shown.filter((commit) => commit.lines > 0),
              ...shown.filter((commit) => commit.lines === 0).toReversed(),
            ]
              .slice(0, MAX_PULL_REQUESTS)
              .map((commit) => commit.sha),
      );
      const read = yield* Effect.forEach(
        shown,
        (commit) => (asked.has(commit.sha) ? readPullRequest(commit) : Effect.succeed(null)),
        { concurrency: MAX_PULL_REQUESTS },
      );

      const linked = read.some((found) => found !== null)
        ? yield* projections
            .getThreadsWithPullRequests(undefined, { includeArchived: true })
            .pipe(Effect.orElseSucceed(() => []))
        : [];
      const threadsOf = ({ host, repository, detail }: NonNullable<(typeof read)[number]>) =>
        linked
          .filter((thread) =>
            visibleThreadPullRequests(thread.pullRequests ?? []).some((link) =>
              threadPullRequestKeysEqual(link, { host, repository, number: detail.number }),
            ),
          )
          .map((thread) => thread.id)
          .slice(-MAX_THREADS);
      const titles = yield* projections
        .getThreadTitles([
          ...new Set(read.flatMap((found) => (found === null ? [] : threadsOf(found)))),
        ])
        .pipe(Effect.orElseSucceed((): Record<ThreadId, string> => ({})));

      return {
        commits: shown.map((commit, index) => {
          const found = read[index] ?? null;
          const { sha, committedAt, author, subject, lines } = commit;
          return {
            sha: sha.slice(0, 12),
            committedAt,
            author,
            subject,
            // A squash's message is its pull request's text over again.
            ...(commit.body === "" || (found !== null && found.detail.body.trim() !== "")
              ? {}
              : { body: shortened(commit.body, COMMIT_BODY_CHARS) }),
            lines,
            ...(found === null
              ? {}
              : {
                  pullRequest: {
                    number: found.detail.number,
                    title: found.detail.title,
                    url: found.detail.url,
                    body: shortened(found.detail.body.trim(), PULL_REQUEST_BODY_CHARS),
                    threads: threadsOf(found).flatMap((threadId) => {
                      const title = titles[threadId];
                      return title === undefined
                        ? []
                        : [
                            {
                              threadId,
                              title,
                              link: McpInvocationContext.threadLinkFor(scope, threadId, title),
                            },
                          ];
                    }),
                  },
                }),
          };
        }),
        ...(origin.uncommittedLines === 0 ? {} : { uncommittedLines: origin.uncommittedLines }),
        ...(notes.length === 0 ? {} : { notes }),
      };
    }),
  ),
});
