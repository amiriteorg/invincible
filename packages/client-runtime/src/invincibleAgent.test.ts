import {
  ProviderDriverKind,
  type ProviderInstanceConfig,
} from "@t3tools/contracts/providerInstance";
import type { ProviderAuthState, ProviderInstallState } from "@t3tools/contracts/providerSetup";
import type { ServerProvider } from "@t3tools/contracts/server";
import { describe, expect, it } from "@effect/vitest";

import { agentModels, moveAgentModel, withAgentModels } from "./invincibleAgent.ts";
import { providerInstallStep, providerRuntimeState } from "./providerInstall.ts";
import { canManageProviderAccount } from "./providerInstanceSettings.ts";
import { providerAccountStatus } from "./providerSignIn.ts";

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

describe("Invincible-Agent before its install", () => {
  // As a server reports it, with the fields of an ACP agent that is still being checked.
  const provider = {
    driver: "acpRegistry",
    displayName: "Invincible-Agent",
    enabled: true,
    installed: false,
    checkedAt: "before",
    status: "warning",
    auth: { status: "unknown", canLogout: true },
    setup: { canInstall: true, canAuthenticate: true },
  } as ServerProvider;
  const idle = {
    phase: "idle",
    totalBytes: null,
    downloadedBytes: 0,
    installedVersion: null,
    message: null,
  } as ProviderInstallState;
  const format = new Intl.NumberFormat("en");
  const step = (installation: ProviderInstallState) =>
    providerInstallStep(provider, installation, "Mac mini", "before", format);

  it("offers it in Settings, on the phone and on the web", () => {
    expect(canManageProviderAccount(provider)).toBe(true);
    expect(step(idle)).toMatchObject({ kind: "offer", note: "Installs on Mac mini." });
    expect(
      providerRuntimeState(
        provider,
        idle,
        { name: "Invincible-Agent", enabled: true, customBinary: false, managedRuntime: false },
        format,
      ),
    ).toMatchObject({
      status: "Not installed.",
      install: { label: "Install Invincible-Agent", isUpdate: false },
    });
  });

  it("goes by its own name, and never sends anyone outside the app to sign in", () => {
    expect(step({ ...idle, phase: "verifying" })).toMatchObject({
      kind: "running",
      status: "Checking Invincible-Agent.",
    });
    // The server knows no sign-in methods until the agent is there.
    const auth = { phase: "idle", methods: [] } as unknown as ProviderAuthState;
    const status = (checking: boolean) =>
      providerAccountStatus(provider, auth, { discovering: false, checking });
    expect(status(false)).toBe("Install Invincible-Agent to sign in.");
    expect(status(true)).toBe("Checking Invincible-Agent…");
  });
});
