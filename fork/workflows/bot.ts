// The bots (fork/workflows/BOTS.md), installed with lib/: a project's room, whose keeper passes messages on; the room
// workflow, which decides in plain code which bots a message reaches; and the bot, which takes one in a worktree of
// its own, under its task's ceiling, delivers an answer, a branch or a pull request, and reports. A room opens once:
//   invapp workflow start room-open --key room-open/<n> --input '{"project":"/…","model":{"instanceId":"…","model":"…"}}'
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  addSpent,
  addressed,
  applyMemory,
  botBranch,
  botBrief,
  botPrRefusal,
  botTitle,
  capNote,
  claimRoom,
  dayOf,
  dayQuestion,
  dayReached,
  deliveryNote,
  keeperBrief,
  memoryNotes,
  memoryOf,
  newTerminator,
  openerBrief,
  parseStop,
  prBrief,
  projectBotTag,
  projectTag,
  readBot,
  releaseClaim,
  reportLine,
  roomNotice,
  roomReport,
  roomThread,
  rosterOf,
  selectRunsToStop,
  settleRoom,
  stopNotice,
  taskCeiling,
} from "./lib/bot.mjs";
import { repositoryOf } from "./lib/loop.mjs";
import { ceilingStop, isCodex, modelFor, spentOf } from "./lib/team.mjs";
import {
  addWorktree,
  originOf,
  pruneWorktrees,
  pushBranch,
  removeEmptyBranch,
  removeWorktree,
  worktreePool,
} from "./lib/worktree.mjs";

const {
  workflow,
  step,
  agent,
  ask,
  title,
  tags,
  stop,
  start,
  runs,
  cancel,
  store,
  threads,
  subject,
  pullRequests,
  within,
} = T3;

const Thread = Schema.Struct({
  threadId: Schema.String,
  environment: Schema.optional(Schema.String),
});
const Options = Schema.optional(
  Schema.Array(
    Schema.Struct({
      id: Schema.String,
      value: Schema.Union([Schema.String, Schema.Number, Schema.Boolean]),
    }),
  ),
);
const Model = Schema.Struct({
  instanceId: Schema.String,
  model: Schema.String,
  options: Options,
});
const Bot = Schema.Struct({
  name: Schema.String,
  project: Schema.String,
  // `ceiling`: whether the agent holds a spend ceiling (BOTS.md, "Agents and the task's cap").
  agent: Schema.Struct({
    instanceId: Schema.String,
    model: Schema.String,
    options: Options,
    ceiling: Schema.optional(Schema.Boolean),
  }),
  instructions: Schema.String,
  base: Schema.String,
  deliver: Schema.Literals(["answer", "branch", "pr"]),
  budget: Schema.Struct({
    taskUsd: Schema.Union([Schema.Number, Schema.Literal("none")]),
    dayUsd: Schema.Number,
  }),
  listen: Schema.Boolean,
});
const Spent = Schema.Struct({ pricedUsd: Schema.Number, unpriced: Schema.Boolean });
const Day = Schema.Struct({
  pricedUsd: Schema.Number,
  unpriced: Schema.Boolean,
  runs: Schema.Array(Schema.String),
});
// A task's thread, listed with the day its spend goes to, from before its work starts until onEnd has counted it.
const Listed = Schema.Struct({ day: Schema.String, thread: Thread });
const Memory = Schema.Array(Schema.String);
const Merged = Schema.Struct({
  added: Schema.Number,
  forgotten: Schema.Number,
  dropped: Schema.Array(Schema.String),
  refused: Schema.Array(Schema.String),
});
const Work = Schema.Struct({
  answer: Schema.String,
  remember: Schema.Array(Schema.String),
  forget: Schema.Array(Schema.String),
});
const Repository = Schema.Struct({ host: Schema.String, repository: Schema.String });
// The run's subject and the host take only a web address, as the PR loop's delivery has it.
const WebAddress = Schema.String.check(
  Schema.makeFilter((url) => URL.canParse(url) && /^https?:$/u.test(new URL(url).protocol), {
    expected: "the pull request's web address",
  }),
);
const Project = Schema.String.check(Schema.isPattern(/^\//));
const Text = Schema.String.check(Schema.isPattern(/\S/));

const roomKey = (project: string) => `rooms/${project}`;
// A room's thread, or while its room-open run opens it, that run's claim (`{ claimedBy }`): read it with roomThread.
const roomEntry = (project: string) => store.entry(roomKey(project), Schema.Unknown);
const botKey = (name: string) => `bots/${name}`;
const memoryKey = (name: string) => `bots/${name}/memory`;
const dayKey = (name: string, day: string) => `bots/${name}/spent/${day}`;
const listedKey = (name: string, runId: string) => `bots/${name}/threads/${runId}`;
// A task's worktree, beside the workflows folder as the PR loop's and the team's are: in the home, by default.
const botFolder = (runId: string) => NodePath.join(import.meta.dirname, "..", "bots", runId);
// A thread whose usage can't be read is counted as unpriced, never as $0.
const UNREAD = { pricedUsd: 0, costUsd: null };

/** What the listed thread has spent, added to its day once for the run: from the body as it ends, or from onEnd. */
const countSpent = (name: string, runId: string, listed: typeof Listed.Type) =>
  Effect.gen(function* () {
    const used = yield* threads.usage(listed.thread).pipe(Effect.orElseSucceed(() => UNREAD));
    const spent = spentOf([used]);
    yield* store
      .entry(dayKey(name, listed.day), Day)
      .update((current: Option.Option<typeof Day.Type>) =>
        addSpent(Option.getOrNull(current), { run: runId, spent }),
      );
    return spent;
  });

const BotPayload = Schema.Struct({
  name: Schema.String.check(Schema.isPattern(/^[a-z](?:[a-z0-9-]{0,30}[a-z0-9])?$/)),
  project: Project,
  text: Text,
});
const BotResult = Schema.Struct({
  status: Schema.Literals(["answered", "refused", "stopped", "failed"]),
  answer: Schema.NullOr(Schema.String),
  reason: Schema.String,
  /** What the task's thread cost: unpriced usage marked so, never $0. */
  cost: Schema.NullOr(Spent),
  /** The spend ceiling its thread held; null for none. */
  ceiling: Schema.NullOr(Schema.Number),
  memory: Schema.NullOr(Merged),
  /** The branch pushed to origin, and the pull request opened from it. */
  branch: Schema.NullOr(Schema.String),
  pr: Schema.NullOr(Schema.String),
  /** Whether its report reached the room. */
  reported: Schema.Boolean,
});
type Status = typeof BotResult.Type.status;
type Pushed = { head: string | null } | { failed: string };
type Opened = { url: string } | { failed: string };

/** One task of one bot: in a worktree of its own, from origin's base, under its spend ceiling, reported to the room. */
const bot = workflow(
  "bot",
  {
    version: 2,
    payload: BotPayload,
    returns: BotResult,
    asks: { spend: "Bots at their day's cap" },
    // However the run ends, a cancel too, its thread's spend goes to its day once. Then its worktree goes, and its
    // branch with it when origin holds all of it. Cleanup never fails the run: what it can't remove, it names in the
    // server's log.
    onEnd: (payload, end) =>
      Effect.gen(function* () {
        const listed = store.entry(listedKey(payload.name, end.id), Listed);
        const thread = Option.getOrNull(yield* listed.get);
        if (thread !== null) {
          yield* countSpent(payload.name, end.id, thread);
          yield* listed.delete;
        }
        const left = yield* Effect.promise(async () => {
          const left: Array<string> = [];
          const path = botFolder(end.id);
          await removeWorktree({ project: payload.project, path }).catch(() => {
            try {
              NodeFS.rmSync(path, { recursive: true, force: true });
            } catch {
              left.push(path);
            }
          });
          await pruneWorktrees(payload.project).catch(() => left.push("git worktree prune"));
          const branch = botBranch(payload.name, end.id);
          await removeEmptyBranch({ project: payload.project, branch }).catch(() =>
            left.push(`the branch ${branch}`),
          );
          return left;
        });
        if (left.length > 0) yield* Effect.logWarning(`bot ${end.id} left: ${left.join(", ")}`);
      }),
  },
  Effect.fn(function* (payload, run) {
    const name = payload.name;
    yield* title(botTitle(name, payload.text));
    // The record and canonical project tag are read once in a step so replay never touches the filesystem.
    // `projectTag` stays optional so in-flight v2 runs that journaled `{ bot, problems, room }` before this change still decode.
    const read = yield* step(
      "record",
      {
        returns: Schema.Struct({
          bot: Schema.NullOr(Bot),
          problems: Schema.Array(Schema.String),
          room: Schema.NullOr(Thread),
          projectTag: Schema.optional(Schema.String),
        }),
      },
      Effect.gen(function* () {
        const raw = Option.getOrNull(yield* store.entry(botKey(name), Schema.Unknown).get);
        const room = roomThread(Option.getOrNull(yield* roomEntry(payload.project).get));
        return { ...readBot(name, raw), room, projectTag: projectTag(payload.project) };
      }),
    );
    yield* tags([
      "bot",
      `bot:${name}`,
      ...(read.projectTag === undefined
        ? []
        : [read.projectTag, projectBotTag(read.projectTag, name)]),
    ]);
    const report = (text: string) =>
      read.room === null
        ? Effect.succeed(false)
        : Effect.map(
            agent.try("report", { thread: read.room, brief: text, timeout: "30 minutes" }),
            (posted: { outcome: string }) => posted.outcome === "done",
          );
    // The task's thread once listed, and what it spent once counted: once, after its last turn.
    let listed: typeof Listed.Type | null = null;
    let cost: typeof Spent.Type | null = null;
    let ceiling: number | null = null;
    const counted = Effect.gen(function* () {
      if (listed === null || cost !== null) return cost;
      cost = yield* step("spent", { returns: Spent }, countSpent(name, run.id, listed));
      return cost;
    });
    const finish = (
      status: Status,
      reason: string,
      more: {
        answer?: string;
        memory?: typeof Merged.Type | null;
        notes?: ReadonlyArray<string | null>;
        branch?: string | null;
        pr?: string | null;
      } = {},
    ) =>
      Effect.gen(function* () {
        yield* counted;
        const answer = more.answer ?? null;
        const memory = more.memory ?? null;
        const notes = [
          ...(more.notes ?? []).filter((note): note is string => note !== null),
          ...(memory === null ? [] : memoryNotes(memory)),
        ];
        const reported = yield* report(
          reportLine({ name, answer: answer ?? `${status}: ${reason}`, runId: run.id, notes }),
        );
        return {
          status,
          answer,
          reason,
          cost,
          ceiling,
          memory,
          branch: more.branch ?? null,
          pr: more.pr ?? null,
          reported,
        };
      });

    const own = read.bot;
    if (own === null) return yield* finish("refused", read.problems.join("; "));
    if (own.project !== payload.project) {
      return yield* finish(
        "refused",
        `@${name} is a bot of ${own.project}, not of ${payload.project}`,
      );
    }

    // The day's cap (BOTS.md, "Spend"): at or past it, or not known to be under it, the bot asks and waits.
    const today = yield* step(
      "day",
      { returns: Schema.Struct({ day: Schema.String, spent: Schema.NullOr(Day) }) },
      Effect.gen(function* () {
        const day = dayOf(Date.now());
        return { day, spent: Option.getOrNull(yield* store.entry(dayKey(name, day), Day).get) };
      }),
    );
    const reached = dayReached(today.spent, own.budget.dayUsd);
    if (reached !== null) {
      const answer = yield* ask("spend", {
        kind: "spend",
        title: dayQuestion({ name, text: payload.text, reached }),
        choices: ["go on", "stop"],
      });
      if (Option.isNone(answer) || answer.value.choice !== "go on") {
        return yield* finish("stopped", "a person stopped it at its day's cap");
      }
    }
    // The task's cap, held inside the task by its agent (BOTS.md, "Agents and the task's cap").
    ceiling = taskCeiling({ budget: own.budget, spent: today.spent });
    const capped = ceiling === null ? {} : { retry: false };
    const noCap = capNote(own.budget);

    const branch = botBranch(name, run.id);
    const path = botFolder(run.id);
    // A message reaching several bots makes their worktrees at once: untracked, no branch writes the repository's
    // config, whose lock two of them would collide on; and one at a time a project, in the pool the PR loop's and the
    // team's worktrees are made in too, so neither fetches nor git's `worktree add` (which another git process can meet
    // half-made) race.
    const made = yield* within(
      worktreePool(own.project),
      { limit: 1 },
      step.try(
        "worktree",
        { returns: Schema.Boolean },
        Effect.promise(() =>
          addWorktree({ project: own.project, path, branch, base: own.base, track: false }).then(
            () => true,
          ),
        ),
      ),
    );
    if (made.outcome === "failed") {
      return yield* finish("failed", `the worktree couldn't be made: ${made.reason}`, {
        notes: [noCap],
      });
    }
    // The repository origin names, read before any agent runs: a pull request anywhere else isn't the task's.
    let origin: typeof Repository.Type | null = null;
    if (own.deliver === "pr") {
      const named = yield* step.try(
        "origin",
        { returns: Repository },
        Effect.promise(async () => {
          const named = repositoryOf(await originOf(path));
          if (named === null) throw new Error("its address names no repository on a host");
          return named;
        }),
      );
      if (named.outcome === "failed") {
        return yield* finish("failed", `origin can't be read for a pull request: ${named.reason}`, {
          notes: [noCap],
        });
      }
      origin = named.value;
    }
    const memory = yield* step(
      "memory",
      { returns: Memory },
      Effect.map(
        store.entry(memoryKey(name), Schema.Unknown).get,
        (kept) => memoryOf(Option.getOrNull(kept)).lines,
      ),
    );

    // The task's thread opens with a short turn, and is listed before its work starts, so its spend reaches the day
    // however the run ends, a cancel included (onEnd). It is tried once: a retry would be a thread nothing lists.
    const opened = yield* agent.try("thread", {
      project: own.project,
      workspace: { type: "existing_worktree", worktreePath: path, branch },
      model: modelFor(own.agent, ceiling ?? undefined),
      retry: false,
      title: botTitle(name, payload.text),
      brief: openerBrief(name),
      timeout: "10 minutes",
    });
    if (opened.thread !== undefined) {
      const thread = { day: today.day, thread: opened.thread };
      yield* step(
        "thread/listed",
        { returns: Schema.Boolean },
        Effect.as(store.entry(listedKey(name, run.id), Listed).set(thread), true),
      );
      listed = thread;
    }
    if (opened.outcome === "failed") {
      return yield* finish("failed", `the agent couldn't take the task: ${opened.reason}`, {
        notes: [noCap],
      });
    }
    // Its turns go on in that thread: a turn that dies is tried again there, unless the thread holds a ceiling, whose
    // count a new query could start afresh (TEAM.md, "Spend").
    const thread = opened.thread;
    const work = yield* agent.try("work", {
      thread,
      ...capped,
      brief: botBrief({ bot: own, memory, text: payload.text, branch, ceiling }),
      returns: Work,
      timeout: "2 hours",
    });
    // Why a turn failed: on a thread with a ceiling, maybe at it (an agent stopped there fails its turn), with its spend.
    const failedTurn = (reason: string) =>
      Effect.map(counted, (spent) =>
        ceiling === null || spent === null ? reason : `${ceilingStop(spent, ceiling)} (${reason})`,
      );
    if (work.outcome === "failed") {
      return yield* finish(
        "failed",
        yield* failedTurn(`the agent couldn't take the task: ${work.reason}`),
        { notes: [noCap] },
      );
    }

    const merged = yield* step(
      "remember",
      { returns: Merged },
      Effect.gen(function* () {
        // Applied once for the run: a step run again finds its run among those the memory applied (BOTS.md, "Memory").
        const task = { run: run.id, remember: work.value.remember, forget: work.value.forget };
        let done = applyMemory(null, { ...task, remember: [] });
        yield* store
          .entry(memoryKey(name), Schema.Unknown)
          .update((current: Option.Option<unknown>) => {
            done = applyMemory(Option.getOrNull(current), task);
            return done.next;
          });
        return {
          added: done.added.length,
          forgotten: done.forgotten.length,
          dropped: done.dropped,
          refused: done.refused,
        };
      }),
    );
    if (own.deliver === "answer") {
      return yield* finish("answered", "", {
        answer: work.value.answer,
        memory: merged,
        notes: [noCap],
      });
    }

    // A code task (BOTS.md, "Deliver"): the agent has ended, and the workflow pushes its branch, never forced, when it
    // holds a commit of its own. Nothing else is written outside the worktree, and nothing is ever merged.
    const push = yield* step.try(
      "push",
      { returns: Schema.NullOr(Schema.String) },
      Effect.promise(() => pushBranch({ project: own.project, branch })),
    );
    const pushed: Pushed = push.outcome === "done" ? { head: push.value } : { failed: push.reason };
    let pr: Opened | undefined;
    if (own.deliver === "pr" && "head" in pushed && pushed.head !== null) {
      const head = pushed.head;
      // Opened as the PR loop's agent opens one, on the task's thread, with pull_request_create; then checked.
      const asked = yield* agent.try("open", {
        thread,
        ...capped,
        brief: prBrief({ name, branch, base: own.base, head, answer: work.value.answer }),
        returns: Schema.Struct({ url: WebAddress }),
        timeout: "1 hour",
      });
      if (asked.outcome === "failed") {
        pr = { failed: yield* failedTurn(`the agent couldn't open it: ${asked.reason}`) };
      } else {
        const url = asked.value.url;
        const checked = yield* step.try(
          "open/check",
          { returns: Schema.NullOr(Schema.String) },
          Effect.map(pullRequests.read({ project: own.project, url }), (detail) =>
            botPrRefusal(detail, { branch, base: own.base, head, origin: origin! }),
          ),
        );
        pr =
          checked.outcome === "failed"
            ? { failed: `${url} couldn't be read: ${checked.reason}` }
            : checked.value !== null
              ? { failed: `${url} isn't the task's: ${checked.value}` }
              : { url };
        if ("url" in pr) yield* subject(pr.url);
      }
    }
    const note = deliveryNote({ deliver: own.deliver, branch, base: own.base, pushed, opened: pr });
    const failed = "failed" in pushed || (pr !== undefined && "failed" in pr);
    return yield* finish(failed ? "failed" : "answered", failed ? (note ?? "") : "", {
      answer: work.value.answer,
      memory: merged,
      notes: [note, noCap],
      branch: "head" in pushed && pushed.head !== null ? branch : null,
      pr: pr !== undefined && "url" in pr ? pr.url : null,
    });
  }),
);

const ACTIVE_STATUSES = ["running", "waiting", "paused"] as const;
const RUNS_QUERY_LIMIT = 500;
const RoomPayload = Schema.Struct({ project: Project, text: Text });
const RoomRun = Schema.Struct({ name: Schema.String, runId: Schema.String });
const StopFailure = Schema.Struct({
  name: Schema.String,
  runId: Schema.String,
  reason: Schema.String,
});
const RoomResult = Schema.Struct({
  started: Schema.Array(RoomRun),
  stopped: Schema.Array(RoomRun),
  unknown: Schema.Array(Schema.String),
  reported: Schema.Boolean,
});

/** One message of the room: stops matching active bots on a stop command, or starts each bot the message reaches. */
workflow(
  "room",
  { version: 2, payload: RoomPayload, returns: RoomResult },
  Effect.fn(function* (payload, run) {
    yield* title(`Room: ${payload.text.trim().split("\n")[0].trim().slice(0, 60)}`);
    yield* tags(["room"]);
    // A report passed back in would start the bots again: never.
    const refused = addressed(payload.text, []).refused;
    if (refused !== null) return yield* stop(refused);
    const read = yield* step(
      "roster",
      {
        returns: Schema.Struct({
          room: Schema.NullOr(Thread),
          roster: Schema.Array(Schema.Struct({ name: Schema.String, listen: Schema.Boolean })),
        }),
      },
      Effect.gen(function* () {
        const room = roomThread(Option.getOrNull(yield* roomEntry(payload.project).get));
        const entries = yield* store.entries("bots/", Schema.Unknown);
        return { room, roster: rosterOf(entries, payload.project) };
      }),
    );
    const postRoom = (text: string) =>
      read.room === null
        ? Effect.succeed(false)
        : Effect.map(
            agent.try("report", {
              thread: read.room,
              brief: roomReport({ text, runId: run.id }),
              timeout: "30 minutes",
            }),
            (posted: { outcome: string }) => posted.outcome === "done",
          );
    const stopCommand = parseStop(payload.text, read.roster);
    if (stopCommand !== null) {
      const found =
        stopCommand.kind === "usage" || (!stopCommand.all && stopCommand.names.length === 0)
          ? { targets: [] as Array<typeof RoomRun.Type>, truncated: false }
          : yield* step(
              "stop/find",
              {
                returns: Schema.Struct({
                  targets: Schema.Array(RoomRun),
                  truncated: Schema.Boolean,
                }),
              },
              Effect.gen(function* () {
                const project = projectTag(payload.project);
                // Query active statuses explicitly with project-scoped tags so neither completed history nor other projects crowd the 500-row cap.
                const queryTags = stopCommand.all
                  ? [project]
                  : stopCommand.names.map((name: string) => projectBotTag(project, name));
                let truncated = false;
                const listed = [];
                for (const tag of queryTags) {
                  for (const status of ACTIVE_STATUSES) {
                    const batch = yield* runs({ workflow: bot, status, tag });
                    if (batch.length >= RUNS_QUERY_LIMIT) truncated = true;
                    listed.push(...batch);
                  }
                }
                return {
                  targets: selectRunsToStop({
                    runs: listed,
                    project,
                    target: stopCommand,
                  }),
                  truncated,
                };
              }),
            );
      // Cancel in a separate journaled step over the snapshot from `stop/find` so a retry never sweeps replacement runs.
      const cancelled =
        found.targets.length === 0
          ? {
              stopped: [] as Array<typeof RoomRun.Type>,
              failed: [] as Array<typeof StopFailure.Type>,
            }
          : yield* step(
              "stop/cancel",
              {
                returns: Schema.Struct({
                  stopped: Schema.Array(RoomRun),
                  failed: Schema.Array(StopFailure),
                }),
              },
              Effect.map(
                Effect.forEach(
                  found.targets,
                  (target: { name: string; runId: string }) =>
                    cancel(target.runId, "stopped from the room").pipe(
                      Effect.as({ ok: true as const, ...target }),
                      Effect.catch((error: unknown) =>
                        Effect.succeed({
                          ok: false as const,
                          ...target,
                          reason: error instanceof Error ? error.message : String(error),
                        }),
                      ),
                    ),
                  { concurrency: 4 },
                ),
                (results) => ({
                  stopped: results
                    .filter((entry: { ok: boolean }) => entry.ok)
                    .map(({ name, runId }: { name: string; runId: string }) => ({ name, runId })),
                  failed: results
                    .filter((entry: { ok: boolean }) => !entry.ok)
                    .map(
                      ({
                        name,
                        runId,
                        reason,
                      }: {
                        name: string;
                        runId: string;
                        reason: string;
                      }) => ({ name, runId, reason }),
                    ),
                }),
              ),
            );
      const reported = yield* postRoom(
        stopNotice({
          ...stopCommand,
          roster: read.roster,
          stopped: cancelled.stopped,
          failed: cancelled.failed,
          truncated: found.truncated,
        }),
      );
      return { started: [], stopped: cancelled.stopped, unknown: stopCommand.unknown, reported };
    }
    const said = addressed(payload.text, read.roster);
    const started = yield* step(
      "start",
      {
        returns: Schema.Array(RoomRun),
      },
      Effect.forEach(said.names, (name: string) =>
        Effect.map(
          start(
            bot,
            { name, project: payload.project, text: payload.text },
            { key: `${run.id}/${name}` },
          ),
          (begun: { runId: string }) => ({ name, runId: begun.runId }),
        ),
      ),
    );
    const notice = roomNotice({ names: said.names, unknown: said.unknown, roster: read.roster });
    const reported = notice === null ? false : yield* postRoom(notice);
    return { started, stopped: [], unknown: said.unknown, reported };
  }),
);

const RoomOpenPayload = Schema.Struct({
  project: Project,
  /** The keeper's agent, named: a cheap model does, as it only passes messages on. The project's default could be Codex. */
  model: Model,
  /** The command the keeper runs, a name or a path: `invapp` when left out, `invapp-<zone>` in a zone on Ultra. */
  command: Schema.optional(Schema.String.check(Schema.isPattern(/^[A-Za-z0-9._/-]+$/))),
});

/** A project's room: a thread whose keeper passes each message on, stored as `rooms/<project>`. */
workflow(
  "room-open",
  {
    version: 1,
    payload: RoomOpenPayload,
    returns: Thread,
    // A run that ends with no room, its keeper failed or the run cancelled, clears its claim, so another can open it.
    onEnd: (payload, end) =>
      Effect.asVoid(
        roomEntry(payload.project).update((current: Option.Option<unknown>) =>
          releaseClaim(Option.getOrNull(current), end.id),
        ),
      ),
  },
  Effect.fn(function* (payload, run) {
    yield* title(`Room: ${payload.project}`);
    if (isCodex(payload.model)) {
      return yield* stop("Codex isn't the keeper's agent: name another instance");
    }
    // One room a project: the run claims its entry in one store update, only where nothing is, before any keeper starts.
    const claim = yield* step(
      "claim",
      { returns: Schema.Struct({ go: Schema.Boolean, held: Schema.NullOr(Schema.String) }) },
      Effect.gen(function* () {
        let said = { go: false, held: null as string | null };
        yield* roomEntry(payload.project).update((current: Option.Option<unknown>) => {
          const claimed = claimRoom(Option.getOrNull(current), run.id);
          said = { go: claimed.go, held: claimed.held };
          return claimed.next;
        });
        return said;
      }),
    );
    if (!claim.go) {
      return yield* stop(
        `${claim.held}: to open another, end that run or delete ${roomKey(payload.project)} from the workflow store`,
      );
    }
    // The room's own heredoc terminator, made once: a replay keeps it, so the brief stays the one the keeper was given.
    const end = yield* step("terminator", { returns: Schema.String }, Effect.sync(newTerminator));
    const keeper = yield* agent.try("room", {
      project: payload.project,
      title: "Room",
      runtimeMode: "full-access",
      model: payload.model,
      brief: keeperBrief({ project: payload.project, command: payload.command, end }),
      timeout: "30 minutes",
    });
    if (keeper.outcome === "failed") return yield* stop(`the room couldn't open: ${keeper.reason}`);
    const settled = yield* step(
      "store",
      { returns: Schema.Boolean },
      Effect.gen(function* () {
        let ours = false;
        yield* roomEntry(payload.project).update((current: Option.Option<unknown>) => {
          const room = settleRoom(Option.getOrNull(current), run.id, keeper.thread);
          ours = room.ours;
          return room.next;
        });
        return ours;
      }),
    );
    if (!settled) {
      return yield* stop(
        `another room took ${roomKey(payload.project)} while this one opened: thread ${keeper.thread.threadId} isn't the room`,
      );
    }
    return keeper.thread;
  }),
);
