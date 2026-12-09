import { describe, expect, it } from "vite-plus/test";
import { ProviderInstanceId } from "@t3tools/contracts";

import {
  botDraftToRecordInput,
  botProviderSupport,
  botSpendSummary,
  draftFromBotRecord,
  emptyBotDraft,
  formatBotUsd,
  stopBotCommand,
} from "./bots.ts";

describe("client-runtime bots helpers", () => {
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

  it("round-trips a saved BotRecord into an editable draft and formats spend & stop commands", () => {
    const draft = draftFromBotRecord({
      name: "docs",
      project: "/repos/web",
      agent: { instanceId: "antigravity", model: "gemini-3-pro" },
      instructions: "Docs.",
      base: "develop",
      deliver: "branch",
      budget: { taskUsd: "none", dayUsd: 10 },
      listen: false,
    });
    expect(draft.name).toBe("docs");
    expect(draft.taskUsdMode).toBe("none");
    expect(draft.dayUsd).toBe("10");
    expect(draft.listen).toBe(false);

    expect(formatBotUsd(1)).toBe("$1.00");
    expect(botSpendSummary(null, 5)).toBe("$0.00 / $5.00");
    expect(botSpendSummary({ pricedUsd: 1.25, unpriced: false, runs: ["r1"] }, 5)).toBe(
      "$1.25 / $5.00",
    );
    expect(botSpendSummary({ pricedUsd: 0.4, unpriced: true, runs: ["r1"] }, 5)).toBe(
      "$0.40 + unpriced / $5.00",
    );
    expect(stopBotCommand("docs")).toBe("stop @docs");
    expect(stopBotCommand(null)).toBe("stop @all");
  });
});
