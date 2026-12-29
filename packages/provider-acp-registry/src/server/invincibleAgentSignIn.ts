/**
 * Invincible-Agent's sign-in (FORK.md, 11.): an endpoint, its API key and a model, saved as this instance's own
 * variables once a session starts with them. The agent names its endpoints in ACP's `env_var` methods, but ACP v1
 * readers drop those methods' variables. From 0.8.0 it takes several models: each sign-in then adds one to its list.
 */
import { AGENT_PRICE_VARIABLE as PRICE, parseAgentPrice } from "@t3tools/contracts/agentPrice";
import {
  AGENT_ROUTES_VARIABLE as ROUTES,
  agentRouteId,
  MAX_AGENT_ROUTES,
  parseAgentRoutes,
  type AgentRoute,
} from "@t3tools/contracts/agentRoutes";
import type { ProviderAuthMethod, ProviderSetupError } from "@t3tools/contracts/providerSetup";
import type { ProviderAuthFlowContext } from "@t3tools/provider-core/server/providerAuthFlow";
import { compareSemverVersions } from "@t3tools/shared/semver";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";

import type { AcpRegistrySettings } from "../settings.ts";
import { isInvincibleAgent } from "./invincibleAgent.ts";

/** The key of an endpoint no variable is named for. */
const KEY = "INVINCIBLE_AGENT_API_KEY";

interface Endpoint {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly keyVariable: string;
  /** Unset where the agent knows it from the model, or `asksBaseUrl` has the person give it. */
  readonly baseUrl?: string;
  readonly asksBaseUrl?: true;
  readonly modelExample?: string;
}

const ENDPOINTS: ReadonlyArray<Endpoint> = [
  {
    id: "deepseek",
    name: "DeepSeek",
    description: "DeepSeek's API, with your API key.",
    keyVariable: "DEEPSEEK_API_KEY",
    baseUrl: "https://api.deepseek.com",
    modelExample: "deepseek-flash",
  },
  {
    id: "anthropic",
    name: "Anthropic",
    description: "Claude models on Anthropic's API, with your API key.",
    keyVariable: "ANTHROPIC_API_KEY",
    baseUrl: "https://api.anthropic.com",
    modelExample: "claude-sonnet-5-5",
  },
  {
    id: "gemini",
    name: "Gemini",
    description: "Gemini models on Google's API, with an API key from Google AI Studio.",
    keyVariable: "GEMINI_API_KEY",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    modelExample: "gemini-4-neon",
  },
  // OpenAI has no entry of its own: its newest models take tools on its Responses API only, which the agent doesn't
  // speak. OpenRouter serves them on the one it does.
  {
    id: "openrouter",
    name: "OpenRouter",
    description: "Models from OpenAI, xAI and most others, with one OpenRouter API key.",
    keyVariable: "OPENROUTER_API_KEY",
    baseUrl: "https://openrouter.ai/api/v1",
    modelExample: "openai/gpt-6.2-sol",
  },
  {
    id: "kimi",
    name: "Kimi",
    description: "Kimi models on Moonshot AI's API, with your API key.",
    keyVariable: "MOONSHOT_API_KEY",
    baseUrl: "https://api.moonshot.ai/v1",
    modelExample: "kimi-k3.1-pro",
  },
  {
    id: "zai",
    name: "Z.ai",
    description:
      "GLM models on Z.ai's API, with your API key. A coding plan's key goes in as another endpoint.",
    keyVariable: "ZAI_API_KEY",
    baseUrl: "https://api.z.ai/api/paas/v4",
    modelExample: "glm-5.4",
  },
  {
    id: "openai-compatible",
    name: "Another endpoint",
    description: "Any OpenAI-compatible API, or a model server on your own machine.",
    keyVariable: KEY,
    asksBaseUrl: true,
  },
];

const BASE_URL = "INVINCIBLE_AGENT_BASE_URL";
const MODEL = "INVINCIBLE_AGENT_MODEL";
/** The other models its menu lists, which are its endpoint's. */
const MODELS = "INVINCIBLE_AGENT_MODELS";
const API = "INVINCIBLE_AGENT_PROVIDER";
const KEY_NAME = "INVINCIBLE_AGENT_API_KEY_ENV";
const KEY_FILE = "INVINCIBLE_AGENT_API_KEY_FILE";
// A choice of endpoint sets or clears all of these: a key or setting left from another one would
// win over the new one's.
const ENDPOINT_VARIABLES = [
  BASE_URL,
  ...ENDPOINTS.map(({ keyVariable }) => keyVariable),
  API,
  KEY_NAME,
  KEY_FILE,
];
/** What names its one model, which a list of models takes the place of. */
const ONE_MODEL = [BASE_URL, API, KEY_NAME, KEY_FILE, MODEL, MODELS, PRICE];

const METHODS: ReadonlyArray<ProviderAuthMethod> = ENDPOINTS.map(({ id, name, description }) => ({
  id,
  name,
  description,
  type: "credentials",
}));

/** Whether an agent signs in to one of these endpoints, not by its own methods. */
export const signsInToEndpoint = isInvincibleAgent;

/** Whether this version of the agent takes several models at once. */
export const takesSeveralModels = (version: string | null | undefined) =>
  version != null && compareSemverVersions(version, "0.8.0") >= 0;

/**
 * The endpoints to choose from: first the one it is signed in to, else the one its settings name. One that adds
 * to its models has first the first it has no model of.
 */
export function endpointSignInMethods(
  settings: AcpRegistrySettings,
  environment: NodeJS.ProcessEnv,
  adds = false,
): ReadonlyArray<ProviderAuthMethod> {
  if (adds) {
    const routes = currentRoutes(environment);
    const has = ({ id }: { readonly id: string }) =>
      typeof routes !== "string" &&
      routes.some(({ baseUrl }) => ENDPOINTS.find((each) => each.id === id)?.baseUrl === baseUrl);
    return METHODS.toSorted((a, b) => Number(has(a)) - Number(has(b))).map((method) => ({
      ...method,
      adds: true,
    }));
  }
  const baseUrl = environment[BASE_URL];
  const first = baseUrl
    ? (ENDPOINTS.find((endpoint) => endpoint.baseUrl === baseUrl) ??
      ENDPOINTS.find(({ asksBaseUrl }) => asksBaseUrl))
    : ENDPOINTS.find(({ id }) => id === settings.authMethodId);
  return METHODS.toSorted((a, b) => Number(b.id === first?.id) - Number(a.id === first?.id));
}

/** Its status while a session can't start for want of them. */
export const endpointSignInMessage = (settings: AcpRegistrySettings) =>
  isInvincibleAgent(settings)
    ? "Choose an endpoint in provider settings, then add its API key and a model."
    : undefined;

/** A variable's new value; null removes it. */
export interface VariableChange {
  readonly name: string;
  readonly value: string | null;
  readonly sensitive: boolean;
}

const removed = (name: string): VariableChange => ({ name, value: null, sensitive: false });

/** Its list of models, and the variables that hold their keys. */
const routeVariables = (environment: NodeJS.ProcessEnv) => [
  ROUTES,
  ...(parseAgentRoutes(environment[ROUTES]) ?? []).flatMap(({ keyEnv }) => keyEnv ?? []),
];

/** Signing out: what signing in sets, removed. */
export const endpointSignOut = (environment: NodeJS.ProcessEnv): ReadonlyArray<VariableChange> =>
  [...new Set([...ENDPOINT_VARIABLES, ...routeVariables(environment), MODEL, MODELS, PRICE])].map(
    removed,
  );

const isWebUrl = (value: string) => /^https?:\/\//iu.test(value) && URL.canParse(value);

/** Whether a typed price reads as meant: with decimal commas, "0,15" would make input free, "1,5,2,5" cached input dearer. */
function isLikelyPrice(value: string) {
  const price = parseAgentPrice(value);
  if (price === null) return false;
  const { inputCostPerMillionTokens: input, outputCostPerMillionTokens: output } = price;
  return (input > 0 || output === 0) && (price.cacheReadCostPerMillionTokens ?? 0) <= input;
}

const endpointAt = (baseUrl: string) => ENDPOINTS.find((endpoint) => endpoint.baseUrl === baseUrl);

/**
 * The models it has: its list, else the one its variables name (and any others they list for its endpoint) as the
 * start of one. A string says why there can be no list.
 */
function currentRoutes(environment: NodeJS.ProcessEnv): ReadonlyArray<AgentRoute> | string {
  const routes = parseAgentRoutes(environment[ROUTES]);
  if (routes === null)
    return `Its list of models (${ROUTES}) can't be read. Correct or remove it under its environment variables, then try again.`;
  if (routes.length > 0) return routes;
  const setting = (name: string) => environment[name]?.trim() || undefined;
  const model = setting(MODEL);
  // Where the agent sends a Claude model given no endpoint.
  const baseUrl =
    setting(BASE_URL) ?? (/^claude/iu.test(model ?? "") ? "https://api.anthropic.com" : undefined);
  if (model === undefined || baseUrl === undefined || !isWebUrl(baseUrl)) return [];
  if (setting(KEY_FILE) !== undefined)
    return "It reads its key from a file, which works for one model only. Sign out, then add your models here.";
  const api = setting(API)?.toLowerCase();
  const endpoint = endpointAt(baseUrl);
  // The one the agent would read. A key it finds by the endpoint's host alone, it finds in a list too.
  const keyEnv =
    setting(KEY_NAME) ??
    [KEY, endpoint?.keyVariable].find((name) => name !== undefined && setting(name) !== undefined);
  const shared = {
    baseUrl,
    name: endpoint?.name ?? new URL(baseUrl).host,
    ...(api === "openai" || api === "anthropic" ? { api } : {}),
    ...(keyEnv === undefined ? {} : { keyEnv }),
  };
  const price = setting(PRICE);
  const others = (setting(MODELS) ?? "").split(",").map((each) => each.trim());
  return [
    { ...shared, model, ...(price === undefined ? {} : { price }) },
    ...[...new Set(others)]
      .filter((each) => each !== "" && each !== model)
      .map((each) => ({ ...shared, model: each })),
  ];
}

/** The models an agent of these settings has, by its variables; none for another agent. */
export function endpointRoutes(settings: AcpRegistrySettings, environment: NodeJS.ProcessEnv) {
  const routes = isInvincibleAgent(settings) ? currentRoutes(environment) : [];
  return typeof routes === "string" ? [] : routes;
}

/** `wanted`, or with the first number from 2 that none of `taken` has. */
function untaken(wanted: string, taken: ReadonlyArray<string | undefined>, separator: string) {
  let name = wanted;
  for (let n = 2; taken.includes(name); n += 1) name = `${wanted}${separator}${n}`;
  return name;
}

/** With a model added where its price puts it, else as the strongest; the same model on the same key is changed. */
function withRoute(
  routes: ReadonlyArray<AgentRoute>,
  route: AgentRoute & { readonly name: string },
): ReadonlyArray<AgentRoute> {
  const sameKey = (each: AgentRoute) =>
    each.baseUrl === route.baseUrl && each.keyEnv === route.keyEnv;
  const at = routes.findIndex((each) => sameKey(each) && each.model === route.model);
  if (at !== -1)
    return routes.with(at, { ...routes[at]!, ...route, name: routes[at]!.name ?? route.name });
  const id = untaken(route.model, routes.map(agentRouteId), "-");
  const added = {
    ...route,
    ...(id === route.model ? {} : { id }),
    // One name for one key: a second key at an endpoint is told apart by it.
    name:
      routes.find(sameKey)?.name ??
      untaken(
        route.name,
        routes.map(({ name }) => name),
        " ",
      ),
  };
  const cost = ({ price }: AgentRoute) =>
    price === undefined ? undefined : parseAgentPrice(price)?.outputCostPerMillionTokens;
  const own = cost(added);
  const dearer = own === undefined ? -1 : routes.findIndex((each) => (cost(each) ?? own) > own);
  return dearer === -1 ? [...routes, added] : routes.toSpliced(dearer, 0, added);
}

/** What the answers change, and the key to try at its endpoint. */
interface Answered {
  readonly changes: ReadonlyArray<VariableChange>;
  readonly key: { readonly baseUrl: string; readonly value: string } | null;
}

function endpointForm(
  endpoint: Endpoint,
  environment: NodeJS.ProcessEnv,
  /** The models it has, for a sign-in that adds one. */
  routes: ReadonlyArray<AgentRoute> | null,
) {
  const shares = routes?.some(
    ({ baseUrl, keyEnv }) => baseUrl === endpoint.baseUrl && keyEnv !== undefined,
  );
  const fields = [
    ...(endpoint.asksBaseUrl
      ? [{ name: BASE_URL, label: "Base URL, such as http://localhost:11434/v1", secret: false }]
      : []),
    {
      name: endpoint.keyVariable,
      label: endpoint.asksBaseUrl
        ? "API key (leave empty if it needs none)"
        : shares
          ? `${endpoint.name} API key (leave empty to use the one it has)`
          : `${endpoint.name} API key`,
      secret: true,
    },
    {
      name: MODEL,
      label:
        endpoint.modelExample === undefined ? "Model" : `Model, such as ${endpoint.modelExample}`,
      secret: false,
    },
    {
      name: PRICE,
      label: "$ per 1M tokens in,out,cached (optional)",
      secret: false,
    },
  ];
  const read = (answers: Readonly<Record<string, string>>): Answered | string => {
    const answer = (name: string) => answers[name]?.trim() || null;
    const key = answer(endpoint.keyVariable);
    const model = answer(MODEL);
    const baseUrl = endpoint.asksBaseUrl ? answer(BASE_URL) : (endpoint.baseUrl ?? null);
    if (endpoint.asksBaseUrl && (baseUrl === null || !isWebUrl(baseUrl)))
      return "Enter the endpoint's base URL, starting with http:// or https://.";
    const keyless = endpoint.asksBaseUrl || shares;
    if (key === null && !keyless) return `Enter your ${endpoint.name} API key.`;
    // The agent refuses these at any endpoint as it starts, and could only say so to a terminal.
    if (/^sk-ant-o[ar]t/u.test(key ?? ""))
      return "That is a Claude sign-in token. Enter an API key from the Claude Console.";
    if (/^(?:ya29\.|1\/\/)/u.test(key ?? ""))
      return "That is a Google sign-in token. Enter a Gemini API key from Google AI Studio.";
    if (model === null) return "Enter the model to use.";
    const price = answer(PRICE);
    if (price !== null && !isLikelyPrice(price))
      return "Enter the price as input,output,cached with points for decimals, such as 1.2,4,0.1, or leave it empty.";
    const tried = key === null || baseUrl === null ? null : { baseUrl, value: key };
    if (routes !== null && baseUrl !== null) {
      if (!/^[\w.:/@+-]{1,128}$/u.test(model))
        return "Enter the model's id as its provider writes it, with no spaces.";
      if (routes.length >= MAX_AGENT_ROUTES)
        return `It has ${routes.length} models, the most it takes. Remove one first.`;
      const known = routes.flatMap((route) =>
        route.baseUrl === baseUrl && route.keyEnv !== undefined ? [route.keyEnv] : [],
      );
      const shared =
        key === null ? known[0] : known.find((name) => environment[name]?.trim() === key);
      const keyEnv =
        shared ??
        (key === null
          ? undefined
          : untaken(
              endpoint.keyVariable,
              routes.map((route) => route.keyEnv),
              "_",
            ));
      const next = withRoute(routes, {
        name: endpoint.asksBaseUrl
          ? (endpointAt(baseUrl)?.name ?? new URL(baseUrl).host)
          : endpoint.name,
        model,
        baseUrl,
        ...(keyEnv === undefined ? {} : { keyEnv }),
        ...(price === null ? {} : { price }),
      });
      return {
        key: shared === undefined ? tried : null,
        changes: [
          { name: ROUTES, value: JSON.stringify(next), sensitive: false },
          ...(keyEnv === undefined || shared !== undefined
            ? []
            : [{ name: keyEnv, value: key, sensitive: true }]),
          ...ONE_MODEL.map(removed),
        ],
      };
    }
    const sameEndpoint = environment[BASE_URL] === baseUrl;
    const sameModel = sameEndpoint && environment[MODEL] === model;
    const values = new Map([
      [BASE_URL, baseUrl],
      [endpoint.keyVariable, key],
    ]);
    return {
      key: tried,
      changes: [
        ...[...new Set([...ENDPOINT_VARIABLES, ...routeVariables(environment)])].map((name) => ({
          name,
          value: values.get(name) ?? null,
          sensitive: name === endpoint.keyVariable,
        })),
        { name: MODEL, value: model, sensitive: false },
        ...(sameEndpoint ? [] : [{ name: MODELS, value: null, sensitive: false }]),
        // A new key alone leaves the price as it is.
        ...(sameModel && price === null ? [] : [{ name: PRICE, value: price, sensitive: false }]),
      ],
    };
  };
  return { fields, read };
}

/**
 * Asks for the endpoint's key and model, then has `start` start a session with them. Returns what
 * to save, or undefined when `methodId` isn't one of these endpoints.
 */
export const signInToEndpoint = Effect.fn("InvincibleAgent.signInToEndpoint")(function* <
  R,
>(options: {
  readonly settings: AcpRegistrySettings;
  readonly methodId: string;
  readonly environment: NodeJS.ProcessEnv;
  /** Whether it adds a model to those it has, not take their place. */
  readonly adds: boolean;
  readonly context: ProviderAuthFlowContext;
  readonly refuse: (detail: string) => ProviderSetupError;
  /** Whether an endpoint turns a key down; not one it can't be asked about. */
  readonly refusesKey: (baseUrl: string, key: string) => Effect.Effect<boolean>;
  readonly start: (environment: NodeJS.ProcessEnv) => Effect.Effect<void, ProviderSetupError, R>;
}) {
  const endpoint = isInvincibleAgent(options.settings)
    ? ENDPOINTS.find(({ id }) => id === options.methodId)
    : undefined;
  if (endpoint === undefined) return undefined;
  const routes = options.adds ? currentRoutes(options.environment) : null;
  if (typeof routes === "string") return yield* options.refuse(routes);
  const form = endpointForm(endpoint, options.environment, routes);
  const answered = yield* Deferred.make<ReadonlyArray<VariableChange>>();
  yield* options.context.setInteraction(
    { type: "credentials", id: "endpoint", fields: form.fields },
    (response) => {
      if (response.type !== "credentials") return Effect.void;
      const read = form.read(response.values);
      if (typeof read === "string") return Effect.fail(options.refuse(read));
      const { changes, key } = read;
      // While the form is still there to correct it in: the agent starts with any key, and would fail at its first prompt.
      return (
        key === null ? Effect.succeed(false) : options.refusesKey(key.baseUrl, key.value)
      ).pipe(
        Effect.flatMap((refused) =>
          refused
            ? Effect.fail(
                options.refuse(
                  `${endpoint.asksBaseUrl ? "The endpoint" : endpoint.name} refused this key. Check it and try again.`,
                ),
              )
            : Deferred.succeed(answered, changes),
        ),
        Effect.asVoid,
      );
    },
  );
  const changes = yield* Deferred.await(answered);
  yield* options.context.verifying;
  const environment = { ...options.environment };
  for (const { name, value } of changes) {
    if (value === null) delete environment[name];
    else environment[name] = value;
  }
  yield* options.start(environment);
  return changes;
});

interface PlainVariable {
  readonly name: string;
  readonly value: string;
  readonly sensitive: boolean;
}

/**
 * `variables` with the changes made: a changed one keeps its place, a new one goes last. One the
 * server's own environment sets too can't be removed, or the agent would inherit the server's, such
 * as another endpoint's key: it is left empty.
 */
export function withVariableChanges<Variable extends { readonly name: string }>(
  variables: ReadonlyArray<Variable>,
  requested: ReadonlyArray<VariableChange>,
  serverEnvironment: NodeJS.ProcessEnv,
): ReadonlyArray<Variable | PlainVariable> {
  const changes = requested.map((change) =>
    change.value === null && serverEnvironment[change.name]
      ? { ...change, value: "", sensitive: false }
      : change,
  );
  const byName = new Map(changes.map((change) => [change.name, change]));
  const set = ({ name, value, sensitive }: VariableChange): ReadonlyArray<PlainVariable> =>
    value === null ? [] : [{ name, value, sensitive }];
  const present = new Set(variables.map(({ name }) => name));
  return [
    ...variables.flatMap((variable): ReadonlyArray<Variable | PlainVariable> => {
      const change = byName.get(variable.name);
      return change === undefined ? [variable] : set(change);
    }),
    ...changes.filter(({ name }) => !present.has(name)).flatMap(set),
  ];
}
