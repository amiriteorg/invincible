/**
 * Invincible-Agent's Install, on every screen that installs Claude Code or Codex (FORK.md, 11.): it runs the ACP
 * catalog's own install (npm's pinned version, and Node.js where the computer has none) as one operation clients watch.
 */
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderInstallState } from "@t3tools/contracts/providerSetup";
import * as AcpRegistrySupport from "@t3tools/provider-acp-registry/server/AcpRegistrySupport";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { VendorCliInstallationError } from "../provider/VendorCliInstallation.ts";
import * as ServerSettings from "../serverSettings.ts";
import { AGENT_ID, DRIVER, isInvincibleAgent } from "./builtInAgent.ts";

export { DRIVER, isInvincibleAgent };

const IDLE: ProviderInstallState = {
  driver: DRIVER,
  operationId: null,
  phase: "idle",
  downloadedBytes: 0,
  totalBytes: null,
  version: null,
  installedVersion: null,
  canRemove: false,
  message: null,
};

function outcome(
  exit: Exit.Exit<{ readonly version: string }, AcpRegistrySupport.AcpRegistryError>,
): Partial<ProviderInstallState> {
  if (Exit.isSuccess(exit)) {
    const { version } = exit.value;
    return { phase: "succeeded", version, installedVersion: version, message: null };
  }
  if (Cause.hasInterruptsOnly(exit.cause)) {
    return { phase: "cancelled", message: "Installation cancelled." };
  }
  const error = Cause.findErrorOption(exit.cause);
  return {
    phase: "failed",
    message: Option.isSome(error)
      ? error.value.detail
      : "Could not install Invincible-Agent. This server's log says why.",
  };
}

export const make = Effect.fn("InvincibleAgentInstall.make")(function* () {
  const catalog = yield* AcpRegistrySupport.AcpRegistryCatalog;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const settings = yield* ServerSettings.ServerSettingsService;
  const random = yield* SecureRandom.SecureRandom;
  const scope = yield* Effect.scope;
  const state = yield* SubscriptionRef.make(IDLE);
  const gate = yield* Semaphore.make(1);
  let fiber: Fiber.Fiber<void> | undefined;

  // Listed as installed before the operation ends, so no screen offers Install again in between.
  const refresh = Effect.gen(function* () {
    const { providerInstances } = yield* settings.getSettings;
    for (const [instanceId, instance] of Object.entries(providerInstances)) {
      if (isInvincibleAgent(instance))
        yield* providers.refreshInstance(ProviderInstanceId.make(instanceId));
    }
  }).pipe(Effect.ignore({ log: true }));

  const start = gate.withPermit(
    Effect.gen(function* () {
      const current = yield* SubscriptionRef.get(state);
      if (current.phase === "downloading") return current;
      const running: ProviderInstallState = {
        ...IDLE,
        operationId: yield* random.uuidV4(),
        phase: "downloading",
        message: "Installing. This can take a minute.",
      };
      yield* SubscriptionRef.set(state, running);
      fiber = yield* catalog.prepare({ agentId: AGENT_ID }).pipe(
        Effect.tap(() => refresh),
        Effect.interruptible,
        Effect.onExit((exit) => SubscriptionRef.set(state, { ...running, ...outcome(exit) })),
        Effect.ignoreCause,
        // Only the install is interruptible, so a cancel before it began still ends the operation.
        Effect.forkIn(scope, { uninterruptible: true }),
      );
      return running;
    }).pipe(Effect.uninterruptible),
  );

  const cancel = Effect.fn("InvincibleAgentInstall.cancel")(function* (operationId: string) {
    const current = yield* SubscriptionRef.get(state);
    if (current.operationId !== operationId) {
      return yield* new VendorCliInstallationError({
        driver: DRIVER,
        operation: "cancel",
        detail: "This installation is no longer current. Refresh its status before cancelling.",
      });
    }
    if (fiber && current.phase === "downloading") yield* Fiber.interrupt(fiber);
    return yield* SubscriptionRef.get(state);
  });

  return {
    start,
    cancel,
    changes: SubscriptionRef.changes(state),
    checkForUpdate: Effect.void,
    remove: undefined,
  };
});
