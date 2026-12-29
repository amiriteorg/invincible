// The issue or pull request a bot is given, by its label (botLabels.ts) or by hand from the item's page (`bots.give`):
// what this server reads of it, for the run's brief to fence as data (fork/workflows/lib/bot.mjs, `itemBlock`).
import { type BotItemRef, BotsRequestError } from "@t3tools/contracts/bots";
import type { IssueDetail, IssueRef } from "@t3tools/contracts/issue";
import type { PullRequestDetail, PullRequestRef } from "@t3tools/contracts/pullRequest";
import * as Effect from "effect/Effect";

import type * as IssueService from "../issue/IssueService.ts";
import type * as PullRequestService from "../pullRequest/PullRequestService.ts";
import { issueReference } from "../workflows/runReferences.ts";
import { pullRequestReferenceOf } from "../workflows/WorkflowForge.ts";
import type { ReferenceInput } from "../workflows/WorkflowStore.ts";

const BODY_CHARS = 16_000;

export interface BotItem {
  readonly kind: "issue" | "pullRequest";
  readonly name: string;
  readonly url: string;
  readonly title: string;
  readonly author: string | null;
  readonly body: string;
}

export interface ReadBotItem {
  readonly item: BotItem;
  /** What the run is about, so the item's own page lists it. */
  readonly subject: ReferenceInput;
}

const cutBody = (body: string) =>
  body.length > BODY_CHARS
    ? `${body.slice(0, BODY_CHARS)}… (cut: the rest is at its address)`
    : body;

export const itemOfIssue = (
  { projectId, tracker, host, scope, key }: IssueRef,
  detail: IssueDetail,
): ReadBotItem => ({
  item: {
    kind: "issue",
    name: detail.displayKey.startsWith("#")
      ? `${detail.scope}${detail.displayKey}`
      : detail.displayKey,
    url: detail.url,
    title: detail.title,
    author: detail.author?.login ?? null,
    body: cutBody(detail.body),
  },
  subject: issueReference({ projectId, tracker, host: host ?? detail.host, scope, key }, detail),
});

export const itemOfPullRequest = (
  {
    projectId,
    host,
    repository,
    number,
  }: Pick<PullRequestRef, "projectId" | "host" | "repository" | "number">,
  detail: PullRequestDetail,
): ReadBotItem => ({
  item: {
    kind: "pullRequest",
    name: `${repository}#${number}`,
    url: detail.url,
    title: detail.title,
    author: detail.author?.login ?? null,
    body: cutBody(detail.body),
  },
  subject: pullRequestReferenceOf({ projectId, host, repository, number }, detail),
});

/** The item a page names, read now: its words come from the host, never from the page. */
export const readBotItem = Effect.fn("fork.readBotItem")(function* (
  services: {
    readonly issues: Pick<IssueService.IssueService["Service"], "detail">;
    readonly pullRequests: Pick<
      PullRequestService.PullRequestService["Service"],
      "detail" | "withRoutingCredential"
    >;
  },
  given: BotItemRef,
) {
  const unread = (what: string) => (error: { readonly message: string }) =>
    new BotsRequestError({ message: `The ${what} can't be read: ${error.message}` });
  if (given.kind === "issue") {
    const { kind: _, ...ref } = given;
    const detail = yield* services.issues.detail(ref).pipe(Effect.mapError(unread("issue")));
    return itemOfIssue(ref, detail);
  }
  const { kind: _, ...ref } = given;
  const detail = yield* services.pullRequests
    .withRoutingCredential(ref, services.pullRequests.detail(ref))
    .pipe(Effect.mapError(unread("pull request")));
  return itemOfPullRequest(ref, detail);
});
