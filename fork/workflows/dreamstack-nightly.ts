// A campaign every night at 23:00, and its report in the morning (RESEARCH.md). It starts nothing until someone puts a
// campaign in the workflow store under `dreamstack/nightly`, switched on. dreamstack.ts runs it, so that file is needed
// too: named here, not imported, as two files can't define one workflow.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { EMPTY, leftOf, LIMITS, morningOf, nightly, nightOf } from "./lib/campaign.mjs";
import { HOME } from "./lib/contest-run.ts";
import { readConfig } from "./lib/contest.mjs";
import { digestOf } from "./lib/evidence.mjs";
import { CampaignPayload, CampaignResult, LEDGER, NIGHTLY, NightResult } from "./lib/research.ts";

const { workflow, step, title, invoke, store } = T3;

type Campaign = Parameters<
  typeof invoke<typeof CampaignPayload.Type, typeof CampaignResult.Type>
>[1];
const dreamstack = {
  name: "dreamstack",
  version: 1,
  returns: CampaignResult,
} as unknown as Campaign;

const Plan = Schema.Struct({
  state: Schema.Literals(["on", "off", "refused"]),
  reason: Schema.NullOr(Schema.String),
  night: Schema.String,
  key: Schema.String,
  campaign: Schema.Json,
  at: Schema.Number,
});
/** The last night a campaign was started on, and the run that started it. */
const Last = Schema.Struct({ night: Schema.String, run: Schema.String });

export default workflow(
  "dreamstack-nightly",
  { version: 1, payload: T3.Tick, returns: NightResult, triggers: [T3.daily("23:00")] },
  Effect.fn(function* ({ scheduledAt }, run) {
    // Read once, so what is changed later is for another night.
    const plan = yield* step(
      "plan",
      { returns: Plan },
      Effect.gen(function* () {
        const night = nightOf(Date.parse(scheduledAt));
        const { timeZone } = Intl.DateTimeFormat().resolvedOptions();
        const kept = Option.getOrNull(yield* NIGHTLY.get) as {
          readonly campaign: { readonly campaign: string; readonly project: string };
        } | null;
        const at = Date.now();
        const said = nightly(kept, { night, timezone: timeZone });
        const no = { night, key: "", campaign: null, at };
        if (said.state !== "on") return { ...said, ...no };
        if (!NodeFS.existsSync(NodePath.join(import.meta.dirname, "dreamstack.ts"))) {
          return { state: "refused", reason: "dreamstack.ts isn't in the workflows folder", ...no };
        }
        const { campaign } = kept!;
        const project = digestOf(campaign.project).slice(7, 19);
        const last = store.entry(`dreamstack/last/${project}/${campaign.campaign}`, Last);
        // One campaign a night, whatever is told about it twice: read and written in one go.
        const now = yield* last.update((before) =>
          Option.isSome(before) && before.value.night >= night
            ? before.value
            : { night, run: run.id },
        );
        if (Option.getOrThrow(now).run !== run.id) {
          return { state: "off", reason: `${campaign.campaign} has had its night`, ...no };
        }
        const key = `${project}/${campaign.campaign}/${night}`;
        return { ...said, ...no, key, campaign };
      }) as Effect.Effect<typeof Plan.Type>,
    );
    if (plan.state === "off") return yield* T3.skip(plan.reason!);
    if (plan.state === "refused") return yield* T3.stop(plan.reason!);
    yield* title(`Night of ${plan.night}`);

    const ended = yield* invoke(
      "campaign",
      dreamstack,
      {
        ...(plan.campaign as typeof CampaignPayload.Type),
        nightly: {
          night: plan.night,
          deadline: Date.parse(scheduledAt) + LIMITS.campaignMinutes * 60_000,
        },
      },
      { key: plan.key },
    );

    const result = ended.outcome === "completed" ? ended.value : null;
    const summary = yield* step(
      "report",
      { returns: Schema.String },
      Effect.gen(function* () {
        if (ended.outcome !== "completed") {
          return `Night of ${plan.night}: the campaign was ${ended.outcome}, and says: ${ended.reason}`;
        }
        const { night, tasks, cost } = ended.value;
        const ledger = Option.getOrElse(yield* LEDGER.get, () => EMPTY);
        // Gone since: the report is still of use.
        const budget = yield* Effect.try(() => readConfig(HOME).budget ?? null).pipe(
          Effect.orElseSucceed(() => null),
        );
        const left = leftOf(ledger, night, budget);
        return morningOf({ night, tasks, elapsedMs: Date.now() - plan.at, cost, left });
      }),
    );
    return { night: plan.night, summary, campaign: result };
  }),
);
