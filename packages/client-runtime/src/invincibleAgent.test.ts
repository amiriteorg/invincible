import {
  ProviderDriverKind,
  type ProviderInstanceConfig,
} from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "@effect/vitest";

import { agentModels, moveAgentModel, withAgentModels } from "./invincibleAgent.ts";

const cheap = { model: "cheap", baseUrl: "https://a.example", keyEnv: "KEY_A" };
const other = { model: "other", baseUrl: "https://a.example", keyEnv: "KEY_A" };
const strong = { model: "strong", baseUrl: "https://b.example", keyEnv: "KEY_B" };
const secret = (name: string) => ({ name, value: "", sensitive: true, valueRedacted: true });
const kept = { name: "NODE_OPTIONS", value: "--trace-warnings", sensitive: false };
const agent = (value: string): ProviderInstanceConfig => ({
  driver: ProviderDriverKind.make("acpRegistry"),
  config: { agentId: "invincible-agent" },
  environment: [
    kept,
    { name: "INVINCIBLE_AGENT_ROUTES", value, sensitive: false },
    secret("KEY_A"),
    secret("KEY_B"),
  ],
});

describe("Invincible-Agent's models", () => {
  it("removes a key with the last model that used it, and no other", () => {
    const instance = agent(JSON.stringify([cheap, other, strong]));
    expect(agentModels(instance)).toEqual([cheap, other, strong]);

    const names = (next: ProviderInstanceConfig) => next.environment?.map(({ name }) => name);
    const without = withAgentModels(instance, [other, strong]);
    expect(agentModels(without)).toEqual([other, strong]);
    expect(names(without)).toEqual(["NODE_OPTIONS", "INVINCIBLE_AGENT_ROUTES", "KEY_A", "KEY_B"]);
    expect(names(withAgentModels(instance, [strong]))).toEqual([
      "NODE_OPTIONS",
      "INVINCIBLE_AGENT_ROUTES",
      "KEY_B",
    ]);
    expect(withAgentModels(instance, []).environment).toEqual([kept]);
  });

  it("moves a model, and reads a list it can't as none", () => {
    expect(moveAgentModel([cheap, other, strong], 2, 0)).toEqual([strong, cheap, other]);
    expect(moveAgentModel([cheap, other, strong], 0, 1)).toEqual([other, cheap, strong]);
    expect(agentModels(agent("[{"))).toEqual([]);
  });
});
