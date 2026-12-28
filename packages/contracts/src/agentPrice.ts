/**
 * The price an Invincible-Agent instance is given for its model (FORK.md, 11.). The agent holds a
 * spending limit by it, and the server counts that agent's spend by it.
 */
import type { ProviderInstanceConfig } from "./providerInstance.ts";
import type { UsageModelPriceOverride } from "./settings.ts";

export const AGENT_PRICE_VARIABLE = "INVINCIBLE_AGENT_PRICE";

/** As the agent reads it, in USD per million tokens: input and output, then cache reads and writes. */
export function parseAgentPrice(value: string): UsageModelPriceOverride | null {
  const parts = value.split(",").map((part) => (part.trim() === "" ? NaN : Number(part)));
  const [input, output, cacheRead, cacheWrite] = parts;
  if (input === undefined || output === undefined || parts.length > 4) return null;
  if (!parts.every((part) => Number.isFinite(part) && part >= 0)) return null;
  return {
    inputCostPerMillionTokens: input,
    outputCostPerMillionTokens: output,
    ...(cacheRead === undefined ? {} : { cacheReadCostPerMillionTokens: cacheRead }),
    ...(cacheWrite === undefined ? {} : { cacheWriteCostPerMillionTokens: cacheWrite }),
  };
}

/** The price an instance was given, for whatever model it runs. */
export const agentPriceOf = (instance: ProviderInstanceConfig | undefined) => {
  const value = instance?.environment?.find(({ name }) => name === AGENT_PRICE_VARIABLE)?.value;
  return typeof value === "string" ? parseAgentPrice(value) : null;
};
