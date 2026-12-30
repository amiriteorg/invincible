/* oxlint-disable t3code/no-untranslated-copy -- the fork's Bots UI copy stays English until its words join the catalogs (FORK.md) */
import {
  BOT_LABEL_MAX_CHARS,
  type BotDeliver,
  type BotListItem,
  type BotRecord,
  type BotRecordInput,
  type BotRoutineSuggestion,
  type BotSpentDay,
} from "@t3tools/contracts/bots";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { WorkflowQuestion, WorkflowRun } from "@t3tools/contracts/workflow";
import * as DateTime from "effect/DateTime";

import { isBotChatThreadId } from "./botRoom.ts";
import { botOutcome, botRunCost } from "./botRunEnd.ts";
import { MORNING_BRIEF_INSTRUCTIONS, BRIEF_STARTER_NAME, type BotStarter } from "./botStarters.ts";
import { readWorkflowQuestion, type WorkflowQuestionView } from "./workflows.ts";

export {
  BOT_STARTERS,
  botStarter,
  botStartersOf,
  MORNING_BRIEF_PROMPT,
  type BotStarter,
  type BotStarterKind,
} from "./botStarters.ts";

const BOT_NAME = /^[a-z](?:[a-z0-9-]{0,30}[a-z0-9])?$/u;
const BOT_BASE = /^[A-Za-z0-9_][A-Za-z0-9._/-]*$/u;
const CODEX_ID = /^codex\b/iu;
const ANTIGRAVITY_ID = /^antigravity/iu;
const CLAUDE_ID = /^claude/iu;
const INVINCIBLE_AGENT_HINT = /invincible[-_ ]?agent/iu;

export interface BotProviderDescriptor {
  readonly driver: ProviderDriverKind | string;
  readonly instanceId: ProviderInstanceId | string;
  readonly displayName?: string | undefined;
}

export interface BotProviderSupportOptions {
  /** Authoritative list of ceiling-capable instanceIds reported by `bots.list`. */
  readonly ceilingInstanceIds?: ReadonlyArray<string> | undefined;
}

export type BotProviderSupport =
  | {
      readonly supported: false;
      readonly kind: "codex";
      readonly holdsCeiling: false;
      readonly reason: string;
      readonly note: null;
    }
  | {
      readonly supported: true;
      readonly kind: "capped" | "antigravity" | "uncapped";
      readonly holdsCeiling: boolean;
      readonly reason: null;
      readonly note: string | null;
    };

/**
 * Classifies a server provider for bot configuration:
 * - Codex is refused.
 * - Claude Code and Invincible-Agent enforce a per-task dollar cap (`ceiling: true`).
 * - Antigravity runs with `"taskUsd": "none"` (ignores the cap field and uses Google sign-in; bounded by the 2h timeout and daily cap).
 */
export function botProviderSupport(
  provider: BotProviderDescriptor,
  options?: BotProviderSupportOptions,
): BotProviderSupport {
  const id = String(provider.instanceId);
  const label = provider.displayName ?? "";
  if (provider.driver === "codex" || CODEX_ID.test(id)) {
    return {
      supported: false,
      kind: "codex",
      holdsCeiling: false,
      reason: "Codex is not supported for bots.",
      note: null,
    };
  }
  if (provider.driver === "antigravity" || ANTIGRAVITY_ID.test(id)) {
    return {
      supported: true,
      kind: "antigravity",
      holdsCeiling: false,
      reason: null,
      note: 'Antigravity runs with no per-task dollar cap ("taskUsd": "none"): its adapter ignores the cap field and runs on your Google sign-in. Each task is still bounded by the 2-hour timeout and the daily cap.',
    };
  }
  const hasAuthoritativeCeiling = options?.ceilingInstanceIds !== undefined;
  const holdsCeiling = hasAuthoritativeCeiling
    ? provider.driver === "claudeAgent" || options.ceilingInstanceIds.includes(id)
    : provider.driver === "claudeAgent" ||
      CLAUDE_ID.test(id) ||
      INVINCIBLE_AGENT_HINT.test(id) ||
      INVINCIBLE_AGENT_HINT.test(label);
  if (holdsCeiling) {
    return {
      supported: true,
      kind: "capped",
      holdsCeiling: true,
      reason: null,
      note: null,
    };
  }
  return {
    supported: true,
    kind: "uncapped",
    holdsCeiling: false,
    reason: null,
    note: 'This agent does not enforce a per-task dollar cap, so tasks run with "taskUsd": "none" under the 2-hour timeout and the daily cap.',
  };
}

/** The agent a new bot starts on: one that can work now, Invincible-Agent before another that holds a task's cap. */
export function firstBotProvider<
  Provider extends Pick<
    ServerProvider,
    "driver" | "instanceId" | "displayName" | "enabled" | "installed" | "auth"
  >,
>(providers: ReadonlyArray<Provider>, options?: BotProviderSupportOptions): Provider | undefined {
  const supported = providers.filter(
    (provider) => provider.enabled && botProviderSupport(provider, options).supported,
  );
  const ready = supported.filter(
    ({ installed, auth }) => installed && auth.status !== "unauthenticated",
  );
  const from = ready.length > 0 ? ready : supported;
  return (
    from.find(({ instanceId }) => INVINCIBLE_AGENT_HINT.test(String(instanceId))) ??
    from.find((provider) => botProviderSupport(provider, options).holdsCeiling) ??
    from[0]
  );
}

export interface BotFormDraft {
  readonly name: string;
  readonly instanceId: string;
  readonly model: string;
  readonly instructions: string;
  readonly base: string;
  readonly deliver: BotDeliver;
  readonly taskUsdMode: "capped" | "none";
  readonly taskUsd: string;
  readonly dayUsd: string;
  readonly listen: boolean;
  /** Whether a posted answer pushes to the owner's phone (OwnPush, FORK.md "Push"). */
  readonly notify: boolean;
  /** The label that starts it on an open issue or pull request; blank for none. */
  readonly label: string;
  /** Preserves agent.options across edits while the agent and model selection stay unchanged. */
  readonly originalAgent?:
    | {
        readonly instanceId: string;
        readonly model: string;
        readonly options?: BotRecord["agent"]["options"];
      }
    | undefined;
  /** The record's tools, kept as they were: the form doesn't edit them, and an empty list means no servers. */
  readonly tools?: BotRecord["tools"];
  /** Where the record's runs go (BOTS.md, "Placement"), kept as they were: the form doesn't edit them yet. */
  readonly placement?: Pick<BotRecord, "machine" | "runsOn" | "pushFrom">;
}

export function emptyBotDraft(initial: {
  readonly instanceId: string;
  readonly model: string;
  readonly holdsCeiling: boolean;
}): BotFormDraft {
  return {
    name: "",
    instanceId: initial.instanceId,
    model: initial.model,
    instructions: "",
    base: "main",
    deliver: "answer",
    taskUsdMode: initial.holdsCeiling ? "capped" : "none",
    taskUsd: "1",
    dayUsd: "5",
    listen: true,
    notify: false,
    label: "",
  };
}

export function draftFromBotRecord(record: BotRecord): BotFormDraft {
  return {
    name: record.name,
    instanceId: record.agent.instanceId,
    model: record.agent.model,
    instructions: record.instructions,
    base: record.base,
    deliver: record.deliver,
    taskUsdMode: record.budget.taskUsd === "none" ? "none" : "capped",
    taskUsd: record.budget.taskUsd === "none" ? "1" : String(record.budget.taskUsd),
    dayUsd: String(record.budget.dayUsd),
    listen: record.listen,
    notify: record.notify === true,
    label: record.label ?? "",
    originalAgent: {
      instanceId: record.agent.instanceId,
      model: record.agent.model,
      ...(record.agent.options !== undefined ? { options: record.agent.options } : {}),
    },
    ...(record.tools !== undefined ? { tools: record.tools } : {}),
    placement: {
      ...(record.machine !== undefined ? { machine: record.machine } : {}),
      ...(record.runsOn !== undefined ? { runsOn: record.runsOn } : {}),
      ...(record.pushFrom !== undefined ? { pushFrom: record.pushFrom } : {}),
    },
  };
}

function parsePositiveUsd(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const value = Number(trimmed);
  if (!Number.isFinite(value) || Math.floor(value * 100 + 1e-9) <= 0) return null;
  return value;
}

export function botDraftToRecordInput(
  draft: BotFormDraft,
  project: string,
  provider: BotProviderDescriptor | undefined,
  options?: BotProviderSupportOptions,
):
  | { readonly ok: true; readonly name: string; readonly record: BotRecordInput }
  | { readonly ok: false; readonly error: string } {
  const name = draft.name.trim().toLowerCase();
  if (!BOT_NAME.test(name)) {
    return {
      ok: false,
      error: "Name must be 1–32 lowercase letters, digits, or dashes, ending in a letter or digit.",
    };
  }
  if (name === "all") {
    return { ok: false, error: '"all" is reserved: @all reaches every listening bot.' };
  }
  const instanceId = draft.instanceId.trim();
  const model = draft.model.trim();
  if (instanceId === "" || model === "") {
    return { ok: false, error: "Choose an agent and model." };
  }
  const support = botProviderSupport(provider ?? { driver: "acpRegistry", instanceId }, options);
  if (!support.supported) {
    return { ok: false, error: support.reason };
  }
  const instructions = draft.instructions.trim();
  if (instructions === "") {
    return { ok: false, error: "Instructions are required." };
  }
  const base = draft.base.trim() || "main";
  if (
    !BOT_BASE.test(base) ||
    base.includes("..") ||
    base.includes("//") ||
    base.endsWith("/") ||
    base.endsWith(".") ||
    /(^|\/)\./u.test(base) ||
    /\.lock(\/|$)/u.test(base)
  ) {
    return { ok: false, error: `Invalid base branch: ${base}` };
  }
  const dayUsd = parsePositiveUsd(draft.dayUsd);
  if (dayUsd === null) {
    return { ok: false, error: "Daily cap must be $0.01 or more." };
  }
  // An agent not known to hold a cap (Antigravity aside, which never does) may only look so because the capability
  // list is stale: a bot with a cap keeps it, and saving says why, rather than silently becoming "none".
  if (support.kind === "uncapped" && draft.taskUsdMode === "capped") {
    const saved = parsePositiveUsd(draft.taskUsd);
    const amount = saved === null ? "" : `$${saved.toFixed(2)} `;
    return {
      ok: false,
      error: `${instanceId} isn't known to hold a per-task cap, so saving would drop this bot's ${amount}cap. Reopen Bots to refresh the agents' capabilities, or choose an agent that holds a cap.`,
    };
  }
  const forceUncapped = !support.holdsCeiling;
  const taskUsd: number | "none" =
    forceUncapped || draft.taskUsdMode === "none"
      ? "none"
      : (parsePositiveUsd(draft.taskUsd) ?? Number.NaN);
  if (taskUsd !== "none" && !Number.isFinite(taskUsd)) {
    return { ok: false, error: 'Per-task cap must be $0.01 or more, or "none".' };
  }
  // A pull request opened on a linked machine is pushed with that machine's accounts: the record must say so (BOTS.md).
  const placement = draft.placement ?? {};
  const linkedPin =
    placement.machine !== undefined && placement.machine !== BOT_MACHINE_HERE
      ? placement.machine
      : null;
  if (draft.deliver === "pr" && linkedPin !== null && placement.pushFrom !== linkedPin) {
    return {
      ok: false,
      error:
        "This bot opens pull requests on the machine it's pinned to, with that machine's accounts: turn on “Open pull requests from” that machine to say so, or pin it here.",
    };
  }
  const label = draft.label.trim();
  if (label.length > BOT_LABEL_MAX_CHARS) {
    return { ok: false, error: `A label is up to ${BOT_LABEL_MAX_CHARS} characters.` };
  }
  const preservedOptions =
    draft.originalAgent !== undefined &&
    draft.originalAgent.instanceId === instanceId &&
    draft.originalAgent.model === model &&
    draft.originalAgent.options !== undefined
      ? { options: draft.originalAgent.options }
      : {};
  return {
    ok: true,
    name,
    record: {
      project,
      agent: {
        instanceId,
        model,
        ...preservedOptions,
        ...(support.holdsCeiling ? { ceiling: true } : {}),
      },
      instructions,
      base,
      deliver: draft.deliver,
      budget: { taskUsd, dayUsd },
      listen: draft.listen,
      ...(draft.notify ? { notify: true } : {}),
      ...(label === "" ? {} : { label }),
      ...(draft.tools !== undefined ? { tools: draft.tools } : {}),
      ...draft.placement,
    },
  };
}

export function formatBotUsd(amount: number): string {
  return `$${amount.toFixed(2)}`;
}

export const formatBotSpend = ({
  pricedUsd,
  unpriced,
}: Pick<BotSpentDay, "pricedUsd" | "unpriced">): string =>
  unpriced ? `${formatBotUsd(pricedUsd)} + unpriced` : formatBotUsd(pricedUsd);

function botSpendSummary(spent: BotSpentDay | null, dayUsd: number): string {
  return `${spent === null ? "$0.00" : formatBotSpend(spent)} / ${formatBotUsd(dayUsd)}`;
}

/** What a bot spent today of its day's cap, and how much of that in its chat. One of the owner's own has nothing else. */
export function botTodaySummary(
  { spentToday, chatToday }: Pick<BotListItem, "spentToday" | "chatToday">,
  { dayUsd, personal }: { readonly dayUsd: number; readonly personal: boolean },
): string {
  const day = botSpendSummary(spentToday, dayUsd);
  if (chatToday === undefined || (chatToday.pricedUsd === 0 && !chatToday.unpriced)) return day;
  return personal
    ? `${formatBotSpend(chatToday)} / ${formatBotUsd(dayUsd)}`
    : `${day}, with ${formatBotSpend(chatToday)} in its chat`;
}

/** What the daily cap's field says of it, on both forms. Null for no field: a server that leaves the chat out caps none. */
export function botDayCapHint({
  personal,
  countsChats,
}: {
  readonly personal: boolean;
  readonly countsChats: boolean;
}): string | null {
  if (!countsChats) return personal ? null : "It stops and asks you at this much a day (UTC).";
  return personal
    ? "At this much a day (UTC), its schedules wait until tomorrow. What you write always goes through."
    : "Its tasks and its chat together. At this much a day (UTC), it asks you before the next task.";
}

/** The agent and model a bot works with, by the names their pickers use. */
export function botAgentLabel(
  { agent: { instanceId, model } }: Pick<BotRecord, "agent">,
  providers: ReadonlyArray<Pick<ServerProvider, "instanceId" | "displayName" | "models">>,
): string {
  const provider = providers.find((one) => one.instanceId === instanceId);
  const from = provider?.displayName ?? instanceId;
  const name = provider?.models.find(({ slug }) => slug === model)?.name ?? model;
  return name.startsWith(from) ? name : `${from}, ${name}`;
}

/** One of a bot's tasks as its own page lists it, where naming the bot again says nothing. */
export function botTaskRow(run: WorkflowRun, bot: string) {
  const outcome = botOutcome(run);
  const cost = botRunCost(run);
  const named = `@${bot}: `;
  return {
    title: run.title.startsWith(named) ? run.title.slice(named.length) : run.title,
    said: outcome === null ? (run.endedAt === null ? null : run.detail) : outcome.said,
    cost: cost === null ? null : formatBotSpend(cost),
    sentPr: outcome?.facts.some(({ label }) => label === "Pull request") === true,
  };
}

/** What a bot is set to do, as its page lists it. One of the owner's own works in its chat, so has only its tools. */
export function botFacts(
  record: BotRecord,
  { personal }: { readonly personal: boolean },
): ReadonlyArray<{ readonly label: string; readonly value: string }> {
  const { name, listen, label, deliver, base, budget, tools, machine, runsOn, notify } = record;
  const mcp = tools?.mcp;
  const reaches =
    mcp === undefined
      ? []
      : [{ label: "Tools", value: mcp.length === 0 ? "No servers" : `Only ${mcp.join(", ")}` }];
  if (personal) return reaches;
  return [
    {
      label: "Takes",
      value: listen ? "Any message in the room" : `What names @${name} in the room`,
    },
    ...(label === undefined
      ? []
      : [{ label: "Label", value: `${label}, on an issue or pull request` }]),
    {
      label: "Sends",
      value:
        deliver === "answer"
          ? "Its answer, to the room"
          : deliver === "branch"
            ? `A branch made from ${base}`
            : `A pull request into ${base}`,
    },
    {
      label: "Limits",
      value: `${budget.taskUsd === "none" ? "No cap a task" : `${formatBotUsd(budget.taskUsd)} a task`}, ${formatBotUsd(budget.dayUsd)} a day`,
    },
    ...reaches,
    ...(machine === undefined && runsOn === undefined
      ? []
      : [
          {
            label: "Runs on",
            value:
              machine === "here"
                ? "This server"
                : machine !== undefined
                  ? "The machine you picked"
                  : runsOn === "macos"
                    ? "A Mac"
                    : "A Linux machine",
          },
        ]),
    ...(notify === true ? [{ label: "Tells", value: "Your phone, when it answers" }] : []),
  ];
}

/** Formats a room stop command routed through `bots.send` → `room` → `parseStop`. */
export function stopBotCommand(botName: string | null): string {
  return botName === null ? "stop @all" : `stop @${botName}`;
}

/**
 * Refresh trigger for `bots.list`. Includes `updatedAt` so post-cancellation `onEnd`
 * spend accounting (which updates `updatedAt` without changing `status` or `endedAt`)
 * still invalidates the cached bots list.
 */
export function botsListRefreshSignature(live: {
  readonly definition?: { readonly revision?: number | undefined } | undefined;
  readonly runs: ReadonlyArray<{
    readonly runId: string;
    readonly workflow: string;
    readonly status: string;
    readonly endedAt: string | null;
    readonly updatedAt: string;
  }>;
}): string {
  const activeSignature = live.runs
    .filter(
      (run) => run.workflow === "bot" || run.workflow === "room" || run.workflow === "room-open",
    )
    .map((run) => `${run.runId}:${run.status}:${run.endedAt ?? ""}:${run.updatedAt}`)
    .join("|");
  return `${live.definition?.revision ?? 0}:${activeSignature}`;
}

/** Moves as a bot's chat starts a turn, and as it ends one: the turn's cost joins the bot's day then. */
export const botChatTurnsSignature = (
  threads: ReadonlyArray<Pick<OrchestrationV2ThreadShell, "id" | "latestRunCompletedAt">>,
): string =>
  threads
    .filter(({ id }) => isBotChatThreadId(id))
    .map(({ id, latestRunCompletedAt: at }) => `${id}:${at ? DateTime.toEpochMillis(at) : ""}`)
    .join("|");

/**
 * Whether a failed `bots.list` means the server predates the Bots RPC. Its auth layer refuses an unknown method
 * before routing could, so both refusals mean "update the server", which no retry fixes.
 */
/** A save `bots.set` refused because the bot changed, or was deleted, since the editor opened it: reload, don't retry. */
export function isStaleBotSave(failure: unknown): boolean {
  return (
    typeof failure === "object" &&
    failure !== null &&
    (failure as { readonly _tag?: unknown })._tag === "BotsRequestError" &&
    (failure as { readonly stale?: unknown }).stale === true
  );
}

export function botsUnsupportedByServer(error: string): boolean {
  return /Unknown request tag: bots\.(?:list|history)|RPC method bots\.(?:list|history) has no declared authorization scope/u.test(
    error,
  );
}

/**
 * What `bots.list` derives `ceilingInstanceIds` from: each provider's instance and driver, and an ACP instance's source
 * and agent. A change means a fetched list's value is stale, so clients refresh `bots.list` when this changes.
 */
const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function botsCeilingSignature(
  config: {
    readonly providers: ReadonlyArray<{ readonly instanceId: string; readonly driver: string }>;
    readonly settings: {
      readonly providerInstances: Readonly<
        Record<string, { readonly config?: unknown } | undefined>
      >;
    };
  } | null,
): string {
  if (config === null) return "";
  return [...config.providers]
    .map((provider) => {
      const instanceConfig = config.settings.providerInstances[provider.instanceId]?.config;
      const source = isPlainRecord(instanceConfig) ? String(instanceConfig.source ?? "") : "";
      const agentId = isPlainRecord(instanceConfig) ? String(instanceConfig.agentId ?? "") : "";
      return `${provider.instanceId}:${provider.driver}:${source}:${agentId}`;
    })
    .sort()
    .join("|");
}

const BOT_MACHINE_HERE = "here";
const BOT_MACHINE_AUTO = "auto";

/** Where a bot's runs go, as the form edits it (BOTS.md, "Placement"). */
export interface BotPlacementForm {
  /** "auto" (the best machine), "here" (this server), or a linked machine's environment id. */
  readonly machine: string;
  readonly runsOn: "any" | "macos" | "linux";
  /** That a pull request it opens on the linked machine it's pinned to is pushed with that machine's accounts. */
  readonly pushFromPin: boolean;
}

export interface BotMachineChoice {
  readonly value: string;
  readonly label: string;
  readonly linked: boolean;
}

/** The Machine field's choices: the best machine, this server, each linked machine, and a pin no longer linked. */
export function botMachineChoices(
  machines: ReadonlyArray<{ readonly environmentId: string; readonly label: string }>,
  pinned: string | undefined,
): ReadonlyArray<BotMachineChoice> {
  const linked = machines.map((machine) => ({
    value: machine.environmentId,
    label: machine.label,
    linked: true,
  }));
  const gone =
    pinned !== undefined &&
    pinned !== BOT_MACHINE_HERE &&
    !machines.some((machine) => machine.environmentId === pinned)
      ? [{ value: pinned, label: `${pinned} (not linked now)`, linked: true }]
      : [];
  return [
    { value: BOT_MACHINE_AUTO, label: "Best machine", linked: false },
    { value: BOT_MACHINE_HERE, label: "This server", linked: false },
    ...linked,
    ...gone,
  ];
}

export function botPlacementForm(placement: BotFormDraft["placement"]): BotPlacementForm {
  return {
    machine: placement?.machine ?? BOT_MACHINE_AUTO,
    runsOn: placement?.runsOn ?? "any",
    pushFromPin: placement?.pushFrom !== undefined && placement.pushFrom === placement.machine,
  };
}

/** The record's placement for the form: pushFrom names the pin only when it is a linked machine. */
export function botPlacementFromForm(
  form: BotPlacementForm,
): NonNullable<BotFormDraft["placement"]> {
  const pinned = form.machine !== BOT_MACHINE_AUTO;
  const linked = pinned && form.machine !== BOT_MACHINE_HERE;
  return {
    ...(pinned ? { machine: form.machine } : {}),
    ...(form.runsOn === "any" ? {} : { runsOn: form.runsOn }),
    ...(linked && form.pushFromPin ? { pushFrom: form.machine } : {}),
  };
}

/** Why a bot pinned to a linked machine can't deliver what it's set to there, as placement refuses its runs; else null. */
export function botPlacementNote(
  form: BotPlacementForm,
  deliver: BotDeliver,
  walled: boolean,
): string | null {
  const linked = form.machine !== BOT_MACHINE_AUTO && form.machine !== BOT_MACHINE_HERE;
  if (!linked || deliver === "answer") return null;
  if (walled) {
    return "A bot limited to some MCP servers delivers a branch or pull request only from this server: its runs on that machine are refused.";
  }
  if (deliver === "branch") {
    return "A bot delivers a branch only from this server: its runs on that machine are refused. Answer, or open a pull request, there.";
  }
  return null;
}

const ROOM_SCHEDULE_TITLE_CHARS = 60;

/** A scheduled message to a room starts from the only listening bot's mention, or every listening bot's. */
export function defaultRoomPrompt(listening: ReadonlyArray<string>): string {
  if (listening.length === 0) return "";
  return listening.length === 1 ? `@${listening[0]} ` : "@all ";
}

/** A scheduled message to a room is named "Room:" and its message's first line, cut to 60 characters. */
export function roomScheduleTitle(prompt: string): string {
  const title = `Room: ${prompt.trim().split("\n")[0] ?? ""}`.trim();
  return title.length > ROOM_SCHEDULE_TITLE_CHARS
    ? `${title.slice(0, ROOM_SCHEDULE_TITLE_CHARS - 1)}…`
    : title;
}

const BRIEF_SERVER = /github|mail/iu;

/** The project's MCP servers the brief may read: those named for GitHub or mail, and on. */
export function briefServers(
  servers: Readonly<Record<string, { readonly enabled: boolean }>>,
): ReadonlyArray<string> {
  return Object.entries(servers)
    .filter(([name, server]) => server.enabled && BRIEF_SERVER.test(name))
    .map(([name]) => name);
}

/**
 * The bot form filled in for the morning brief, nothing saved: @brief answers in the room, only when named, under the
 * default caps, walled to the project's GitHub and mail servers. With neither, the wall stays shut, and the note says so.
 */
export function morningBriefDraft(input: {
  readonly instanceId: string;
  readonly model: string;
  readonly holdsCeiling: boolean;
  readonly servers: Readonly<Record<string, { readonly enabled: boolean }>>;
}): { readonly draft: BotFormDraft; readonly wallNote: string | null } {
  const mcp = briefServers(input.servers);
  return {
    draft: {
      ...emptyBotDraft(input),
      name: BRIEF_STARTER_NAME,
      instructions: MORNING_BRIEF_INSTRUCTIONS,
      listen: false,
      notify: true,
      tools: { mcp },
    },
    wallNote:
      mcp.length === 0
        ? "This project has no GitHub or mail server turned on, so @brief gets no servers and would read nothing. Add one to the project in Settings first, then set the brief up again."
        : null,
  };
}

/**
 * The bot form filled in from a ready-made bot, nothing saved, and what its owner should know first. A project with no
 * remote has nowhere to open a pull request, so a bot that would open one answers there instead.
 */
export function botStarterDraft(
  starter: BotStarter,
  input: Parameters<typeof morningBriefDraft>[0] & { readonly hasRemote: boolean },
): { readonly draft: BotFormDraft; readonly note: string | null } {
  if (starter.name === BRIEF_STARTER_NAME) {
    const { draft, wallNote } = morningBriefDraft(input);
    return { draft, note: wallNote };
  }
  const answersInstead = starter.deliver !== "answer" && !input.hasRemote;
  return {
    draft: {
      ...emptyBotDraft(input),
      name: starter.name,
      instructions: starter.instructions,
      deliver: answersInstead ? "answer" : starter.deliver,
      listen: starter.listen,
    },
    note: answersInstead
      ? `This project has no remote to push to, so @${starter.name} can't open pull requests. It tells you in the room what it would change.`
      : null,
  };
}

/** A question a project's bot waits on, for the room and the Bots page to answer where they show it. */
export interface BotAsk {
  readonly bot: string;
  readonly question: WorkflowQuestion;
  /** What it asks, without the "@name asks:" its title starts with. */
  readonly text: string;
  /** The task it asks about, cut short; null where the question doesn't name one. */
  readonly task: string | null;
  /** Answers the bot suggests, or "go on" at its day's cap. */
  readonly choices: ReadonlyArray<string>;
  /** Takes an answer in the owner's own words. */
  readonly reply: boolean;
  readonly stop: boolean;
}

const REPLY = "reply";
const STOP = "stop";

/** How `lib/bot.mjs` ends a question that names its task. */
const TASK_LINE = "\n\nTask: ";

function askOf(bot: string, question: WorkflowQuestion, view: WorkflowQuestionView): BotAsk {
  const body = view.body ?? view.title;
  const taskAt = body.lastIndexOf(TASK_LINE);
  return {
    bot,
    question,
    text: taskAt < 0 ? body : body.slice(0, taskAt),
    task: taskAt < 0 ? null : body.slice(taskAt + TASK_LINE.length),
    choices: view.choices
      .map(({ value }) => value)
      .filter((value) => value !== REPLY && value !== STOP),
    reply: view.choices.some(({ value }) => value === REPLY),
    stop: view.choices.some(({ value }) => value === STOP),
  };
}

/** The open questions among `questions` that this project's bots asked, oldest first, as the server lists them. */
export function botAsks(
  bots: ReadonlyArray<Pick<BotListItem, "name" | "activeRuns">>,
  questions: ReadonlyArray<WorkflowQuestion>,
): ReadonlyArray<BotAsk> {
  const botOf = new Map(
    bots.flatMap(({ name, activeRuns }) => activeRuns.map((run) => [run.runId, name])),
  );
  return questions.flatMap((question) => {
    const bot = botOf.get(question.runId);
    return bot === undefined ? [] : [askOf(bot, question, readWorkflowQuestion(question))];
  });
}

/** What answering sends: the owner's words alone, or with the suggestion they picked. */
export function botAnswer(ask: BotAsk, picked: string | null, words: string) {
  const reason = words.trim();
  return {
    runId: ask.question.runId,
    name: ask.question.name,
    choice: picked ?? REPLY,
    ...(reason === "" ? {} : { reason }),
  };
}

export const BOT_STOP_ANSWER = STOP;

/** What a bot's page says routines are; one of the owner's own bots has no tasks to suggest one from. */
export const routinesAbout = (personal: boolean): string =>
  personal
    ? "Write how it should do what you ask for often. It follows that in its chat."
    : "How it does what you ask for often. It may suggest one from what it read in a task. You approve it first.";

/** What to weigh before approving a routine written after a task whose words weren't the owner's; null when they were. */
export function routineCaution({ about }: Pick<BotRoutineSuggestion, "about">): string | null {
  if (about === null) return null;
  const task = about.startsWith("@") ? `a task ${about} gave it` : `a task about ${about}`;
  return `It wrote this after ${task}, so some of it may be someone else's words. Read it closely.`;
}

/** What the owner writes a routine for: a new one, an approved one, or a suggestion they approve in their own words. */
export type RoutineForm = "new" | "approved" | "suggested";
export const ROUTINE_FORMS: Readonly<
  Record<RoutineForm, { readonly title: string; readonly save: string; readonly saving: string }>
> = {
  new: { title: "Add a routine", save: "Add", saving: "Adding…" },
  approved: { title: "Edit the routine", save: "Save", saving: "Saving…" },
  suggested: { title: "Edit and approve", save: "Approve", saving: "Approving…" },
};
