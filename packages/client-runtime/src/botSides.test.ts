import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BotOverviewItem, BotOverviewProject } from "@t3tools/contracts/bots";

import { isBotThreadId } from "./botRoom.ts";
import { botStarter } from "./botStarters.ts";
import { botSections, botStanding, botsToGive, botTitle } from "./botSides.ts";

const bot = (name: string, patch: Partial<BotOverviewItem> = {}): BotOverviewItem => ({
  name,
  agent: { instanceId: "claudeAgent", model: "claude-sonnet-5-5", ceiling: true },
  about: `${name} does one thing.`,
  dayReached: false,
  activeRuns: [],
  chatThreadId: null,
  ...patch,
});
const project = (title: string, bots: ReadonlyArray<BotOverviewItem>): BotOverviewProject => ({
  project: `/repos/${title}`,
  projectId: title,
  title,
  personal: title === "Personal",
  room: null,
  bots,
});
const run = (runId: string) => ({
  runId,
  title: "Task",
  status: "waiting" as const,
  detail: null,
  startedAt: "2026-12-28T08:00:00.000Z",
  updatedAt: "2026-12-28T08:00:00.000Z",
});

describe("the bots' side", () => {
  it("offers an item to its own project's bots that can run, or says why there is none", () => {
    const overview = {
      workflowsEnabled: true,
      gives: true,
      projects: [
        project("api", [bot("guide")]),
        project("web", [bot("docs", { deliver: "pr" }), bot("broken", { agent: null })]),
        project("old", [bot("broken", { agent: null })]),
      ],
    };
    const web = botsToGive(overview, "web");
    expect(web.state === "ready" && web.bots.map(({ name }) => name)).toEqual(["docs"]);
    expect(botsToGive(overview, "old")).toEqual({ state: "none" });
    expect(botsToGive(overview, "unknown")).toEqual({ state: "none" });
    expect(botsToGive({ ...overview, workflowsEnabled: false }, "web")).toEqual({ state: "off" });
    // A server that predates `bots.give` lists its bots without the flag.
    expect(botsToGive({ ...overview, gives: undefined }, "web")).toEqual({ state: "outdated" });
  });

  it("lists the owner's own bots first, names servers only when there are two, and counts what asks", () => {
    const mac = {
      environmentId: EnvironmentId.make("mac"),
      label: "Mac",
      questions: [{ runId: "r1" }],
      overview: {
        workflowsEnabled: true,
        projects: [
          project("web", [bot("fix", { activeRuns: [run("r1"), run("r2")] })]),
          project("api", [bot("guide")]),
        ],
      },
    };
    expect(botSections([mac]).map(({ title, server }) => [title, server])).toEqual([
      ["api", null],
      ["web", null],
    ]);
    const mini = {
      ...mac,
      environmentId: EnvironmentId.make("mini"),
      label: "Mini",
      questions: [],
      overview: { workflowsEnabled: true, projects: [project("Personal", [bot("assistant")])] },
    };
    const both = botSections([mac, mini]);
    expect(both.map(({ title, server }) => [title, server])).toEqual([
      ["Personal", "Mini"],
      ["api", "Mac"],
      ["web", "Mac"],
    ]);
    expect(both[2]?.bots[0]?.asks).toBe(1);
    expect(botStanding(both[2]!.bots[0]!, null)).toEqual({ tone: "needs-you", text: "Needs you" });
  });

  it("says what a quiet bot is for, and what stopped one that can't work", () => {
    const quiet = { ...bot("guide"), asks: 0 };
    expect(botStanding(quiet, null)).toEqual({ tone: "quiet", text: "guide does one thing." });
    const readyMade = { ...quiet, name: "assistant", about: "You are the owner's assistant." };
    expect(botStanding(readyMade, null).text).toBe(botStarter("assistant")?.blurb);
    expect(botStanding({ ...quiet, dayReached: true }, null).tone).toBe("stopped");
    // Paused is the owner's doing and outlasts a cap, but a task under way goes on.
    const held = { ...quiet, paused: true, dayReached: true };
    expect(botStanding(held, null)).toEqual({ tone: "quiet", text: "Paused" });
    expect(botStanding({ ...held, activeRuns: [run("r1")] }, null).text).toBe("Working");
    expect(botStanding({ ...quiet, agent: null }, null).text).toBe("Needs fixing");
    expect(botStanding({ ...quiet, activeRuns: [run("r1"), run("r2")] }, null).text).toBe(
      "Working on 2 tasks",
    );
    const paused = { ...run("r3"), status: "paused" as const };
    expect(botStanding({ ...quiet, activeRuns: [run("r1"), paused] }, null)).toEqual({
      tone: "needs-you",
      text: "A task is paused",
    });
  });

  it("says a bot has routines to review once nothing more pressing is going on", () => {
    const suggesting = { ...bot("guide", { suggestedRoutines: 1, paused: true }), asks: 0 };
    expect(botStanding(suggesting, null)).toEqual({ tone: "new", text: "1 routine to review" });
    expect(botStanding({ ...suggesting, suggestedRoutines: 2 }, null).text).toBe(
      "2 routines to review",
    );
    expect(botStanding({ ...suggesting, activeRuns: [run("r1")] }, null).text).toBe("Working");
    expect(botStanding({ ...suggesting, asks: 1 }, null).text).toBe("Needs you");
  });

  it("shows a name as words", () => {
    expect(["fix", "morning-brief"].map(botTitle)).toEqual(["Fix", "Morning brief"]);
  });

  it("knows a bot's chat and a room from any other thread", () => {
    expect(["bot-chat:1", "bot-room:1", "thread-1"].map(isBotThreadId)).toEqual([
      true,
      true,
      false,
    ]);
  });
});
