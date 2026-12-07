// The PR loop: a task taken from a fresh worktree to a pull request ready for a person to merge (v1 stops at ready).
// Install it with checks-gate.ts and lib/ in <T3 home>/workflows; `project` is the repository's root, a project here.
// A person starts one with a full-access session and a new key (a key used before gives back that run):
//   invapp workflow start pr-loop --key <key> --input '{"project":"/…","task":"…","command":"vp run check:changed"}'
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { gate } from "./lib/gate.mjs";
import {
  branchName,
  ciBrief,
  failingChecks,
  loopLine,
  loopTitle,
  openBrief,
  prRefusal,
  pushBrief,
  repositoryOf,
  reviewBrief,
  workBrief,
} from "./lib/loop.mjs";
import { addWorktree, originOf, removeWorktree } from "./lib/worktree.mjs";

const { workflow, step, agent, ask, title, subject, sleep, pullRequests } = T3;

const LoopPayload = Schema.Struct({
  /** The repository's root folder, a project of this server; its remote is `origin`. */
  project: Schema.String.check(Schema.isPattern(/^\//)),
  /** What the agent is to do. */
  task: Schema.String.check(Schema.isPattern(/\S/)),
  /** The repository's own checks, as checks-gate takes them. */
  command: Schema.String.check(Schema.isPattern(/\S/)),
  base: Schema.optional(Schema.String),
  branchPrefix: Schema.optional(Schema.String),
  model: Schema.optional(Schema.Struct({ instanceId: Schema.String, model: Schema.String })),
  attempts: Schema.optional(Schema.Number),
  timeoutMinutes: Schema.optional(Schema.Number),
  /** How long reviewers get after a push before the agent reads them; 10 minutes. */
  reviewWaitMinutes: Schema.optional(Schema.Number),
});

const LoopResult = Schema.Struct({
  status: Schema.Literals(["ready", "failed", "broken", "closed"]),
  pr: Schema.NullOr(Schema.String),
  rounds: Schema.Number,
  asks: Schema.Number,
  reason: Schema.String,
});

// The run's subject and the host take only a web address: any other answer goes back to the agent, then ends the run.
const WebAddress = Schema.String.check(
  Schema.makeFilter(
    (url: string) => URL.canParse(url) && /^https?:$/u.test(new URL(url).protocol),
    {
      expected: "the pull request's web address",
    },
  ),
);

const Repository = Schema.Struct({ host: Schema.String, repository: Schema.String });

const ROUNDS = 3;
// The T3 home holds the loop's worktrees and its line a run, beside the workflows folder: a change in it reloads them.
const HOME = NodePath.join(import.meta.dirname, "..");
const LOG = NodePath.join(HOME, "pr-loop.jsonl");
const worktreeOf = (runId: string) => NodePath.join(HOME, "loop", runId);

export default workflow(
  "pr-loop",
  {
    version: 1,
    payload: LoopPayload,
    returns: LoopResult,
    asks: { checks: "Checks that failed or couldn't run", merge: "Pull requests ready to merge" },
    concurrency: 2,
    // However the run ends, its worktree goes; the branch, pushed or not, stays.
    onEnd: (payload, end) =>
      Effect.tryPromise({
        try: () => removeWorktree({ project: payload.project, path: worktreeOf(end.id) }),
        catch: (error) => String(error),
      }),
  },
  Effect.fn(function* (payload, run) {
    yield* title(loopTitle(payload.task));
    const project = payload.project;
    const base = payload.base ?? "main";
    const branch = branchName(payload.branchPrefix, run.id);
    const path = worktreeOf(run.id);
    let pr: string | null = null;
    let rounds = 0;
    let asks = 0;
    const finish = (status: typeof LoopResult.Type.status, reason: string) =>
      Effect.gen(function* () {
        yield* step.try(
          "record",
          { returns: Schema.Boolean },
          Effect.sync(() => {
            const at = new Date().toISOString();
            NodeFS.appendFileSync(LOG, loopLine({ at, run: run.id, status, pr, rounds, asks }));
            return true;
          }),
        );
        return { status, pr, rounds, asks, reason };
      });
    // The commit the checks passed; a pull request takes no other.
    const checks = (n: number, thread: { threadId: string; environment?: string }) =>
      Effect.map(
        gate(
          {
            thread,
            cwd: path,
            command: payload.command,
            attempts: payload.attempts,
            timeoutMinutes: payload.timeoutMinutes,
          },
          { runId: run.id, prefix: `gate/${n}/` },
        ),
        (gated: {
          verdict: { status: string; reason: string; head: string | null };
          asks: number;
        }) => {
          asks += gated.asks;
          return gated.verdict;
        },
      );

    const made = yield* step.try(
      "worktree",
      { returns: Schema.Boolean },
      Effect.promise(() => addWorktree({ project, path, branch, base }).then(() => true)),
    );
    if (made.outcome === "failed") {
      return yield* finish("broken", `the worktree couldn't be made: ${made.reason}`);
    }
    // The repository origin names, read before any agent runs: a pull request anywhere else isn't the loop's.
    const origin = yield* step.try(
      "origin",
      { returns: Repository },
      Effect.promise(async () => {
        const named = repositoryOf(await originOf(path));
        if (named === null) throw new Error("its address names no repository on a host");
        return named;
      }),
    );
    if (origin.outcome === "failed") {
      return yield* finish("broken", `origin can't be read: ${origin.reason}`);
    }
    const own = (name: string, head: string) =>
      step.try(
        name,
        { returns: Schema.NullOr(Schema.String) },
        Effect.map(pullRequests.read({ project, url: pr! }), (detail) =>
          prRefusal(detail, { branch, head, origin: origin.value }),
        ),
      );
    const work = yield* agent.try("work", {
      project,
      workspace: { type: "existing_worktree", worktreePath: path, branch },
      ...(payload.model === undefined ? {} : { model: payload.model }),
      brief: workBrief({ task: payload.task, branch, base }),
      timeout: "4 hours",
    });
    if (work.outcome === "failed") {
      return yield* finish("broken", `the agent couldn't take the task: ${work.reason}`);
    }
    const thread = work.thread;
    let verdict = yield* checks(1, thread);
    if (verdict.status !== "passed")
      return yield* finish(verdict.status as "failed", verdict.reason);
    let head = verdict.head!;

    const opened = yield* agent.try("open", {
      thread,
      brief: openBrief({ branch, base, head }),
      returns: Schema.Struct({ url: WebAddress }),
      timeout: "1 hour",
    });
    if (opened.outcome === "failed") {
      return yield* finish("broken", `the agent couldn't open the pull request: ${opened.reason}`);
    }
    pr = opened.value.url;
    yield* subject(pr);
    const opening = yield* own("open/check", head);
    if (opening.outcome === "failed") {
      return yield* finish("broken", `the pull request couldn't be read: ${opening.reason}`);
    }
    if (opening.value !== null) return yield* finish("failed", opening.value);

    // CI, then reviews: each change the agent makes passes the checks, and is pushed as that commit, before the next.
    for (rounds = 1; ; rounds += 1) {
      const standing = yield* pullRequests.wait(
        `ci/${rounds}`,
        { project, url: pr },
        { until: "checks", timeout: "3 hours" },
      );
      if (Option.isNone(standing)) {
        return yield* finish("failed", "the pull request's checks didn't finish in 3 hours");
      }
      if (standing.value.state !== "open") {
        return yield* finish("closed", `the pull request was ${standing.value.state}`);
      }
      let changed: boolean;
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
          return yield* finish("broken", `the agent couldn't take the CI fix: ${fixed.reason}`);
        }
        changed = true;
      } else {
        yield* sleep(`review/${rounds}/wait`, `${payload.reviewWaitMinutes ?? 10} minutes`);
        const reviewed = yield* agent.try(`review/${rounds}`, {
          thread,
          brief: reviewBrief({ url: pr }),
          returns: Schema.Struct({ changed: Schema.Boolean }),
          timeout: "2 hours",
        });
        if (reviewed.outcome === "failed") {
          return yield* finish("broken", `the agent couldn't take the review: ${reviewed.reason}`);
        }
        changed = reviewed.value.changed;
      }
      if (!changed) break;
      if (rounds === ROUNDS) {
        return yield* finish(
          "failed",
          `the pull request still needed changes after ${ROUNDS} rounds`,
        );
      }
      verdict = yield* checks(rounds + 1, thread);
      if (verdict.status !== "passed")
        return yield* finish(verdict.status as "failed", verdict.reason);
      head = verdict.head!;
      const pushed = yield* agent.try(`push/${rounds}`, {
        thread,
        brief: pushBrief({ branch, head }),
        timeout: "1 hour",
      });
      if (pushed.outcome === "failed") {
        return yield* finish("broken", `the agent couldn't push: ${pushed.reason}`);
      }
      const pushing = yield* own(`push/${rounds}/check`, head);
      if (pushing.outcome === "failed") {
        return yield* finish("broken", `the pull request couldn't be read: ${pushing.reason}`);
      }
      if (pushing.value !== null) return yield* finish("failed", pushing.value);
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
    return yield* finish("ready", "");
  }),
);
