import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  ProviderInstanceId,
  type ProviderInstanceConfig,
} from "@t3tools/contracts/providerInstance";
import type { ProviderAuthState } from "@t3tools/contracts/providerSetup";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import { AcpRegistrySettings } from "../settings.ts";
import * as AcpRegistrySupport from "./AcpRegistrySupport.ts";
import { AcpRegistryDriver } from "./driver.ts";
import { INVINCIBLE_AGENT_ID } from "./invincibleAgent.ts";

const decodeSettings = Schema.decodeSync(AcpRegistrySettings);

// Answers a session it lacks a variable for as Invincible-Agent 0.7.0 does, and any with the model
// "refused" as it does settings it can't use. It offers two models, as a check of one that offers a
// single model waits 5 seconds for more. With a list of models, which 0.8.0 takes, it offers those.
const agentSource = (version: string) => `
import { createInterface } from "node:readline";
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\\n");
const { INVINCIBLE_AGENT_MODEL: model, INVINCIBLE_AGENT_BASE_URL: url, INVINCIBLE_AGENT_ROUTES: list } = process.env;
const routes = list ? JSON.parse(list).map(({ id, model }) => ({ value: id ?? model, name: model })) : null;
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method } = JSON.parse(line);
  if (id === undefined) return;
  if (method === "initialize") {
    const authMethods = [{ id: "environment", name: "Environment variables", type: "agent" }];
    send({ id, result: { protocolVersion: 1, agentCapabilities: {}, authMethods, agentInfo: { name: "invincible-agent", version: "${version}" } } });
  } else if (method === "session/new" && routes) {
    send({ id, result: { sessionId: "s", configOptions: [
      { id: "model", name: "Model", category: "model", type: "select", currentValue: "auto", options: [{ value: "auto", name: "Smart routing" }, ...routes] },
    ] } });
    send({ method: "session/update", params: { sessionId: "s", update: { sessionUpdate: "available_commands_update", availableCommands: [] } } });
  } else if (method === "session/new") {
    if (!model || model === "refused" || !url) {
      send({ id, error: { code: -32000, message: "Authentication required: it isn't set up." } });
      return;
    }
    send({ id, result: { sessionId: "s", configOptions: [
      { id: "model", name: "Model", category: "model", type: "select", currentValue: model, options: [{ value: model, name: model }, { value: "another", name: "another" }] },
    ] } });
    send({ method: "session/update", params: { sessionId: "s", update: { sessionUpdate: "available_commands_update", availableCommands: [] } } });
  } else send({ id, result: {} });
});
`;

const driverLayer = AcpRegistrySupport.layerFromHost.pipe(
  Layer.provideMerge(TestProviderHost.layer({ runBackgroundWork: false })),
  Layer.provideMerge(
    Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request) =>
        Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            new Response(null, {
              status: request.headers.authorization === "Bearer wrong-key" ? 401 : 503,
            }),
          ),
        ),
      ),
    ),
  ),
  Layer.provideMerge(IdAllocator.layer),
  Layer.provideMerge(McpProviderSessions.layer),
  Layer.provideMerge(
    Layer.succeed(
      ProviderEventLoggers.ProviderEventLoggers,
      ProviderEventLoggers.NoOpProviderEventLoggers,
    ),
  ),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

/** An Invincible-Agent whose saved variables start as given, and the instances its server builds. */
const makeAgent = Effect.fnUntraced(function* (
  id: string,
  saved: NonNullable<ProviderInstanceConfig["environment"]>,
  serverEnvironment: NodeJS.ProcessEnv = {},
  version = "0.7.0",
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const agentPath = path.join(yield* fileSystem.makeTempDirectoryScoped(), "agent.mjs");
  yield* fileSystem.writeFileString(agentPath, `#!${process.execPath}\n${agentSource(version)}`);
  yield* fileSystem.chmod(agentPath, 0o755);
  const config = decodeSettings({ agentId: INVINCIBLE_AGENT_ID, commandPath: agentPath });
  const host = yield* ProviderHost.ProviderHost;
  const instanceId = ProviderInstanceId.make(id);
  let instance: ProviderInstanceConfig = {
    driver: AcpRegistryDriver.driverKind,
    environment: saved,
    config,
  };
  const build = Effect.suspend(() =>
    AcpRegistryDriver.create({
      instanceId,
      displayName: "Invincible-Agent",
      enabled: true,
      // The server hands a saved secret back marked as one it withholds from clients.
      environment: (instance.environment ?? []).flatMap((variable) =>
        typeof variable.value === "string"
          ? [
              {
                ...variable,
                value: variable.value,
                ...(variable.sensitive ? { valueRedacted: true } : {}),
              },
            ]
          : [],
      ),
      config,
    }),
  ).pipe(
    Effect.provideService(HostProcess.Environment, { ...process.env, ...serverEnvironment }),
    Effect.provideService(ProviderHost.ProviderHost, {
      ...host,
      settings: {
        ...host.settings,
        updateInstance: (_id, update) =>
          Effect.sync(() => {
            instance = update(instance);
          }),
      },
    }),
  );
  return { instanceId, build, saved: () => instance.environment };
});

type Agent = Effect.Success<ReturnType<typeof makeAgent>>;
type Instance = Effect.Success<Agent["build"]>;

const authState = (instance: Instance, matches: (state: ProviderAuthState) => boolean) =>
  instance
    .auth!.subscribe("owner")
    .pipe(Stream.filter(matches), Stream.runHead, Effect.map(Option.getOrThrow));

/** Opens the method's form; the function it returns sends the answers. */
const openForm = Effect.fnUntraced(function* (agent: Agent, instance: Instance, methodId: string) {
  yield* authState(instance, ({ methods }) => (methods?.length ?? 0) > 0);
  yield* instance.auth!.start("owner", Effect.void, methodId);
  const { interaction, flowId } = yield* authState(instance, ({ phase }) => phase === "waiting");
  if (interaction?.type !== "credentials") throw new Error("No form was shown.");
  return {
    fields: interaction.fields,
    send: (values: Record<string, string>) =>
      instance.auth!.respond!("owner", {
        instanceId: agent.instanceId,
        flowId: flowId!,
        interactionId: interaction.id,
        response: { type: "credentials", values },
      }),
  };
});

/** The first status a check gives the agent that `matches`. */
const checked = Effect.fnUntraced(function* (
  instance: Instance,
  matches: (provider: ServerProvider) => boolean,
) {
  const found = yield* instance.snapshot.streamChanges.pipe(
    Stream.filter(matches),
    Stream.runHead,
    Effect.forkScoped({ startImmediately: true }),
  );
  yield* instance.snapshot.refresh;
  return Option.getOrThrow(yield* Fiber.join(found));
});

it.layer(driverLayer, { excludeTestServices: true })("Invincible-Agent's sign-in", (it) => {
  it.effect("asks for an endpoint's key and a model, and saves them once the agent starts", () =>
    Effect.gen(function* () {
      const kept = { name: "NODE_OPTIONS", value: "--max-old-space-size=512", sensitive: false };
      const agent = yield* makeAgent("invincible_deepseek", [
        // Another endpoint's: its key would win over the DeepSeek one.
        { name: "INVINCIBLE_AGENT_API_KEY", value: "another-endpoint", sensitive: true },
        { name: "INVINCIBLE_AGENT_MODELS", value: "another-model", sensitive: false },
        kept,
      ]);
      const instance = yield* agent.build;
      expect(yield* checked(instance, ({ auth }) => auth.status !== "unknown")).toMatchObject({
        installed: true,
        setup: { canAuthenticate: true },
        auth: { status: "unauthenticated" },
        message: "Choose an endpoint in provider settings, then add its API key and a model.",
      });
      const { methods } = yield* authState(instance, (state) => (state.methods?.length ?? 0) > 0);
      expect(methods?.map(({ id }) => id)).toEqual([
        "deepseek",
        "anthropic",
        "gemini",
        "openrouter",
        "kimi",
        "zai",
        "openai-compatible",
      ]);

      const form = yield* openForm(agent, instance, "deepseek");
      expect(form.fields).toEqual([
        { name: "DEEPSEEK_API_KEY", label: "DeepSeek API key", secret: true },
        { name: "INVINCIBLE_AGENT_MODEL", label: "Model, such as deepseek-flash", secret: false },
        {
          name: "INVINCIBLE_AGENT_PRICE",
          label: "$ per 1M tokens in,out,cached (optional)",
          secret: false,
        },
      ]);
      const incomplete = yield* Effect.flip(form.send({ DEEPSEEK_API_KEY: "a-key" }));
      expect(incomplete.detail).toBe("Enter the model to use.");
      yield* form.send({ DEEPSEEK_API_KEY: " a-key ", INVINCIBLE_AGENT_MODEL: "deepseek-flash" });
      yield* authState(instance, ({ phase }) => phase === "succeeded");
      expect(agent.saved()).toEqual([
        kept,
        { name: "INVINCIBLE_AGENT_BASE_URL", value: "https://api.deepseek.com", sensitive: false },
        { name: "DEEPSEEK_API_KEY", value: "a-key", sensitive: true },
        { name: "INVINCIBLE_AGENT_MODEL", value: "deepseek-flash", sensitive: false },
      ]);

      // The server builds it anew with what was saved.
      const replacement = yield* agent.build;
      const ready = yield* checked(replacement, ({ models }) =>
        models.some(({ slug }) => slug === "deepseek-flash"),
      );
      expect(ready.auth.status).toBe("authenticated");
    }),
  );

  it.effect("keeps the server's own key for another endpoint from the agent", () =>
    Effect.gen(function* () {
      const agent = yield* makeAgent("invincible_inherits", [], {
        INVINCIBLE_AGENT_API_KEY: "the-server's",
      });
      const instance = yield* agent.build;
      const form = yield* openForm(agent, instance, "deepseek");
      yield* form.send({ DEEPSEEK_API_KEY: "a-key", INVINCIBLE_AGENT_MODEL: "deepseek-flash" });
      yield* authState(instance, ({ phase }) => phase === "succeeded");
      expect(agent.saved()).toContainEqual({
        name: "INVINCIBLE_AGENT_API_KEY",
        value: "",
        sensitive: false,
      });
    }),
  );

  it.effect("takes the model's price, and keeps it until the model changes", () =>
    Effect.gen(function* () {
      const agent = yield* makeAgent("invincible_priced", []);
      const signIn = Effect.fnUntraced(function* (answers: Record<string, string>) {
        const instance = yield* agent.build;
        const form = yield* openForm(agent, instance, "deepseek");
        const send = (more: Record<string, string>) =>
          form.send({ DEEPSEEK_API_KEY: "a-key", ...answers, ...more });
        for (const price of ["free", "0.15", "0.15,", "-1,2", "0,15", "0,15,0,6", "1,5,2,5"]) {
          const refused = yield* Effect.flip(send({ INVINCIBLE_AGENT_PRICE: price }));
          expect(refused.detail).toBe(
            "Enter the price as input,output,cached with points for decimals, such as 1.2,4,0.1, or leave it empty.",
          );
        }
        yield* send({});
        yield* authState(instance, ({ phase }) => phase === "succeeded");
        return agent.saved()?.find(({ name }) => name === "INVINCIBLE_AGENT_PRICE")?.value;
      });
      const one = { INVINCIBLE_AGENT_MODEL: "one" };
      expect(yield* signIn({ ...one, INVINCIBLE_AGENT_PRICE: "1,2,0.1" })).toBe("1,2,0.1");
      expect(yield* signIn({ ...one, DEEPSEEK_API_KEY: "a-new-key" })).toBe("1,2,0.1");
      expect(yield* signIn({ INVINCIBLE_AGENT_MODEL: "two" })).toBeUndefined();
    }),
  );

  it.effect("signs one agent out, by itself", () =>
    Effect.gen(function* () {
      const kept = { name: "NODE_OPTIONS", value: "--max-old-space-size=512", sensitive: false };
      const agent = yield* makeAgent("invincible_leaving", [kept]);
      const instance = yield* agent.build;
      const form = yield* openForm(agent, instance, "deepseek");
      yield* form.send({ DEEPSEEK_API_KEY: "a-key", INVINCIBLE_AGENT_MODEL: "deepseek-flash" });
      yield* authState(instance, ({ phase }) => phase === "succeeded");

      const signedIn = yield* agent.build;
      const ready = yield* checked(signedIn, ({ auth }) => auth.status === "authenticated");
      expect(ready.auth.canLogout).toBe(true);
      const other = yield* (yield* makeAgent("invincible_other", [])).build;
      expect(other.auth!.credentialBinding).not.toEqual(signedIn.auth!.credentialBinding);
      yield* signedIn.auth!.logout!(Effect.void);
      expect(agent.saved()).toEqual([kept]);
      yield* checked(yield* agent.build, ({ auth }) => auth.status === "unauthenticated");
    }),
  );

  it.effect("saves nothing the agent can't start with", () =>
    Effect.gen(function* () {
      const agent = yield* makeAgent("invincible_refused", []);
      const instance = yield* agent.build;
      const form = yield* openForm(agent, instance, "openai-compatible");
      const send = (key: string, model: string) =>
        form.send({
          INVINCIBLE_AGENT_BASE_URL: "http://localhost:11434/v1",
          INVINCIBLE_AGENT_API_KEY: key,
          INVINCIBLE_AGENT_MODEL: model,
        });
      expect((yield* Effect.flip(send("sk-ant-oat01-x", "a-model"))).detail).toBe(
        "That is a Claude sign-in token. Enter an API key from the Claude Console.",
      );
      expect((yield* Effect.flip(send("ya29.x", "a-model"))).detail).toBe(
        "That is a Google sign-in token. Enter a Gemini API key from Google AI Studio.",
      );
      yield* send("a-key", "refused");
      const failed = yield* authState(instance, ({ phase }) => phase === "failed");
      expect(failed.message).toBe(
        "The agent could not start with these settings. Authentication required: it isn't set up.",
      );
      expect(agent.saved()).toEqual([]);
    }),
  );

  it.effect("takes any endpoint, with a key or without", () =>
    Effect.gen(function* () {
      const agent = yield* makeAgent("invincible_endpoint", []);
      const instance = yield* agent.build;
      const form = yield* openForm(agent, instance, "openai-compatible");
      const model = { INVINCIBLE_AGENT_MODEL: "local-model" };
      const wrong = yield* Effect.flip(
        form.send({ ...model, INVINCIBLE_AGENT_BASE_URL: "localhost:11434" }),
      );
      expect(wrong.detail).toBe(
        "Enter the endpoint's base URL, starting with http:// or https://.",
      );
      yield* form.send({ ...model, INVINCIBLE_AGENT_BASE_URL: "http://localhost:11434/v1" });
      yield* authState(instance, ({ phase }) => phase === "succeeded");
      expect(agent.saved()).toEqual([
        { name: "INVINCIBLE_AGENT_BASE_URL", value: "http://localhost:11434/v1", sensitive: false },
        { name: "INVINCIBLE_AGENT_MODEL", value: "local-model", sensitive: false },
      ]);

      // Clients show the first: the one in use.
      const signedIn = yield* agent.build;
      const { methods } = yield* authState(signedIn, (state) => (state.methods?.length ?? 0) > 0);
      expect(methods?.map(({ id }) => id)).toEqual([
        "openai-compatible",
        "deepseek",
        "anthropic",
        "gemini",
        "openrouter",
        "kimi",
        "zai",
      ]);
    }),
  );

  it.effect("adds each sign-in's model to those it has, on a version that takes several", () =>
    Effect.gen(function* () {
      const kept = { name: "NODE_OPTIONS", value: "--max-old-space-size=512", sensitive: false };
      const agent = yield* makeAgent(
        "invincible_several",
        [
          kept,
          {
            name: "INVINCIBLE_AGENT_BASE_URL",
            value: "https://api.deepseek.com",
            sensitive: false,
          },
          { name: "DEEPSEEK_API_KEY", value: "a-key", sensitive: true },
          { name: "INVINCIBLE_AGENT_MODEL", value: "flash", sensitive: false },
          { name: "INVINCIBLE_AGENT_MODELS", value: "flash, reasoner", sensitive: false },
          { name: "INVINCIBLE_AGENT_PRICE", value: "1,2", sensitive: false },
        ],
        {},
        "0.8.0",
      );
      const add = Effect.fnUntraced(function* (methodId: string, answers: Record<string, string>) {
        const instance = yield* agent.build;
        yield* (yield* openForm(agent, instance, methodId)).send(answers);
        yield* authState(instance, ({ phase }) => phase === "succeeded");
      });
      const saved = () => {
        const variables = new Map(agent.saved()?.map(({ name, value }) => [name, value]));
        const { INVINCIBLE_AGENT_ROUTES: routes, ...others } = Object.fromEntries(variables);
        return { routes: JSON.parse(String(routes)) as unknown, others };
      };

      const instance = yield* agent.build;
      const { methods } = yield* authState(instance, (state) => (state.methods?.length ?? 0) > 0);
      // An endpoint it has no model of is the likelier one to add.
      expect(methods?.map(({ id, adds }) => [id, adds])).toEqual([
        ["anthropic", true],
        ["gemini", true],
        ["openrouter", true],
        ["kimi", true],
        ["zai", true],
        ["openai-compatible", true],
        ["deepseek", true],
      ]);
      const form = yield* openForm(agent, instance, "openai-compatible");
      const wrong = {
        INVINCIBLE_AGENT_BASE_URL: "https://models.example/v1",
        INVINCIBLE_AGENT_API_KEY: "wrong-key",
        INVINCIBLE_AGENT_MODEL: "strong",
        INVINCIBLE_AGENT_PRICE: "10,20",
      };
      expect((yield* Effect.flip(form.send(wrong))).detail).toBe(
        "The endpoint refused this key. Check it and try again.",
      );
      yield* form.send({ ...wrong, INVINCIBLE_AGENT_API_KEY: "b-key" });
      yield* authState(instance, ({ phase }) => phase === "succeeded");
      const deepseek = {
        baseUrl: "https://api.deepseek.com",
        name: "DeepSeek",
        keyEnv: "DEEPSEEK_API_KEY",
      };
      const [flash, reasoner] = [
        { ...deepseek, model: "flash", price: "1,2" },
        { ...deepseek, model: "reasoner" },
      ];
      const strong = {
        name: "models.example",
        model: "strong",
        baseUrl: "https://models.example/v1",
        keyEnv: "INVINCIBLE_AGENT_API_KEY",
        price: "10,20",
      };
      expect(saved()).toEqual({
        routes: [flash, reasoner, strong],
        others: {
          NODE_OPTIONS: kept.value,
          DEEPSEEK_API_KEY: "a-key",
          INVINCIBLE_AGENT_API_KEY: "b-key",
        },
      });

      // A second key for a model it has, and another model on a key it has, dearer than one and cheaper than the other.
      yield* add("deepseek", { DEEPSEEK_API_KEY: "c-key", INVINCIBLE_AGENT_MODEL: "flash" });
      yield* add("deepseek", { INVINCIBLE_AGENT_MODEL: "pro", INVINCIBLE_AGENT_PRICE: "3,6" });
      const second = {
        ...deepseek,
        id: "flash-2",
        model: "flash",
        name: "DeepSeek 2",
        keyEnv: "DEEPSEEK_API_KEY_2",
      };
      expect(saved()).toEqual({
        routes: [flash, reasoner, { ...deepseek, model: "pro", price: "3,6" }, strong, second],
        others: {
          NODE_OPTIONS: kept.value,
          DEEPSEEK_API_KEY: "a-key",
          INVINCIBLE_AGENT_API_KEY: "b-key",
          DEEPSEEK_API_KEY_2: "c-key",
        },
      });

      const signedIn = yield* agent.build;
      const ready = yield* checked(signedIn, ({ models }) => models.length > 2);
      expect(ready.auth.status).toBe("authenticated");
      expect(ready.models.map(({ slug, subProvider }) => [slug, subProvider])).toEqual([
        ["auto", undefined],
        ["flash", "DeepSeek"],
        ["reasoner", "DeepSeek"],
        ["pro", "DeepSeek"],
        ["strong", "models.example"],
        ["flash-2", "DeepSeek 2"],
      ]);
      yield* signedIn.auth!.logout!(Effect.void);
      expect(agent.saved()).toEqual([kept]);
    }),
  );
});
