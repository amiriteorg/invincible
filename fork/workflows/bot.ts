// The bots (fork/workflows/BOTS.md): a project's room, a thread whose keeper passes the owner's messages on; the room
// workflow, which decides in plain code which bots a message reaches; and the bot, which answers one in a worktree of
// its own and reports to the room. Install it with lib/ in the workflows folder. A person opens a project's room once:
//   invapp workflow start room-open --key room-open/<n> --input '{"project":"/…","model":{"instanceId":"…","model":"…"}}'
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  addSpent,
  addressed,
  botBranch,
  botBrief,
  botTitle,
  dayOf,
  dayQuestion,
  dayReached,
  keeperBrief,
  memoryNotes,
  mergeMemory,
  newTerminator,
  readBot,
  reportLine,
  roomNotice,
  roomReport,
  rosterOf,
} from "./lib/bot.mjs";
import { isCodex, spentOf } from "./lib/team.mjs";
import { addWorktree, pruneWorktrees, removeEmptyBranch, removeWorktree } from "./lib/worktree.mjs";

const { workflow, step, agent, ask, title, tags, stop, start, store, threads } = T3;

const Thread = Schema.Struct({
  threadId: Schema.String,
  environment: Schema.optional(Schema.String),
});
const Model = Schema.Struct({
  instanceId: Schema.String,
  model: Schema.String,
  options: Schema.optional(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        value: Schema.Union([Schema.String, Schema.Number, Schema.Boolean]),
      }),
    ),
  ),
});
const Bot = Schema.Struct({
  name: Schema.String,
  project: Schema.String,
  agent: Model,
  instructions: Schema.String,
  base: Schema.String,
  deliver: Schema.Literal("answer"),
  budget: Schema.Struct({ taskUsd: Schema.Number, dayUsd: Schema.Number }),
  listen: Schema.Boolean,
});
const Spent = Schema.Struct({ pricedUsd: Schema.Number, unpriced: Schema.Boolean });
const Day = Schema.Struct({
  pricedUsd: Schema.Number,
  unpriced: Schema.Boolean,
  runs: Schema.Array(Schema.String),
});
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
const Project = Schema.String.check(Schema.isPattern(/^\//));
const Text = Schema.String.check(Schema.isPattern(/\S/));

const roomKey = (project: string) => `rooms/${project}`;
const botKey = (name: string) => `bots/${name}`;
const memoryKey = (name: string) => `bots/${name}/memory`;
const dayKey = (name: string, day: string) => `bots/${name}/spent/${day}`;
// A task's worktree, beside the workflows folder as the PR loop's and the team's are: in the home, by default.
const botFolder = (runId: string) => NodePath.join(import.meta.dirname, "..", "bots", runId);
// A thread whose usage can't be read is counted as unpriced, never as $0.
const UNREAD = { pricedUsd: 0, costUsd: null };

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
  memory: Schema.NullOr(Merged),
  /** Whether its report reached the room. */
  reported: Schema.Boolean,
});
type Status = typeof BotResult.Type.status;

/** One task of one bot: answered in a worktree of its own, from origin's base, and reported to the room. */
const bot = workflow(
  "bot",
  {
    version: 1,
    payload: BotPayload,
    returns: BotResult,
    asks: { spend: "Bots at their day's cap" },
    // However the run ends, its worktree goes, and its branch with it when it holds no commit of its own. Cleanup never
    // fails the run: what it can't remove, it names in the server's log.
    onEnd: (payload, end) =>
      Effect.gen(function* () {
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
    yield* tags(["bot", `bot:${name}`]);
    // The record is read once, as the task starts: an edit to it reaches the next task.
    const read = yield* step(
      "record",
      {
        returns: Schema.Struct({
          bot: Schema.NullOr(Bot),
          problems: Schema.Array(Schema.String),
          room: Schema.NullOr(Thread),
        }),
      },
      Effect.gen(function* () {
        const raw = Option.getOrNull(yield* store.entry(botKey(name), Schema.Unknown).get);
        const room = Option.getOrNull(yield* store.entry(roomKey(payload.project), Thread).get);
        return { ...readBot(name, raw), room };
      }),
    );
    const report = (text: string) =>
      read.room === null
        ? Effect.succeed(false)
        : Effect.map(
            agent.try("report", { thread: read.room, brief: text, timeout: "30 minutes" }),
            (posted: { outcome: string }) => posted.outcome === "done",
          );
    const finish = (
      status: Status,
      reason: string,
      more: {
        answer?: string;
        cost?: typeof Spent.Type | null;
        memory?: typeof Merged.Type | null;
      } = {},
    ) =>
      Effect.gen(function* () {
        const answer = more.answer ?? null;
        const memory = more.memory ?? null;
        const reported = yield* report(
          reportLine({
            name,
            answer: answer ?? `${status}: ${reason}`,
            runId: run.id,
            notes: memory === null ? [] : memoryNotes(memory),
          }),
        );
        return { status, answer, reason, cost: more.cost ?? null, memory, reported };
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

    const branch = botBranch(name, run.id);
    const path = botFolder(run.id);
    const made = yield* step.try(
      "worktree",
      { returns: Schema.Boolean },
      Effect.promise(() =>
        addWorktree({ project: own.project, path, branch, base: own.base }).then(() => true),
      ),
    );
    if (made.outcome === "failed") {
      return yield* finish("failed", `the worktree couldn't be made: ${made.reason}`);
    }
    const memory = yield* step(
      "memory",
      { returns: Memory },
      Effect.map(store.entry(memoryKey(name), Memory).get, (kept) =>
        Option.getOrElse(kept, () => []),
      ),
    );
    const work = yield* agent.try("work", {
      project: own.project,
      workspace: { type: "existing_worktree", worktreePath: path, branch },
      model: own.agent,
      title: botTitle(name, payload.text),
      brief: botBrief({ bot: own, memory, text: payload.text, branch }),
      returns: Work,
      timeout: "2 hours",
    });

    // What the task cost goes to its day as soon as it's known, whether it answered or not.
    const cost =
      work.thread === undefined
        ? null
        : yield* step(
            "spent",
            { returns: Spent },
            Effect.gen(function* () {
              const used = yield* threads
                .usage(work.thread)
                .pipe(Effect.orElseSucceed(() => UNREAD));
              const spent = spentOf([used]);
              yield* store
                .entry(dayKey(name, dayOf(Date.now())), Day)
                .update((current: Option.Option<typeof Day.Type>) =>
                  addSpent(Option.getOrNull(current), { run: run.id, spent }),
                );
              return spent;
            }),
          );
    if (work.outcome === "failed") {
      return yield* finish("failed", `the agent couldn't take the task: ${work.reason}`, { cost });
    }

    const merged = yield* step(
      "remember",
      { returns: Merged },
      Effect.gen(function* () {
        let done = mergeMemory([], { remember: [], forget: [] });
        yield* store
          .entry(memoryKey(name), Memory)
          .update((current: Option.Option<Array<string>>) => {
            done = mergeMemory(
              Option.getOrElse(current, () => []),
              work.value,
            );
            return done.memory;
          });
        return {
          added: done.added.length,
          forgotten: done.forgotten.length,
          dropped: done.dropped,
          refused: done.refused,
        };
      }),
    );
    return yield* finish("answered", "", { answer: work.value.answer, cost, memory: merged });
  }),
);

const RoomPayload = Schema.Struct({ project: Project, text: Text });
const RoomResult = Schema.Struct({
  started: Schema.Array(Schema.Struct({ name: Schema.String, runId: Schema.String })),
  unknown: Schema.Array(Schema.String),
  reported: Schema.Boolean,
});

/** One message of the room: the bots it reaches each start a task, keyed by this run and the bot's name. */
workflow(
  "room",
  { version: 1, payload: RoomPayload, returns: RoomResult },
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
        const room = Option.getOrNull(yield* store.entry(roomKey(payload.project), Thread).get);
        const entries = yield* store.entries("bots/", Schema.Unknown);
        return { room, roster: rosterOf(entries, payload.project) };
      }),
    );
    const said = addressed(payload.text, read.roster);
    const started = yield* step(
      "start",
      {
        returns: Schema.Array(Schema.Struct({ name: Schema.String, runId: Schema.String })),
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
    let reported = false;
    if (notice !== null && read.room !== null) {
      const posted = yield* agent.try("report", {
        thread: read.room,
        brief: roomReport({ text: notice, runId: run.id }),
        timeout: "30 minutes",
      });
      reported = posted.outcome === "done";
    }
    return { started, unknown: said.unknown, reported };
  }),
);

const RoomOpenPayload = Schema.Struct({
  project: Project,
  /** The keeper's agent: a cheap model does, as it only passes messages on. The project's default when left out. */
  model: Schema.optional(Model),
  /** The command the keeper runs, a name or a path: `invapp` when left out, `invapp-<zone>` in a zone on Ultra. */
  command: Schema.optional(Schema.String.check(Schema.isPattern(/^[A-Za-z0-9._/-]+$/))),
});

/** A project's room: a thread whose keeper passes each message on, stored as `rooms/<project>`. */
workflow(
  "room-open",
  { version: 1, payload: RoomOpenPayload, returns: Thread },
  Effect.fn(function* (payload) {
    yield* title(`Room: ${payload.project}`);
    if (payload.model !== undefined && isCodex(payload.model)) {
      return yield* stop("Codex isn't the keeper's agent: name another instance");
    }
    const open = yield* step(
      "open",
      { returns: Schema.NullOr(Thread) },
      Effect.map(store.entry(roomKey(payload.project), Thread).get, Option.getOrNull),
    );
    if (open !== null) {
      return yield* stop(
        `the room is open already, in thread ${open.threadId}: delete ${roomKey(payload.project)} from the workflow store to open another`,
      );
    }
    // The room's own heredoc terminator, made once: a replay keeps it, so the brief stays the one the keeper was given.
    const end = yield* step("terminator", { returns: Schema.String }, Effect.sync(newTerminator));
    const keeper = yield* agent.try("room", {
      project: payload.project,
      title: "Room",
      runtimeMode: "full-access",
      ...(payload.model === undefined ? {} : { model: payload.model }),
      brief: keeperBrief({ project: payload.project, command: payload.command, end }),
      timeout: "30 minutes",
    });
    if (keeper.outcome === "failed") return yield* stop(`the room couldn't open: ${keeper.reason}`);
    yield* step(
      "store",
      { returns: Schema.Boolean },
      Effect.as(store.entry(roomKey(payload.project), Thread).set(keeper.thread), true),
    );
    return keeper.thread;
  }),
);
