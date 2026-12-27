// A campaign's bookkeeping (dreamstack.ts, RESEARCH.md): what it takes, whose turn it is, what it may spend, and each
// decision run again. The ledger is one value every campaign on this server shares, and each function here gives the next
// one: the workflow puts it in the store in the same write it read it in. That holds for one server, not for two.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { projectOf, runScript } from "./contest.mjs";
import { claim, digestOf, FIELDS, openRun, PAYLOAD_FIELDS, readOwn, settle } from "./evidence.mjs";
import { confirm } from "./rival.mjs";

/** How long a campaign may take, and how many tasks it may hold. */
export const LIMITS = Object.freeze({ campaignMinutes: 480, tasks: 10 });

const { ID, listOf, matching, oneOf, record, text, whole } = FIELDS;
const TASK_ID = matching(/^[A-Za-z0-9][\w-]{0,39}$/u, "an id of up to 40 letters, digits, - and _");
const TASK = record({ id: TASK_ID, task: text(8000), seed: PAYLOAD_FIELDS.seed });
const { project, baseCommit, adapter, mode, policy } = PAYLOAD_FIELDS;
const CAMPAIGN = record({
  campaign: ID,
  project,
  baseCommit,
  adapter,
  mode,
  policy,
  tasks: (value, at) => {
    const problems = listOf(TASK)(value, at);
    if (problems.length > 0) return problems;
    if (value.length < 1 || value.length > LIMITS.tasks) {
      return [`${at} holds ${value.length}, and takes 1 to ${LIMITS.tasks}`];
    }
    // Each names a file, and a Mac's disk doesn't tell A from a.
    const ids = value.map((one) => one.id.toLowerCase());
    return [...new Set(ids.filter((id, index) => ids.indexOf(id) !== index))].map(
      (id) => `${at}: ${id} is there twice`,
    );
  },
  onFailure: oneOf(["continue", "stop"]),
});
const DAY = (value, at) => {
  const day = typeof value === "string" ? new Date(`${value}T00:00:00Z`) : new Date(NaN);
  return !Number.isNaN(day.getTime()) && day.toISOString().slice(0, 10) === value
    ? []
    : [`${at} isn't a date such as 2027-01-31`];
};
const SCHEDULED = record({ night: DAY, deadline: whole() });
/** What is wrong with a request for a campaign, a line each. `nightly`, which the schedule sets, may be left out. */
export const campaignProblems = (payload) => {
  const { nightly: scheduled, ...rest } = payload ?? {};
  return [
    ...(scheduled === undefined ? [] : SCHEDULED(scheduled, "nightly")),
    ...CAMPAIGN(rest, ""),
  ];
};

const NIGHTLY = record({
  enabled: oneOf([true, false]),
  timezone: text(64),
  until: DAY,
  campaign: (value, at) => CAMPAIGN(value, "").map((problem) => `${at}: ${problem}`),
});
/**
 * Whether the nightly campaign kept in the store may start on `night`, on a server whose clock is in `timezone`: `on`,
 * `off` where nobody wants one, or `refused`, for one that can't be trusted to be what they want now.
 */
export function nightly(value, { night, timezone }) {
  const refused = (reason) => ({ state: "refused", reason });
  if (value === null) return { state: "off", reason: "a nightly campaign isn't set up" };
  if (value.enabled === false) return { state: "off", reason: "nightly campaigns are turned off" };
  const problems = NIGHTLY(value, "");
  if (problems.length > 0) return refused(`its setup: ${problems.join("; ")}`);
  if (value.timezone !== timezone) {
    return refused(`the server's clock is in ${timezone}, not ${value.timezone}`);
  }
  if (night > value.until) return refused(`it was set up until ${value.until}`);
  return { state: "on", reason: null };
}

/** Whose switch a night's campaign goes by. Another campaign switched on in its place is no leave for this one. */
export const switchOf = ({ project, campaign }) => JSON.stringify([project, campaign]);
/** Whether what the store holds now still lets the campaign `name` (`switchOf`) begin a contest. */
export const isOn = (value, name) =>
  value?.enabled === true && value.campaign != null && switchOf(value.campaign) === name;

const two = (value) => String(value).padStart(2, "0");
/** The night `at` is in, by the day it began, noon to noon on this machine's clock. A night's month is that day's. */
export function nightOf(at) {
  const day = new Date(at);
  if (day.getHours() < 12) day.setDate(day.getDate() - 1);
  return `${day.getFullYear()}-${two(day.getMonth() + 1)}-${two(day.getDate())}`;
}

export const EMPTY = Object.freeze({ places: [] });
const KEPT_MS = 70 * 24 * 60 * 60_000;
const nameOf = (one) => `${one.campaign}/${one.task}`;
const sum = (values) => values.reduce((total, one) => total + one, 0);
const costOf = (place) => place.charged ?? place.held ?? 0;

const spentIn = (places, within) =>
  sum(places.filter((one) => one.night.startsWith(within)).map(costOf));
/** What is left of `budget` on `night` and in its month, what is held counted as spent; null without a budget. */
export const leftOf = ({ places }, night, budget) =>
  budget === null
    ? null
    : {
        currency: budget.currency,
        nightMinor: Math.max(0, budget.nightMinor - spentIn(places, night)),
        monthMinor: Math.max(0, budget.monthMinor - spentIn(places, night.slice(0, 7))),
      };

/** Why a task that may cost up to `bound` can't be paid for, or null. `bound` is null for one that calls no paid model. */
const unpayable = (places, { night, bound, budget }) => {
  if (bound === null) return null;
  if (budget === null) return "there is no budget for paid work";
  if (!Number.isSafeInteger(bound) || bound < 0) return "its cost can't be held to an amount";
  const unknown = places.find((one) => !one.known);
  if (unknown !== undefined) return `what ${nameOf(unknown)} cost isn't known`;
  const spent = (within) => sum(places.filter((one) => one.night.startsWith(within)).map(costOf));
  if (spent(night) + bound > budget.nightMinor) return "it could pass the night's budget";
  if (spent(night.slice(0, 7)) + bound > budget.monthMinor)
    return "it could pass the month's budget";
  return null;
};

/**
 * A place for a task: the only one going, with the time it must end by and the most it may cost held. Asked for again,
 * as by a step run again, it's the same place with the same deadline. `refused` says why there is none.
 */
export function admitTask(ledger, ask) {
  const { campaign, task, night, at, deadline, contestMinutes, bound, budget } = ask;
  const { nightly = null } = ask;
  const no = (refused) => ({ ledger, refused, reservation: null });
  const { places } = ledger;
  const before = places.find((one) => one.campaign === campaign && one.task === task);
  if (before !== undefined) {
    return before.settled
      ? no(`${nameOf(before)} was settled already`)
      : { ledger, refused: null, reservation: before };
  }
  const going = places.find((one) => !one.settled);
  if (going !== undefined) return no(`${nameOf(going)} is still going`);
  const until = at + contestMinutes * 60_000;
  if (until > deadline) return no("there is not enough time left for it");
  const why = unpayable(places, { night, bound, budget });
  if (why !== null) return no(why);
  const reservation = {
    campaign,
    task,
    night,
    at,
    deadline: until,
    settled: false,
    nightly,
    // The rate stays the one it was held at.
    currency: bound === null ? null : budget.currency,
    perUsdBp: bound === null ? null : budget.perUsdBp,
    held: bound,
    charged: null,
    known: true,
    threads: [],
  };
  // The budgets look back a month at most.
  const kept = places.filter((one) => !one.known || at - one.at < KEPT_MS);
  return { ledger: { places: [...kept, reservation] }, refused: null, reservation };
}

const MICROS = 1_000_000;
/** What `threads` add to what the ledger has counted of each, or null where that can't be told. */
const countThreads = (places, threads) => {
  const most = new Map();
  let known = true;
  for (const { environmentId, threadId, usage } of threads) {
    const key = JSON.stringify([environmentId, threadId]);
    if (usage === null || usage.unpricedTokens > 0) known = false;
    const micros = Math.round((usage?.pricedUsd ?? 0) * MICROS);
    most.set(key, Math.max(most.get(key) ?? 0, micros));
  }
  const counted = [...most].map(([key, total]) => {
    const earlier = places.flatMap((one) => one.threads.filter((thread) => thread.key === key));
    return { key, micros: Math.max(0, total - sum(earlier.map((one) => one.micros))) };
  });
  return { counted, known };
};

/**
 * A task's place given back, with what it cost: each thread `{ environmentId, threadId, usage }` once, and a usage nobody
 * could read null. `threads` is null when even they aren't known. A cost that isn't known is what was held at least, and
 * stops paid work. A place given back already stays as it was.
 */
export function settleTask(ledger, { campaign, task, threads }) {
  return {
    places: ledger.places.map((place, index, all) => {
      if (place.campaign !== campaign || place.task !== task || place.settled) return place;
      const others = all.filter((_, at) => at !== index);
      const { counted, known } = countThreads(others, threads ?? []);
      if (place.held === null) {
        // It was to call no paid model.
        return { ...place, settled: true, known: counted.length === 0, threads: counted };
      }
      const cost = Math.ceil(
        (sum(counted.map((one) => one.micros)) * place.perUsdBp) / 100_000_000,
      );
      const sure = known && threads !== null;
      return {
        ...place,
        settled: true,
        known: sure,
        charged: sure ? cost : Math.max(cost, place.held),
        threads: counted,
      };
    }),
  };
}

/** The place `campaign` has now, or undefined: one at a time. */
export const placeOf = (ledger, campaign) =>
  ledger.places.find((one) => one.campaign === campaign && !one.settled);

/** Whatever place `campaign` still has, given back. */
export function release(ledger, campaign, threads) {
  const open = placeOf(ledger, campaign);
  return open === undefined ? ledger : settleTask(ledger, { campaign, task: open.task, threads });
}

/** What a campaign has cost so far, or null when nothing in it was to be paid for. */
export function chargeOf(ledger, campaign) {
  const paid = ledger.places.filter((one) => one.campaign === campaign && one.held !== null);
  if (paid.length === 0) return null;
  const micros = sum(paid.flatMap((one) => one.threads.map((thread) => thread.micros)));
  return {
    currency: paid[0].currency,
    minor: sum(paid.map(costOf)),
    original: { currency: "USD", minor: Math.ceil(micros / 10_000) },
    perUsdBp: paid[0].perUsdBp,
    known: paid.every((one) => one.known),
  };
}

const CAME_TO = {
  A: "A won",
  B: "B won",
  tie: "a tie",
  baseline: "neither beat the project as it is",
};
/** What each task came to, a line each, for whoever reads it in the morning. */
export const summaryOf = (outcomes) =>
  outcomes
    .map(({ id, state, reason, winner, standing, review }) => {
      const came = CAME_TO[winner];
      const how = standing === "reproduced" ? ", and a fresh run agrees" : ", provisionally";
      const said =
        state !== "measured"
          ? `${state.replace("_", " ")}, ${reason}`
          : came === undefined
            ? "no decision"
            : `${came}${how}`;
      return `${id}: ${said}${review === null ? "" : `. For you to look at: ${review}`}`;
    })
    .join("\n");

const isWin = (one) => one.winner === "A" || one.winner === "B";
const stands = (one) => one.standing === "reproduced";
// What a reader wants first: what held up, ties, what stayed as it was, then all there is no answer for.
const RANKS = [
  (one) => isWin(one) && stands(one),
  isWin,
  (one) => one.winner === "tie",
  (one) => one.winner === "baseline",
  (one) => one.state === "measured",
  () => true,
];
const rankOf = (one) => RANKS.findIndex((fits) => fits(one));
const spell = ({ currency }, minor) => {
  const { maximumFractionDigits: digits } = new Intl.NumberFormat("en", {
    style: "currency",
    currency,
  }).resolvedOptions();
  return `${currency} ${(minor / 10 ** digits).toFixed(digits)}`;
};
const lasted = (ms) => {
  const minutes = Math.round(ms / 60_000);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
};
/** The one thing worth doing next. */
const nextOf = (tasks) => {
  const look = tasks.find((one) => one.review !== null);
  if (look !== undefined) return `look at ${look.id}: ${look.review}`;
  const best = tasks.find((one) => isWin(one) && stands(one));
  if (best !== undefined) {
    return `read ${best.id}'s change, ${best.evidence}/patches/${best.winner}.patch`;
  }
  const waiting = tasks.filter((one) => one.state === "deferred").map((one) => one.id);
  if (waiting.length > 0) return `ask for ${waiting.join(", ")} again, in a campaign of their own`;
  const open = tasks.find((one) => one.state !== "measured" || one.winner === "inconclusive");
  if (open !== undefined) return `run ${open.id} again, or see why it gave no answer`;
  return "give it new tasks, as nothing here beat the project";
};
/** A night's campaign for whoever reads it in the morning, best first, with what it took, what is left and what to do. */
export function morningOf({ night, tasks, elapsedMs, cost, left }) {
  const ranked = tasks.toSorted((a, b) => rankOf(a) - rankOf(b));
  const held = ranked.filter((one) => isWin(one) && stands(one)).length;
  const paid =
    cost === null
      ? "Nothing was paid for"
      : cost.known
        ? `It cost ${spell(cost, cost.minor)}`
        : `It is counted as ${spell(cost, cost.minor)}, as not all of it is known`;
  const rest =
    left === null
      ? ", and paid work is off."
      : `. ${spell(left, left.nightMinor)} is left for that night and ${spell(left, left.monthMinor)} for its month.`;
  return [
    `Night of ${night}: ${held} improvement${held === 1 ? "" : "s"} held up in ${tasks.length} task${tasks.length === 1 ? "" : "s"}.`,
    ...(ranked.some((one) => one.synthetic)
      ? ["The times in it were made up, to try this out."]
      : []),
    summaryOf(ranked),
    `It took ${lasted(elapsedMs)}. ${paid}${rest}`,
    `Next: ${nextOf(ranked)}.`,
  ].join("\n");
}

const ENDS_WITHIN_MS = 15_000;

/**
 * The finished contest in `evidence` run again beside it, once for a task of the campaign whose folder is `root`: its
 * verdict with what both runs came to, and `review`, why a person has to look, or null. A rerun begun before a crash is
 * looked for and never begun beside another. It ends with the server that began it, within seconds, so it is waited for;
 * one that still can't be told to have ended is left to a person. It throws only once `signal` stopped it.
 */
export async function checkAgain({ root, task, evidence, tools, timeoutMs, signal }) {
  const first = openRun(evidence);
  const rerunId = `${NodePath.basename(root)}-${task}`;
  const folder = NodePath.join(NodePath.dirname(evidence), rerunId);
  const left = (review) => ({ verdict: first.verdict, rerunId: null, review });
  if (timeoutMs <= 0 && readOwn(root, `intents/${task}.json`) === null) {
    return left("there was no time left to run it again");
  }

  const intent = { id: task, action: "rerun", inputDigest: digestOf(first) };
  const next = await claim(root, intent, async () => {
    if (!NodeFS.existsSync(folder)) return { state: "absent" };
    const isOver = () => NodeFS.existsSync(NodePath.join(folder, "manifest.json"));
    const until = Date.now() + Math.min(timeoutMs, ENDS_WITHIN_MS);
    while (!isOver() && Date.now() < until && !signal?.aborted) {
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    return isOver() ? { state: "found", ref: rerunId } : { state: "unknown" };
  });
  if (next.next === "review") return left(`its fresh run: ${next.reason}`);
  let why = null;
  if (next.next === "launch") {
    const args = [
      "--manifest",
      NodePath.join(evidence, "manifest.json"),
      "--fresh",
      "--id",
      rerunId,
      "--project",
      projectOf(evidence),
    ];
    // It stops what it started before it goes.
    const ran = await runScript(NodePath.join(tools, "rerun.mjs"), args, {
      timeoutMs,
      signal,
      graceMs: 10_000,
    });
    why = ran.why;
  }

  let said;
  try {
    const second = openRun(folder);
    const { state } = second.run;
    said =
      state === "completed"
        ? { verdict: confirm(first, second), rerunId, review: null }
        : { ...left(`its fresh run was cut short (${why ?? state})`), rerunId };
  } catch (error) {
    said = left(`its fresh run left nothing to read: ${why ?? error.message}`);
  }
  settle(root, task, { outcome: said.review === null ? "ended" : "unfinished", ref: said.rerunId });
  return said;
}
