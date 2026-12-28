/**
 * The models an Invincible-Agent instance has, each with its own endpoint and key (FORK.md, 11.), in smart routing's
 * order: the everyday one first, the strongest last. Its sign-in adds to them, both clients list them, and the server
 * prices its spend by them. A key is never in the list, only the name of the variable that holds it.
 */
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { AGENT_PRICE_VARIABLE, parseAgentPrice } from "./agentPrice.ts";
import type { ProviderInstanceConfig } from "./providerInstance.ts";
import type { UsageModelPriceOverride } from "./settings.ts";

export const AGENT_ROUTES_VARIABLE = "INVINCIBLE_AGENT_ROUTES";
/** The most the agent takes. */
export const MAX_AGENT_ROUTES = 24;

export const AgentRoute = Schema.Struct({
  /** What a thread's model choice names it by: `model` unless given. */
  id: Schema.optionalKey(Schema.String),
  /** Its endpoint's name for a person. */
  name: Schema.optionalKey(Schema.String),
  model: Schema.String,
  baseUrl: Schema.String,
  api: Schema.optionalKey(Schema.Literals(["openai", "anthropic"])),
  keyEnv: Schema.optionalKey(Schema.String),
  price: Schema.optionalKey(Schema.String),
});
export type AgentRoute = typeof AgentRoute.Type;

const decodeRoutes = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(AgentRoute)));

export const agentRouteId = (route: AgentRoute) => route.id ?? route.model;

/** Its models as saved; null when a value typed by hand can't be read. */
export const parseAgentRoutes = (value: string | undefined): ReadonlyArray<AgentRoute> | null =>
  value?.trim() ? Option.getOrNull(decodeRoutes(value)) : [];

const variableOf = (instance: ProviderInstanceConfig | undefined, wanted: string) => {
  const value = instance?.environment?.find(({ name }) => name === wanted)?.value;
  return typeof value === "string" ? value : undefined;
};

export const agentRoutesOf = (instance: ProviderInstanceConfig | undefined) =>
  parseAgentRoutes(variableOf(instance, AGENT_ROUTES_VARIABLE));

/** The model a thread's choice runs, and the price the instance was given for it, if any. */
export const agentModelOf = (
  instance: ProviderInstanceConfig | undefined,
  choice: string,
): { readonly model: string; readonly price: UsageModelPriceOverride | null } => {
  const route = agentRoutesOf(instance)?.find((each) => agentRouteId(each) === choice);
  const price = route ? route.price : variableOf(instance, AGENT_PRICE_VARIABLE);
  return {
    model: route?.model ?? choice,
    price: price === undefined ? null : parseAgentPrice(price),
  };
};
