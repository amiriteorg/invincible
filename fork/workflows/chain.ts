// The chain: cards done one after another, each a thread in its own worktree, each starting when the one before ends.
// A card that fails pauses the run there, so the cards after it wait; resuming runs it again (CHAIN.md). With `alchemi`,
// Alchemi passes each card before the next one starts from it (ALCHEMI.md).
//   invapp workflow start chain --key <key> --input '{"project":"/…","cards":[{"task":"…"},{"task":"…"}]}'
import * as NodePath from "node:path";

import { AlchemiSettings, outcome, outcomeFields, unusable } from "./lib/alchemi-gate.mjs";
import { ledger } from "./lib/alchemi.mjs";
import {
  cardBranch,
  cardBrief,
  cardTitle,
  chainCommitBrief,
  chainTitle,
  MAX_CARDS,
} from "./lib/chain.mjs";
import { gate } from "./lib/gate.mjs";
import { readTree } from "./lib/run-checks.mjs";
import {
  addWorktree,
  addWorktreeAt,
  attach,
  branchHead,
  holds,
  worktreePool,
} from "./lib/worktree.mjs";

const { workflow, step, stop, agent, title, within } = T3;

const Card = Schema.Struct({
  /** Its name in lists; the task's first line when left out. */
  title: Schema.optional(Schema.String),
  /** What its agent is to do. */
  task: Schema.String.check(Schema.isPattern(/\S/)),
});

const ChainPayload = Schema.Struct({
  /** The repository's root folder, a project of this server; the first card starts from `origin`'s `base`. */
  project: Schema.String.check(Schema.isPattern(/^\//)),
  cards: Schema.Array(Card).check(Schema.isMinLength(1), Schema.isMaxLength(MAX_CARDS)),
  /** `origin`'s branch the first card starts from; `main`. */
  base: Schema.optional(Schema.String),
  /** Each card starts from the card before's last commit; `false` starts every card from `base`. */
  stack: Schema.optional(Schema.Boolean),
  branchPrefix: Schema.optional(Schema.String),
  model: Schema.optional(Schema.Struct({ instanceId: Schema.String, model: Schema.String })),
  /** How long one card's agent may take; 240 minutes. */
  timeoutMinutes: Schema.optional(Schema.Number.check(Schema.isGreaterThan(0))),
  /** Alchemi on each card's commits (ALCHEMI.md); left out, it doesn't run. */
  alchemi: Schema.optional(AlchemiSettings),
});

const ChainResult = Schema.Struct({
  /** Each card's branch, in order; with `stack`, the last holds all their work. */
  branches: Schema.Array(Schema.String),
  ...outcomeFields,
});

// Beside the workflows folder, not in it: a change there reloads them. They stay when the run ends, so each card's
// thread keeps its files; the branches stay too.
const HOME = NodePath.join(import.meta.dirname, "..");
const worktreeOf = (runId: string, n: number) => NodePath.join(HOME, "chain", runId, String(n));

export default workflow(
  "chain",
  {
    version: 1,
    payload: ChainPayload,
    returns: ChainResult,
    asks: { checks: "Checks that failed or couldn't run" },
  },
  Effect.fn(function* (payload, run) {
    yield* title(chainTitle(payload.cards));
    const project = payload.project;
    const base = payload.base ?? "main";
    const stack = payload.stack ?? true;
    const total = payload.cards.length;
    const branches: Array<string> = [];
    // With `alchemi`, `commit` is the one that passed: whatever reaches the branch after that, nobody checked.
    type Stand = { path: string; branch: string; commit: string | null };
    let previous: Stand | null = null;
    // Alchemi's side: the commit the work is measured from, where it stands on each card, and each one's last commit.
    const { alchemi } = payload;
    let from: string | null = null;
    const cards: Array<{ readonly owner: string; readonly commit: string }> = [];
    const reviews: Array<ReturnType<typeof ledger>> = [];
    for (const [index, card] of payload.cards.entries()) {
      const n = index + 1;
      const branch = cardBranch(payload.branchPrefix, run.id, n);
      const path = worktreeOf(run.id, n);
      const after: Stand | null = stack ? previous : null;
      // One at a time a project, as every workflow makes its worktrees (worktreePool).
      yield* within(
        worktreePool(project),
        { limit: 1 },
        step(
          `card/${n}/worktree`,
          { returns: Schema.Boolean },
          Effect.tryPromise({
            try: async () => {
              if (after === null) {
                await addWorktree({ project, path, branch, base });
                return true;
              }
              const commit =
                after.commit ?? (await branchHead({ path: after.path, branch: after.branch }));
              if (commit === null) throw new Error(`${after.branch} has no commit to start from`);
              await addWorktreeAt({ project, path, branch, commit });
              return true;
            },
            catch: (error) => `card ${n}'s worktree couldn't be made: ${String(error)}`,
          }),
        ),
      );
      if (alchemi !== undefined && (from === null || !stack)) {
        const start = yield* step(
          `card/${n}/alchemi/base`,
          { returns: Schema.String },
          Effect.tryPromise({
            try: async () => {
              const { head } = await readTree(path);
              if (head === null) throw new Error("it has no commit");
              return head;
            },
            catch: (error) => `card ${n}'s worktree couldn't be read: ${String(error)}`,
          }),
        );
        if (from === null) {
          const settings = alchemi;
          const why = yield* unusable("alchemi/ready", { cwd: path, base: start, settings });
          if (why !== null) return yield* stop(why);
        }
        from = start;
      }
      const { thread } = yield* agent(`card/${n}`, {
        project,
        workspace: { type: "existing_worktree", worktreePath: path, branch },
        title: cardTitle(card, n),
        ...(payload.model === undefined ? {} : { model: payload.model }),
        brief: cardBrief({
          task: card.task,
          n,
          total,
          branch,
          from: after === null ? { base } : { previous: after.branch },
        }),
        timeout: `${payload.timeoutMinutes ?? 240} minutes`,
      });
      // The next card sees only commits: changes left in the tree go back to the agent once, then pause the run.
      const clean = (name: string) =>
        step(
          name,
          { returns: Schema.Boolean },
          Effect.tryPromise({
            try: () => readTree(path).then((read: { clean: boolean }) => read.clean),
            catch: (error) => `card ${n}'s worktree couldn't be read: ${String(error)}`,
          }),
        );
      if (!(yield* clean(`card/${n}/tree`))) {
        yield* agent(`card/${n}/commit`, { thread, brief: chainCommitBrief(), timeout: "1 hour" });
        yield* step(
          `card/${n}/committed`,
          { returns: Schema.Boolean },
          Effect.tryPromise({
            try: () => readTree(path).then((read: { clean: boolean }) => read.clean),
            catch: (error) => `card ${n}'s worktree couldn't be read: ${String(error)}`,
          }).pipe(
            Effect.flatMap((committed: boolean) =>
              committed
                ? Effect.succeed(true)
                : Effect.fail(`card ${n} left changes it didn't commit`),
            ),
          ),
        );
      }
      if (alchemi !== undefined) {
        // A card answers for what it brought in: the cards before it are named, so theirs stays theirs.
        const before = stack ? cards : [];
        const { verdict, alchemi: reviewed } = yield* gate(
          {
            thread,
            cwd: path,
            alchemi: {
              settings: alchemi,
              base: from!,
              owner: `card-${n}`,
              origins: before.slice(0, -1),
              since: before.at(-1),
            },
          },
          { runId: run.id, home: run.home, prefix: `card/${n}/gate/` },
        );
        const review = ledger();
        review.add(reviewed);
        reviews.push(review);
        if (verdict.status !== "passed") {
          return yield* stop(`card ${n} didn't pass: ${verdict.reason}`);
        }
        // A repair may leave the worktree on another branch, so the card's is put at the commit that passed. One that holds
        // it already isn't written to, as later work may be on it, or come this moment: the next card starts from the
        // commit all the same.
        yield* step(
          `card/${n}/passed`,
          { returns: Schema.Boolean },
          Effect.tryPromise({
            try: async () => {
              const passed = { path, branch, commit: verdict.head! };
              if (!(await holds(passed))) await attach(passed);
              return true;
            },
            catch: (error) => `card ${n}'s branch couldn't be put at its commit: ${String(error)}`,
          }),
        );
        cards.push({ owner: `card-${n}`, commit: verdict.head! });
      }
      branches.push(branch);
      previous = { path, branch, commit: cards.at(-1)?.commit ?? null };
    }
    return {
      branches,
      ...outcome(
        alchemi,
        reviews.map((review, index) => ({ of: `Card ${index + 1}`, decision: review.decision })),
        reviews.flatMap((review) => review.evidence),
      ),
    };
  }),
);
