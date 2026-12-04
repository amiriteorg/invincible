import { configuredSecretSources } from "@t3tools/client-runtime/secret-request";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  SecretProviderId,
  SecretProviderKind,
  type ManagedPolicySummary,
  type ProviderInstanceConfig,
  type ProviderInstanceEnvironmentVariable,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  keyAgent,
  keyAgents,
  keyDraft,
  keyInstanceMutation,
  keyRows,
  keyRowSummary,
  keySources,
  keySuggestions,
  managedKeyLocks,
  planKeyRemoval,
  planKeySave,
  type KeyDraft,
} from "./agent-keys";

const driver = (kind: string) => ProviderDriverKind.make(kind);
const id = (value: string) => ProviderInstanceId.make(value);
const instances = (value: Record<string, ProviderInstanceConfig>) =>
  value as ServerSettings["providerInstances"];
const personal = SecretProviderId.make("personal");
const team = SecretProviderId.make("team");
const BWS_ID = "0f8e2d4c-1b3a-4c5d-8e9f-0a1b2c3d4e5f";

const providers: ServerSettings["secretProviders"] = {
  [personal]: {
    kind: SecretProviderKind.make("one_password"),
    label: "Personal",
    config: { account: "my.1password.example" },
  },
  [team]: {
    kind: SecretProviderKind.make("bitwarden_secrets_manager"),
    label: "Team",
    config: { accessToken: "••••••" },
  },
};
const sources = configuredSecretSources(providers);

function provider(overrides: Partial<ServerProvider> & Pick<ServerProvider, "instanceId">) {
  return {
    driver: driver(String(overrides.instanceId)),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-04T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    ...overrides,
  } as ServerProvider;
}

// What a client is sent: a stored secret arrives empty and marked redacted.
const storedSecret: ProviderInstanceEnvironmentVariable = {
  name: "OPENAI_API_KEY",
  value: "",
  sensitive: true,
  valueRedacted: true,
};
const plain: ProviderInstanceEnvironmentVariable = {
  name: "OPENAI_BASE_URL",
  value: "https://llm.example.test/v1",
  sensitive: false,
};
const reference: ProviderInstanceEnvironmentVariable = {
  name: "ANTHROPIC_API_KEY",
  value: { provider: personal, reference: "op://Dev/Anthropic/credential" },
  sensitive: true,
};
const environment = [storedSecret, plain, reference];

const save = (draft: KeyDraft, original: string | null, overrides = {}) =>
  planKeySave({ environment, original, draft, sources, locks: undefined, ...overrides });

describe("keyAgents", () => {
  it("lists the server's agents in its order, then configured ones it has not reported", () => {
    const agents = keyAgents({
      providerInstances: instances({
        codex: { driver: driver("codex"), environment: [storedSecret, plain] },
        codex_work: { driver: driver("codex"), displayName: "Work" },
      }),
      providers: [
        provider({ instanceId: id("claudeAgent"), displayName: "Claude" }),
        provider({ instanceId: id("codex"), driver: driver("codex") }),
      ],
    });
    expect(
      agents.map((agent) => [agent.instanceId, agent.name, agent.variableCount, !!agent.instance]),
    ).toEqual([
      ["claudeAgent", "Claude", 0, false],
      ["codex", "Codex", 2, true],
      ["codex_work", "Work", 0, true],
    ]);
  });

  it("finds one agent, and none for an id the server has neither configured nor reported", () => {
    const input = {
      providerInstances: instances({}),
      providers: [provider({ instanceId: id("cursor"), driver: driver("cursor") })],
    };
    expect(keyAgent({ ...input, instanceId: id("cursor") })?.driver).toBe("cursor");
    expect(keyAgent({ ...input, instanceId: id("gone") })).toBeUndefined();
  });
});

describe("keyRows", () => {
  it("never carries a secret's value, only whether one is stored", () => {
    const rows = keyRows(
      [...environment, { name: "EMPTY_SECRET", value: "", sensitive: true }],
      undefined,
    );
    expect(rows.map((row) => row.value)).toEqual([
      { type: "secret", stored: true },
      { type: "plain", value: "https://llm.example.test/v1" },
      { type: "reference", provider: personal, reference: "op://Dev/Anthropic/credential" },
      { type: "secret", stored: false },
    ]);
    expect(JSON.stringify(rows)).not.toContain("valueRedacted");
  });

  it("marks variables a managed policy pins, or all of them when it pins the environment", () => {
    const policy = {
      organization: "Example Org",
      limits: {
        providers: { lockedInstanceFields: { codex: ["environment.OPENAI_BASE_URL"] } },
      },
    } as unknown as ManagedPolicySummary;
    const locks = managedKeyLocks(policy, driver("codex"));
    expect(locks).toMatchObject({ whole: false, reason: "Managed by Example Org." });
    expect(keyRows(environment, locks).map((row) => row.managed)).toEqual([false, true, false]);
    const whole = managedKeyLocks(
      {
        organization: "Example Org",
        limits: { providers: { lockedInstanceFields: { codex: ["environment"] } } },
      } as unknown as ManagedPolicySummary,
      driver("codex"),
    );
    expect(keyRows(environment, whole).every((row) => row.managed)).toBe(true);
    expect(managedKeyLocks(policy, driver("claudeAgent"))).toBeUndefined();
    expect(managedKeyLocks(undefined, driver("codex"))).toBeUndefined();
  });

  it("says what each holds, naming the secret provider by its label", () => {
    const rows = keyRows([...environment, { name: "X", value: "", sensitive: false }], undefined);
    expect(rows.map((row) => keyRowSummary(row, providers))).toEqual([
      "Secret, stored on the server",
      "https://llm.example.test/v1",
      "Personal · op://Dev/Anthropic/credential",
      "Empty",
    ]);
  });
});

describe("keyDraft", () => {
  it("starts a stored secret empty, so its value is never put back on screen", () => {
    expect(keyDraft(keyRows([storedSecret], undefined)[0])).toEqual({
      name: "OPENAI_API_KEY",
      source: "secret",
      value: "",
    });
    expect(keyDraft(keyRows([reference], undefined)[0])).toEqual({
      name: "ANTHROPIC_API_KEY",
      source: personal,
      value: "op://Dev/Anthropic/credential",
    });
    expect(keyDraft(undefined)).toEqual({ name: "", source: "secret", value: "" });
    expect(keyDraft(undefined, { name: "KIRO_API_KEY", sensitive: true })).toEqual({
      name: "KIRO_API_KEY",
      source: "secret",
      value: "",
    });
  });
});

describe("planKeySave", () => {
  it("adds a typed secret as a sensitive variable, trimmed of pasted whitespace", () => {
    const plan = save({ name: " NEW_KEY ", source: "secret", value: " sk-test-not-real \n" }, null);
    expect(plan).toEqual({
      kind: "ok",
      environment: [
        ...environment,
        { name: "NEW_KEY", value: "sk-test-not-real", sensitive: true },
      ],
    });
  });

  it("keeps a stored secret when its value is left empty, by sending it back as redacted", () => {
    expect(save({ name: "OPENAI_API_KEY", source: "secret", value: "" }, "OPENAI_API_KEY")).toEqual(
      { kind: "ok", environment },
    );
  });

  it("replaces a stored secret in place when a new value is typed", () => {
    const plan = save(
      { name: "OPENAI_API_KEY", source: "secret", value: "sk-test-replacement" },
      "OPENAI_API_KEY",
    );
    expect(plan).toEqual({
      kind: "ok",
      environment: [
        { name: "OPENAI_API_KEY", value: "sk-test-replacement", sensitive: true },
        plain,
        reference,
      ],
    });
  });

  it("asks for the value again to rename a stored secret, which the server keeps by name", () => {
    expect(save({ name: "RENAMED", source: "secret", value: "" }, "OPENAI_API_KEY")).toEqual({
      kind: "invalid",
      issues: { value: "Enter the value again to rename a stored secret." },
    });
    expect(
      save({ name: "RENAMED", source: "secret", value: "sk-test-again" }, "OPENAI_API_KEY"),
    ).toMatchObject({ kind: "ok" });
  });

  it("asks for a value for a new secret", () => {
    expect(save({ name: "NEW_KEY", source: "secret", value: "  " }, null)).toEqual({
      kind: "invalid",
      issues: { value: "Enter the secret value." },
    });
  });

  it("saves plain text as written and keeps an empty plain value", () => {
    expect(save({ name: "DEBUG", source: "plain", value: " 1 " }, null)).toMatchObject({
      kind: "ok",
      environment: [...environment, { name: "DEBUG", value: " 1 ", sensitive: false }],
    });
    expect(save({ name: "EMPTY", source: "plain", value: "" }, null)).toMatchObject({
      kind: "ok",
    });
  });

  it("will not swap a stored secret for empty plain text", () => {
    expect(save({ name: "OPENAI_API_KEY", source: "plain", value: "" }, "OPENAI_API_KEY")).toEqual({
      kind: "invalid",
      issues: { value: "Enter a value. Saving it as plain text replaces the stored secret." },
    });
  });

  it("saves a reference in its provider's syntax, 1Password's or Bitwarden's", () => {
    expect(
      save({ name: "GITHUB_TOKEN", source: personal, value: " op://Dev/GitHub/token " }, null),
    ).toMatchObject({
      kind: "ok",
      environment: [
        ...environment,
        {
          name: "GITHUB_TOKEN",
          value: { provider: personal, reference: "op://Dev/GitHub/token" },
          sensitive: true,
        },
      ],
    });
    expect(save({ name: "TEAM_KEY", source: team, value: `bws://${BWS_ID}` }, null)).toMatchObject({
      kind: "ok",
      environment: [
        ...environment,
        {
          name: "TEAM_KEY",
          value: { provider: team, reference: `bws://${BWS_ID}` },
          sensitive: true,
        },
      ],
    });
  });

  it("refuses a reference its provider cannot read, with that provider's words", () => {
    expect(save({ name: "TEAM_KEY", source: team, value: "op://Dev/x/y" }, null)).toEqual({
      kind: "invalid",
      issues: {
        value:
          "Use a Bitwarden Secrets Manager reference like bws://secret-id, with the secret's ID.",
      },
    });
    expect(save({ name: "K", source: personal, value: "" }, null)).toEqual({
      kind: "invalid",
      issues: { value: "Enter a reference, such as op://vault/item/field." },
    });
  });

  it("keeps an unchanged reference whose provider this server no longer offers", () => {
    expect(
      save(
        { name: "ANTHROPIC_API_KEY", source: personal, value: "op://Dev/Anthropic/credential" },
        "ANTHROPIC_API_KEY",
        { sources: [] },
      ),
    ).toEqual({ kind: "ok", environment });
    expect(
      save({ name: "NEW", source: personal, value: "op://a/b/c" }, null, { sources: [] }),
    ).toEqual({
      kind: "invalid",
      issues: { value: "This secret provider is not available on this server." },
    });
  });

  it("checks the name: its form, a duplicate, and a name a policy pins", () => {
    const value = "sk-test-not-real";
    expect(save({ name: "", source: "secret", value }, null)).toEqual({
      kind: "invalid",
      issues: { name: "Enter a name." },
    });
    expect(save({ name: "1BAD-NAME", source: "secret", value }, null)).toEqual({
      kind: "invalid",
      issues: {
        name: "Use letters, digits and underscores, up to 128, not starting with a digit.",
      },
    });
    expect(save({ name: "OPENAI_BASE_URL", source: "secret", value }, null)).toEqual({
      kind: "invalid",
      issues: { name: "This agent already has a variable with this name." },
    });
    expect(
      save({ name: "PINNED", source: "secret", value }, null, {
        locks: { names: new Set(["PINNED"]), whole: false, reason: "Managed by Example Org." },
      }),
    ).toEqual({ kind: "invalid", issues: { name: "Managed by Example Org." } });
    expect(
      save({ name: "ANY", source: "secret", value }, null, {
        locks: { names: new Set<string>(), whole: true, reason: "Managed by Example Org." },
      }),
    ).toEqual({ kind: "invalid", issues: { name: "Managed by Example Org." } });
  });

  it("reports every field that blocks a save at once", () => {
    expect(save({ name: "", source: "secret", value: "" }, null)).toEqual({
      kind: "invalid",
      issues: { name: "Enter a name.", value: "Enter the secret value." },
    });
  });
});

describe("planKeyRemoval and keyInstanceMutation", () => {
  it("removes one variable and upserts the agent with the rest", () => {
    const agent = keyAgent({
      providerInstances: instances({
        codex: { driver: driver("codex"), displayName: "Codex", environment },
      }),
      providers: [],
      instanceId: id("codex"),
    })!;
    expect(keyInstanceMutation(agent, planKeyRemoval(environment, "OPENAI_BASE_URL"))).toEqual({
      operation: "upsert",
      instanceId: "codex",
      instance: {
        driver: "codex",
        displayName: "Codex",
        environment: [storedSecret, reference],
      },
    });
  });

  it("drops the environment key once the last variable goes, and writes a default slot whole", () => {
    const agent = keyAgent({
      providerInstances: instances({}),
      providers: [provider({ instanceId: id("codex"), driver: driver("codex") })],
      instanceId: id("codex"),
    })!;
    expect(keyInstanceMutation(agent, [])).toEqual({
      operation: "upsert",
      instanceId: "codex",
      instance: { driver: "codex" },
    });
  });
});

describe("keySources", () => {
  const settings = { secretProviders: providers } as ServerSettings;
  it("offers 1Password and Bitwarden providers where the server takes references", () => {
    expect(
      keySources({
        featureFlags: { secretProviders: true },
        secretReferences: true,
        settings,
      }).map((source) => source.id),
    ).toEqual([personal, team]);
  });

  it("offers none where secret providers are off or the server would drop a reference", () => {
    expect(keySources({ featureFlags: {}, secretReferences: true, settings })).toEqual([]);
    expect(keySources({ featureFlags: { secretProviders: true }, settings })).toEqual([]);
  });
});

describe("keySuggestions", () => {
  it("offers the driver's own variables that are not set yet", () => {
    expect(keySuggestions(driver("kiro"), [])).toEqual([
      { name: "KIRO_API_KEY", label: "Kiro API key", sensitive: true },
    ]);
    expect(
      keySuggestions(driver("kiro"), [{ name: "KIRO_API_KEY", value: "", sensitive: true }]),
    ).toEqual([]);
    expect(keySuggestions(driver("codex"), [])).toEqual([]);
  });
});
