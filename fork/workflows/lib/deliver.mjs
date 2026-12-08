// The PR loop's delivery, shared by pr-loop.ts and the team workflow (TEAM.md): the commit the checks passed pushed and
// its pull request opened, its CI and reviews taken in rounds, each change checked before it is pushed, then a person
// handed it to merge. It uses the globals a workflow file is handed (T3, Effect, Schema, Option), so only a workflow
// imports it; loop.mjs holds the logic node --test reaches.
import {
  ciBrief,
  failingChecks,
  headRefusal,
  openBrief,
  prRefusal,
  pushBrief,
  reviewBrief,
} from "./loop.mjs";

const ROUNDS = 3;

// The run's subject and the host take only a web address: any other answer goes back to the agent, then ends the run.
const WebAddress = Schema.String.check(
  Schema.makeFilter((url) => URL.canParse(url) && /^https?:$/u.test(new URL(url).protocol), {
    expected: "the pull request's web address",
  }),
);

/**
 * Delivers `head`, which the checks passed, from `branch` into `base`. `thread`'s agent pushes and opens the pull
 * request, which must be in `origin`, then takes its CI failures and its reviews; `checks(n)` checks each change before
 * it is pushed. It returns how it ended, the pull request, the rounds and the questions it asked.
 */
export function deliver(
  { project, branch, base, head, thread, origin, reviewWaitMinutes },
  { checks },
) {
  const { step, agent, ask, subject, sleep, pullRequests } = T3;
  return Effect.gen(function* () {
    let pr = null;
    let rounds = 0;
    let asks = 0;
    let at = head;
    const end = (status, reason) => ({ status, pr, rounds, asks, reason });
    const own = (name, checked) =>
      step.try(
        name,
        { returns: Schema.NullOr(Schema.String) },
        Effect.map(pullRequests.read({ project, url: pr }), (detail) =>
          prRefusal(detail, { branch, head: checked, origin }),
        ),
      );

    const opened = yield* agent.try("open", {
      thread,
      brief: openBrief({ branch, base, head: at }),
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
        const fixed = yield* agent.try(`ci/${rounds}/fix`, {
          thread,
          brief: ciBrief({ url: pr, failing: failing.outcome === "done" ? failing.value : [] }),
          timeout: "2 hours",
        });
        if (fixed.outcome === "failed") {
          return end("broken", `the agent couldn't take the CI fix: ${fixed.reason}`);
        }
        changed = true;
      } else {
        yield* sleep(`review/${rounds}/wait`, `${reviewWaitMinutes} minutes`);
        const reviewed = yield* agent.try(`review/${rounds}`, {
          thread,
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
      const pushed = yield* agent.try(`push/${rounds}`, {
        thread,
        brief: pushBrief({ branch, head: at }),
        timeout: "1 hour",
      });
      if (pushed.outcome === "failed") {
        return end("broken", `the agent couldn't push: ${pushed.reason}`);
      }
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
