/* oxlint-disable t3code/no-untranslated-copy -- the fork's Bots UI stays English until its words join the catalogs (FORK.md) */
// The app has two sides: code, with its threads, and bots, with their chats and rooms. Both clients draw them from here.
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  BotDeliver,
  BotOverviewItem,
  BotOverviewProject,
  BotsOverviewResult,
} from "@t3tools/contracts/bots";
import type { WorkflowQuestion } from "@t3tools/contracts/workflow";

export { botTitle } from "@t3tools/contracts/bots";

import { isBotChatThreadId } from "./botRoom.ts";
import { botStarter } from "./botStarters.ts";
import {
  hasUnseenCompletion,
  resolveThreadListStatus,
  type ThreadListRowStatusInput,
} from "./state/threadStatus.ts";

export interface BotsServer {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly overview: BotsOverviewResult;
  /** What its workflow runs wait on the owner for. */
  readonly questions: ReadonlyArray<Pick<WorkflowQuestion, "runId">>;
}

export interface BotSectionItem extends BotOverviewItem {
  /** How many of its tasks wait on the owner. */
  readonly asks: number;
}

export interface BotSection extends Omit<BotOverviewProject, "bots"> {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  /** Its server's name, given only when more than one is listed. */
  readonly server: string | null;
  readonly bots: ReadonlyArray<BotSectionItem>;
}

/** Every bot on the given servers by project: the owner's own first, then their projects by name. */
export function botSections(servers: ReadonlyArray<BotsServer>): ReadonlyArray<BotSection> {
  const sections = servers.flatMap(({ environmentId, label, overview, questions }) => {
    const asked = questions.map(({ runId }) => runId);
    return overview.projects.map((project) => ({
      ...project,
      key: `${environmentId}:${project.projectId}`,
      environmentId,
      server: servers.length > 1 ? label : null,
      bots: project.bots.map((bot) => ({
        ...bot,
        asks: asked.filter((runId) => bot.activeRuns.some((run) => run.runId === runId)).length,
      })),
    }));
  });
  return [...sections].sort(
    (left, right) =>
      Number(right.personal) - Number(left.personal) || left.title.localeCompare(right.title),
  );
}

export type BotTone = "needs-you" | "working" | "new" | "stopped" | "quiet";

export interface BotStanding {
  readonly tone: BotTone;
  /** What it is doing, or what it is for when it is doing nothing. */
  readonly text: string;
}

const CHAT_NEEDS_YOU = new Set(["approval", "input", "action"]);
const CHAT_WORKING = new Set(["preparing", "working"]);

/** What a bot is for: a ready-made one's own line while it is told what it came with, else how its instructions start. */
function aboutBot({ name, about }: Pick<BotSectionItem, "name" | "about">): string {
  const starter = botStarter(name);
  return starter !== undefined && starter.instructions.startsWith(about.replace(/…$/u, ""))
    ? starter.blurb
    : about;
}

/** Where a bot stands, from its tasks and its chat: what needs the owner first. */
export function botStanding(
  bot: Pick<
    BotSectionItem,
    | "name"
    | "asks"
    | "about"
    | "agent"
    | "paused"
    | "dayReached"
    | "activeRuns"
    | "suggestedRoutines"
  >,
  chat: ThreadListRowStatusInput | null,
): BotStanding {
  if (bot.agent === null) return { tone: "stopped", text: "Needs fixing" };
  const chatStatus = chat === null ? "ready" : resolveThreadListStatus(chat);
  if (bot.asks > 0 || CHAT_NEEDS_YOU.has(chatStatus)) {
    return { tone: "needs-you", text: "Needs you" };
  }
  if (bot.activeRuns.some(({ status }) => status === "paused")) {
    return { tone: "needs-you", text: "A task is paused" };
  }
  if (CHAT_WORKING.has(chatStatus)) return { tone: "working", text: "Working" };
  if (bot.activeRuns.length > 0) {
    return {
      tone: "working",
      text: bot.activeRuns.length === 1 ? "Working" : `Working on ${bot.activeRuns.length} tasks`,
    };
  }
  if (chatStatus === "failed" || chatStatus === "limited") {
    return { tone: "stopped", text: "Couldn't answer" };
  }
  if (chat !== null && hasUnseenCompletion(chat)) return { tone: "new", text: "New answer" };
  const toReview = routinesToReview(bot);
  if (toReview !== null) return { tone: "new", text: toReview };
  const heldBack = botHeldBack(bot);
  // A cap stopped it; a pause is the owner's own doing, so nothing to alarm them with.
  if (heldBack !== null) return { tone: bot.paused === true ? "quiet" : "stopped", text: heldBack };
  return { tone: "quiet", text: aboutBot(bot) };
}

/** What a bot's chat has for the owner while they are elsewhere: an answer it waits for, or one they haven't read. */
export function botChatPulse(chat: ThreadListRowStatusInput): "needs-you" | "new" | null {
  if (CHAT_NEEDS_YOU.has(resolveThreadListStatus(chat))) return "needs-you";
  return hasUnseenCompletion(chat) ? "new" : null;
}

/** How many routines a bot suggests that the owner hasn't answered, in words, or null when none wait. */
export function routinesToReview({
  suggestedRoutines = 0,
}: Pick<BotOverviewItem, "suggestedRoutines">): string | null {
  if (suggestedRoutines === 0) return null;
  return suggestedRoutines === 1
    ? "1 routine to review"
    : `${suggestedRoutines} routines to review`;
}

/** Why a bot takes no new task now, or null when it does. */
export const botHeldBack = (bot: Pick<BotOverviewItem, "paused" | "dayReached">): string | null =>
  bot.paused === true ? "Paused" : bot.dayReached ? "Today's cap is reached" : null;

export type BotsToGive =
  | { readonly state: "outdated" | "off" | "none" }
  | { readonly state: "ready"; readonly bots: ReadonlyArray<BotOverviewItem> };

/** The bots an issue or pull request of a project can be given to, or why there are none. */
export function botsToGive(overview: BotsOverviewResult, projectId: string): BotsToGive {
  if (overview.gives !== true) return { state: "outdated" };
  if (!overview.workflowsEnabled) return { state: "off" };
  const own = overview.projects.find((project) => project.projectId === projectId);
  const bots = (own?.bots ?? [])
    .filter(({ agent }) => agent !== null)
    .map((bot) => ({ ...bot, about: aboutBot(bot) }));
  return bots.length === 0 ? { state: "none" } : { state: "ready", bots };
}

/** What a bot sends to the project's host when it is done; an answer sends nothing. */
export const BOT_SENDS: Readonly<Record<BotDeliver, string | null>> = {
  answer: null,
  branch: "Pushes a branch",
  pr: "Opens a pull request",
};

/** What an empty bot's chat and its composer say in place of a thread's; undefined for every other thread. */
export const botChatCopy = (threadId: string, title: string) =>
  isBotChatThreadId(threadId)
    ? {
        placeholder: `Message ${title}`,
        emptyTitle: "No messages yet",
        emptyDetail: "Ask for something now, or say what it should do for you every day.",
      }
    : undefined;

/** Whether a failed `bots.overview` means the server predates it, which only an update fixes. */
export const botsOverviewUnsupported = (error: string) =>
  /Unknown request tag: bots\.overview|RPC method bots\.overview has no declared/u.test(error);
