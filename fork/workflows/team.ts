// The team workflow (fork/workflows/TEAM.md): one task split across 2 to 5 agents working at once, each in a worktree
// of its own, their work merged into one branch, tested whole and delivered. Install it with lib/ in the workflows
// folder; `project` is the repository's root. A person starts one with a full-access session and a new key:
//   invapp workflow start team --key <key> --input '{"project":"/…","task":"…","command":"vp run check"}'
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { deliver } from "./lib/deliver.mjs";
import { checkOnce, gate } from "./lib/gate.mjs";
import { branchName, repositoryOf, workBrief } from "./lib/loop.mjs";
import { readTree } from "./lib/run-checks.mjs";
import { clearTeam, listThread, setBudget, spendCheck, spentSoFar } from "./lib/spend.mjs";
import teamPart, {
  Budget,
  Contract,
  Failure,
  Model,
  Part,
  type PartResult,
  Thread,
} from "./lib/team-part.ts";
import {
  agentFor,
  byOwner,
  conflictBrief,
  integrationFixBrief,
  integratorIntro,
  isCodex,
  planBrief,
  planProblems,
  prBody,
  replanBrief,
  routeBrief,
  scaffoldBrief,
  spentOf,
  teamBounds,
  teamLine,
  teamFolder,
  teamReviewBrief,
  teamTitle,
  wiringBrief,
} from "./lib/team.mjs";
import {
  addWorktree,
  listFiles,
  mergeHead,
  mergeState,
  originOf,
  removeWorktree,
  resetTo,
} from "./lib/worktree.mjs";

const { workflow, step, agent, ask, title, invoke, store } = T3;

const TeamPayload = Schema.Struct({
  /** The repository's root folder, a project of this server; its remote is `origin`. */
  project: Schema.String.check(Schema.isPattern(/^\//)),
  task: Schema.String.check(Schema.isPattern(/\S/)),
  /** The whole suite: the integrated result is tested whole, not part by part. */
  command: Schema.String.check(Schema.isPattern(/\S/)),
  base: Schema.optional(Schema.String),
  branchPrefix: Schema.optional(Schema.String),
  timeoutMinutes: Schema.optional(Schema.Number),
  /** The parts' agents, going round the list; left out, the zone's default (`team/agents`), else the project's. */
  agents: Schema.optional(Schema.Array(Model)),
  planner: Schema.optional(Model),
  integrator: Schema.optional(Model),
  reviewer: Schema.optional(Model),
  maxParts: Schema.optional(Schema.Number),
  rounds: Schema.optional(Schema.Number),
  review: Schema.optional(Schema.Boolean),
  budget: Schema.optional(Budget),
  /** `merge` for a plain `git merge` and nothing integrated: the measurement's third arm. */
  integration: Schema.optional(Schema.Literals(["agent", "merge"])),
  /** `branch` ends at the tested branch. */
  deliver: Schema.optional(Schema.Literals(["pr", "branch"])),
  /** A check for the scaffold alone, such as a typecheck: the whole suite isn't expected to pass on stubs. */
  scaffoldCommand: Schema.optional(Schema.String),
  reviewWaitMinutes: Schema.optional(Schema.Number),
});

const Plan = Schema.Struct({
  split: Schema.Boolean,
  reason: Schema.String,
  contracts: Schema.Array(Contract),
  parts: Schema.Array(Part),
});
const Routing = Schema.Struct({ failures: Schema.Array(Failure) });
const Review = Schema.Struct({ findings: Schema.String, blocking: Schema.Array(Failure) });
const Spent = Schema.Struct({ pricedUsd: Schema.Number, unpriced: Schema.Boolean });
const Conflicted = Schema.Struct({ conflicted: Schema.Array(Schema.String) });
const MergeState = Schema.Struct({
  open: Schema.Boolean,
  unmerged: Schema.Array(Schema.String),
  merged: Schema.Boolean,
});
const Repository = Schema.Struct({ host: Schema.String, repository: Schema.String });

const TeamResult = Schema.Struct({
  status: Schema.Literals(["ready", "tested", "failed", "broken", "closed"]),
  pr: Schema.NullOr(Schema.String),
  branch: Schema.String,
  /** The commit the team's checks passed, when they did. */
  head: Schema.NullOr(Schema.String),
  split: Schema.Boolean,
  parts: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      state: Schema.String,
      attempts: Schema.Number,
      rounds: Schema.Number,
      agent: Schema.NullOr(Model),
      cost: Spent,
    }),
  ),
  rounds: Schema.Number,
  asks: Schema.Number,
  conflicts: Schema.Number,
  routed: Schema.Array(Schema.Struct({ owner: Schema.String, failures: Schema.Number })),
  scopeViolations: Schema.Number,
  cost: Spent,
  reason: Schema.String,
});

const SPENT = "the budget is spent";
// Each run's line for the measurement, beside the workflows folder: a change in it reloads them.
const LOG = NodePath.join(import.meta.dirname, "..", "team.jsonl");
// How many whole suites run at once on the zone, the team's runs together.
const SUITES = { name: "team-checks", limit: 2 };
type Result = typeof PartResult.Type;
type ThreadRef = typeof Thread.Type;
type Verdict = { status: string; reason: string; head: string | null };
type Tested = { verdict: Verdict; asks: number; tail: string; stopped: boolean };

export default workflow(
  "team",
  {
    version: 1,
    payload: TeamPayload,
    returns: TeamResult,
    asks: {
      checks: "Checks that failed or couldn't run",
      conflict: "Merges that still conflict",
      spend: "Budgets spent",
      merge: "Pull requests ready to merge",
    },
    concurrency: 2,
    // However the run ends, its worktrees go, the parts' and the integration's, and its entries in the store; the
    // branches stay. Its parts' runs are cancelled with it.
    onEnd: (payload, end) =>
      Effect.gen(function* () {
        const folder = teamFolder(end.id);
        yield* Effect.tryPromise({
          try: async () => {
            if (!NodeFS.existsSync(folder)) return;
            for (const name of NodeFS.readdirSync(folder)) {
              await removeWorktree({ project: payload.project, path: NodePath.join(folder, name) });
            }
            NodeFS.rmSync(folder, { recursive: true, force: true });
          },
          catch: (error) => String(error),
        });
        yield* Effect.mapError(clearTeam(end.id), String);
      }),
  },
  Effect.fn(function* (payload, run) {
    const started = yield* step("started", { returns: Schema.Number }, Effect.sync(Date.now));
    const bounds = teamBounds(payload);
    const project = payload.project;
    const base = payload.base ?? "main";
    const branch = branchName(payload.branchPrefix, run.id);
    const integration = NodePath.join(teamFolder(run.id), "integration");
    const mode = payload.integration ?? "agent";
    const delivery = payload.deliver ?? "pr";
    const timeout = `${payload.timeoutMinutes ?? 240} minutes`;
    const workspace = { type: "existing_worktree" as const, worktreePath: integration, branch };
    let views = 0;
    let asks = 0;
    let round = 0;
    let conflicts = 0;
    let head: string | null = null;
    let pr: string | null = null;
    let split = false;
    let plan: typeof Plan.Type = { split: false, reason: "", contracts: [], parts: [] };
    // The parts as they stand: each one's latest run, its first attempt's when it was retried, its rounds.
    let parts: Array<{ result: Result; first?: Result; attempt: number; rounds: number }> = [];
    const merges: Array<{ part: string; conflicted: ReadonlyArray<string>; resolved: boolean }> =
      [];
    const checked: Array<{ verdict: Verdict; routed: Record<string, number> }> = [];
    const routedBy = new Map<string, number>();
    let wiring = "";
    let review = "";
    let integrator: ThreadRef | null = null;

    // The title names the phase and what the run has cost so far.
    const phase = (now: string) =>
      Effect.gen(function* () {
        views += 1;
        const spent = yield* spentSoFar(`cost/${views}`, run.id);
        yield* title(teamTitle(payload.task, now, spent));
      });
    const costOf = (part: { result: Result; first?: Result }) =>
      spentOf(
        [part.first?.usage, part.result.usage].filter(
          (usage): usage is NonNullable<typeof usage> => usage !== null && usage !== undefined,
        ),
      );
    const record = (total: typeof Spent.Type) => ({
      task: payload.task,
      plan,
      parts: parts.map((part) => ({
        id: part.result.id,
        state: part.result.state,
        rounds: part.rounds,
        agent: part.result.agent,
        cost: costOf(part),
        notes: part.result.notes,
        ...(part.first === undefined
          ? {}
          : {
              retried: {
                agent: part.first.agent,
                state: part.first.state,
                cost: spentOf(part.first.usage === null ? [] : [part.first.usage]),
              },
            }),
      })),
      merges,
      wiring,
      checks: checked,
      review,
      cost: total,
    });
    const finish = (status: typeof TeamResult.Type.status, reason: string) =>
      Effect.gen(function* () {
        const total = yield* spentSoFar("cost", run.id);
        yield* title(teamTitle(payload.task, status, total));
        const result = {
          status,
          pr,
          branch,
          head,
          split,
          parts: parts.map((part) => ({
            id: part.result.id,
            state: part.result.state,
            attempts: part.attempt,
            rounds: part.rounds,
            agent: part.result.agent,
            cost: costOf(part),
          })),
          rounds: round,
          asks,
          conflicts,
          routed: [...routedBy].map(([owner, failures]) => ({ owner, failures })),
          scopeViolations: parts.filter((part) => part.result.outside.length > 0).length,
          cost: total,
          reason,
        };
        yield* step.try(
          "record",
          { returns: Schema.Boolean },
          Effect.sync(() => {
            NodeFS.appendFileSync(
              LOG,
              teamLine({
                at: new Date().toISOString(),
                run: run.id,
                status,
                reason,
                pr,
                split,
                contracts: plan.contracts.map((contract) => contract.name),
                parts: result.parts,
                scopeViolations: result.scopeViolations,
                conflicts,
                routed: result.routed,
                rounds: round,
                asks,
                cost: total,
                wallMs: Date.now() - started,
              }),
            );
            return true;
          }),
        );
        return result;
      });
    // Before each turn the team starts: the run's spend against its budget (lib/spend.mjs).
    const mayStart = (name: string) =>
      Effect.map(
        spendCheck(name, { team: run.id, start: bounds.budget }),
        (spent: { go: boolean; asked: boolean }) => {
          if (spent.asked) asks += 1;
          return spent.go;
        },
      );
    // The integrator's turns, in one thread: its first opens with its role, the task and the plan.
    const integratorTurn = (
      name: string,
      brief: string,
      options: { readonly returns?: Schema.Codec<unknown, unknown>; readonly timeout: string },
    ) =>
      Effect.gen(function* () {
        const first = integrator === null;
        const turn = yield* agent.try(
          name,
          first
            ? {
                project,
                workspace,
                ...(payload.integrator === undefined ? {} : { model: payload.integrator }),
                brief: `${integratorIntro({ task: payload.task, plan, branch })}\n\n${brief}`,
                ...options,
              }
            : { thread: integrator!, brief, ...options },
        );
        if (first && turn.thread !== undefined) {
          integrator = turn.thread;
          yield* listThread(`${name}/thread`, run.id, "integrator", integrator);
        }
        return turn;
      });
    // The team's checks on the integration's head, under the gate's lock and the zone's pool for suites.
    const checkWhole = (n: number) =>
      checkOnce(
        { cwd: integration, command: payload.command, timeoutMinutes: payload.timeoutMinutes },
        { prefix: `check/${n}/`, pool: SUITES },
      );
    // A merge that conflicts goes to the integrator, `rounds` tries at a time; then a person says whether to go on.
    const resolve = (
      name: string,
      spec: typeof Part.Type,
      partHead: string,
      files: ReadonlyArray<string>,
    ) =>
      Effect.gen(function* () {
        for (let tries = 0, batch = 1; ; batch += 1) {
          for (let n = 1; n <= bounds.rounds; n += 1) {
            tries += 1;
            if (!(yield* mayStart(`${name}/resolve/${tries}/spend`))) return "stopped" as const;
            const turn = yield* integratorTurn(
              `${name}/resolve/${tries}`,
              conflictBrief({ part: spec, files }),
              { timeout: "1 hour" },
            );
            if (turn.outcome === "failed") return "broken" as const;
            const state = yield* step.try(
              `${name}/resolved/${tries}`,
              { returns: MergeState },
              Effect.promise(() => mergeState({ path: integration, head: partHead })),
            );
            if (
              state.outcome === "done" &&
              !state.value.open &&
              state.value.unmerged.length === 0 &&
              state.value.merged
            ) {
              return "resolved" as const;
            }
          }
          asks += 1;
          const answer = yield* ask(`${name}/conflict/${batch}`, {
            kind: "conflict",
            title: `Merging part ${spec.id} still conflicts after ${tries} tries, in ${files.join(", ")}`,
            choices: ["retry", "give up"],
            timeout: "3 days",
          });
          if (Option.isNone(answer) || answer.value.choice !== "retry")
            return "unresolved" as const;
        }
      });
    // A part's head merged into the integration, and a conflict resolved; why it couldn't be, if it couldn't.
    const mergePart = (name: string, index: number) =>
      Effect.gen(function* () {
        const spec = plan.parts[index]!;
        const partHead = parts[index]!.result.head!;
        const merged = yield* step.try(
          name,
          { returns: Conflicted },
          Effect.promise(() =>
            mergeHead({
              path: integration,
              head: partHead,
              message: `Merge part ${spec.id}: ${spec.title}`,
            }),
          ),
        );
        if (merged.outcome === "failed")
          return `part ${spec.id} couldn't be merged: ${merged.reason}`;
        const files = merged.value.conflicted;
        if (files.length === 0) {
          merges.push({ part: spec.id, conflicted: [], resolved: true });
          return null;
        }
        conflicts += 1;
        if (mode === "merge") {
          merges.push({ part: spec.id, conflicted: files, resolved: false });
          return `part ${spec.id} conflicted in ${files.join(", ")}, and a plain merge has nobody to resolve it`;
        }
        const resolved = yield* resolve(name, spec, partHead, files);
        merges.push({ part: spec.id, conflicted: files, resolved: resolved === "resolved" });
        if (resolved === "stopped") return SPENT;
        if (resolved === "broken")
          return `the integrator couldn't take the conflict in part ${spec.id}`;
        if (resolved === "unresolved") return `part ${spec.id} conflicted in ${files.join(", ")}`;
        return null;
      });
    // A part's run, given to `invoke`: its first attempt, and a retry on the next agent when that one fails.
    const partPayload = (index: number, attempt: number) => {
      const agentOf = agentFor(agents, index + 1, attempt);
      return {
        project,
        team: run.id,
        index: index + 1,
        of: plan.parts.length,
        attempt,
        task: payload.task,
        part: plan.parts[index]!,
        contracts: plan.contracts,
        base: partsBase,
        ...(payload.branchPrefix === undefined ? {} : { branchPrefix: payload.branchPrefix }),
        ...(agentOf === undefined ? {} : { agent: agentOf }),
        ...(payload.timeoutMinutes === undefined ? {} : { timeoutMinutes: payload.timeoutMinutes }),
        budget: bounds.budget,
      };
    };
    const ended = (
      index: number,
      attempt: number,
      child: { outcome: string; value?: Result; reason?: string },
    ): Result =>
      child.outcome === "completed"
        ? child.value!
        : {
            id: plan.parts[index]!.id,
            state: "broken",
            branch: "",
            head: null,
            thread: null,
            agent: agentFor(agents, index + 1, attempt) ?? null,
            notes: { summary: "", outOfScope: [], contractChanges: [] },
            outside: [],
            usage: null,
            failing: "",
            reason: `its run ended ${child.outcome}: ${child.reason ?? ""}`,
            asks: 0,
          };
    const runPart = (index: number) =>
      Effect.gen(function* () {
        const first = ended(
          index,
          1,
          yield* invoke(`part/${index + 1}`, teamPart, partPayload(index, 1)),
        );
        if (first.state === "done" || first.state === "stopped") {
          return { result: first, attempt: 1, rounds: 1 };
        }
        const retried = yield* invoke(`part/${index + 1}/retry`, teamPart, {
          ...partPayload(index, 2),
          retry: { state: first.state, notes: first.notes, failing: first.failing },
        });
        return { result: ended(index, 2, retried), first, attempt: 2, rounds: 1 };
      });
    // Routed failures (TEAM.md, "5. Test and route"): each owning part fixes its own, at once, and is merged again;
    // the integrator fixes those across parts. Why it couldn't go on, if it couldn't.
    const route = (
      n: number,
      failures: ReadonlyArray<typeof Failure.Type>,
      routed: Record<string, number>,
    ) =>
      Effect.gen(function* () {
        const owned = byOwner(failures, plan);
        for (const [owner, list] of Object.entries(owned)) {
          routed[owner] = list.length;
          routedBy.set(owner, (routedBy.get(owner) ?? 0) + list.length);
        }
        const order = (owner: string) => plan.parts.findIndex((part) => part.id === owner);
        const owners = Object.keys(owned)
          .filter((owner) => owner !== "integration")
          .toSorted((a, b) => order(a) - order(b));
        const fixed = yield* Effect.all(
          owners.map((owner) => {
            const index = plan.parts.findIndex((part) => part.id === owner);
            const current = parts[index]!;
            return Effect.map(
              invoke(`part/${index + 1}/fix/${n}`, teamPart, {
                ...partPayload(index, current.attempt),
                ...(current.result.agent === null ? {} : { agent: current.result.agent }),
                fix: { round: n, thread: current.result.thread!, failures: owned[owner]! },
              }),
              (child) => ({ index, result: ended(index, current.attempt, child) }),
            );
          }),
          { concurrency: "unbounded" },
        );
        for (const { result } of fixed) asks += result.asks;
        for (const { index, result } of fixed) {
          const current = parts[index]!;
          // A fix whose run ended without a head or a thread keeps the part's last ones.
          parts[index] = {
            ...current,
            rounds: current.rounds + 1,
            result: {
              ...result,
              head: result.head ?? current.result.head,
              thread: result.thread ?? current.result.thread,
            },
          };
          if (result.state === "stopped") return SPENT;
        }
        for (const { index } of fixed) {
          const why = yield* mergePart(`merge/${plan.parts[index]!.id}/${n}`, index);
          if (why !== null) return why;
        }
        const across = owned.integration;
        if (across !== undefined) {
          if (!(yield* mayStart(`route/${n}/integration/spend`))) return SPENT;
          const turn = yield* integratorTurn(
            `route/${n}/integration`,
            integrationFixBrief({ failures: across }),
            { timeout: "2 hours" },
          );
          if (turn.outcome === "failed")
            return `the integrator couldn't take the fix: ${turn.reason}`;
        }
        return null;
      });

    yield* phase("planning");
    const refused = [
      ...(payload.agents ?? []),
      payload.planner,
      payload.integrator,
      payload.reviewer,
    ];
    if (refused.some(isCodex)) {
      return yield* finish("broken", "Codex isn't one of the team's agents: name another instance");
    }
    if (mode === "merge" && delivery === "pr") {
      return yield* finish(
        "broken",
        'a plain merge has no integrator to deliver a pull request: pass deliver "branch"',
      );
    }
    const stored = yield* step(
      "agents",
      { returns: Schema.NullOr(Schema.Array(Model)) },
      Effect.map(store.entry("team/agents", Schema.Array(Model)).get, Option.getOrNull),
    );
    const agents = (payload.agents ?? stored ?? []).filter((one) => !isCodex(one));
    yield* setBudget("budget", run.id, bounds.budget);

    const made = yield* step.try(
      "worktree",
      { returns: Schema.Boolean },
      Effect.promise(() =>
        addWorktree({ project, path: integration, branch, base }).then(() => true),
      ),
    );
    if (made.outcome === "failed") {
      return yield* finish("broken", `the worktree couldn't be made: ${made.reason}`);
    }
    const at = yield* step.try(
      "base",
      { returns: Schema.String },
      Effect.promise(async () => {
        const tree = await readTree(integration);
        if (tree.head === null) throw new Error("the worktree has no commit");
        return tree.head;
      }),
    );
    if (at.outcome === "failed")
      return yield* finish("broken", `the base can't be read: ${at.reason}`);
    const baseCommit = at.value;
    let partsBase = baseCommit;
    let origin: typeof Repository.Type | null = null;
    if (delivery === "pr") {
      // The repository origin names, read before any agent runs: a pull request anywhere else isn't the team's.
      const read = yield* step.try(
        "origin",
        { returns: Repository },
        Effect.promise(async () => {
          const named = repositoryOf(await originOf(integration));
          if (named === null) throw new Error("its address names no repository on a host");
          return named;
        }),
      );
      if (read.outcome === "failed")
        return yield* finish("broken", `origin can't be read: ${read.reason}`);
      origin = read.value;
    }

    // 1. Plan, in the integration worktree, which the planner must leave as it found it.
    const planCheck = (name: string, proposed: typeof Plan.Type) =>
      step.try(
        name,
        { returns: Schema.Array(Schema.String) },
        Effect.promise(async () => {
          const tree = await readTree(integration);
          const edited = tree.head !== baseCommit || !tree.clean;
          if (edited) await resetTo({ path: integration, commit: baseCommit });
          const files = await listFiles(integration);
          return [
            ...(edited ? ["the planner changed the worktree, which a plan doesn't"] : []),
            ...(proposed.split ? planProblems(proposed, { maxParts: bounds.maxParts, files }) : []),
          ];
        }),
      );
    if (!(yield* mayStart("plan/spend"))) return yield* finish("failed", SPENT);
    const planned = yield* agent.try("plan", {
      project,
      workspace,
      ...(payload.planner === undefined ? {} : { model: payload.planner }),
      brief: planBrief({ task: payload.task, maxParts: bounds.maxParts, base: baseCommit }),
      returns: Plan,
      timeout: "1 hour",
    });
    if (planned.thread !== undefined) {
      yield* listThread("plan/thread", run.id, "planner", planned.thread);
    }
    if (planned.outcome === "failed") {
      return yield* finish("broken", `the planner couldn't plan: ${planned.reason}`);
    }
    plan = planned.value;
    let problems: ReadonlyArray<string> = [];
    const first = yield* planCheck("plan/check", plan);
    if (first.outcome === "failed") {
      return yield* finish("broken", `the plan couldn't be checked: ${first.reason}`);
    }
    problems = first.value;
    if (plan.split && problems.length > 0) {
      if (!(yield* mayStart("plan/2/spend"))) return yield* finish("failed", SPENT);
      const again = yield* agent.try("plan/2", {
        thread: planned.thread,
        brief: replanBrief({ problems }),
        returns: Plan,
        timeout: "1 hour",
      });
      if (again.outcome === "failed") {
        problems = [`the planner couldn't plan again: ${again.reason}`];
      } else {
        plan = again.value;
        const second = yield* planCheck("plan/2/check", plan);
        if (second.outcome === "failed") {
          return yield* finish("broken", `the plan couldn't be checked: ${second.reason}`);
        }
        problems = second.value;
      }
    }
    split = plan.split && problems.length === 0;
    if (!split) {
      plan = {
        split: false,
        reason: plan.split
          ? `its plan failed its checks twice: ${problems.join("; ")}`
          : plan.reason,
        contracts: [],
        parts: [],
      };
    }

    let thread: ThreadRef;
    if (!split) {
      // One part runs the PR loop's steps through its libraries, with the first agent, in the integration worktree.
      yield* phase("one part");
      const who = agentFor(agents, 1, 1);
      if (!(yield* mayStart("work/spend"))) return yield* finish("failed", SPENT);
      const work = yield* agent.try("work", {
        project,
        workspace,
        ...(who === undefined ? {} : { model: who }),
        brief: workBrief({ task: payload.task, branch, base }),
        timeout,
      });
      if (work.thread !== undefined)
        yield* listThread("work/thread", run.id, "part-1-1", work.thread);
      if (work.outcome === "failed") {
        return yield* finish("broken", `the agent couldn't take the task: ${work.reason}`);
      }
      thread = work.thread;
      const tested: Tested = yield* gate(
        {
          thread,
          cwd: integration,
          command: payload.command,
          timeoutMinutes: payload.timeoutMinutes,
        },
        { runId: run.id, prefix: "gate/1/", beforeFix: mayStart, pool: SUITES },
      );
      asks += tested.asks;
      round = 1;
      checked.push({ verdict: tested.verdict, routed: {} });
      if (tested.stopped) return yield* finish("failed", SPENT);
      if (tested.verdict.status !== "passed") {
        return yield* finish(tested.verdict.status as "failed" | "broken", tested.verdict.reason);
      }
      head = tested.verdict.head;
    } else {
      // 2. Scaffold: the contracts as code, which every part starts from.
      if (plan.contracts.length > 0) {
        yield* phase("scaffold");
        if (!(yield* mayStart("scaffold/spend"))) return yield* finish("failed", SPENT);
        const scaffold = yield* integratorTurn(
          "scaffold",
          scaffoldBrief({ contracts: plan.contracts }),
          {
            timeout: "2 hours",
          },
        );
        if (scaffold.outcome === "failed") {
          return yield* finish(
            "broken",
            `the integrator couldn't write the scaffold: ${scaffold.reason}`,
          );
        }
        if (payload.scaffoldCommand !== undefined) {
          const tested: Tested = yield* gate(
            {
              thread: integrator!,
              cwd: integration,
              command: payload.scaffoldCommand,
              timeoutMinutes: payload.timeoutMinutes,
            },
            { runId: run.id, prefix: "scaffold/gate/", beforeFix: mayStart },
          );
          asks += tested.asks;
          if (tested.stopped) return yield* finish("failed", SPENT);
          if (tested.verdict.status !== "passed") {
            return yield* finish(
              tested.verdict.status as "failed" | "broken",
              `the scaffold's checks: ${tested.verdict.reason}`,
            );
          }
          partsBase = tested.verdict.head!;
        } else {
          const tree = yield* step.try(
            "scaffold/head",
            { returns: Schema.String },
            Effect.promise(async () => {
              const read = await readTree(integration);
              if (read.head === null || !read.clean) {
                throw new Error("the scaffold left changes it didn't commit");
              }
              return read.head;
            }),
          );
          if (tree.outcome === "failed") return yield* finish("broken", tree.reason);
          partsBase = tree.value;
        }
      }

      // 3. Parts, all at once, each a run of its own.
      yield* phase("parts");
      parts = yield* Effect.all(
        plan.parts.map((_, index) => runPart(index)),
        { concurrency: "unbounded" },
      );
      // The questions the parts' runs asked are the run's too.
      for (const part of parts) asks += part.result.asks + (part.first?.asks ?? 0);
      const stopped = parts.find((part) => part.result.state === "stopped");
      if (stopped !== undefined) return yield* finish("failed", SPENT);
      const lost = parts.find((part) => part.result.state !== "done");
      if (lost !== undefined) {
        return yield* finish(
          "failed",
          `part ${lost.result.id} ended ${lost.result.state} twice: ${lost.result.reason}`,
        );
      }

      // 4. Integrate: each part merged in the plan's order, then wired together.
      yield* phase("integrating");
      for (const [index, spec] of plan.parts.entries()) {
        const why = yield* mergePart(`merge/${spec.id}`, index);
        if (why !== null) return yield* finish("failed", why);
      }
      if (mode === "agent") {
        if (!(yield* mayStart("wire/spend"))) return yield* finish("failed", SPENT);
        const wired = yield* integratorTurn(
          "wire",
          wiringBrief({
            parts: parts.map((part) => ({
              id: part.result.id,
              notes: part.result.notes,
              outside: part.result.outside,
            })),
          }),
          { returns: Schema.Struct({ summary: Schema.String }), timeout: "2 hours" },
        );
        if (wired.outcome === "failed") {
          return yield* finish("broken", `the integrator couldn't wire the parts: ${wired.reason}`);
        }
        wiring = (wired.value as { summary: string }).summary;
      }

      // 5. Test and route, `rounds` at a time; 6. the review, once the checks pass.
      let reviewed = !payload.review || mode === "merge";
      for (let batch = 1; head === null; batch += 1) {
        let last: Verdict | null = null;
        for (let n = 1; n <= bounds.rounds && head === null; n += 1) {
          round += 1;
          yield* phase(`checks, round ${round}`);
          const ran: { verdict: Verdict; tail: string } = yield* checkWhole(round);
          // No inherited names: a part may be called `constructor`.
          const routed: Record<string, number> = Object.create(null);
          checked.push({ verdict: ran.verdict, routed });
          last = ran.verdict;
          if (ran.verdict.status === "passed") {
            if (reviewed) {
              head = ran.verdict.head;
              break;
            }
            reviewed = true;
            yield* phase("review");
            if (!(yield* mayStart("review/spend"))) return yield* finish("failed", SPENT);
            const read = yield* agent.try("review", {
              project,
              workspace,
              ...(payload.reviewer === undefined ? {} : { model: payload.reviewer }),
              brief: teamReviewBrief({
                task: payload.task,
                plan,
                base: baseCommit,
                head: ran.verdict.head!,
              }),
              returns: Review,
              timeout: "1 hour",
            });
            if (read.thread !== undefined)
              yield* listThread("review/thread", run.id, "reviewer", read.thread);
            if (read.outcome === "failed") {
              return yield* finish("broken", `the reviewer couldn't review: ${read.reason}`);
            }
            review = read.value.findings;
            if (read.value.blocking.length === 0) {
              head = ran.verdict.head;
              break;
            }
            const why = yield* route(round, read.value.blocking, routed);
            if (why !== null) return yield* finish("failed", why);
            continue;
          }
          // A plain merge's checks run once, with nobody to route a failure to.
          if (mode === "merge")
            return yield* finish(ran.verdict.status as "failed", ran.verdict.reason);
          // Checks that can't run at all ask at once: no change to the code fixes them.
          if (ran.verdict.status === "broken") break;
          if (!(yield* mayStart(`route/${round}/spend`))) return yield* finish("failed", SPENT);
          const owners = yield* integratorTurn(
            `route/${round}`,
            routeBrief({ command: payload.command, tail: ran.tail }),
            { returns: Routing, timeout: "1 hour" },
          );
          if (owners.outcome === "failed") {
            return yield* finish(
              "broken",
              `the integrator couldn't route the failures: ${owners.reason}`,
            );
          }
          const why = yield* route(round, (owners.value as typeof Routing.Type).failures, routed);
          if (why !== null) return yield* finish("failed", why);
        }
        if (head !== null) break;
        asks += 1;
        const answer = yield* ask(`checks/after/${batch}`, {
          kind: "checks",
          title:
            last?.status === "broken"
              ? `The team's checks couldn't run: ${last.reason}`
              : last?.status === "passed"
                ? `The review's blocking findings went to their owners after ${round} rounds; the checks haven't run on their fixes`
                : `The team's checks still fail after ${round} round${round === 1 ? "" : "s"}: ${last?.reason ?? ""}`,
          choices: ["retry", "give up"],
          timeout: "3 days",
        });
        if (Option.isNone(answer) || answer.value.choice !== "retry") {
          return yield* finish(last?.status === "broken" ? "broken" : "failed", last?.reason ?? "");
        }
      }
      thread = integrator ?? parts[0]!.result.thread!;
    }

    // 7. Deliver: the tested branch, or its pull request with the run's record as its body.
    if (delivery === "branch") return yield* finish("tested", "");
    yield* phase("delivering");
    const total = yield* spentSoFar("deliver/cost", run.id);
    const delivered: {
      status: typeof TeamResult.Type.status;
      pr: string | null;
      rounds: number;
      asks: number;
      reason: string;
    } = yield* deliver(
      {
        project,
        branch,
        base,
        head: head!,
        thread,
        origin: origin!,
        reviewWaitMinutes: payload.reviewWaitMinutes ?? 10,
        body: prBody(record(total)),
      },
      {
        checks: (n: number) =>
          Effect.map(
            gate(
              {
                thread,
                cwd: integration,
                command: payload.command,
                timeoutMinutes: payload.timeoutMinutes,
              },
              { runId: run.id, prefix: `deliver/gate/${n}/`, beforeFix: mayStart, pool: SUITES },
            ),
            (tested: Tested) => {
              asks += tested.asks;
              return tested.verdict;
            },
          ),
        beforeTurn: mayStart,
      },
    );
    pr = delivered.pr;
    asks += delivered.asks;
    return yield* finish(delivered.status, delivered.reason);
  }),
);
