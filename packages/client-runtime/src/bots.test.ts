import { describe, expect, it } from "vite-plus/test";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { WorkflowRun } from "@t3tools/contracts/workflow";
import * as DateTime from "effect/DateTime";

import {
  BOT_STARTERS,
  botChatTurnsSignature,
  botDayCapHint,
  botDraftToRecordInput,
  botFacts,
  botMachineChoices,
  botPlacementForm,
  botPlacementFromForm,
  botPlacementNote,
  botProviderSupport,
  botsCeilingSignature,
  botsListRefreshSignature,
  botStarterDraft,
  botStartersOf,
  botsUnsupportedByServer,
  botTaskRow,
  botTodaySummary,
  briefServers,
  defaultRoomPrompt,
  draftFromBotRecord,
  emptyBotDraft,
  firstBotProvider,
  isStaleBotSave,
  morningBriefDraft,
  roomScheduleTitle,
} from "./bots.ts";

describe("client-runtime bots helpers", () => {
  it("starts a new bot on an agent that can work now, before one that only holds a cap", () => {
    const provider = (
      driver: string,
      installed: boolean,
      status: "authenticated" | "unauthenticated" | "unknown",
    ) => ({
      driver: ProviderDriverKind.make(driver),
      instanceId: ProviderInstanceId.make(driver),
      displayName: driver,
      enabled: true,
      installed,
      auth: { status },
    });
    const codex = provider("codex", true, "authenticated");
    const claude = provider("claudeAgent", false, "unknown");
    const signedOut = provider("claudeAgent", true, "unauthenticated");
    const antigravity = provider("antigravity", true, "authenticated");
    const agent = provider("invincible-agent", true, "authenticated");
    expect(firstBotProvider([codex, claude, antigravity, agent])).toBe(agent);
    expect(firstBotProvider([codex, claude, antigravity])).toBe(antigravity);
    expect(firstBotProvider([signedOut, agent])).toBe(agent);
    const readyClaude = provider("claudeAgent", true, "authenticated");
    expect(firstBotProvider([readyClaude, agent])).toBe(agent);
    expect(firstBotProvider([codex, claude])).toBe(claude);
    expect(firstBotProvider([codex])).toBeUndefined();
  });

  it("classifies Codex as refused, Antigravity as uncapped, and Claude/Invincible-Agent as ceiling-capable", () => {
    const codex = botProviderSupport({
      driver: "codex",
      instanceId: ProviderInstanceId.make("codex"),
    });
    expect(codex.supported).toBe(false);
    expect(codex.reason).toMatch(/Codex/i);

    const agy = botProviderSupport({
      driver: "antigravity",
      instanceId: ProviderInstanceId.make("antigravity"),
    });
    expect(agy.supported).toBe(true);
    expect(agy.holdsCeiling).toBe(false);
    expect(agy.note).toMatch(/per-task/i);
    expect(agy.note).toMatch(/Google sign-in/i);

    const claude = botProviderSupport({
      driver: "claudeAgent",
      instanceId: ProviderInstanceId.make("claudeAgent"),
    });
    expect(claude.supported).toBe(true);
    expect(claude.holdsCeiling).toBe(true);
    expect(claude.note).toBeNull();

    const invAgent = botProviderSupport({
      driver: "acpRegistry",
      instanceId: ProviderInstanceId.make("invincible-agent"),
      displayName: "Invincible-Agent",
    });
    expect(invAgent.supported).toBe(true);
    expect(invAgent.holdsCeiling).toBe(true);

    // Authoritative ceilingInstanceIds from bots.list overrides displayName/instanceId heuristics.
    const renamedInvAgent = {
      driver: "acpRegistry" as const,
      instanceId: ProviderInstanceId.make("work"),
      displayName: "Work",
    };
    const renamedSupport = botProviderSupport(renamedInvAgent, { ceilingInstanceIds: ["work"] });
    expect(renamedSupport.supported).toBe(true);
    expect(renamedSupport.holdsCeiling).toBe(true);
    const editedRenamed = botDraftToRecordInput(
      {
        ...emptyBotDraft({ instanceId: "work", model: "inv-1", holdsCeiling: true }),
        name: "docs",
        instructions: "Keep docs right.",
        taskUsdMode: "capped",
        taskUsd: "2.5",
      },
      "/repos/web",
      renamedInvAgent,
      { ceilingInstanceIds: ["work"] },
    );
    expect(editedRenamed.ok).toBe(true);
    if (editedRenamed.ok) {
      expect(editedRenamed.record.agent.ceiling).toBe(true);
      expect(editedRenamed.record.budget).toEqual({ taskUsd: 2.5, dayUsd: 5 });
    }

    // A capped bot whose agent a stale capability list no longer shows as holding a cap keeps its saved cap: saving
    // is refused with the reason, never silently turned into "none" (CodeRabbit r4866338879).
    const stale = botDraftToRecordInput(
      {
        ...emptyBotDraft({ instanceId: "work", model: "inv-1", holdsCeiling: true }),
        name: "docs",
        instructions: "Keep docs right.",
        taskUsdMode: "capped",
        taskUsd: "2.5",
      },
      "/repos/web",
      renamedInvAgent,
      { ceilingInstanceIds: [] },
    );
    expect(stale.ok).toBe(false);
    if (!stale.ok) expect(stale.error).toContain("$2.50");

    // A base git wouldn't take as a branch name is refused before saving (CodeRabbit r4866666180).
    const badBase = botDraftToRecordInput(
      {
        ...emptyBotDraft({ instanceId: "work", model: "inv-1", holdsCeiling: true }),
        name: "docs",
        instructions: "Keep docs right.",
        base: "release.",
      },
      "/repos/web",
      renamedInvAgent,
      { ceilingInstanceIds: ["work"] },
    );
    expect(badBase).toEqual({ ok: false, error: "Invalid base branch: release." });
  });

  it("builds valid BotRecordInput payloads for Claude (ceiling: true) and Antigravity (taskUsd: none)", () => {
    const claudeBuilt = botDraftToRecordInput(
      {
        ...emptyBotDraft({
          instanceId: "claudeAgent",
          model: "claude-sonnet-4-5",
          holdsCeiling: true,
        }),
        name: "docs",
        instructions: "Keep docs right.",
      },
      "/repos/web",
      { driver: "claudeAgent", instanceId: ProviderInstanceId.make("claudeAgent") },
    );
    expect(claudeBuilt.ok).toBe(true);
    if (claudeBuilt.ok) {
      expect(claudeBuilt.name).toBe("docs");
      expect(claudeBuilt.record.agent.ceiling).toBe(true);
      expect(claudeBuilt.record.budget).toEqual({ taskUsd: 1, dayUsd: 5 });
    }

    const agyBuilt = botDraftToRecordInput(
      {
        ...emptyBotDraft({
          instanceId: "antigravity",
          model: "gemini-3-pro",
          holdsCeiling: false,
        }),
        name: "triage",
        instructions: "Triage incoming issues.",
        taskUsdMode: "capped",
        taskUsd: "2",
      },
      "/repos/web",
      { driver: "antigravity", instanceId: ProviderInstanceId.make("antigravity") },
    );
    expect(agyBuilt.ok).toBe(true);
    if (agyBuilt.ok) {
      expect(agyBuilt.record.agent.ceiling).toBeUndefined();
      expect(agyBuilt.record.budget).toEqual({ taskUsd: "none", dayUsd: 5 });
    }

    const codexBuilt = botDraftToRecordInput(
      {
        ...emptyBotDraft({ instanceId: "codex", model: "gpt-5", holdsCeiling: false }),
        name: "docs",
        instructions: "Help.",
      },
      "/repos/web",
      { driver: "codex", instanceId: ProviderInstanceId.make("codex") },
    );
    expect(codexBuilt.ok).toBe(false);
    if (!codexBuilt.ok) expect(codexBuilt.error).toMatch(/Codex/i);
  });

  it("preserves saved agent.options on Edit when agent/model stay unchanged, and drops them when switched", () => {
    const saved = {
      name: "docs",
      project: "/repos/web",
      agent: {
        instanceId: "claudeAgent",
        model: "claude-sonnet-4-5",
        ceiling: true as const,
        options: [{ id: "reasoningEffort", value: "high" }],
      },
      instructions: "Original instructions.",
      base: "main",
      deliver: "answer" as const,
      budget: { taskUsd: 1, dayUsd: 5 },
      listen: true,
    };
    const draft = draftFromBotRecord(saved);
    const sameAgent = botDraftToRecordInput(
      { ...draft, dayUsd: "10", instructions: "Updated instructions." },
      "/repos/web",
      { driver: "claudeAgent", instanceId: ProviderInstanceId.make("claudeAgent") },
    );
    expect(sameAgent.ok).toBe(true);
    if (sameAgent.ok) {
      expect(sameAgent.record.agent.options).toEqual([{ id: "reasoningEffort", value: "high" }]);
    }

    const switchedModel = botDraftToRecordInput(
      { ...draft, model: "claude-opus-4-1" },
      "/repos/web",
      { driver: "claudeAgent", instanceId: ProviderInstanceId.make("claudeAgent") },
    );
    expect(switchedModel.ok).toBe(true);
    if (switchedModel.ok) {
      expect(switchedModel.record.agent.options).toBeUndefined();
    }
  });

  it("saves the label that starts a bot, keeps it on Edit, and saves none for a blank one", () => {
    const claude = { driver: "claudeAgent", instanceId: ProviderInstanceId.make("claudeAgent") };
    const draft = {
      ...emptyBotDraft({
        instanceId: "claudeAgent",
        model: "claude-sonnet-4-5",
        holdsCeiling: true,
      }),
      name: "docs",
      instructions: "Keep the docs right.",
    };
    const saved = (label: string) =>
      botDraftToRecordInput({ ...draft, label }, "/repos/web", claude);
    const labelled = saved(" docs-bot ");
    expect(labelled.ok && labelled.record.label).toBe("docs-bot");
    expect(
      labelled.ok &&
        draftFromBotRecord({
          ...labelled.record,
          name: "docs",
          base: "main",
          deliver: "answer",
          listen: true,
          budget: { taskUsd: 1, dayUsd: 5 },
        }).label,
    ).toBe("docs-bot");
    const blank = saved("  ");
    expect(blank.ok && "label" in blank.record).toBe(false);
    expect(saved("x".repeat(101)).ok).toBe(false);
  });

  it("keeps a bot's tools on Edit, an empty list as empty, and adds none to a bot without them", () => {
    const saved = {
      name: "docs",
      project: "/repos/web",
      agent: { instanceId: "claudeAgent", model: "claude-sonnet-4-5", ceiling: true as const },
      instructions: "Original instructions.",
      base: "main",
      deliver: "answer" as const,
      budget: { taskUsd: 1, dayUsd: 5 },
      listen: true,
    };
    const claude = { driver: "claudeAgent", instanceId: ProviderInstanceId.make("claudeAgent") };
    const edited = (
      record: typeof saved & { readonly tools?: { readonly mcp: ReadonlyArray<string> } },
    ) =>
      botDraftToRecordInput(
        { ...draftFromBotRecord(record), instructions: "Updated instructions." },
        "/repos/web",
        claude,
      );

    const none = edited({ ...saved, tools: { mcp: [] } });
    expect(none.ok && none.record.tools).toEqual({ mcp: [] });
    const some = edited({ ...saved, tools: { mcp: ["github"] } });
    expect(some.ok && some.record.tools).toEqual({ mcp: ["github"] });
    const absent = edited(saved);
    expect(absent.ok && "tools" in absent.record).toBe(false);
  });

  it("keeps a bot's machine pin, runsOn and pushFrom on Edit, and adds none to a bot without them", () => {
    const saved = {
      name: "ship",
      project: "/repos/web",
      agent: { instanceId: "claudeAgent", model: "claude-sonnet-4-5", ceiling: true as const },
      instructions: "Original instructions.",
      base: "main",
      deliver: "pr" as const,
      budget: { taskUsd: 1, dayUsd: 5 },
      listen: true,
    };
    const claude = { driver: "claudeAgent", instanceId: ProviderInstanceId.make("claudeAgent") };
    const edited = (
      record: typeof saved & {
        readonly machine?: string;
        readonly runsOn?: "macos" | "linux";
        readonly pushFrom?: string;
      },
    ) =>
      botDraftToRecordInput(
        { ...draftFromBotRecord(record), instructions: "Updated instructions." },
        "/repos/web",
        claude,
      );

    const pinned = edited({
      ...saved,
      machine: "environment-ultra",
      runsOn: "linux",
      pushFrom: "environment-ultra",
    });
    expect(pinned.ok && pinned.record).toMatchObject({
      instructions: "Updated instructions.",
      machine: "environment-ultra",
      runsOn: "linux",
      pushFrom: "environment-ultra",
    });
    const here = edited({ ...saved, machine: "here", runsOn: "macos" });
    expect(here.ok && [here.record.machine, here.record.runsOn]).toEqual(["here", "macos"]);
    const auto = edited(saved);
    expect(
      auto.ok && ["machine", "runsOn", "pushFrom"].filter((field) => field in auto.record),
    ).toEqual([]);
  });

  it("tells a save refused because the bot changed since it was opened from any other failure", () => {
    expect(
      isStaleBotSave({ _tag: "BotsRequestError", message: "@docs changed", stale: true }),
    ).toBe(true);
    expect(
      isStaleBotSave({ _tag: "BotsRequestError", message: "belongs to another project" }),
    ).toBe(false);
    expect(isStaleBotSave(new Error("network"))).toBe(false);
    expect(isStaleBotSave(null)).toBe(false);
  });

  it("changes botsListRefreshSignature when a cancelled bot run updates updatedAt after onEnd accounting", () => {
    const before = botsListRefreshSignature({
      definition: { revision: 3 },
      runs: [
        {
          runId: "bot-1",
          workflow: "bot",
          status: "cancelled",
          endedAt: "2026-12-10T00:10:00.000Z",
          updatedAt: "2026-12-10T00:10:00.000Z",
        },
      ],
    });
    const afterAccounting = botsListRefreshSignature({
      definition: { revision: 3 },
      runs: [
        {
          runId: "bot-1",
          workflow: "bot",
          status: "cancelled",
          endedAt: "2026-12-10T00:10:00.000Z",
          updatedAt: "2026-12-10T00:10:05.000Z",
        },
      ],
    });
    expect(afterAccounting).not.toBe(before);
  });

  it("reads the bots again as a bot's chat ends a turn, and not for any other thread", () => {
    const at = (time: string) => DateTime.makeUnsafe(`2026-12-29T${time}Z`);
    const [chat, other] = [ThreadId.make("bot-chat:docs"), ThreadId.make("thread-1")];
    const signature = (chatEnded: string, otherEnded: string) =>
      botChatTurnsSignature([
        { id: chat, latestRunCompletedAt: at(chatEnded) },
        { id: other, latestRunCompletedAt: at(otherEnded) },
      ]);
    const before = signature("10:00:00", "10:00:00");
    expect(signature("10:05:00", "10:00:00")).not.toBe(before);
    expect(signature("10:00:00", "10:05:00")).toBe(before);
  });
});

describe("a bot's own page", () => {
  const saved = {
    name: "docs",
    project: "/repos/web",
    agent: { instanceId: "claudeAgent", model: "claude-haiku-5-5" },
    instructions: "Keep the docs right.",
    base: "main",
    deliver: "pr" as const,
    budget: { taskUsd: "none" as const, dayUsd: 5 },
    listen: false,
  };

  it("lists what a bot is set to do, and of one of the owner's own only its tools", () => {
    const told = (record: Parameters<typeof botFacts>[0], personal = false) =>
      botFacts(record, { personal }).map(({ label, value }) => `${label}: ${value}`);
    expect(told(saved)).toEqual([
      "Takes: What names @docs in the room",
      "Sends: A pull request into main",
      "Limits: No cap a task, $5.00 a day",
    ]);
    const full = {
      ...saved,
      listen: true,
      label: "docs-bot",
      tools: { mcp: [] },
      machine: "environment-ultra",
      notify: true,
    };
    expect(told(full)).toEqual([
      "Takes: Any message in the room",
      "Label: docs-bot, on an issue or pull request",
      "Sends: A pull request into main",
      "Limits: No cap a task, $5.00 a day",
      "Tools: No servers",
      "Runs on: The machine you picked",
      "Tells: Your phone, when it answers",
    ]);
    expect(told({ ...full, tools: { mcp: ["github", "linear"] } }, true)).toEqual([
      "Tools: Only github, linear",
    ]);
  });

  it("tells a task by what it came to, whether it answered, was held back or was cancelled", () => {
    const row = (over: Partial<WorkflowRun>) =>
      botTaskRow(
        {
          runId: "run",
          workflow: "bot",
          version: 4,
          title: "@docs: Check the setup",
          status: "completed",
          detail: null,
          result: null,
          pauses: 0,
          retired: false,
          resumesAt: null,
          parentRunId: null,
          parentStep: null,
          startedAt: "2026-12-29T06:00:00.000Z",
          updatedAt: "2026-12-29T06:01:00.000Z",
          endedAt: "2026-12-29T06:01:00.000Z",
          ...over,
        },
        "docs",
      );
    const pr = "https://forge.invalid/acme/web/pull/9";
    const cost = { pricedUsd: 0.12, unpriced: true };
    expect(
      row({ result: { status: "answered", answer: "Fixed it.", reason: "", pr, cost } }),
    ).toEqual({
      title: "Check the setup",
      said: "Fixed it.",
      cost: "$0.12 + unpriced",
      sentPr: true,
    });
    expect(
      row({ result: { status: "stopped", answer: null, reason: "It is paused.", cost: null } }),
    ).toMatchObject({ said: "It is paused.", cost: null, sentPr: false });
    expect(row({ status: "cancelled", detail: "Stopped from the room" }).said).toBe(
      "Stopped from the room",
    );
    // What a task under way waits on is its page's to say.
    expect(row({ status: "waiting", detail: "agent work", endedAt: null }).said).toBeNull();
    expect(row({ title: "@docs (from @fix): Check it" }).title).toBe("@docs (from @fix): Check it");
  });
});

describe("botsUnsupportedByServer", () => {
  it("reads both ways a server without bots.list refuses it as unsupported, and nothing else", () => {
    // A server from before the Bots RPC: its auth layer has no scope for the method and refuses first.
    expect(
      botsUnsupportedByServer("RPC method bots.list has no declared authorization scope."),
    ).toBe(true);
    expect(botsUnsupportedByServer("Unknown request tag: bots.list")).toBe(true);
    expect(
      botsUnsupportedByServer("RPC method bots.history has no declared authorization scope."),
    ).toBe(true);
    expect(
      botsUnsupportedByServer("RPC method threads.list has no declared authorization scope."),
    ).toBe(false);
    expect(botsUnsupportedByServer("Server unreachable")).toBe(false);
  });
});

describe("botsCeilingSignature", () => {
  const config = (agentId: string, extra: Record<string, unknown> = {}) => ({
    providers: [
      { instanceId: "claude", driver: "claudeAgent", version: "1.0.0", ...extra },
      { instanceId: "acp", driver: "acpRegistry", version: "1.0.0", ...extra },
    ],
    settings: {
      providerInstances: {
        acp: { driver: "acpRegistry", config: { source: "registry", agentId } },
      },
    },
  });

  it("changes when what bots.list derives ceilingInstanceIds from changes, and only then", () => {
    const base = botsCeilingSignature(config("invincible-agent"));
    // An ACP instance switching agents changes whether it holds the per-task ceiling.
    expect(botsCeilingSignature(config("other-agent"))).not.toBe(base);
    // Provider version and status churn don't.
    expect(botsCeilingSignature(config("invincible-agent", { version: "2.0.0" }))).toBe(base);
    // Order doesn't matter.
    const reversed = config("invincible-agent");
    expect(
      botsCeilingSignature({ ...reversed, providers: [...reversed.providers].reverse() }),
    ).toBe(base);
    // A new provider does.
    const added = config("invincible-agent");
    expect(
      botsCeilingSignature({
        ...added,
        providers: [...added.providers, { instanceId: "pi", driver: "pi", version: "1" }],
      }),
    ).not.toBe(base);
    expect(botsCeilingSignature(null)).toBe("");
  });
});

describe("where a bot's runs go, in the form", () => {
  const machines = [
    { environmentId: "env-ultra", label: "Ultra" },
    { environmentId: "env-mini", label: "mini" },
  ];

  it("offers the best machine, this server, each linked machine, and a pin no longer linked", () => {
    expect(botMachineChoices(machines, undefined).map((choice) => choice.value)).toEqual([
      "auto",
      "here",
      "env-ultra",
      "env-mini",
    ]);
    expect(botMachineChoices(machines, "env-gone").at(-1)).toEqual({
      value: "env-gone",
      label: "env-gone (not linked now)",
      linked: true,
    });
    expect(botMachineChoices(machines, "here")).toHaveLength(4);
  });

  it("reads a record's placement into the form and writes the form back, pushFrom naming only a linked pin", () => {
    expect(botPlacementForm(undefined)).toEqual({
      machine: "auto",
      runsOn: "any",
      pushFromPin: false,
    });
    const pinned = { machine: "env-ultra", runsOn: "linux" as const, pushFrom: "env-ultra" };
    expect(botPlacementForm(pinned)).toEqual({
      machine: "env-ultra",
      runsOn: "linux",
      pushFromPin: true,
    });
    expect(botPlacementFromForm(botPlacementForm(pinned))).toEqual(pinned);
    expect(botPlacementFromForm({ machine: "auto", runsOn: "any", pushFromPin: true })).toEqual({});
    expect(botPlacementFromForm({ machine: "here", runsOn: "macos", pushFromPin: true })).toEqual({
      machine: "here",
      runsOn: "macos",
    });
  });

  it("says when the placement can't deliver what the bot is set to", () => {
    const linked = { machine: "env-ultra", runsOn: "any" as const, pushFromPin: false };
    expect(botPlacementNote(linked, "answer", false)).toBeNull();
    expect(botPlacementNote({ ...linked, machine: "auto" }, "pr", false)).toBeNull();
    expect(botPlacementNote(linked, "branch", false)).toMatch(/branch only from this server/);
    expect(botPlacementNote(linked, "pr", true)).toMatch(/limited to some MCP servers/);
    expect(botPlacementNote(linked, "pr", false)).toBeNull();
  });

  it("refuses to save a pull-request bot pinned to a linked machine until it says the push is that machine's", () => {
    const saved = {
      name: "ship",
      project: "/repos/web",
      agent: { instanceId: "claudeAgent", model: "claude-sonnet-4-5", ceiling: true as const },
      instructions: "Open pull requests.",
      base: "main",
      deliver: "pr" as const,
      budget: { taskUsd: 1, dayUsd: 5 },
      listen: true,
    };
    const claude = { driver: "claudeAgent", instanceId: ProviderInstanceId.make("claudeAgent") };
    const draft = draftFromBotRecord(saved);
    const unconfirmed = botDraftToRecordInput(
      {
        ...draft,
        placement: botPlacementFromForm({
          machine: "env-ultra",
          runsOn: "any",
          pushFromPin: false,
        }),
      },
      "/repos/web",
      claude,
    );
    expect(unconfirmed).toEqual({
      ok: false,
      error:
        "This bot opens pull requests on the machine it's pinned to, with that machine's accounts: turn on “Open pull requests from” that machine to say so, or pin it here.",
    });
    const confirmed = botDraftToRecordInput(
      {
        ...draft,
        placement: botPlacementFromForm({ machine: "env-ultra", runsOn: "any", pushFromPin: true }),
      },
      "/repos/web",
      claude,
    );
    expect(confirmed.ok && [confirmed.record.machine, confirmed.record.pushFrom]).toEqual([
      "env-ultra",
      "env-ultra",
    ]);
  });
});

describe("a scheduled message to a room", () => {
  it("starts from the only listening bot's mention, or every listening bot's", () => {
    expect(defaultRoomPrompt(["docs"])).toBe("@docs ");
    expect(defaultRoomPrompt(["docs", "ship"])).toBe("@all ");
    expect(defaultRoomPrompt([])).toBe("");
  });

  it("is named Room: and its message's first line, cut to 60 characters", () => {
    expect(roomScheduleTitle("@docs check the README")).toBe("Room: @docs check the README");
    expect(roomScheduleTitle("  @all \n second line")).toBe("Room: @all");
    expect(roomScheduleTitle("")).toBe("Room:");
    const long = roomScheduleTitle(`@docs ${"a".repeat(80)}`);
    expect(long).toBe(`Room: @docs ${"a".repeat(47)}…`);
    expect(long).toHaveLength(60);
  });
});

describe("the morning brief's template", () => {
  const claude = { instanceId: "claudeAgent", model: "claude-sonnet-4-5", holdsCeiling: true };

  it("walls the brief to the project's GitHub and mail servers that are on, and only those", () => {
    expect(
      briefServers({
        github: { enabled: true },
        gmail: { enabled: true },
        "work-mail": { enabled: true },
        linear: { enabled: true },
        "github-old": { enabled: false },
      }),
    ).toEqual(["github", "gmail", "work-mail"]);
    expect(briefServers({})).toEqual([]);
  });

  it("fills the form for @brief: its instructions, an answer, the default caps, and that wall", () => {
    const { draft, wallNote } = morningBriefDraft({
      ...claude,
      servers: { github: { enabled: true }, gmail: { enabled: true } },
    });
    expect(draft).toMatchObject({
      name: "brief",
      instanceId: "claudeAgent",
      model: "claude-sonnet-4-5",
      deliver: "answer",
      taskUsdMode: "capped",
      taskUsd: "1",
      dayUsd: "5",
      listen: false,
      notify: true,
      tools: { mcp: ["github", "gmail"] },
    });
    expect(draft.instructions).toMatch(/starred or marked important/);
    expect(draft.instructions).toMatch(/pull requests/);
    expect(wallNote).toBeNull();
  });

  it("with no GitHub or mail server, walls it to none and says so, never leaving the wall open", () => {
    const { draft, wallNote } = morningBriefDraft({
      ...claude,
      servers: { linear: { enabled: true } },
    });
    expect(draft.tools).toEqual({ mcp: [] });
    expect(wallNote).toMatch(/no GitHub or mail server/);
  });

  it("fills a form that saves from every ready-made bot, one of which answers unnamed messages", () => {
    const provider = { driver: "claudeAgent", instanceId: ProviderInstanceId.make("claudeAgent") };
    const saved = BOT_STARTERS.map((starter) => {
      const input = { ...claude, servers: {}, hasRemote: true };
      const built = botDraftToRecordInput(
        botStarterDraft(starter, input).draft,
        "/repos/web",
        provider,
      );
      expect(starter.say.startsWith(`@${starter.name} `)).toBe(true);
      return built.ok ? { ...built.record, name: built.name } : built.error;
    });
    expect(saved).toMatchObject(BOT_STARTERS.map(({ name, deliver }) => ({ name, deliver })));
    expect(BOT_STARTERS.filter(({ listen }) => listen).map(({ name }) => name)).toEqual(["guide"]);
  });

  it("fills a form that saves from every bot of the owner's own, none of which writes to a repository", () => {
    const provider = { driver: "claudeAgent", instanceId: ProviderInstanceId.make("claudeAgent") };
    const personal = botStartersOf("personal");
    const names = new Set(BOT_STARTERS.map(({ name }) => name));
    for (const starter of personal) {
      const { draft } = botStarterDraft(starter, { ...claude, servers: {}, hasRemote: false });
      const built = botDraftToRecordInput(draft, "/home/owner/Personal", provider);
      expect(built.ok && built.record).toMatchObject({ deliver: "answer", listen: false });
      // One name is one bot on a server, whichever project it lives in.
      expect(names.has(starter.name)).toBe(false);
    }
  });

  it("has a pull-request bot answer in the room where the project has no remote, and says so", () => {
    const fix = BOT_STARTERS.find(({ name }) => name === "fix")!;
    const { draft, note } = botStarterDraft(fix, { ...claude, servers: {}, hasRemote: false });
    expect(draft.deliver).toBe("answer");
    expect(note).toMatch(/no remote/);
  });

  it("round-trips notify through draftFromBotRecord and botDraftToRecordInput, omitting it when off", () => {
    const provider = { driver: "claudeAgent", instanceId: ProviderInstanceId.make("claudeAgent") };
    const saved = {
      name: "brief",
      project: "/repos/web",
      agent: { instanceId: "claudeAgent", model: "claude-sonnet-4-5", ceiling: true as const },
      instructions: "Write the brief.",
      base: "main",
      deliver: "answer" as const,
      budget: { taskUsd: 1, dayUsd: 5 },
      listen: false,
      notify: true,
    };
    const on = botDraftToRecordInput(draftFromBotRecord(saved), "/repos/web", provider);
    expect(on.ok && on.record.notify).toBe(true);
    const off = botDraftToRecordInput(
      { ...draftFromBotRecord(saved), notify: false },
      "/repos/web",
      provider,
    );
    expect(off.ok && "notify" in off.record).toBe(false);
  });
});

describe("a bot's day", () => {
  const spentToday = { pricedUsd: 1.7, unpriced: false, runs: ["r1"] };
  const inProject = { dayUsd: 5, personal: false };

  it("names the chat's part of what was spent, where it had one", () => {
    expect(botTodaySummary({ spentToday: null }, inProject)).toBe("$0.00 / $5.00");
    const quiet = { spentToday, chatToday: { pricedUsd: 0, unpriced: false } };
    expect(botTodaySummary(quiet, inProject)).toBe("$1.70 / $5.00");
    const talked = { spentToday, chatToday: { pricedUsd: 0.2, unpriced: true } };
    expect(botTodaySummary(talked, inProject)).toBe(
      "$1.70 / $5.00, with $0.20 + unpriced in its chat",
    );
    // One of the owner's own does nothing but chat.
    const own = {
      spentToday: { pricedUsd: 0.2, unpriced: false, runs: [] },
      chatToday: { pricedUsd: 0.2, unpriced: true },
    };
    expect(botTodaySummary(own, { dayUsd: 5, personal: true })).toBe("$0.20 + unpriced / $5.00");
  });

  it("offers one of the owner's own no cap on a server that would hold nothing at it", () => {
    expect(botDayCapHint({ personal: true, countsChats: false })).toBeNull();
    expect(botDayCapHint({ personal: true, countsChats: true })).toMatch(/schedule/);
    expect(botDayCapHint({ personal: false, countsChats: false })).not.toMatch(/chat/);
    expect(botDayCapHint({ personal: false, countsChats: true })).toMatch(/chat/);
  });
});
