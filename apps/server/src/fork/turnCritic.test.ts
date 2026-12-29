// A thread's critic (fork/turnCritic.ts): a "revise" verdict sends the agent back, at most the rounds set per message
// of the person's; a pass or the limit only leaves a notice; with no model set, another vendor's reviews.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { MessageId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import type { TurnReviewGenerationInput } from "@t3tools/provider-core/server/textGeneration";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { makeMessage, makeRun, makeThread, runEvent } from "../../testkit/PersistenceFixtures.ts";
import * as CheckpointDiffQuery from "../checkpointing/CheckpointDiffQuery.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as IssueService from "../issue/IssueService.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as ProjectMemory from "./projectMemory.ts";
import * as TurnCritic from "./turnCritic.ts";

const threadId = ThreadId.make("thread-critic");
const now = DateTime.makeUnsafe(Date.parse("2026-12-20T09:00:00.000Z"));
const thread = {
  ...makeThread(threadId, now),
  issues: [
    { projectId: "p", tracker: "github", host: "github.com", scope: "acme/app", key: "7" },
  ].map((link) => ({ ...link, displayKey: "#7", title: "Round totals", url: "", source: "user" })),
} as unknown as ReturnType<typeof makeThread>;

const snapshot = (instanceId: string, driver: string) =>
  ({
    instanceId: ProviderInstanceId.make(instanceId),
    driver,
    enabled: true,
    installed: true,
    auth: { status: "authenticated" },
    status: "ready",
    models: [],
  }) as unknown as ServerProvider;

interface World {
  readonly runs: Array<OrchestrationV2Run>;
  readonly messages: Map<string, ReturnType<typeof makeMessage>>;
  readonly verdicts: Array<"pass" | "revise">;
  /** What Alchemi prints; null where it isn't installed. */
  alchemi: { readonly stdout: string; readonly stderr: string } | null;
  duringReview?: () => void;
}

const harness = Effect.gen(function* () {
  const events = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
  const notices = yield* Queue.unbounded<{ readonly title: string; readonly message: string }>();
  const sent = yield* Queue.unbounded<{ readonly messageId: string; readonly text: string }>();
  const reviewed = yield* Queue.unbounded<TurnReviewGenerationInput>();
  const world: World = { runs: [], messages: new Map(), verdicts: [], alchemi: null };
  const commands = yield* Queue.unbounded<ReadonlyArray<string>>();

  const fakes = Layer.mergeAll(
    Layer.succeed(Orchestrator.OrchestratorV2, {
      streamDomainEvents: Stream.fromQueue(events),
      hasUnsettledCheckpointCapture: () => Effect.succeed(false),
      dispatch: (command: { readonly messageId: string; readonly text: string }) =>
        Queue.offer(sent, { messageId: command.messageId, text: command.text }).pipe(
          Effect.as({ sequence: 1 }),
        ),
    } as unknown as Orchestrator.OrchestratorV2["Service"]),
    Layer.succeed(ProjectionStore.ProjectionStoreV2, {
      getThread: () => Effect.succeed(thread),
      getThreadRecords: (
        _threadId: ThreadId,
        _fields: unknown,
        filter: { messageRunIds?: [RunId] },
      ) =>
        Effect.succeed({
          thread,
          runs: [...world.runs],
          messages: [...world.messages.values()].filter(
            (message) => message.runId === filter.messageRunIds?.[0],
          ),
        }),
      getCheckpointContext: () =>
        Effect.succeed({
          checkpoints: world.runs.map((run) => ({
            runId: run.id,
            scopeId: "scope-critic",
            ordinalWithinScope: run.ordinal,
            appRunOrdinal: run.ordinal,
            status: "ready",
            ref: `refs/checkpoints/${run.ordinal}`,
          })),
          checkpointScopes: [{ id: "scope-critic", cwd: "/tmp" }],
        }),
      getMessagesById: (_threadId: ThreadId, ids: ReadonlyArray<MessageId>) =>
        Effect.succeed(
          new Map(
            ids.flatMap((id) => {
              const message = world.messages.get(id);
              return message === undefined ? [] : [[id, message] as const];
            }),
          ),
        ),
    } as unknown as ProjectionStore.ProjectionStoreV2["Service"]),
    Layer.succeed(ProjectStore.ProjectStoreV2, {
      get: () => Effect.succeedSome({ workspaceRoot: "/tmp", title: "acme/app" }),
    } as unknown as ProjectStore.ProjectStoreV2["Service"]),
    Layer.succeed(EventSink.EventSinkV2, {
      write: (input: {
        readonly events: ReadonlyArray<{ readonly payload: { title: string; message: string } }>;
      }) =>
        Effect.forEach(input.events, (event) =>
          Queue.offer(notices, { title: event.payload.title, message: event.payload.message }),
        ).pipe(Effect.as([])),
    } as unknown as EventSink.EventSinkV2["Service"]),
    Layer.succeed(CheckpointDiffQuery.CheckpointDiffQuery, {
      getTurnDiff: (range: { readonly fromTurnCount: number; readonly toTurnCount: number }) =>
        Effect.succeed({ diff: `+ turns ${range.fromTurnCount} to ${range.toTurnCount}\n` }),
    } as unknown as CheckpointDiffQuery.CheckpointDiffQuery["Service"]),
    Layer.succeed(TextGeneration.TextGeneration, {
      generateTurnReview: (input: TurnReviewGenerationInput) =>
        Queue.offer(reviewed, input).pipe(
          Effect.tap(() => Effect.sync(() => world.duringReview?.())),
          Effect.as({
            verdict: world.verdicts.shift() ?? "pass",
            feedback: "Add the missing test.",
            lesson: input.learn === undefined ? "" : "Totals round only in the invoice.",
          }),
        ),
    } as unknown as TextGeneration.TextGeneration["Service"]),
    Layer.succeed(ProcessRunner.ProcessRunner, {
      run: (input: ProcessRunner.ProcessRunInput) =>
        Queue.offer(commands, [input.command, ...input.args]).pipe(
          Effect.andThen(
            world.alchemi === null
              ? Effect.fail(
                  new ProcessRunner.ProcessSpawnError({
                    command: input.command,
                    argumentCount: input.args.length,
                    cause: new Error("ENOENT"),
                  }),
                )
              : Effect.succeed(world.alchemi),
          ),
        ),
    } as unknown as ProcessRunner.ProcessRunner["Service"]),
    Layer.succeed(IssueService.IssueService, {
      detail: () => Effect.succeed({ title: "Round totals up", body: "Only in the invoice." }),
    } as unknown as IssueService.IssueService["Service"]),
    Layer.succeed(ProviderRegistry.ProviderRegistry, {
      getProviders: Effect.succeed([
        snapshot("codex", "codex"),
        snapshot("claudeAgent", "claudeAgent"),
      ]),
    } as unknown as ProviderRegistry.ProviderRegistry["Service"]),
    ServerSettings.layerTest(),
    IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layerSecureRandom)),
    NodeCrypto.layerDigest,
    NodeServices.layer,
  );
  const database = yield* Layer.build(NodeSqliteClient.layer({ filename: ":memory:" }));
  yield* Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE workflow_store (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL)`;
  }).pipe(Effect.provideContext(database));
  // Built in the test's scope, so the critic keeps watching finished turns until the test ends.
  const services = yield* Layer.build(
    TurnCritic.layer.pipe(
      Layer.provideMerge(ProjectMemory.layer),
      Layer.provide(fakes),
      Layer.provide(Layer.succeedContext(database)),
    ),
  );
  const memory = Context.get(services, ProjectMemory.ProjectMemory);
  const critic = Context.get(services, TurnCritic.TurnCritic);

  let ordinal = 0;
  /** A finished turn: the person's message, or the critic's when `messageId` is given. */
  const finish = (messageId?: string) => {
    ordinal += 1;
    const runId = RunId.make(`run-${ordinal}`);
    const userMessageId = MessageId.make(messageId ?? `person-${ordinal}`);
    const run = makeRun(threadId, runId, now, { ordinal, userMessageId, status: "completed" });
    world.runs.push(run);
    world.messages.set(
      userMessageId,
      makeMessage(threadId, userMessageId, now, {
        role: "user",
        runId,
        text: `Request ${ordinal}`,
      }),
    );
    world.messages.set(
      `reply-${ordinal}`,
      makeMessage(threadId, MessageId.make(`reply-${ordinal}`), now, { runId, text: "Done." }),
    );
    return Queue.offer(events, runEvent(`event-${ordinal}`, "run.updated", run));
  };
  return { critic, world, finish, events, notices, sent, reviewed, commands, memory };
});

it.layer(NodeServices.layer)("TurnCritic", (it) => {
  it.effect(
    "sends the agent back until the rounds run out, and counts again from the person's next message",
    () =>
      Effect.gen(function* () {
        const { critic, world, finish, notices, sent, reviewed } = yield* harness;
        yield* critic.set(threadId, { goal: "", maxRounds: 1, model: null });

        world.verdicts.push("revise");
        yield* finish();
        assert.strictEqual(
          (yield* Queue.take(notices)).title,
          "Critic sent this back (round 1 of 1)",
        );
        const back = yield* Queue.take(sent);
        assert.ok(back.messageId.startsWith("turn-critic:"));
        assert.include(back.text, "Add the missing test.");
        // Another vendor than the thread's Codex, with no model set.
        assert.strictEqual((yield* Queue.take(reviewed)).modelSelection.instanceId, "claudeAgent");

        // The agent's answer to the critic: judged against the person's request, and the limit holds.
        world.verdicts.push("revise");
        yield* finish(back.messageId);
        assert.strictEqual(
          (yield* Queue.take(notices)).title,
          "Critic: still not done after 1 round",
        );
        const again = yield* Queue.take(reviewed);
        assert.strictEqual(again.request, "Request 1");
        // Everything since that request, not only this round's changes.
        assert.include(again.diff, "turns 0 to 2");
        assert.strictEqual(yield* Queue.size(sent), 0);

        world.verdicts.push("revise");
        yield* finish();
        assert.strictEqual(
          (yield* Queue.take(notices)).title,
          "Critic sent this back (round 1 of 1)",
        );
        assert.ok((yield* Queue.take(sent)).messageId.startsWith("turn-critic:"));
        assert.deepStrictEqual(yield* critic.get(threadId), {
          config: { goal: "", maxRounds: 1, model: null },
          rounds: 1,
        });
      }),
  );

  it.effect("a pass only leaves a notice, and clearing removes the critic", () =>
    Effect.gen(function* () {
      const { critic, finish, notices, sent, reviewed } = yield* harness;
      yield* critic.set(threadId, { goal: "tests pass", maxRounds: 3, model: null });
      yield* finish();
      const passed = yield* Queue.take(notices);
      assert.strictEqual(passed.title, "Critic: done");
      assert.ok(passed.message.startsWith("Critic: done\n\n"));
      assert.strictEqual((yield* Queue.take(reviewed)).goal, "tests pass");
      assert.strictEqual(yield* Queue.size(sent), 0);

      assert.isTrue(yield* critic.clear(threadId));
      assert.isNull(yield* critic.get(threadId));
      assert.isFalse(yield* critic.clear(threadId));
    }),
  );

  it.effect(
    "the reviewer gets Alchemi's findings and the linked issue, and the notice counts them",
    () =>
      Effect.gen(function* () {
        const { critic, world, finish, notices, reviewed, commands } = yield* harness;
        yield* critic.set(threadId, { goal: "", maxRounds: 1, model: null, skipPaths: ["vendor"] });
        const finding = {
          priority: "blocker",
          rule: "change.missing-module",
          file: "src/a.ts",
          line: 3,
          title: "An import lost its local module",
          evidence: "It resolved to src/b.ts.",
          action: "Restore it.",
        };
        const report = {
          findings: [finding],
          unparsed: ["src/c.ts", "old.ts"],
          impact: { changed: ["src/a.ts", "src/c.ts"] },
        };
        world.alchemi = { stdout: JSON.stringify(report), stderr: "" };
        yield* finish();
        assert.include(
          (yield* Queue.take(notices)).message,
          "Alchemi: 1 new finding in 2 changed source files, 1 of them unreadable to it.",
        );
        const input = yield* Queue.take(reviewed);
        assert.include(input.checks, "[blocker] change.missing-module at src/a.ts:3");
        assert.include(input.checks, "could not read: src/c.ts");
        assert.notInclude(input.checks, "old.ts");
        assert.include(input.issues, "#7: Round totals up\nOnly in the invoice.");
        const command = yield* Queue.take(commands);
        assert.include(command, "refs/checkpoints/1");
        assert.include(command, "--exclude=vendor");

        // No report: the review goes on, and the person learns why the checks are missing.
        world.alchemi = { stdout: "", stderr: "alchemi: --exclude matches no file\n" };
        yield* finish();
        assert.include(
          (yield* Queue.take(notices)).message,
          "Alchemi's checks didn't run: --exclude matches no file.",
        );
        assert.isUndefined((yield* Queue.take(reviewed)).checks);

        world.alchemi = null;
        yield* finish();
        assert.notInclude((yield* Queue.take(notices)).message, "Alchemi");
      }),
  );

  it.effect(
    "a corrected and passed request leaves its lesson in project memory; others don't",
    () =>
      Effect.gen(function* () {
        const { critic, world, finish, notices, sent, reviewed, memory } = yield* harness;
        yield* critic.set(threadId, { goal: "", maxRounds: 3, model: null, learn: true });
        yield* finish();
        yield* Queue.take(notices);
        assert.isUndefined((yield* Queue.take(reviewed)).learn);
        assert.deepStrictEqual((yield* memory.list(thread.projectId)).notes, []);

        world.verdicts.push("revise");
        yield* finish();
        yield* Queue.take(notices);
        yield* Queue.take(reviewed);
        yield* finish((yield* Queue.take(sent)).messageId);
        assert.include(
          (yield* Queue.take(notices)).message,
          "Saved to project memory: Totals round only in the invoice.",
        );
        assert.deepStrictEqual((yield* Queue.take(reviewed)).earlier, ["Add the missing test."]);
        const [note] = (yield* memory.list(thread.projectId)).notes;
        assert.deepInclude(note, { kind: "correction", threadId });
      }),
  );

  it.effect("feedback isn't sent when a newer message arrived during the review", () =>
    Effect.gen(function* () {
      const { critic, world, finish, notices, sent } = yield* harness;
      yield* critic.set(threadId, { goal: "", maxRounds: 3, model: null });
      world.verdicts.push("revise");
      world.duringReview = () => {
        world.runs.push(
          makeRun(threadId, RunId.make("run-newer"), now, { ordinal: 9, status: "running" }),
        );
      };
      yield* finish();
      assert.strictEqual((yield* Queue.take(notices)).title, "Critic: changes suggested");
      assert.strictEqual(yield* Queue.size(sent), 0);
    }),
  );
});
