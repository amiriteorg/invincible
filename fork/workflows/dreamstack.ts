// A campaign (RESEARCH.md): up to ten contests on one project, one after another, each decision run again while the time
// lasts. It has eight hours from its start, a contest and its rerun two of them, and what doesn't fit is left for a later
// one. Like a contest, it merges nothing, pushes nothing and opens no pull request.
//   invapp workflow start dreamstack --key <key> --input '{"campaign":"…","project":"/…","tasks":[{"id":"…",…}],…}'
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  admitTask,
  chargeOf,
  checkAgain,
  EMPTY,
  isOn,
  LIMITS,
  nightOf,
  placeOf,
  release,
  summaryOf,
  switchOf,
} from "./lib/campaign.mjs";
import { alone, contest, evidenceOf, HOME, stepOf } from "./lib/contest-run.ts";
import { readConfig, toolsOf } from "./lib/contest.mjs";
import { admit, digestOf, openRun, POLICIES } from "./lib/evidence.mjs";
import {
  CampaignPayload,
  CampaignResult,
  ContestResult,
  LEDGER as ledger,
  NIGHTLY,
} from "./lib/research.ts";

const { workflow, step, title, invoke, wait } = T3;

const NAME = "dreamstack";
const CONTEST = "dreamstack-contest";
type Outcome = (typeof CampaignResult.Type)["tasks"][number];

const Admitted = Schema.Struct({
  refused: Schema.NullOr(Schema.String),
  night: Schema.String,
  deadline: Schema.Number,
  contestMinutes: Schema.Number,
  policyDigest: Schema.String,
  budget: Schema.NullOr(
    Schema.Struct({
      currency: Schema.String,
      nightMinor: Schema.Number,
      monthMinor: Schema.Number,
      perUsdBp: Schema.Number,
    }),
  ),
});
const Place = Schema.Struct({
  refused: Schema.NullOr(Schema.String),
  deadline: Schema.Number,
});
const Checked = Schema.Struct({
  winner: ContestResult.fields.winner,
  standing: ContestResult.fields.standing,
  reasons: Schema.Array(Schema.String),
  rerunId: Schema.NullOr(Schema.String),
  review: Schema.NullOr(Schema.String),
});

const keyOf = (runId: string, task: string) => `${runId}/${task}`;
/** The contest a campaign started under `key`, if it did. */
const contestRun = (key: string) =>
  Effect.map(T3.runs({ workflow: CONTEST, keyPrefix: key }), (found) =>
    found.find((one) => one.key === key),
  );
const OUT_OF_TIME = "its time was up";
const TURNED_OFF = "nightly campaigns were turned off";
/** Whether the night's campaign `name` may begin no more contests. One started by hand, null, goes by no switch. */
const isOff = (name: string | null) =>
  name === null
    ? Effect.succeed(false)
    : Effect.map(NIGHTLY.get, (kept) => !isOn(Option.getOrNull(kept), name));
const campaignContest = contest(CONTEST, (runId) =>
  Effect.gen(function* () {
    const { places } = Option.getOrElse(yield* ledger.get, () => EMPTY);
    const open = places.find((one) => !one.settled);
    const asked = open && (yield* contestRun(keyOf(open.campaign, open.task)));
    if (asked?.id !== runId) return "only a campaign starts this one: by hand, start rival";
    // A restart can come between the place and the contest, and its time or its night's switch go meanwhile.
    if (open!.deadline <= Date.now()) return OUT_OF_TIME;
    return (yield* isOff(open!.nightly ?? null)) ? TURNED_OFF : null;
  }),
);
// The threads a contest used, or null when that can't be told. Nothing reads what one cost yet, as no mode starts any.
const threadsOf = (runId: string) => {
  try {
    const { candidates } = openRun(evidenceOf(runId));
    return candidates.flatMap(({ threadId, environmentId }: Record<string, string | null>) =>
      threadId === null ? [] : [{ environmentId, threadId, usage: null }],
    );
  } catch {
    return null;
  }
};
/** The place the campaign has, given back once its contest is over, with what that used. Safe to repeat. */
const giveBack = (runId: string) =>
  Effect.gen(function* () {
    const open = placeOf(
      Option.getOrElse(yield* ledger.get, () => EMPTY),
      runId,
    );
    if (open === undefined) return;
    const child = yield* contestRun(keyOf(runId, open.task)).pipe(
      Effect.repeat({
        schedule: Schedule.spaced("200 millis"),
        until: (one) => one === undefined || one.endedAt !== null,
      }),
    );
    const threads = child === undefined ? [] : threadsOf(child.id);
    yield* ledger.update((now) =>
      release(
        Option.getOrElse(now, () => EMPTY),
        runId,
        threads,
      ),
    );
  });

/**
 * The place of another campaign that has ended, given back for it. A cancelled one loses its place in the pool at once,
 * so the next campaign is here before that one's contest has ended.
 */
const clearEnded = (runId: string) =>
  Effect.gen(function* () {
    const { places } = Option.getOrElse(yield* ledger.get, () => EMPTY);
    const other = places.find((one) => !one.settled && one.campaign !== runId)?.campaign;
    if (other === undefined) return;
    const run = (yield* T3.runs({ workflow: NAME })).find((one) => one.id === other);
    if (run === undefined || run.endedAt === null) return;
    // It takes seconds. One that doesn't stop is still going, as admitTask will say.
    yield* Effect.timeoutOption(giveBack(other), "5 minutes");
  });

const unmeasured = (id: string, state: Outcome["state"], reason: string): Outcome => ({
  id,
  state,
  reason,
  winner: null,
  standing: null,
  reasons: [],
  synthetic: false,
  evidence: null,
  rerunId: null,
  review: null,
});

export default workflow(
  NAME,
  {
    version: 1,
    payload: CampaignPayload,
    returns: CampaignResult,
    onEnd: (_payload, end) => giveBack(end.id),
  },
  Effect.fn(function* (payload, run) {
    yield* title(`Campaign: ${payload.campaign}`);
    const { project, baseCommit, adapter, mode, policy, tasks, nightly } = payload;
    const goesBy = nightly === undefined ? null : switchOf(payload);
    const doing = stepOf(NAME, run.id);
    const contestOf = ({ task, seed }: (typeof tasks)[number]) => ({
      ...{ project, baseCommit, task, adapter, mode, policy, seed },
      candidateCount: 2,
    });

    // What it goes by is fixed here, its end too, before anything starts.
    const terms = yield* doing("admit", Admitted, async () => {
      const at = Date.now();
      const rules = POLICIES[policy as keyof typeof POLICIES];
      const end = at + LIMITS.campaignMinutes * 60_000;
      const fixed = {
        // The schedule's own, however late this begins, as after the server was down.
        night: nightly?.night ?? nightOf(at),
        deadline: Math.min(end, nightly?.deadline ?? end),
        contestMinutes: rules.contestMinutes,
        policyDigest: digestOf(rules),
      };
      try {
        const config = readConfig(HOME);
        await admit(contestOf(tasks[0]!), { roots: config.roots });
        return { ...fixed, refused: null, budget: config.budget ?? null };
      } catch (error) {
        const refused = error instanceof Error ? error.message : String(error);
        return { ...fixed, refused, budget: null };
      }
    });
    if (terms.refused !== null) return yield* T3.stop(terms.refused);

    const runTask = (one: (typeof tasks)[number]) =>
      Effect.gen(function* () {
        const at = (what: string) => `task/${one.id}/${what}`;
        const place = yield* step(
          at("admit"),
          { returns: Place },
          Effect.gen(function* () {
            if (digestOf(POLICIES[policy as keyof typeof POLICIES]) !== terms.policyDigest) {
              return { refused: "its policy changed since it began", deadline: 0 };
            }
            yield* clearEnded(run.id);
            if (yield* isOff(goesBy)) return { refused: TURNED_OFF, deadline: 0 };
            const now = Date.now();
            const ask = {
              campaign: run.id,
              task: one.id,
              night: terms.night,
              at: now,
              deadline: terms.deadline,
              contestMinutes: terms.contestMinutes,
              nightly: goesBy,
              // No mode there is calls a paid model. One that does says the most a contest may cost here.
              bound: null,
              budget: terms.budget,
            };
            let refused: string | null = null;
            let deadline = 0;
            // Read and written in one go, so of two that ask at once one has it.
            yield* ledger.update((current) => {
              const said = admitTask(
                Option.getOrElse(current, () => EMPTY),
                ask,
              );
              refused = said.refused;
              deadline = said.reservation?.deadline ?? 0;
              return said.ledger;
            });
            return { refused, deadline };
          }),
        );
        if (place.refused !== null) return unmeasured(one.id, "deferred", place.refused);

        // The contest keeps to its own time. One that is paused, or never says so, is ended here.
        const key = keyOf(run.id, one.id);
        const over = at("over");
        const [ended, late] = yield* Effect.all(
          [
            Effect.tap(invoke(at("contest"), campaignContest, contestOf(one), { key }), () =>
              step(
                at("told"),
                { returns: Schema.Null },
                Effect.as(T3.signal({ runId: run.id, wait: over }, null), null),
              ),
            ),
            Effect.flatMap(
              // What is left as the wait opens. It keeps the end it opens with.
              Effect.suspend(() => {
                const left = Math.max(0, place.deadline - Date.now());
                return wait(over, { returns: Schema.Null, timeout: Duration.millis(left) });
              }),
              (told) =>
                Option.isSome(told)
                  ? Effect.succeed(false)
                  : step(
                      at("stop"),
                      { returns: Schema.Boolean },
                      Effect.gen(function* () {
                        const child = yield* contestRun(key);
                        if (child !== undefined) yield* T3.cancel(child.id, OUT_OF_TIME);
                        return true;
                      }),
                    ),
            ),
          ],
          { concurrency: "unbounded" },
        );

        let outcome: Outcome;
        if (ended.outcome === "completed") {
          const { state, winner, standing, reasons, synthetic, evidence } = ended.value;
          const measured = state === "completed";
          outcome = {
            id: one.id,
            state: measured ? "measured" : "timed_out",
            reason: measured ? null : OUT_OF_TIME,
            ...{ winner, standing, reasons, synthetic, evidence },
            rerunId: null,
            review: null,
          };
          if (winner !== null && winner !== "inconclusive") {
            const again = yield* doing(at("again"), Checked, async (signal) => {
              const root = NodePath.join(HOME, NAME, run.id);
              NodeFS.mkdirSync(root, { recursive: true, mode: 0o700 });
              const tools = toolsOf(evidence);
              const timeoutMs = place.deadline - Date.now();
              const input = { root, task: one.id, evidence, tools, project, timeoutMs, signal };
              const { verdict, rerunId, review } = await checkAgain(input);
              const { winner, standing, reasons } = verdict;
              return { winner, standing, reasons, rerunId, review };
            });
            outcome = { ...outcome, ...again };
          }
        } else {
          const isLate = late || ended.reason === OUT_OF_TIME;
          const state = isLate
            ? "timed_out"
            : ended.reason === TURNED_OFF
              ? "deferred"
              : ended.outcome === "cancelled"
                ? "cancelled"
                : "failed";
          outcome = unmeasured(one.id, state, ended.reason);
        }
        yield* step(at("settle"), { returns: Schema.Null }, Effect.as(giveBack(run.id), null));
        return outcome;
      });

    const outcomes: Array<Outcome> = [];
    let rest: string | null = null;
    for (const one of tasks) {
      if (rest !== null) {
        outcomes.push(unmeasured(one.id, "deferred", rest));
        continue;
      }
      const outcome = yield* alone(runTask(one));
      outcomes.push(outcome);
      if (outcome.state === "deferred") rest = outcome.reason;
      else if (outcome.state !== "measured" && payload.onFailure === "stop") {
        rest = `${one.id} wasn't measured, and the campaign stops at that`;
      }
    }

    const cost = yield* step(
      "cost",
      { returns: CampaignResult.fields.cost },
      Effect.map(ledger.get, (now) =>
        chargeOf(
          Option.getOrElse(now, () => EMPTY),
          run.id,
        ),
      ),
    );
    return {
      campaign: payload.campaign,
      night: terms.night,
      summary: summaryOf(outcomes),
      tasks: outcomes,
      cost,
    };
  }),
);
