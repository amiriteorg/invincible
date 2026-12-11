// The PR loop's delivery, shared by pr-loop.ts and the team workflow (TEAM.md): the commit the checks passed pushed and
// its pull request opened, its CI and reviews taken in rounds, each change checked before it is pushed, then a person
// handed it to merge. It uses the globals a workflow file is handed (T3, Effect, Schema, Option), so only a workflow
// imports it; loop.mjs holds the logic node --test reaches.
import {
  autoMergeHostRefusal,
  autoMergeMethod,
  autoMergeRefusal,
  baseRefusal,
  ciBrief,
  failingChecks,
  headRefusal,
  openBrief,
  prRefusal,
  reviewBrief,
} from "./loop.mjs";
import { deliveredFiles, pushBranch } from "./worktree.mjs";

const ROUNDS = 3;

// The run's subject and the host take only a web address: any other answer goes back to the agent, then ends the run.
const WebAddress = Schema.String.check(
  Schema.makeFilter((url) => URL.canParse(url) && /^https?:$/u.test(new URL(url).protocol), {
    expected: "the pull request's web address",
  }),
);

/**
 * Delivers `head`, which the checks passed, from `branch` into `base`: the workflow pushes it and `thread`'s agent opens
 * the pull request in `origin`, with `body` if given, then takes its CI and reviews, `checks(n)` checking each change.
 * `beforeTurn(turn, seen)` may refuse a turn, saying why; `seen` is what CI just failed. `retry` is for every turn. It
 * returns how it ended, the pull request, the head last tested, the rounds and the questions it asked.
 */
/**
 * @param {{ project: string, branch: string, base: string, head: string, thread: WorkflowThread, origin: { readonly host: string, readonly repository: string }, reviewWaitMinutes: number, body?: string | undefined }} input
 * @param {{ checks: (n: number) => Effect.Effect<{ readonly status: string, readonly reason: string, readonly head: string | null }, WorkflowFailure, WorkflowContext>, beforeTurn?: ((turn: string, seen?: Readonly<Record<string, ReadonlyArray<string>>>) => Effect.Effect<string | null, WorkflowFailure, WorkflowContext>) | undefined, retry?: boolean | undefined }} options
 * @returns {Effect.Effect<{ status: "ready" | "failed" | "broken" | "closed", pr: string | null, head: string, rounds: number, asks: number, reason: string }, WorkflowFailure, WorkflowContext>}
 */
export function deliver(
  { project, branch, base, head, thread, origin, reviewWaitMinutes, body },
  { checks, beforeTurn, retry },
) {
  const { step, agent, ask, subject, sleep, pullRequests, store } = T3;
  const once = retry === false ? { retry: false } : {};
  return Effect.gen(function* () {
    let pr = null;
    let rounds = 0;
    let asks = 0;
    let at = head;
    const end = (status, reason) => ({ status, pr, head: at, rounds, asks, reason });
    const refusal = (turn, seen) =>
      beforeTurn === undefined ? Effect.succeed(null) : beforeTurn(turn, seen);
    const own = (name, checked) =>
      step.try(
        name,
        { returns: Schema.NullOr(Schema.String) },
        Effect.map(pullRequests.read({ project, url: pr }), (detail) =>
          prRefusal(detail, { branch, head: checked, origin }),
        ),
      );

    // The workflow pushes each commit the checks passed, never forced: an agent in a project's microVM has no
    // credentials to push with. A branch that holds no commit of its own has nothing to deliver.
    const push = (name, commit) =>
      Effect.gen(function* () {
        const pushed = yield* step.try(
          name,
          { returns: Schema.NullOr(Schema.String) },
          Effect.promise(() => pushBranch({ project, branch, commit })),
        );
        if (pushed.outcome === "failed") {
          return end("broken", `the branch couldn't be pushed: ${pushed.reason}`);
        }
        return pushed.value === null ? end("failed", `${branch} holds no commit of its own`) : null;
      });

    const notOpened = yield* refusal("open");
    if (notOpened !== null) return end("failed", notOpened);
    const notPushed = yield* push("push", at);
    if (notPushed !== null) return notPushed;
    const opened = yield* agent.try("open", {
      thread,
      ...once,
      brief: openBrief({ branch, base, head: at, body }),
      returns: Schema.Struct({ url: WebAddress }),
      timeout: "1 hour",
    });
    if (opened.outcome === "failed") {
      return end("broken", `the agent couldn't open the pull request: ${opened.reason}`);
    }
    pr = opened.value.url;
    yield* subject(pr);
    const opening = yield* own("open/check", at);
    if (opening.outcome === "failed") {
      return end("broken", `the pull request couldn't be read: ${opening.reason}`);
    }
    if (opening.value !== null) return end("failed", opening.value);

    // CI, then reviews: each change the agent makes passes the checks, and is pushed as that commit, before the next.
    for (rounds = 1; ; rounds += 1) {
      const standing = yield* pullRequests.wait(
        `ci/${rounds}`,
        { project, url: pr },
        { until: "checks", timeout: "3 hours" },
      );
      if (Option.isNone(standing)) {
        return end("failed", "the pull request's checks didn't finish in 3 hours");
      }
      if (standing.value.state !== "open") {
        return end("closed", `the pull request was ${standing.value.state}`);
      }
      let changed;
      if (standing.value.checks === "failing") {
        const failing = yield* step.try(
          `ci/${rounds}/failing`,
          { returns: Schema.Array(Schema.String) },
          Effect.map(pullRequests.read({ project, url: pr }), failingChecks),
        );
        const notFixed = yield* refusal(
          `ci/${rounds}/fix`,
          failing.outcome === "done" ? { ci: failing.value } : undefined,
        );
        if (notFixed !== null) return end("failed", notFixed);
        const fixed = yield* agent.try(`ci/${rounds}/fix`, {
          thread,
          ...once,
          brief: ciBrief({ url: pr, failing: failing.outcome === "done" ? failing.value : [] }),
          timeout: "2 hours",
        });
        if (fixed.outcome === "failed") {
          return end("broken", `the agent couldn't take the CI fix: ${fixed.reason}`);
        }
        changed = true;
      } else {
        yield* sleep(`review/${rounds}/wait`, `${reviewWaitMinutes} minutes`);
        const notReviewed = yield* refusal(`review/${rounds}`, { ci: [] });
        if (notReviewed !== null) return end("failed", notReviewed);
        const reviewed = yield* agent.try(`review/${rounds}`, {
          thread,
          ...once,
          brief: reviewBrief({ url: pr }),
          returns: Schema.Struct({ changed: Schema.Boolean }),
          timeout: "2 hours",
        });
        if (reviewed.outcome === "failed") {
          return end("broken", `the agent couldn't take the review: ${reviewed.reason}`);
        }
        changed = reviewed.value.changed;
      }
      if (!changed) break;
      if (rounds === ROUNDS) {
        return end("failed", `the pull request still needed changes after ${ROUNDS} rounds`);
      }
      const verdict = yield* checks(rounds + 1);
      if (verdict.status !== "passed") return end(verdict.status, verdict.reason);
      at = verdict.head;
      const unpushed = yield* push(`push/${rounds}`, at);
      if (unpushed !== null) return unpushed;
      const pushing = yield* own(`push/${rounds}/check`, at);
      if (pushing.outcome === "failed") {
        return end("broken", `the pull request couldn't be read: ${pushing.reason}`);
      }
      if (pushing.value !== null) return end("failed", pushing.value);
    }

    // A review's turn can push and still say it changed nothing: only the head the checks passed is handed over. Only
    // the head: a run that asked before this check existed meets it on its next start, its pull request maybe merged.
    const handing = yield* step.try(
      "ready/check",
      { returns: Schema.NullOr(Schema.String) },
      Effect.map(pullRequests.read({ project, url: pr }), (detail) => headRefusal(detail, at)),
    );
    if (handing.outcome === "failed") {
      return end("broken", `the pull request couldn't be read: ${handing.reason}`);
    }
    if (handing.value !== null) return end("failed", handing.value);

    // A project whose delivery setting says so has its host merge it once its checks pass, unless it changes what CI
    // can't vouch for. Off by default; anything that goes wrong here leaves the merge to a person.
    const method = yield* step(
      "ready/setting",
      { returns: Schema.NullOr(Schema.String) },
      Effect.map(store.entry(`delivery/${project}`, Schema.Unknown).get, (setting) =>
        autoMergeMethod(Option.getOrNull(setting)),
      ),
    );
    if (method !== null) {
      const into = yield* step.try(
        "ready/base",
        { returns: Schema.NullOr(Schema.String) },
        Effect.map(pullRequests.read({ project, url: pr }), (detail) => baseRefusal(detail, base)),
      );
      const files = yield* step.try(
        "ready/files",
        { returns: Schema.Array(Schema.String) },
        Effect.promise(() => deliveredFiles({ project, base, head: at })),
      );
      const refused =
        autoMergeHostRefusal(method, origin.host) ??
        (into.outcome !== "done"
          ? `its base couldn't be read: ${into.reason}`
          : into.value !== null
            ? into.value
            : files.outcome === "done"
              ? autoMergeRefusal(files.value)
              : `its files couldn't be read: ${files.reason}`);
      if (refused === null) {
        const queued = yield* step.try(
          "ready/auto-merge",
          { returns: Schema.Boolean },
          Effect.as(
            pullRequests.act({ project, url: pr }, "enable-auto-merge", {
              mergeMethod: method,
              // The host merges only this head: one pushed after the checks passed is refused, not merged.
              expectedHeadSha: at,
              // And only into the base checked here: one retargeted since is refused.
              expectedBaseBranch: base,
            }),
            true,
          ),
        );
        if (queued.outcome === "done") return end("ready", `auto-merge queued (${method})`);
      }
    }

    // v1 stops here: a person merges. The question hands it over, and counts as the run's last intervention.
    asks += 1;
    yield* ask("ready", {
      kind: "merge",
      title: `Ready for you to merge: ${pr}`,
      choices: ["leave it to you"],
      links: [{ label: "Pull request", url: pr }],
      timeout: "30 days",
    });
    return end("ready", "");
  });
}
