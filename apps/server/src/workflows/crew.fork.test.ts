/* oxlint-disable effecttsgo/node-builtin-import -- workflow engine test sets up real git repos on disk */
// fork/workflows' spec.ts, triage.ts and debate.ts in the real engine, with real git and stand-in agents that misbehave
// as real ones do: they leave work uncommitted, write where they were told to read, and claim what isn't so.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Schema from "effect/Schema";

import WorkflowsMigration from "../persistence/Migrations/110_Workflows.ts";
import WorkflowSkippedRunsMigration from "../persistence/Migrations/113_WorkflowSkippedRuns.ts";
import WorkflowRunTagsMigration from "../persistence/Migrations/115_WorkflowRunTags.ts";
import WorkflowMailSenderMigration from "../persistence/Migrations/117_WorkflowMailSender.ts";
import WorkflowPoolsMigration from "../persistence/Migrations/118_WorkflowPools.ts";
import WorkflowRunSubjectMigration from "../persistence/Migrations/119_WorkflowRunSubject.ts";
import WorkflowOpenedRunReceiptsMigration from "../persistence/Migrations/122_WorkflowOpenedRunReceipts.ts";
import WorkflowRunTagIndexMigration from "../persistence/Migrations/123_WorkflowRunTagIndex.ts";
import WorkflowRunResultPreviewsMigration from "../persistence/Migrations/131_WorkflowRunResultPreviews.ts";
import WorkflowStepMessageMigration from "../persistence/Migrations/182_WorkflowStepMessage.ts";
import { WorkflowAgents } from "./WorkflowAgents.ts";
import * as WorkflowEngine from "./WorkflowEngine.ts";
import { WorkflowForge, unavailable } from "./WorkflowForge.ts";
import { WorkflowHome } from "./WorkflowHome.ts";
import * as WorkflowRuntime from "./WorkflowRuntime.ts";
import { type ThreadUsage, WorkflowThreads } from "./WorkflowThreads.ts";
import * as Workflows from "./Workflows.ts";

const WORKFLOWS_SRC = NodePath.resolve(import.meta.dirname, "../../../../fork/workflows");

/** What a thread that spent nothing reports. */
const UNUSED: ThreadUsage = {
  turns: 0,
  inputTokens: 0,
  cachedInputTokens: 0,
  cacheCreationTokens: 0,
  outputTokens: 0,
  reasoningTokens: 0,
  incompleteTurns: 0,
  costUsd: 0,
  pricedUsd: 0,
  unpricedTokens: 0,
};

const PULL_REQUEST = "https://github.com/acme/web/pull/1";

// Either would be used before the repository's own core.sshCommand, and reach for the real GitHub.
delete process.env.GIT_SSH_COMMAND;
delete process.env.GIT_SSH;

interface Turn {
  readonly tree: string;
  readonly brief: string;
  readonly commit: (file: string) => void;
}
/** What the stand-in agent does at a step, and its answer; `"fail"` ends its turn in failure. */
type Script = Readonly<Record<string, (turn: Turn) => Schema.Json | "fail" | void>>;

const setup = Effect.fn("crewForkTest.setup")(function* (file: string, script: Script) {
  const home = yield* Effect.acquireRelease(
    Effect.sync(() =>
      NodeFS.realpathSync.native(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "crew-fork-"))),
    ),
    (dir) => Effect.sync(() => NodeFS.rmSync(dir, { recursive: true, force: true })),
  );
  const git = (cwd: string, ...args: ReadonlyArray<string>) =>
    NodeChildProcess.execFileSync("git", ["-c", "commit.gpgsign=false", ...args], {
      cwd,
      encoding: "utf8",
    }).trim();
  // origin is a GitHub address, as a delivery needs; its ssh reads the repository on this disk.
  const served = NodePath.join(home, "served");
  const origin = NodePath.join(served, "acme", "web.git");
  NodeFS.mkdirSync(NodePath.dirname(origin), { recursive: true });
  git(home, "init", "-q", "--bare", "-b", "main", origin);
  const ssh = NodePath.join(home, "ssh");
  NodeFS.writeFileSync(
    ssh,
    `#!/bin/sh\nexec sh -c "$(printf '%s' "$2" | sed -e 's#^git-#git #' -e "s#'/#'${served}/#")"\n`,
    { mode: 0o755 },
  );
  const project = NodePath.join(home, "project");
  git(
    home,
    "clone",
    "-q",
    "--config",
    `core.sshCommand=${ssh}`,
    "--config",
    "ssh.variant=simple",
    "ssh://git@github.com/acme/web.git",
    project,
  );
  git(project, "config", "user.name", "Test");
  git(project, "config", "user.email", "test@example.com");
  NodeFS.writeFileSync(NodePath.join(project, "README"), "web\n");
  git(project, "add", "README");
  git(project, "commit", "-qm", "base");
  git(project, "push", "-q", "origin", "HEAD:main");

  const workflowsDir = NodePath.join(home, "workflows");
  NodeFS.mkdirSync(workflowsDir);
  NodeFS.copyFileSync(NodePath.join(WORKFLOWS_SRC, file), NodePath.join(workflowsDir, file));
  NodeFS.cpSync(NodePath.join(WORKFLOWS_SRC, "lib"), NodePath.join(workflowsDir, "lib"), {
    recursive: true,
  });
  const database = NodeSqliteClient.layer({ filename: NodePath.join(home, "state.sqlite") });
  yield* Effect.provide(
    Effect.andThen(WorkflowsMigration, WorkflowSkippedRunsMigration).pipe(
      Effect.andThen(WorkflowRunTagsMigration),
      Effect.andThen(WorkflowMailSenderMigration),
      Effect.andThen(WorkflowPoolsMigration),
      Effect.andThen(WorkflowRunSubjectMigration),
      Effect.andThen(WorkflowOpenedRunReceiptsMigration),
      Effect.andThen(WorkflowRunTagIndexMigration),
      Effect.andThen(WorkflowRunResultPreviewsMigration),
      Effect.andThen(WorkflowStepMessageMigration),
    ),
    database,
  );

  // The one pull request is the branch it was opened from, read live. Its CI fails on that first head alone.
  let pull: { readonly branch: string; readonly failsOn: string } | null = null;
  const headOf = (branch: string) => git(origin, "rev-parse", `refs/heads/${branch}`);
  const forge = WorkflowForge.of({
    ...unavailable,
    pullRequests: {
      ...unavailable.pullRequests,
      read: () =>
        Effect.sync(() => {
          const headSha = headOf(pull!.branch);
          return {
            url: PULL_REQUEST,
            repository: "acme/web",
            number: 1,
            state: "open",
            headBranch: pull!.branch,
            headSha,
            mergeability: "mergeable",
            checks: [
              {
                name: "ci",
                status: headSha === pull!.failsOn ? "failure" : "success",
                description: null,
                url: null,
              },
            ],
          } as never;
        }),
    },
  });

  const steps: Array<{ readonly step: string; readonly thread: string }> = [];
  const trees = new Map<string, string>();
  const outputs = new Map<string, Schema.Json | "fail">();
  const agents = WorkflowAgents.of({
    start: (input) =>
      Effect.sync(() => {
        const { step } = input.origin;
        const threadId = input.thread ?? `thread-${step}`;
        steps.push({ step, thread: threadId });
        const launch = input.launch as
          | { readonly workspace?: { readonly worktreePath?: string } }
          | undefined;
        if (launch?.workspace?.worktreePath !== undefined) {
          trees.set(threadId, launch.workspace.worktreePath);
        }
        const tree = trees.get(threadId)!;
        if (step === "open") {
          const branch = git(tree, "branch", "--show-current");
          pull = { branch, failsOn: headOf(branch) };
          outputs.set(input.key, { url: PULL_REQUEST });
        }
        const answer = script[step]?.({
          tree,
          brief: input.prompt,
          commit: (name) => {
            NodeFS.writeFileSync(NodePath.join(tree, name), `${name}\n`);
            git(tree, "add", "-A");
            git(tree, "commit", "-qm", name);
          },
        });
        if (answer !== undefined) outputs.set(input.key, answer);
        return { threadId, turnId: input.key };
      }),
    result: (turn) =>
      Effect.sync(() => {
        const output = outputs.get(turn.turnId);
        if (output === "fail") return { ending: "failed" as const, detail: "it broke", reply: "" };
        return {
          ending: "completed" as const,
          detail: "",
          reply: "done",
          ...(output === undefined ? {} : { output }),
        };
      }),
    interrupt: () => Effect.succeed("stopped" as const),
  });
  const runtime = Layer.effectContext(
    WorkflowRuntime.make(
      Effect.succeed((definitions) =>
        WorkflowEngine.layer(definitions).pipe(
          Layer.provide(Layer.succeed(WorkflowAgents, agents)),
          Layer.provide(Layer.succeed(WorkflowForge, forge)),
          Layer.provide(
            Layer.succeed(
              WorkflowThreads,
              WorkflowThreads.of({
                usage: () => Effect.succeed(UNUSED),
                post: () => Effect.void,
                provider: () => Effect.succeed(null),
              }),
            ),
          ),
          Layer.provide(Layer.succeed(WorkflowHome, { dir: home })),
          Layer.provide(database),
          Layer.provide(NodeCrypto.layer),
        ),
      ),
      workflowsDir,
      Effect.succeed(true),
    ),
  );
  return { home, project, origin, git, steps, runtime };
});

const start = (workflow: string, payload: Schema.Json) =>
  Effect.gen(function* () {
    const workflows = yield* Workflows.Workflows;
    return (yield* workflows.start(workflow, payload, { idempotencyKey: "one" })).runId;
  });

/** Until the run ends, pauses, or asks `question`. */
const until = (runId: string, question?: string) =>
  Effect.gen(function* () {
    const workflows = yield* Workflows.Workflows;
    return yield* workflows.waitFor(
      runId,
      (one) =>
        one.endedAt !== null ||
        one.status === "paused" ||
        (question !== undefined && one.status === "waiting" && one.detail === question),
    );
  });

const answer = (runId: string, name: string, choice: string, reason?: string) =>
  Effect.gen(function* () {
    const workflows = yield* Workflows.Workflows;
    const run = yield* until(runId, name);
    assert.equal(run.status, "waiting", `${run.status}: ${String(run.detail)}`);
    yield* workflows.answer(runId, name, { choice, ...(reason === undefined ? {} : { reason }) });
  });

const PLAN = {
  title: "Two files",
  summary: "Adds one and two",
  criteria: [
    { id: "c1", text: "one is there" },
    { id: "c2", text: "two is there" },
  ],
  cards: [
    { title: "One", task: "Add one", criteria: ["c1"] },
    { title: "Two", task: "Add two", criteria: ["c2"] },
  ],
  assumptions: [],
  leftOut: [],
};
const verdict = (c1: boolean, c2: boolean) => ({
  criteria: [
    { id: "c1", met: c1, evidence: "ls" },
    { id: "c2", met: c2, evidence: "ls says no" },
  ],
});

describe("the spec, triage and debate workflows in the engine", () => {
  it.live(
    "a spec is planned, changed by a person, built card by card, and done once verified",
    () =>
      Effect.gen(function* () {
        const seen: Record<string, string> = {};
        const { home, project, git, steps, runtime } = yield* setup("spec.ts", {
          // The planner writes a file though it was told not to, and forgets a criterion the first time.
          plan: ({ tree }) => {
            NodeFS.writeFileSync(NodePath.join(tree, "PLAN.md"), "mine\n");
            return { ...PLAN, cards: [PLAN.cards[0]!] };
          },
          "plan/1/fix": ({ brief }) => {
            seen.fix = brief;
            return PLAN;
          },
          "plan/1/change": ({ brief }) => {
            seen.change = brief;
            return { ...PLAN, title: "Two small files" };
          },
          "card/1": ({ commit }) => commit("one"),
          "card/2": ({ tree }) => {
            seen.tree = NodeFS.readdirSync(tree).join(" ");
            NodeFS.writeFileSync(NodePath.join(tree, "wrong"), "wrong\n");
          },
          "card/2/commit": ({ commit }) => commit("wrong"),
          // The verifier commits what it was only to judge.
          "verify/1": ({ commit }) => {
            commit("two");
            return verdict(true, false);
          },
          "rework/1": ({ tree, brief, commit }) => {
            seen.rework = brief;
            seen.beforeRework = NodeFS.readdirSync(tree).join(" ");
            commit("two");
          },
          "verify/2": () => verdict(true, true),
        });
        yield* Effect.gen(function* () {
          const runId = yield* start("spec", {
            project,
            spec: "One and two",
            command: "test -f one",
          });
          yield* answer(runId, "approve/1", "change it", "Call it small");
          yield* answer(runId, "approve/2", "build");
          const run = yield* until(runId);
          assert.equal(run.status, "completed", `${run.status}: ${String(run.detail)}`);
          const result = run.result as { status: string; branch: string; head: string; pr: null };
          assert.deepInclude(result, { status: "done", pr: null });
          assert.include(seen.fix, "no card covers criterion c2");
          assert.include(seen.change, "Call it small");
          // Card 2 saw card 1's commit and not the planner's stray file.
          assert.notInclude(seen.tree, "PLAN.md");
          assert.include(seen.tree, "one");
          // The verifier's own commit went, so it can't make its criterion true.
          assert.notInclude(seen.beforeRework, "two");
          assert.include(seen.rework, "ls says no");
          assert.notInclude(seen.rework, "one is there");
          const thread = (step: string) => steps.find((one) => one.step === step)?.thread;
          assert.equal(thread("rework/1"), thread("card/2"));
          assert.notEqual(thread("verify/2"), thread("verify/1"));
          // The branch holds the work; nothing was pushed; the worktree stays for its threads.
          assert.equal(git(project, "rev-parse", result.branch), result.head);
          assert.equal(git(project, "log", "--format=%s", result.branch), "two\nwrong\none\nbase");
          assert.equal(git(project, "ls-remote", "--heads", "origin").split("\n").length, 1);
          assert.isTrue(NodeFS.existsSync(NodePath.join(home, "spec", runId)));
        }).pipe(Effect.provide(runtime));
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live("work nobody committed pauses the run, and resuming takes it once a person has", () =>
    Effect.gen(function* () {
      const { home, project, git, runtime } = yield* setup("spec.ts", {
        plan: () => PLAN,
        "card/1": ({ commit }) => commit("one"),
        "card/2": ({ tree }) => NodeFS.writeFileSync(NodePath.join(tree, "two"), "two\n"),
        // A verifier that leaves the worktree on no branch, at the same commit.
        "verify/1": ({ tree }) => {
          NodeChildProcess.execFileSync("git", ["checkout", "-q", "--detach"], { cwd: tree });
          return verdict(true, true);
        },
      });
      yield* Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const runId = yield* start("spec", { project, spec: "One and two", approve: false });
        const paused = yield* until(runId);
        assert.equal(paused.status, "paused", `${paused.status}: ${String(paused.detail)}`);
        const tree = NodePath.join(home, "spec", runId);
        git(tree, "add", "two");
        git(tree, "commit", "-qm", "two, by hand");
        yield* workflows.resume(runId);
        const run = yield* workflows.waitFor(runId, (one) => one.endedAt !== null);
        const result = run.result as { status: string; branch: string };
        assert.equal(result.status, "done", String(run.detail));
        assert.equal(git(project, "log", "-1", "--format=%s", result.branch), "two, by hand");
        assert.equal(git(tree, "branch", "--show-current"), result.branch);
      }).pipe(Effect.provide(runtime));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live("a fix for a pull request's CI that breaks a criterion isn't pushed", () =>
    Effect.gen(function* () {
      const { home, project, origin, git, steps, runtime } = yield* setup("spec.ts", {
        plan: () => PLAN,
        "card/1": ({ commit }) => commit("one"),
        "card/2": ({ commit }) => commit("two"),
        "verify/1": () => verdict(true, true),
        "ci/1/fix": ({ tree, commit }) => {
          NodeFS.rmSync(NodePath.join(tree, "two"));
          commit("ci-fix");
        },
        "deliver/2/verify": () => verdict(true, false),
      });
      yield* Effect.gen(function* () {
        const runId = yield* start("spec", {
          project,
          spec: "One and two",
          approve: false,
          command: "test -f one",
          deliver: "pr",
        });
        const run = yield* until(runId);
        assert.equal(run.status, "completed", `${run.status}: ${String(run.detail)}`);
        const result = run.result as {
          status: string;
          reason: string;
          pr: string;
          branch: string;
          head: string;
          criteria: ReadonlyArray<{ id: string; met: boolean }>;
        };
        assert.equal(result.status, "unmet");
        assert.include(result.reason, "c2");
        assert.equal(result.pr, PULL_REQUEST);
        assert.equal(steps.at(-1)?.step, "deliver/2/verify");
        // The answer is about the fix, which stayed here; the pull request has the commit that was verified.
        assert.deepEqual(
          result.criteria.map(({ met }) => met),
          [true, false],
        );
        assert.equal(git(project, "log", "-1", "--format=%s", result.head), "ci-fix");
        assert.equal(git(origin, "log", "-1", "--format=%s", result.branch), "two");
        // Its branch is on origin, and it still holds the run's work: the threads keep their files.
        assert.isTrue(NodeFS.existsSync(NodePath.join(home, "spec", runId)));
      }).pipe(Effect.provide(runtime));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live("criteria still unmet after the last round end the run as unmet, never as done", () =>
    Effect.gen(function* () {
      const { project, runtime } = yield* setup("spec.ts", {
        plan: () => PLAN,
        "card/1": ({ commit }) => commit("one"),
        "card/2": ({ commit }) => commit("wrong"),
        "verify/1": () => ({ criteria: [verdict(true, true).criteria[0]!] }),
      });
      yield* Effect.gen(function* () {
        const runId = yield* start("spec", { project, spec: "…", approve: false, rounds: 0 });
        const run = yield* until(runId);
        assert.equal(run.status, "completed", String(run.detail));
        const result = run.result as { status: string; reason: string };
        assert.equal(result.status, "unmet");
        assert.include(result.reason, "c2");
      }).pipe(Effect.provide(runtime));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live("a plan a person stops leaves no worktree and no branch", () =>
    Effect.gen(function* () {
      const { home, project, git, runtime } = yield* setup("spec.ts", { plan: () => PLAN });
      yield* Effect.gen(function* () {
        const runId = yield* start("spec", { project, spec: "One and two" });
        yield* answer(runId, "approve/1", "stop");
        assert.equal((yield* until(runId)).status, "stopped");
        assert.isFalse(NodeFS.existsSync(NodePath.join(home, "spec", runId)));
        assert.equal(git(project, "branch", "--list", "spec/*"), "");
      }).pipe(Effect.provide(runtime));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live("triage takes an objection back to the investigator, then fixes only when told to", () =>
    Effect.gen(function* () {
      const findings = {
        reproduced: true,
        how: "node x",
        cause: "a typo",
        evidence: ["it printed 1"],
        since: "",
        severity: "high",
        confidence: "low",
        fix: "correct it",
        workaround: "",
      };
      const seen: Record<string, string> = {};
      const met = ["cause", "test", "scope"].map((id) => ({ id, met: true, evidence: "ran it" }));
      const script: Script = {
        investigate: () => findings,
        "challenge/1": () => ({ holds: false, why: "it fails without the typo too" }),
        "investigate/again": ({ brief }) => {
          seen.again = brief;
          return { ...findings, cause: "a race", confidence: "high" };
        },
        "challenge/2": ({ brief }) => {
          seen.second = brief;
          return { holds: true, why: "tried twice" };
        },
        fix: ({ commit }) => commit("fixed"),
        "verify/1": () => ({ criteria: met }),
      };
      const { home, project, git, steps, runtime } = yield* setup("triage.ts", script);
      yield* Effect.gen(function* () {
        const runId = yield* start("triage", { project, report: "It crashes" });
        yield* answer(runId, "fix-it", "fix");
        const run = yield* until(runId);
        assert.equal(run.status, "completed", `${run.status}: ${String(run.detail)}`);
        const result = run.result as {
          findings: { cause: string };
          challenge: { holds: boolean };
          work: { status: string; branch: string };
        };
        assert.equal(result.findings.cause, "a race");
        assert.isTrue(result.challenge.holds);
        assert.equal(result.work.status, "done");
        assert.include(seen.again, "without the typo");
        assert.include(seen.second, "a race");
        assert.equal(git(project, "log", "-1", "--format=%s", result.work.branch), "fixed");
        assert.equal(steps.filter((one) => one.step === "fix").length, 1);

        const workflows = yield* Workflows.Workflows;
        const left = yield* workflows.start(
          "triage",
          { project, report: "It crashes", fix: "never" },
          { idempotencyKey: "two" },
        );
        const ended = yield* until(left.runId);
        assert.isNull((ended.result as { work: null }).work);
        assert.equal(steps.filter((one) => one.step === "fix").length, 1);
        assert.isFalse(NodeFS.existsSync(NodePath.join(home, "triage", left.runId)));
      }).pipe(Effect.provide(runtime));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live(
    "a debate goes on while minds change, without a seat that failed, and leaves nothing",
    () =>
      Effect.gen(function* () {
        const opinion = (position: string) => ({
          position,
          reasons: ["because"],
          evidence: ["read it"],
          risks: [],
          confidence: "medium",
        });
        const again = (position: string, changed: boolean) => ({
          ...opinion(position),
          changed,
          answer: "",
        });
        const seen: Record<string, string> = {};
        const { home, project, git, steps, runtime } = yield* setup("debate.ts", {
          "seat/1": () => opinion("Rewrite it"),
          "seat/2": () => opinion("Leave it alone"),
          "seat/3": () => "fail",
          "seat/1/round/1": ({ brief }) => {
            seen.first = brief;
            return again("Leave it, but test it", true);
          },
          "seat/2/round/1": () => again("Leave it alone", false),
          "seat/1/round/2": () => again("Leave it, but test it", false),
          "seat/2/round/2": () => again("Leave it alone", false),
          judge: ({ brief, commit }) => {
            seen.judge = brief;
            commit("verdict");
            return {
              decision: "Leave it and test it",
              why: "evidence",
              dissent: "",
              changesIf: "",
              next: [],
              confidence: "high",
            };
          },
        });
        yield* Effect.gen(function* () {
          const runId = yield* start("debate", { project, question: "Rewrite it?", rounds: 3 });
          const run = yield* until(runId);
          assert.equal(run.status, "completed", `${run.status}: ${String(run.detail)}`);
          const result = run.result as {
            decision: string;
            rounds: number;
            absent: ReadonlyArray<string>;
            seats: ReadonlyArray<{ role: string; position: string }>;
          };
          assert.equal(result.decision, "Leave it and test it");
          assert.equal(result.rounds, 2);
          assert.lengthOf(result.absent, 1);
          assert.include(result.absent[0], "User: ");
          assert.deepStrictEqual(
            result.seats.map((one) => one.position),
            ["Leave it, but test it", "Leave it alone"],
          );
          // Each sees the others' answers and not its own.
          assert.include(seen.first, "Leave it alone");
          assert.notInclude(seen.first, "Rewrite it");
          assert.include(seen.judge, "Leave it, but test it");
          assert.notInclude(steps.map((one) => one.step).join(), "round/3");
          assert.isFalse(NodeFS.existsSync(NodePath.join(home, "debate", runId)));
          assert.equal(git(project, "branch", "--list", "debate/*"), "");
        }).pipe(Effect.provide(runtime));
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );
});
