/**
 * Invincible-Agent's sign-in (FORK.md, 11.): choose an endpoint, then give its API key and a model.
 * The agent reads all three from its environment, so they are saved as this instance's own
 * variables, once a session starts with them. It lists its endpoints itself in ACP's `env_var`
 * methods, but ACP v1 readers drop those methods' variables, so they are named here.
 */
import { AGENT_PRICE_VARIABLE as PRICE, parseAgentPrice } from "@t3tools/contracts/agentPrice";
import type { ProviderAuthMethod, ProviderSetupError } from "@t3tools/contracts/providerSetup";
import type { ProviderAuthFlowContext } from "@t3tools/provider-core/server/providerAuthFlow";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";

import type { AcpRegistrySettings } from "../settings.ts";
import { isInvincibleAgent } from "./invincibleAgent.ts";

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
  {
    id: "openai-compatible",
    name: "Another endpoint",
    description: "Any OpenAI-compatible API, or a model server on your own machine.",
    keyVariable: "INVINCIBLE_AGENT_API_KEY",
    asksBaseUrl: true,
  },
];

const BASE_URL = "INVINCIBLE_AGENT_BASE_URL";
const MODEL = "INVINCIBLE_AGENT_MODEL";
/** The other models its menu lists, which are its endpoint's. */
const MODELS = "INVINCIBLE_AGENT_MODELS";
// A choice of endpoint sets or clears all of these: a key or setting left from another one would
// win over the new one's.
const ENDPOINT_VARIABLES = [
  BASE_URL,
  ...ENDPOINTS.map(({ keyVariable }) => keyVariable),
  "INVINCIBLE_AGENT_PROVIDER",
  "INVINCIBLE_AGENT_API_KEY_ENV",
  "INVINCIBLE_AGENT_API_KEY_FILE",
];

const METHODS: ReadonlyArray<ProviderAuthMethod> = ENDPOINTS.map(({ id, name, description }) => ({
  id,
  name,
  description,
  type: "credentials",
}));

/** Whether an agent signs in to one of these endpoints, not by its own methods. */
export const signsInToEndpoint = isInvincibleAgent;

/** The endpoints to choose from: first the one it is signed in to, else the one its settings name. */
export function endpointSignInMethods(
  settings: AcpRegistrySettings,
  environment: NodeJS.ProcessEnv,
): ReadonlyArray<ProviderAuthMethod> {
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

/** Signing out: what signing in sets, removed. */
export const ENDPOINT_SIGN_OUT: ReadonlyArray<VariableChange> = [
  ...ENDPOINT_VARIABLES,
  MODEL,
  MODELS,
  PRICE,
].map((name) => ({ name, value: null, sensitive: false }));

const isWebUrl = (value: string) => /^https?:\/\//iu.test(value) && URL.canParse(value);

/** Whether a typed price reads as meant: with decimal commas, "0,15" would make input free, "1,5,2,5" cached input dearer. */
function isLikelyPrice(value: string) {
  const price = parseAgentPrice(value);
  if (price === null) return false;
  const { inputCostPerMillionTokens: input, outputCostPerMillionTokens: output } = price;
  return (input > 0 || output === 0) && (price.cacheReadCostPerMillionTokens ?? 0) <= input;
}

function endpointForm(endpoint: Endpoint) {
  const fields = [
    ...(endpoint.asksBaseUrl
      ? [{ name: BASE_URL, label: "Base URL, such as http://localhost:11434/v1", secret: false }]
      : []),
    {
      name: endpoint.keyVariable,
      label: endpoint.asksBaseUrl
        ? "API key (leave empty if it needs none)"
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
  /** What the answers change, or what is wrong with them. */
  const read = (
    answers: Readonly<Record<string, string>>,
    environment: NodeJS.ProcessEnv,
  ): ReadonlyArray<VariableChange> | string => {
    const answer = (name: string) => answers[name]?.trim() || null;
    const key = answer(endpoint.keyVariable);
    const model = answer(MODEL);
    const baseUrl = endpoint.asksBaseUrl ? answer(BASE_URL) : (endpoint.baseUrl ?? null);
    if (endpoint.asksBaseUrl && (baseUrl === null || !isWebUrl(baseUrl)))
      return "Enter the endpoint's base URL, starting with http:// or https://.";
    if (key === null && !endpoint.asksBaseUrl) return `Enter your ${endpoint.name} API key.`;
    // The agent refuses these at any endpoint as it starts, and could only say so to a terminal.
    if (/^sk-ant-o[ar]t/u.test(key ?? ""))
      return "That is a Claude sign-in token. Enter an API key from the Claude Console.";
    if (/^(?:ya29\.|1\/\/)/u.test(key ?? ""))
      return "That is a Google sign-in token. Enter a Gemini API key from Google AI Studio.";
    if (model === null) return "Enter the model to use.";
    const price = answer(PRICE);
    if (price !== null && !isLikelyPrice(price))
      return "Enter the price as input,output,cached with points for decimals, such as 1.2,4,0.1, or leave it empty.";
    const sameEndpoint = environment[BASE_URL] === baseUrl;
    const sameModel = sameEndpoint && environment[MODEL] === model;
    const values = new Map([
      [BASE_URL, baseUrl],
      [endpoint.keyVariable, key],
    ]);
    return [
      ...ENDPOINT_VARIABLES.map((name) => ({
        name,
        value: values.get(name) ?? null,
        sensitive: name === endpoint.keyVariable,
      })),
      { name: MODEL, value: model, sensitive: false },
      ...(sameEndpoint ? [] : [{ name: MODELS, value: null, sensitive: false }]),
      // A new key alone leaves the price as it is.
      ...(sameModel && price === null ? [] : [{ name: PRICE, value: price, sensitive: false }]),
    ];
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
  readonly context: ProviderAuthFlowContext;
  readonly refuse: (detail: string) => ProviderSetupError;
  readonly start: (environment: NodeJS.ProcessEnv) => Effect.Effect<void, ProviderSetupError, R>;
}) {
  const endpoint = isInvincibleAgent(options.settings)
    ? ENDPOINTS.find(({ id }) => id === options.methodId)
    : undefined;
  if (endpoint === undefined) return undefined;
  const form = endpointForm(endpoint);
  const answered = yield* Deferred.make<ReadonlyArray<VariableChange>>();
  yield* options.context.setInteraction(
    { type: "credentials", id: "endpoint", fields: form.fields },
    (response) => {
      if (response.type !== "credentials") return Effect.void;
      const changes = form.read(response.values, options.environment);
      return typeof changes === "string"
        ? Effect.fail(options.refuse(changes))
        : Deferred.succeed(answered, changes).pipe(Effect.asVoid);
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
