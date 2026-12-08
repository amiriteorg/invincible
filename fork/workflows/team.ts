// The team workflow (fork/workflows/TEAM.md): one task split across up to 5 agents working at once, each in a worktree
// of its own, their work merged into one branch, tested whole and delivered. Install it with lib/ in the workflows
// folder; `project` is the repository's root. A person starts one with a full-access session and a new key:
//   invapp workflow start team --key <key> --input '{"project":"/…","task":"…","command":"vp run check"}'
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { askStall, breaker } from "./lib/breaker.mjs";
import { UNCLEAN, cleanBrief } from "./lib/checks.mjs";
import { deliver } from "./lib/deliver.mjs";
import { checkOnce, gate } from "./lib/gate.mjs";
import { branchName, repositoryOf, workBrief } from "./lib/loop.mjs";
import { appendOnce } from "./lib/record.mjs";
import { readTree } from "./lib/run-checks.mjs";
import {
  ceilingAsk,
  ceilingsPassed,
  clearTeam,
  holdCeilings,
  listThread,
  retireCeiling,
  setBudget,
  spendCheck,
  spentSoFar,
} from "./lib/spend.mjs";
import { capOf, failingOf, freshStall, resumed, stallQuestion } from "./lib/stall.mjs";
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
  costLabel,
  integrationFixBrief,
  integratorCommitBrief,
  integratorIntro,
  isCodex,
  modelFor,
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
  uncappedAgent,
  wiringBrief,
} from "./lib/team.mjs";
import {
  addWorktree,
  attach,
  branchHead,
  currentBranch,
  listFiles,
  mergeHead,
  mergeState,
  missingFrom,
  originOf,
  pruneWorktrees,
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
  /** How long the run goes before it asks whether to go on (TEAM.md, "Stalls"); 240 minutes. */
  capMinutes: Schema.optional(Schema.Number),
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
const Tree = Schema.Struct({ head: Schema.NullOr(Schema.String), clean: Schema.Boolean });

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
  /** What went wrong beside the run, which leaves how it ended as it was: a measurement line not written. */
  warnings: Schema.Array(Schema.String),
  /** How its budget held across its threads (TEAM.md, "Spend"): parts run one at a time, ceilings spent past. */
  spendNotes: Schema.Array(Schema.String),
});

const SPENT = "the budget is spent";
// How many whole suites run at once on the zone, the team's runs together.
const SUITES = { name: "team-checks", limit: 2 };
type Result = typeof PartResult.Type;
type ThreadRef = typeof Thread.Type;
type Verdict = { status: string; reason: string; head: string | null; exit: number | null };
type Tested = {
  verdict: Verdict;
  asks: number;
  tail: string;
  stopped: string | null;
  warnings: ReadonlyArray<string>;
};
type Seen = Record<string, ReadonlyArray<string>>;

export default workflow(
  "team",
  {
    version: 3,
    payload: TeamPayload,
    returns: TeamResult,
    asks: {
      checks: "Checks that failed or couldn't run",
      conflict: "Merges that still conflict",
      spend: "Budgets spent",
      stall: "Runs that stopped making progress",
      merge: "Pull requests ready to merge",
    },
    concurrency: 2,
    // However the run ends, its worktrees go, the parts' and the integration's, and its entries in the store; the
    // branches stay. Its parts' runs are cancelled with it.
    onEnd: (payload, end) =>
      Effect.gen(function* () {
        const folder = teamFolder(end.id);
        // Each worktree on its own, and the store cleared whatever: cleanup never fails a run, it says what it left.
        const left = yield* Effect.promise(async () => {
          const left: Array<string> = [];
          const gone = (path: string) => {
            try {
              NodeFS.rmSync(path, { recursive: true, force: true });
            } catch {
              left.push(path);
            }
          };
          let names: Array<string> = [];
          try {
            names = NodeFS.existsSync(folder) ? NodeFS.readdirSync(folder) : [];
          } catch {
            left.push(folder);
          }
          for (const name of names) {
            const path = NodePath.join(folder, name);
            await removeWorktree({ project: payload.project, path }).catch(() => gone(path));
          }
          gone(folder);
          await pruneWorktrees(payload.project).catch(() => left.push("git worktree prune"));
          return left;
        });
        const cleared = yield* Effect.result(clearTeam(end.id));
        if (cleared._tag === "Failure") left.push(`the store's entries under team/${end.id}/`);
        if (left.length > 0) yield* Effect.logWarning(`team ${end.id} left: ${left.join(", ")}`);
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
    // The run's time (TEAM.md, "Stalls"): no turn starts past `deadline` before a person says to go on; its own turns'
    // progress is read on the integration, each part's on its worktree.
    const cap = capOf(payload);
    let deadline = started + cap;
    let stallAsked = false;
    const own = breaker({ cwd: integration, record: freshStall() });
    let views = 0;
    let asks = 0;
    // Lines the run's gates and parts couldn't write: they leave how it ended as it was, but aren't silent.
    const warnings: Array<string> = [];
    let round = 0;
    let conflicts = 0;
    let head: string | null = null;
    let pr: string | null = null;
    let split = false;
    let plan: typeof Plan.Type = { split: false, reason: "", contracts: [], parts: [] };
    // The parts as they stand: each one's latest run, its first attempt's when it was retried, its rounds, the
    // failures its last routed fix was sent, and the context its retry was given.
    let parts: Array<{
      result: Result;
      first?: Result;
      attempt: number;
      rounds: number;
      fixing?: ReadonlyArray<typeof Failure.Type>;
      retry?: { readonly state: string; readonly notes: Result["notes"]; readonly failing: string };
      ceiling: number | null;
      who: string;
      // What the threads it went on from, in new ones, used.
      earlier?: ReadonlyArray<NonNullable<Result["usage"]>>;
    }> = [];
    // The spend ceilings (TEAM.md, "Spend"): why the parts went one at a time, if they did; the ceilings of the
    // integrator's thread and of the one part's (or none); whether a reviewer's thread is still to hold a share.
    let ranOneByOne: string | null = null;
    let partsBegun = false;
    let integratorCap: number | null = null;
    let workCap: number | null = null;
    let reviewDue = false;
    const merges: Array<{ part: string; conflicted: ReadonlyArray<string>; resolved: boolean }> =
      [];
    const checked: Array<{ verdict: Verdict; routed: Record<string, number> }> = [];
    // Each part's head as last merged into the integration, which its branch must still hold, and the integrator's
    // own commits it must keep: the wiring and its fixes across parts.
    const merged = new Map<number, string>();
    const integrations: Array<string> = [];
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
    const costOf = (part: {
      result: Result;
      first?: Result;
      earlier?: ReadonlyArray<NonNullable<Result["usage"]>>;
    }) =>
      spentOf(
        [part.first?.usage, ...(part.earlier ?? []), part.result.usage].filter(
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
          warnings: [...warnings],
          spendNotes: [
            ...(ranOneByOne === null ? [] : [ranOneByOne]),
            ...(budgeted ? yield* ceilingsPassed("ceilings", run.id) : []),
          ],
        };
        // The measurement's line, in the server's home (TEAM.md, "7. Deliver"), whatever folder the definitions are in.
        const recorded = yield* step.try(
          "record",
          { returns: Schema.Boolean },
          Effect.sync(() => {
            if (run.home === undefined) throw new Error("the server names no home");
            appendOnce(
              NodePath.join(run.home, "team.jsonl"),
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
              { field: "run", value: run.id },
            );
            return true;
          }),
        );
        // A line that can't be written (a full disk) leaves how the run ended as it was, but it isn't silent.
        if (recorded.outcome === "failed") {
          result.warnings.push(`measurement row not written: ${recorded.reason}`);
        }
        if (result.warnings.length > 0) {
          yield* title(`${teamTitle(payload.task, status, total)} · ${result.warnings.join("; ")}`);
        }
        return result;
      });
    // Before each turn the team starts, and before stopped parts go on: the run's spend, and theirs, against their
    // budgets (lib/spend.mjs). Only the team asks; each question it asks counts.
    const spendGo = (name: string, stopped: ReadonlyArray<string> = []) =>
      Effect.map(
        spendCheck(name, { team: run.id, parts: stopped, start: bounds.budget }),
        (spent: { go: boolean; asked: boolean }) => {
          if (spent.asked) asks += 1;
          return spent.go;
        },
      );
    // The run's one stall question, `lines` saying where its workers stand: a person's go-on starts the run's time
    // again; giving up, no answer, or a second stall ends the run. Why it can't go on, if it can't.
    const stallAsk = (name: string, lines: ReadonlyArray<string>) =>
      Effect.gen(function* () {
        if (stallAsked) return `stalled again: ${lines.join("; ")}`;
        stallAsked = true;
        asks += 1;
        const total = yield* spentSoFar(`${name}/cost`, run.id);
        const at: number | null = yield* askStall(
          `${name}/ask`,
          stallQuestion(lines, costLabel(total)),
        );
        if (at === null) return `stalled: ${lines.join("; ")}`;
        deadline = at + cap;
        return null;
      });
    // Before each turn the team starts: the spend, then the stall breaker on the integration. Why it can't, if it can't.
    const mayStart = (turn: string, seen?: Seen) =>
      Effect.gen(function* () {
        if (!(yield* spendGo(`${turn}/spend`))) return SPENT;
        const line: string | null = yield* own.before(turn, seen, { deadline, cap });
        if (line === null) return null;
        const why = yield* stallAsk(`${turn}/stall`, [`the team: ${line}`]);
        if (why === null) own.goOn();
        return why;
      });
    // The gates' fixes: what the checks failed goes to the breaker with the turn.
    const beforeFix = (turn: string, verdict: Verdict) =>
      mayStart(turn, { checks: failingOf(verdict) });
    // A new thread's spend ceiling (TEAM.md, "Spend"), held for `whos` when the run has a budget and their agent holds
    // ceilings, each a share of what's left beside the threads still to come (the integrator's, the reviewer's); or null.
    const budgeted = bounds.budget.totalUsd !== undefined || bounds.budget.partUsd !== undefined;
    const ceilingFor = (
      name: string,
      whos: ReadonlyArray<string>,
      model: typeof Model.Type | undefined,
      parties = whos.length,
    ): Effect.Effect<ReadonlyArray<number | null>> =>
      Effect.suspend(() => {
        if (!budgeted || model?.ceiling !== true) return Effect.succeed(whos.map(() => null));
        const integratorDue =
          split &&
          integrator === null &&
          payload.integrator?.ceiling === true &&
          !whos.includes("integrator");
        const reviewerDue = reviewDue && !whos.includes("reviewer");
        return holdCeilings(
          name,
          run.id,
          whos,
          parties + (integratorDue ? 1 : 0) + (reviewerDue ? 1 : 0),
        );
      });
    // The integrator's turns, in one thread: its first opens with its role, the task and the plan.
    const integratorTurn = (
      name: string,
      brief: string,
      options: { readonly returns?: Schema.Codec<unknown, unknown>; readonly timeout: string },
    ) =>
      Effect.gen(function* () {
        const first = integrator === null;
        if (first) {
          // Opened before the parts, as for the scaffold, its thread holds a share beside theirs.
          integratorCap =
            (yield* ceilingFor(
              `${name}/ceiling`,
              ["integrator"],
              payload.integrator,
              partsBegun ? 1 : plan.parts.length + 1,
            ))[0] ?? null;
          if (integratorCap === 0) return { outcome: "failed" as const, reason: SPENT };
        }
        const once = integratorCap === null ? {} : { retry: false };
        const turn = yield* agent.try(
          name,
          first
            ? {
                project,
                workspace,
                ...(payload.integrator === undefined
                  ? {}
                  : { model: modelFor(payload.integrator, integratorCap ?? undefined) }),
                ...once,
                brief: `${integratorIntro({ task: payload.task, plan, branch })}\n\n${brief}`,
                ...options,
              }
            : { thread: integrator!, brief, ...once, ...options },
        );
        if (first && turn.thread !== undefined) {
          integrator = turn.thread;
          yield* listThread(`${name}/thread`, run.id, "integrator", integrator);
        }
        return turn;
      });
    // An agent's turn may leave the integration detached, or on a branch of its own: the run's branch goes back on the
    // head the turn left, so it holds what is checked and delivered.
    const ownTree = async () => {
      const tree = await readTree(integration);
      if (tree.head !== null) await attach({ path: integration, branch, commit: tree.head });
      return tree;
    };
    // After an integrator's turn: what it left uncommitted goes back once to be committed; left again, the run fails.
    // With `keeps`, its head is one the integration must keep from then on.
    const committed = (name: string, keeps = false) =>
      Effect.gen(function* () {
        for (let n = 1; ; n += 1) {
          const tree = yield* step.try(
            `${name}/tree/${n}`,
            { returns: Tree },
            Effect.promise(ownTree),
          );
          if (tree.outcome === "failed") {
            return `the integration's tree couldn't be read: ${tree.reason}`;
          }
          if (tree.value.clean) {
            if (keeps && tree.value.head !== null) integrations.push(tree.value.head);
            return null;
          }
          if (n > 1) return "the integrator left changes it didn't commit";
          const notCommitted = yield* mayStart(`${name}/commit`);
          if (notCommitted !== null) return notCommitted;
          const back = yield* integratorTurn(`${name}/commit`, integratorCommitBrief(), {
            timeout: "1 hour",
          });
          if (back.outcome === "failed") {
            return `the integrator couldn't commit its work: ${back.reason}`;
          }
        }
      });
    // After a turn told to change nothing (the routing, the review): the worktree put back at the head it was given.
    const putBack = (name: string, commit: string) =>
      step.try(
        name,
        { returns: Schema.Boolean },
        Effect.promise(async () => {
          const tree = await readTree(integration);
          const on = await currentBranch(integration);
          if (tree.head === commit && tree.clean && on === branch) return false;
          await resetTo({ path: integration, commit, branch });
          return true;
        }),
      );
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
            const stopped = yield* mayStart(`${name}/resolve/${tries}`);
            if (stopped !== null) return { stopped };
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
        const done = yield* step.try(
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
        if (done.outcome === "failed") return `part ${spec.id} couldn't be merged: ${done.reason}`;
        const files = done.value.conflicted;
        if (files.length === 0) {
          merges.push({ part: spec.id, conflicted: [], resolved: true });
          merged.set(index, partHead);
          return null;
        }
        conflicts += 1;
        if (mode === "merge") {
          merges.push({ part: spec.id, conflicted: files, resolved: false });
          return `part ${spec.id} conflicted in ${files.join(", ")}, and a plain merge has nobody to resolve it`;
        }
        const resolved = yield* resolve(name, spec, partHead, files);
        merges.push({ part: spec.id, conflicted: files, resolved: resolved === "resolved" });
        if (typeof resolved === "object") return resolved.stopped;
        if (resolved === "broken")
          return `the integrator couldn't take the conflict in part ${spec.id}`;
        if (resolved === "unresolved") return `part ${spec.id} conflicted in ${files.join(", ")}`;
        const why = yield* committed(`${name}/resolved`);
        if (why !== null) return why;
        merged.set(index, partHead);
        return null;
      });
    // The integration's head must still hold the parts' base and every part merged into it: an integrator's reset
    // can drop one, and its tests with it. One dropped is merged again, once; why it couldn't be, if it couldn't.
    const held = (name: string) =>
      Effect.gen(function* () {
        for (let n = 1; ; n += 1) {
          const missing = yield* step.try(
            `${name}/${n}`,
            { returns: Schema.Array(Schema.String) },
            Effect.promise(() =>
              missingFrom({
                path: integration,
                commits: [partsBase, ...merged.values(), ...integrations],
              }),
            ),
          );
          if (missing.outcome === "failed") {
            return `the integration's head couldn't be read: ${missing.reason}`;
          }
          if (missing.value.length === 0) return null;
          if (missing.value.includes(partsBase)) return "the integration dropped the parts' base";
          if (missing.value.some((commit) => integrations.includes(commit))) {
            return "the integration dropped the integrator's own work";
          }
          if (n > 1) return "the integration dropped a part's work again";
          for (const [index, partHead] of merged) {
            if (!missing.value.includes(partHead)) continue;
            const why = yield* mergePart(`${name}/again/${index + 1}`, index);
            if (why !== null) return why;
          }
        }
      });
    // The run's branch at `commit`, the one checked, whatever a turn left checked out: "tested" and a pull request name
    // that branch, so it must hold that commit. Why it couldn't be put there, if it couldn't.
    const branchAt = (name: string, commit: string) =>
      Effect.map(
        step.try(
          name,
          { returns: Schema.Boolean },
          Effect.promise(async () => {
            await attach({ path: integration, branch, commit });
            const at = await branchHead({ path: integration, branch });
            if (at !== commit) throw new Error(`${branch} is at ${at ?? "nothing"}, not ${commit}`);
            return true;
          }),
        ),
        (placed) =>
          placed.outcome === "failed"
            ? `the branch couldn't be put at the tested commit: ${placed.reason}`
            : null,
      );
    // A part's run, given to `invoke`: its first attempt, and a retry on the next agent when that one fails.
    const partPayload = (index: number, attempt: number, ceilingUsd: number | null = null) => {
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
        ...(ceilingUsd === null ? {} : { ceilingUsd }),
        ...(payload.timeoutMinutes === undefined ? {} : { timeoutMinutes: payload.timeoutMinutes }),
        clock: { deadline, cap },
      };
    };
    const ended = (
      index: number,
      attempt: number,
      child: { outcome: string; value?: Result; reason?: string },
    ): Result => {
      if (child.outcome === "completed") {
        warnings.push(...child.value!.warnings);
        return child.value!;
      }
      return {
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
        stall: freshStall(),
        warnings: [],
      };
    };
    // A part's second attempt, on the next agent, from its first's state, notes and failing output. Its first thread's
    // ceiling is given back, and the new one holds a share of what's left.
    // `share`, when given, was held with other retries starting together.
    const retryPart = (
      index: number,
      first: Result,
      current: { readonly ceiling: number | null; readonly who: string },
      share?: number | null,
    ) =>
      Effect.gen(function* () {
        const retry = { state: first.state, notes: first.notes, failing: first.failing };
        const who = `part-${index + 1}-2`;
        if (current.ceiling !== null && share === undefined) {
          yield* retireCeiling(`part/${index + 1}/retire`, run.id, current.who);
        }
        const ceiling =
          share !== undefined
            ? share
            : ((yield* ceilingFor(
                `part/${index + 1}/retry/ceiling`,
                [who],
                agentFor(agents, index + 1, 2),
              ))[0] ?? null);
        const retried = yield* invoke(`part/${index + 1}/retry`, teamPart, {
          ...partPayload(index, 2, ceiling),
          retry,
        });
        return {
          result: ended(index, 2, retried),
          first,
          attempt: 2,
          rounds: 1,
          retry,
          ceiling,
          who,
        };
      });
    // `share`: its thread's ceiling, held with its siblings'. One at a time, each holds an even share of what's left as
    // it starts, among the parts still to run.
    const runPart = (index: number, share: number | null) =>
      Effect.gen(function* () {
        const who = `part-${index + 1}-1`;
        const ceiling =
          ranOneByOne === null
            ? share
            : ((yield* ceilingFor(
                `part/${index + 1}/ceiling`,
                [who],
                agentFor(agents, index + 1, 1),
                plan.parts.length - index,
              ))[0] ?? null);
        const first = ended(
          index,
          1,
          yield* invoke(`part/${index + 1}`, teamPart, partPayload(index, 1, ceiling)),
        );
        if (first.state === "done" || first.state === "stopped" || first.state === "stalled") {
          return { result: first, attempt: 1, rounds: 1, ceiling, who };
        }
        return yield* retryPart(index, first, { ceiling, who });
      });
    // A part a budget stopped goes on once a person adds to it, and one that stalled once a person says to go on, its
    // turns counted from none: on its own thread, or from its start when it had none. One stopped on a thread with a
    // spend ceiling goes on in a new thread of its worktree, holding `fresh`.
    const resumePart = (index: number, k: number, fresh?: number) => {
      const current = parts[index]!;
      const anew = fresh !== undefined;
      const thread = anew ? null : current.result.thread;
      const stalled = current.result.state === "stalled";
      return Effect.map(
        invoke(`part/${index + 1}/resume/${k}`, teamPart, {
          ...partPayload(index, current.attempt, anew ? fresh : current.ceiling),
          ...(current.result.agent === null ? {} : { agent: current.result.agent }),
          ...(current.retry === undefined ? {} : { retry: current.retry }),
          stall: stalled ? resumed(current.result.stall) : current.result.stall,
          ...(thread === null && !anew
            ? {}
            : {
                fix: {
                  round: k,
                  ...(thread === null ? {} : { thread }),
                  failures: current.fixing ?? [],
                  failing: current.result.failing,
                  resume: true,
                  ...(stalled ? { stalled: current.result.reason } : {}),
                },
              }),
        }),
        (child) => ({ index, result: ended(index, current.attempt, child) }),
      );
    };
    // The parts a budget stopped, and those that stalled: the team asks once for all of each, then they go on, or the
    // run fails. Why the run can't go on, if it can't.
    let resumes = 0;
    const settle = Effect.gen(function* () {
      // Budgets that read as not reached though parts stopped on them: a usage read that failed. The parts go on once
      // so; stopped again and still unread, the run ends rather than going round.
      let unasked = 0;
      for (;;) {
        const inState = (state: string) =>
          parts.flatMap((part, index) => (part.result.state === state ? [index] : []));
        const stopped = inState("stopped");
        const stalled = inState("stalled");
        if (stopped.length === 0 && stalled.length === 0) return null;
        resumes += 1;
        if (stalled.length > 0) {
          const lines = stalled.map(
            (index) => `part ${plan.parts[index]!.id}: ${parts[index]!.result.reason}`,
          );
          const why = yield* stallAsk(`parts/stall/${resumes}`, lines);
          if (why !== null) return why;
        }
        // Parts on threads with spend ceilings, which a failed turn stopped: a person sees each one's spend against its
        // share, once (TEAM.md, "Spend"). The others' budgets are read as before.
        const anew = stopped.filter((index) => parts[index]!.ceiling !== null);
        const plain = stopped.filter((index) => parts[index]!.ceiling === null);
        if (anew.length > 0) {
          asks += 1;
          const go = yield* ceilingAsk(`parts/ceiling/${resumes}`, {
            team: run.id,
            stopped: anew.map((index) => ({
              id: plan.parts[index]!.id,
              who: parts[index]!.who,
              ceilingUsd: parts[index]!.ceiling!,
            })),
            start: bounds.budget,
          });
          if (!go) return SPENT;
        }
        if (plain.length > 0) {
          const prefixes = plain.map((index) => `part-${index + 1}-`);
          const before = asks;
          if (!(yield* spendGo(`parts/spend/${resumes}`, prefixes))) return SPENT;
          unasked = asks === before ? unasked + 1 : 0;
          if (unasked > 1)
            return "parts stopped on their budget again while it read as not reached";
        }
        // They go on in new threads, each holding a fresh share of what the budget leaves; their old ones are retired.
        for (const index of anew) {
          yield* retireCeiling(`parts/retire/${resumes}/${index + 1}`, run.id, parts[index]!.who);
        }
        const whoOf = (index: number) => `part-${index + 1}-${parts[index]!.attempt}-${resumes}`;
        const fresh =
          anew.length === 0
            ? []
            : yield* ceilingFor(
                `parts/ceilings/${resumes}`,
                anew.map(whoOf),
                parts[anew[0]!]!.result.agent ?? undefined,
              );
        const freshOf = new Map(anew.map((index, at) => [index, fresh[at] ?? 0] as const));
        const went = yield* Effect.all(
          [...stopped, ...stalled].map((index) => resumePart(index, resumes, freshOf.get(index))),
          { concurrency: ranOneByOne === null ? "unbounded" : 1 },
        );
        for (const { index, result } of went) {
          const current = parts[index]!;
          const share = freshOf.get(index);
          parts[index] = {
            ...current,
            ...(share === undefined
              ? {}
              : {
                  ceiling: share,
                  who: whoOf(index),
                  earlier: [
                    ...(current.earlier ?? []),
                    ...(current.result.usage === null ? [] : [current.result.usage]),
                  ],
                }),
            result: {
              ...result,
              head: result.head ?? current.result.head,
              thread: result.thread ?? current.result.thread,
            },
          };
        }
      }
    });
    // Routed failures (TEAM.md, "5. Test and route"): each owning part fixes its own, at once, and is merged again;
    // the integrator fixes those across parts. Why it couldn't go on, if it couldn't.
    const route = (
      n: number,
      failures: ReadonlyArray<typeof Failure.Type>,
      routed: Record<string, number>,
      tail?: string,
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
                ...partPayload(index, current.attempt, current.ceiling),
                ...(current.result.agent === null ? {} : { agent: current.result.agent }),
                stall: current.result.stall,
                fix: { round: n, thread: current.result.thread!, failures: owned[owner]! },
              }),
              (child) => ({ index, result: ended(index, current.attempt, child) }),
            );
          }),
          { concurrency: ranOneByOne === null ? "unbounded" : 1 },
        );
        for (const { index, result } of fixed) {
          const current = parts[index]!;
          // A fix whose run ended without a head or a thread keeps the part's last ones.
          parts[index] = {
            ...current,
            rounds: current.rounds + 1,
            fixing: owned[plan.parts[index]!.id]!,
            result: {
              ...result,
              head: result.head ?? current.result.head,
              thread: result.thread ?? current.result.thread,
            },
          };
        }
        const settled = yield* settle;
        if (settled !== null) return settled;
        for (const { index } of fixed) {
          const why = yield* mergePart(`merge/${plan.parts[index]!.id}/${n}`, index);
          if (why !== null) return why;
        }
        const across = owned.integration;
        if (across !== undefined) {
          const notFixed = yield* mayStart(`route/${n}/integration`);
          if (notFixed !== null) return notFixed;
          const turn = yield* integratorTurn(
            `route/${n}/integration`,
            integrationFixBrief({ failures: across, ...(tail === undefined ? {} : { tail }) }),
            { timeout: "2 hours" },
          );
          if (turn.outcome === "failed")
            return `the integrator couldn't take the fix: ${turn.reason}`;
          const why = yield* committed(`route/${n}/integration`, true);
          if (why !== null) return why;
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
    if (payload.maxParts !== undefined && payload.maxParts < 1) {
      return yield* finish("broken", "maxParts is 1 to 5, 1 being one part with no planner");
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
          const edited =
            tree.head !== baseCommit ||
            !tree.clean ||
            (await currentBranch(integration)) !== branch;
          if (edited) await resetTo({ path: integration, commit: baseCommit, branch });
          const files = await listFiles(integration);
          return [
            ...(edited ? ["the planner changed the worktree, which a plan doesn't"] : []),
            ...(proposed.split ? planProblems(proposed, { maxParts: bounds.maxParts, files }) : []),
          ];
        }),
      );
    // With `maxParts` 1 there's no planner: the run is one part.
    let plannerCap: number | null = null;
    if (bounds.maxParts === 1) {
      plan = { split: false, reason: "maxParts is 1", contracts: [], parts: [] };
    } else {
      const notPlanned = yield* mayStart("plan");
      if (notPlanned !== null) return yield* finish("failed", notPlanned);
      plannerCap = (yield* ceilingFor("plan/ceiling", ["planner"], payload.planner))[0] ?? null;
      if (plannerCap === 0) return yield* finish("failed", SPENT);
      const planned = yield* agent.try("plan", {
        project,
        workspace,
        ...(payload.planner === undefined
          ? {}
          : { model: modelFor(payload.planner, plannerCap ?? undefined) }),
        ...(plannerCap === null ? {} : { retry: false }),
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
        const notReplanned = yield* mayStart("plan/2");
        if (notReplanned !== null) return yield* finish("failed", notReplanned);
        const again = yield* agent.try("plan/2", {
          thread: planned.thread,
          ...(plannerCap === null ? {} : { retry: false }),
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
    }
    if (plannerCap !== null) yield* retireCeiling("plan/retire", run.id, "planner");
    reviewDue =
      split && payload.review === true && mode !== "merge" && payload.reviewer?.ceiling === true;

    let thread: ThreadRef;
    // Whether the thread that delivers holds a ceiling, so its turns aren't tried again on another.
    let threadCapped = false;
    if (!split) {
      // One part runs the PR loop's steps through its libraries, with the first agent, in the integration worktree.
      yield* phase("one part");
      const who = agentFor(agents, 1, 1);
      const notWorked = yield* mayStart("work");
      if (notWorked !== null) return yield* finish("failed", notWorked);
      workCap = (yield* ceilingFor("work/ceiling", ["part-1-1"], who))[0] ?? null;
      if (workCap === 0) return yield* finish("failed", SPENT);
      threadCapped = workCap !== null;
      const work = yield* agent.try("work", {
        project,
        workspace,
        ...(who === undefined ? {} : { model: modelFor(who, workCap ?? undefined) }),
        ...(workCap === null ? {} : { retry: false }),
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
        {
          runId: run.id,
          home: run.home,
          prefix: "gate/1/",
          beforeFix,
          pool: SUITES,
          ...(workCap === null ? {} : { retry: false }),
        },
      );
      asks += tested.asks;
      warnings.push(...tested.warnings);
      own.saw({ checks: failingOf(tested.verdict) });
      round = 1;
      checked.push({ verdict: tested.verdict, routed: {} });
      if (tested.stopped !== null) return yield* finish("failed", tested.stopped);
      if (tested.verdict.status !== "passed") {
        return yield* finish(tested.verdict.status as "failed" | "broken", tested.verdict.reason);
      }
      head = tested.verdict.head;
    } else {
      // 2. Scaffold: the contracts as code, which every part starts from.
      if (plan.contracts.length > 0) {
        yield* phase("scaffold");
        const notScaffolded = yield* mayStart("scaffold");
        if (notScaffolded !== null) return yield* finish("failed", notScaffolded);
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
        const kept = yield* committed("scaffold");
        if (kept !== null) return yield* finish("failed", kept);
        if (payload.scaffoldCommand !== undefined) {
          const tested: Tested = yield* gate(
            {
              thread: integrator!,
              cwd: integration,
              command: payload.scaffoldCommand,
              timeoutMinutes: payload.timeoutMinutes,
            },
            {
              runId: run.id,
              home: run.home,
              prefix: "scaffold/gate/",
              beforeFix,
              ...(integratorCap === null ? {} : { retry: false }),
            },
          );
          asks += tested.asks;
          warnings.push(...tested.warnings);
          own.saw({ checks: failingOf(tested.verdict) });
          if (tested.stopped !== null) return yield* finish("failed", tested.stopped);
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
              if (read.head === null) throw new Error("the worktree has no commit");
              return read.head;
            }),
          );
          if (tree.outcome === "failed") return yield* finish("broken", tree.reason);
          partsBase = tree.value;
        }
      }

      // 3. Parts, all at once, each a run of its own; under a run budget, one at a time when an agent of theirs holds
      // no spend ceiling (TEAM.md, "Spend").
      yield* phase("parts");
      partsBegun = true;
      ranOneByOne = bounds.budget.totalUsd === undefined ? null : uncappedAgent(agents);
      // At once, the marked parts hold their ceilings together: each part's own agent says whether it holds one.
      const marked = plan.parts.flatMap((_, index) =>
        agentFor(agents, index + 1, 1)?.ceiling === true ? [index] : [],
      );
      const markedShares =
        ranOneByOne === null && marked.length > 0
          ? yield* ceilingFor(
              "parts/ceilings",
              marked.map((index) => `part-${index + 1}-1`),
              agentFor(agents, marked[0]! + 1, 1),
            )
          : [];
      const shares = plan.parts.map((_, index) =>
        marked.includes(index) ? (markedShares[marked.indexOf(index)] ?? null) : null,
      );
      parts = yield* Effect.all(
        plan.parts.map((_, index) => runPart(index, shares[index] ?? null)),
        { concurrency: ranOneByOne === null ? "unbounded" : 1 },
      );
      const settled = yield* settle;
      if (settled !== null) return yield* finish("failed", settled);
      // A first attempt a budget stopped, then failed once resumed, gets the retry runPart would have given it.
      const late = parts.flatMap((part, index) =>
        part.attempt === 1 && part.result.state !== "done" ? [index] : [],
      );
      if (late.length > 0) {
        // Their threads given back, they hold their shares together, so the first doesn't take all that's left.
        for (const index of late) {
          if (parts[index]!.ceiling !== null) {
            yield* retireCeiling(`part/${index + 1}/retire`, run.id, parts[index]!.who);
          }
        }
        const marked = late.filter((index) => agentFor(agents, index + 1, 2)?.ceiling === true);
        const lateShares =
          marked.length === 0
            ? []
            : yield* ceilingFor(
                "parts/retry/ceilings",
                marked.map((index) => `part-${index + 1}-2`),
                agentFor(agents, marked[0]! + 1, 2),
              );
        const retried = yield* Effect.all(
          late.map((index) =>
            retryPart(
              index,
              parts[index]!.result,
              parts[index]!,
              marked.includes(index) ? (lateShares[marked.indexOf(index)] ?? null) : null,
            ),
          ),
          { concurrency: ranOneByOne === null ? "unbounded" : 1 },
        );
        for (const [at, index] of late.entries())
          parts[index] = { ...parts[index]!, ...retried[at]! };
        const again = yield* settle;
        if (again !== null) return yield* finish("failed", again);
      }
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
        const notWired = yield* mayStart("wire");
        if (notWired !== null) return yield* finish("failed", notWired);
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
        const kept = yield* committed("wire", true);
        if (kept !== null) return yield* finish("failed", kept);
      }

      // 5. Test and route, `rounds` at a time; 6. the review, once the checks pass.
      let reviewed = !payload.review || mode === "merge";
      for (let batch = 1; head === null; batch += 1) {
        let last: Verdict | null = null;
        // A clean-up or fixes routed in the last round are checked once more before anyone is asked: once a batch.
        let extended = false;
        const lastRound = (n: number) => {
          if (n < bounds.rounds || extended) return n;
          extended = true;
          return n - 1;
        };
        for (let n = 1; n <= bounds.rounds && head === null; n += 1) {
          round += 1;
          yield* phase(`checks, round ${round}`);
          const dropped = yield* held(`check/${round}/held`);
          if (dropped !== null) return yield* finish("failed", dropped);
          const ran: { verdict: Verdict; tail: string } = yield* checkWhole(round);
          own.saw({ checks: failingOf(ran.verdict) });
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
            const notReviewed = yield* mayStart("review");
            if (notReviewed !== null) return yield* finish("failed", notReviewed);
            const reviewCap =
              (yield* ceilingFor("review/ceiling", ["reviewer"], payload.reviewer))[0] ?? null;
            reviewDue = false;
            if (reviewCap === 0) return yield* finish("failed", SPENT);
            const read = yield* agent.try("review", {
              project,
              workspace,
              ...(payload.reviewer === undefined
                ? {}
                : { model: modelFor(payload.reviewer, reviewCap ?? undefined) }),
              ...(reviewCap === null ? {} : { retry: false }),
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
            if (reviewCap !== null) yield* retireCeiling("review/retire", run.id, "reviewer");
            const reset = yield* putBack("review/reset", ran.verdict.head!);
            if (reset.outcome === "failed") {
              return yield* finish("broken", `the worktree couldn't be put back: ${reset.reason}`);
            }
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
            // The review's fixes are checked before anyone is asked: one more round, even past the last.
            n = Math.min(n, bounds.rounds - 1);
            continue;
          }
          // A plain merge's checks run once, with nobody to route a failure to.
          if (mode === "merge")
            return yield* finish(ran.verdict.status as "failed", ran.verdict.reason);
          // Checks that can't run at all ask at once: no change to the code fixes them.
          if (ran.verdict.status === "broken") break;
          // Checks that passed on a tree holding changes go back to be cleaned up, as the gate sends them.
          if (ran.verdict.reason === UNCLEAN) {
            const notCleaned = yield* mayStart(`check/${round}/clean`);
            if (notCleaned !== null) return yield* finish("failed", notCleaned);
            const turn = yield* integratorTurn(
              `check/${round}/clean`,
              cleanBrief({ attempt: 1, attempts: 1 }),
              { timeout: "1 hour" },
            );
            if (turn.outcome === "failed") {
              return yield* finish("broken", `the integrator couldn't clean up: ${turn.reason}`);
            }
            const kept = yield* committed(`check/${round}/clean`);
            if (kept !== null) return yield* finish("failed", kept);
            n = lastRound(n);
            continue;
          }
          const notRouted = yield* mayStart(`route/${round}`);
          if (notRouted !== null) return yield* finish("failed", notRouted);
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
          const reset = yield* putBack(`route/${round}/reset`, ran.verdict.head!);
          if (reset.outcome === "failed") {
            return yield* finish("broken", `the worktree couldn't be put back: ${reset.reason}`);
          }
          const named = (owners.value as typeof Routing.Type).failures;
          // A routing that names no owner drops no failure: the integration takes it, with the output.
          const failures =
            named.length > 0
              ? named
              : [
                  {
                    owner: "integration",
                    summary:
                      "the checks failed, and the routing named no owner: their output follows",
                    files: [],
                  },
                ];
          const why = yield* route(
            round,
            failures,
            routed,
            named.length > 0 ? undefined : ran.tail,
          );
          if (why !== null) return yield* finish("failed", why);
          n = lastRound(n);
        }
        if (head !== null) break;
        asks += 1;
        const answer = yield* ask(`checks/after/${batch}`, {
          kind: "checks",
          title:
            last?.status === "broken"
              ? `The team's checks couldn't run: ${last.reason}`
              : `The team's checks still fail after ${round} round${round === 1 ? "" : "s"}: ${last?.reason ?? ""}`,
          choices: ["retry", "give up"],
          timeout: "3 days",
        });
        if (Option.isNone(answer) || answer.value.choice !== "retry") {
          return yield* finish(last?.status === "broken" ? "broken" : "failed", last?.reason ?? "");
        }
      }
      thread = integrator ?? parts[0]!.result.thread!;
      threadCapped = integrator !== null ? integratorCap !== null : parts[0]!.ceiling !== null;
    }

    // 7. Deliver: the tested branch, or its pull request with the run's record as its body.
    const dropped = yield* held("deliver/held");
    if (dropped !== null) return yield* finish("failed", dropped);
    const placed = yield* branchAt("deliver/branch", head!);
    if (placed !== null) return yield* finish("failed", placed);
    if (delivery === "branch") return yield* finish("tested", "");
    yield* phase("delivering");
    const total = yield* spentSoFar("deliver/cost", run.id);
    const delivered: {
      status: typeof TeamResult.Type.status;
      pr: string | null;
      head: string;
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
        // Each change the delivery makes: every part held, then the gate, whose own fixes can drop a part. One dropped
        // there is merged again and the gate runs again, once; dropped again, the delivery ends failed.
        checks: (n: number) =>
          Effect.gen(function* () {
            for (const again of [false, true]) {
              const at = again ? `${n}/again` : `${n}`;
              const lost = yield* held(`deliver/held/${at}`);
              if (lost !== null) return { status: "failed", reason: lost, head: null };
              const tested: Tested = yield* gate(
                {
                  thread,
                  cwd: integration,
                  command: payload.command,
                  timeoutMinutes: payload.timeoutMinutes,
                },
                {
                  runId: run.id,
                  home: run.home,
                  prefix: `deliver/gate/${at}/`,
                  beforeFix,
                  pool: SUITES,
                  ...(threadCapped ? { retry: false } : {}),
                },
              );
              asks += tested.asks;
              warnings.push(...tested.warnings);
              own.saw({ checks: failingOf(tested.verdict) });
              if (tested.verdict.status !== "passed") return tested.verdict;
              const kept = yield* step.try(
                `deliver/kept/${at}`,
                { returns: Schema.Array(Schema.String) },
                Effect.promise(() =>
                  missingFrom({
                    path: integration,
                    commits: [partsBase, ...merged.values(), ...integrations],
                  }),
                ),
              );
              if (kept.outcome === "failed") {
                return { status: "broken", reason: kept.reason, head: null };
              }
              if (kept.value.length === 0) {
                const placed = yield* branchAt(`deliver/branch/${at}`, tested.verdict.head!);
                if (placed !== null) return { status: "failed", reason: placed, head: null };
                return tested.verdict;
              }
            }
            return {
              status: "failed",
              reason: "the delivery's fixes dropped a part's work again",
              head: null,
            };
          }),
        beforeTurn: mayStart,
        ...(threadCapped ? { retry: false } : {}),
      },
    );
    pr = delivered.pr;
    head = delivered.head;
    asks += delivered.asks;
    return yield* finish(delivered.status, delivered.reason);
  }),
);
