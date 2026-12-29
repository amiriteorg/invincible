import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { addInvincibleAgent } from "./builtInAgent.ts";

const ID = ProviderInstanceId.make("acpRegistry_invincible_agent");
const OWN = ProviderInstanceId.make("mine");

const services = (providerInstances: ServerSettings["providerInstances"] = {}) =>
  Layer.mergeAll(
    ServerSettingsService.layerTest({ providerInstances }),
    ServerConfig.layerTest(process.cwd(), { prefix: "built-in-agent-" }),
  ).pipe(Layer.provideMerge(NodeServices.layer));

const instances = Effect.gen(function* () {
  const settings = yield* ServerSettingsService;
  return (yield* settings.getSettings).providerInstances;
});

describe("addInvincibleAgent", () => {
  it.effect("adds it once, and leaves it out after the owner removes it", () =>
    Effect.gen(function* () {
      yield* addInvincibleAgent();
      expect((yield* instances)[ID]).toMatchObject({
        driver: "acpRegistry",
        enabled: true,
        config: { agentId: "invincible-agent" },
      });

      const settings = yield* ServerSettingsService;
      yield* settings.updateProviderInstance({ operation: "remove", instanceId: ID });
      yield* addInvincibleAgent();
      expect(yield* instances).not.toHaveProperty(ID);
    }).pipe(Effect.provide(services())),
  );

  it.effect("adds no second one to a server that has it", () =>
    Effect.gen(function* () {
      yield* addInvincibleAgent();
      expect(Object.keys(yield* instances)).toEqual([OWN]);
    }).pipe(
      Effect.provide(
        services({
          [OWN]: {
            driver: ProviderDriverKind.make("acpRegistry"),
            config: { agentId: "invincible-agent" },
          },
        }),
      ),
    ),
  );
});
