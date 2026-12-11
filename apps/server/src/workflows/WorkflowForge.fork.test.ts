// The workflow API's pull request action carries the head a workflow checked, so a host merges only that commit
// (fork/workflows/lib/deliver.mjs's auto-merge). PullRequestService pins it: GitHub's expectedHeadOid, others refuse a
// head that moved.
import { assert, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as IssueService from "../issue/IssueService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import * as WorkflowForge from "./WorkflowForge.ts";

const projectId = ProjectId.make("project-1");

it.effect("a pull request action passes the head a workflow expects on to the service", () =>
  Effect.gen(function* () {
    const actions: Array<Record<string, unknown>> = [];
    const forge = WorkflowForge.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(IssueService.IssueService)({}),
          Layer.mock(PullRequestService.PullRequestService)({
            runAction: (input) => Effect.sync(() => void actions.push({ ...input })) as never,
          }),
          Layer.mock(ProjectService.ProjectService)({
            getByWorkspaceRoot: () => Effect.succeedSome({ id: projectId } as never),
          }),
        ),
      ),
    );
    yield* Effect.provide(
      Effect.gen(function* () {
        const { pullRequests } = yield* WorkflowForge.WorkflowForge;
        yield* pullRequests.act(
          { project: "/home/me/app", url: "https://github.com/Me/App/pull/7" },
          "enable-auto-merge",
          { mergeMethod: "squash", expectedHeadSha: "a".repeat(40) },
        );
      }),
      forge,
    );
    assert.equal(actions.length, 1);
    assert.equal(actions[0]!.action, "enable-auto-merge");
    assert.equal(actions[0]!.mergeMethod, "squash");
    assert.equal(actions[0]!.expectedHeadSha, "a".repeat(40));
  }),
);

it.effect(
  "a pull request retargeted since a workflow checked its base is refused, not acted on",
  () =>
    Effect.gen(function* () {
      const actions: Array<Record<string, unknown>> = [];
      const forge = WorkflowForge.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.mock(IssueService.IssueService)({}),
            Layer.mock(PullRequestService.PullRequestService)({
              runAction: (input) => Effect.sync(() => void actions.push({ ...input })) as never,
              detail: () =>
                Effect.succeed({
                  projectId,
                  repository: "Me/App",
                  number: 7,
                  url: "https://github.com/Me/App/pull/7",
                  state: "open",
                  baseBranch: "release",
                } as never),
            }),
            Layer.mock(ProjectService.ProjectService)({
              getByWorkspaceRoot: () => Effect.succeedSome({ id: projectId } as never),
            }),
          ),
        ),
      );
      const outcome = yield* Effect.provide(
        Effect.gen(function* () {
          const { pullRequests } = yield* WorkflowForge.WorkflowForge;
          return yield* Effect.result(
            pullRequests.act(
              { project: "/home/me/app", url: "https://github.com/Me/App/pull/7" },
              "enable-auto-merge",
              {
                mergeMethod: "squash",
                expectedHeadSha: "a".repeat(40),
                expectedBaseBranch: "main",
              },
            ),
          );
        }),
        forge,
      );
      assert.isTrue(outcome._tag === "Failure");
      assert.deepStrictEqual(actions, []);
    }),
);
