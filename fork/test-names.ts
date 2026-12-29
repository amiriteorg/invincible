// Puts the fork's names where upstream's tests name a default the fork's source names otherwise (FORK.md), as a test file
// is loaded: file by file, name by name, nothing else. A Vite plugin in the configs tests run under, never in a build;
// fork/test-names.test.ts fails a rule that no longer meets its file.

import { DESKTOP_ID, DISPLAY_NAME, PRODUCT } from "./ids.ts";

type Rule = readonly [from: string | RegExp, to: string];

const HOME: ReadonlyArray<Rule> = [[/(?<=["'`/])\.t3(?=["'`/])/g, ".invincible-app"]];
const PROFILE: ReadonlyArray<Rule> = [
  ["t3code-v2", "invincible-app"],
  [/(?<=\/)t3code-dev(?=["'`/])/g, "invincible-app-dev"],
];
const PARTITIONS: ReadonlyArray<Rule> = [
  ["persist:t3code-preview-", "persist:invapp-preview-"],
  ["t3code-preview-ephemeral-", "invapp-preview-ephemeral-"],
];
/**
 * The desktop app's name, where it is the current one's: not "T3 Code (Alpha)" or "(Dev)", the names of old profiles. The
 * name Electron is given, which its Keychain item is named after, is PRODUCT; the one windows, menus and About show,
 * its stage in brackets, is DISPLAY_NAME.
 */
const DESKTOP_NAME: ReadonlyArray<Rule> = [
  [/T3 Code(?= \$\{stage\}|[ ](?:Beta|Nightly|Dev)["'`])/g, PRODUCT],
];
const DESKTOP_SHOWN_NAME: ReadonlyArray<Rule> = [
  [/T3 Code(?= \(\$\{stage\}\)| \((?:Beta|Nightly)\))/g, DISPLAY_NAME],
];
const COMMAND: ReadonlyArray<Rule> = [
  [/(?<=["'`/])t3(?=["'`]|\.cmd\b|\.exe\b)/g, "invapp"],
  ["]t3\\.cmd$/", "]invapp\\.cmd$/"],
];
/**
 * The WSL runtime's own binary keeps upstream's `t3`: only the command the app puts on PATH is the fork's. Runs before
 * COMMAND, spelling the runtime's name so that COMMAND passes it by; the path is the same.
 */
const WSL_RUNTIME: ReadonlyArray<Rule> = [
  ['path.join(runtimes, id, "t3")', 'path.join(runtimes, id, "t" + "3")'],
  ['"sha256-new", "t3")', '"sha256-new", "t" + "3")'],
];
const COOKIES: ReadonlyArray<Rule> = [
  ["t3_dev_session", "invapp_dev_session"],
  ["t3_session", "invapp_session"],
];
/** The dev runner's ports, and what it reckons from them (a base and an offset of 834). */
const DEV_PORTS: ReadonlyArray<Rule> = [
  [/\b13_?773\b/g, "17480"],
  [/\b13774\b/g, "17481"],
  [/\b14_607\b/g, "18_314"],
];
/** The dev runner's own home is the user's (~/.invincible-app); a worktree's dev home (`<worktree>/.t3`) is upstream's. */
const DEV_HOME: ReadonlyArray<Rule> = [
  ['path.join(home, ".t3"', 'path.join(home, ".invincible-app"'],
  ['"/home/user/.t3"', '"/home/user/.invincible-app"'],
  ['homeFor("~/.t3")', 'homeFor("~/.invincible-app")'],
  ['homeFor("~/.t3/")', 'homeFor("~/.invincible-app/")'],
  ['homeFor("/home/dev/.t3/")', 'homeFor("/home/dev/.invincible-app/")'],
];
const SERVER_PORT: ReadonlyArray<Rule> = [[/\b3773\b/g, "7480"]];
const UNIT: ReadonlyArray<Rule> = [
  [/com\.t3tools\.t3code(?=\.service\b)/g, "sh.invincible.desk"],
  [/(?<![\w-])t3code(?=(?:-task)?\.(?:service|xml)\b)/g, "invincible-app"],
];
const SOCKET: ReadonlyArray<Rule> = [
  [/(?<=[/\\])t3code-(?=\d|\$\{)/g, "invapp-"],
  ["t3code-app-", "invapp-desk-"],
];
const POLICY: ReadonlyArray<Rule> = [
  ["/etc/t3code/policy.json", "/etc/invincible-app/policy.json"],
  ["Application Support/T3Code/policy.json", "Application Support/InvincibleApp/policy.json"],
  ["Program Files\\\\T3Code\\\\policy.json", "Program Files\\\\InvincibleApp\\\\policy.json"],
  ["Managed Preferences/com.t3tools.t3code.plist", "Managed Preferences/sh.invincible.desk.plist"],
  ["Policies\\\\T3Tools\\\\T3Code", "Policies\\\\Invincible\\\\App"],
];
/** Only the name a new worktree has until it gets its own: a branch named after a title starts with the user's setting. */
const BRANCHES: ReadonlyArray<Rule> = [[/(?<=["'`])t3(?=\/[0-9a-f]{8}["'`])/g, "inv"]];
/** The desktop app's bundle id, which its updater's own folder is named after. */
const UPDATER: ReadonlyArray<Rule> = [["com.t3tools.t3code.ShipIt", `${DESKTOP_ID}.ShipIt`]];
/** The palette's search of a thread's branch, by the prefix and its flat form (`t3-<hex>`). */
const PALETTE: ReadonlyArray<Rule> = [
  [/(?<=["'`])t3(?=[/-])/g, "inv"],
  ['Search("t3", flat', 'Search("inv", flat'],
  ['Search("t3 connect", flat', 'Search("inv connect", flat'],
  ['"connect t3-abcd', '"connect inv-abcd'],
];

/**
 * Agents' update checks are off until the user turns them on (`FORK_PROVIDER_UPDATE_CHECKS`): the default itself, and
 * tests of what the checks do, which get the user's switch turned on where they relied on upstream's default.
 */
const UPDATE_CHECKS: ReadonlyArray<Rule> = [
  [
    "expect(compact.settings.enableProviderUpdateChecks).toBe(true);",
    "expect(compact.settings.enableProviderUpdateChecks).toBe(false);",
  ],
  [
    "ServerSettings.layerTest(input.settings ?? {})",
    "ServerSettings.layerTest(input.settings ?? { enableProviderUpdateChecks: true })",
  ],
  [
    "Layer.provideMerge(ServerSettings.layerTest()),",
    "Layer.provideMerge(ServerSettings.layerTest({ enableProviderUpdateChecks: true })),",
  ],
  [
    "Settings.ServerSettingsService.layerTest(),",
    "Settings.ServerSettingsService.layerTest({ enableProviderUpdateChecks: true }),",
  ],
  [
    "Settings.ServerSettingsService.layerTest({ autoUpdateProviders: true }),",
    "Settings.ServerSettingsService.layerTest({ autoUpdateProviders: true, enableProviderUpdateChecks: true }),",
  ],
];

/**
 * Usage data is off until the user turns it on (`FORK_USAGE_DATA_BY_DEFAULT`): the default itself, and tests of what is
 * sent, which get the user's choice of Minimal where they relied on upstream's default.
 */
const USAGE_DATA: ReadonlyArray<Rule> = [
  [
    '// No file is a first run.\n      assert.equal(yield* savedTier, "minimal");',
    '// No file is a first run.\n      assert.equal(yield* savedTier, "off");',
  ],
  [
    "ServerSettings.layerTest(settings),",
    'ServerSettings.layerTest({ telemetryTier: "minimal", ...settings }),',
  ],
  // Tracing to the relay follows it, so what else turns that off is tested with usage data on.
  [
    /(isRelayTracingEnabled\((?:\{\}|\{ DO_NOT_TRACK: "0?" \}))\)/g,
    '$1, { configuredTier: "minimal" })',
  ],
  [
    /(?<=assert\.isTrue\(\n\s*OtelEnvironment\.isRelayTracingEnabled\()(\{[^{}]*\})\)/g,
    '$1, { configuredTier: "minimal" })',
  ],
  ['tierOf({}), ["minimal", null]', 'tierOf({}), ["off", null]'],
];
/** What the server and the desktop app answer about that tracing, likewise with usage data on. */
const RELAY_TRACING: ReadonlyArray<Rule> = [
  [/(allowedFor\(\{[^{}]*\}, undefined)\)/g, '$1, "minimal")'],
  [/((?:relayTelemetryEnabled|after)\()\{\}/g, '$1{ T3CODE_TELEMETRY_ENABLED: "true" }'],
];

/** Agents send no feedback until the user turns it on (`FORK_AGENT_FEEDBACK`): the test turns it on where it relied on that. */
const AGENT_FEEDBACK: ReadonlyArray<Rule> = [
  [
    'expect((yield* settings.getSettings).agentFeedback.mode).toBe("on-request");',
    'yield* settings.updateSettings({ agentFeedback: { mode: "on-request" } });',
  ],
  // An explicit choice that isn't the default.
  ['agentFeedback: { mode: "off" as const }', 'agentFeedback: { mode: "on-request" as const }'],
  [
    '["environment", "Off", true],\n      ["built-in", "When I ask", false]',
    '["environment", "When I ask", true],\n      ["built-in", "Off", false]',
  ],
];

/** A chat's link draws the globe, not Google's icon of its host (`FORK_LINK_FAVICONS`): no image, before or after. */
const LINK_FAVICONS: ReadonlyArray<Rule> = [
  ["toEqual([expectedExampleFaviconUrl]);", "toEqual([]);"],
  [
    'expect(container.querySelectorAll("img")).toHaveLength(1);',
    'expect(container.querySelectorAll("img")).toHaveLength(0);',
  ],
];

/** The names, by what decides them in the source. */
export const GROUPS = {
  HOME,
  PROFILE,
  PARTITIONS,
  DESKTOP_NAME,
  DESKTOP_SHOWN_NAME,
  COMMAND,
  WSL_RUNTIME,
  COOKIES,
  DEV_PORTS,
  SERVER_PORT,
  UNIT,
  SOCKET,
  POLICY,
  BRANCHES,
  UPDATER,
  PALETTE,
  DEV_HOME,
  UPDATE_CHECKS,
  LINK_FAVICONS,
  AGENT_FEEDBACK,
  USAGE_DATA,
  RELAY_TRACING,
};

/** Each test file, and the names in it that are the fork's in the source (the groups below). */
export const NAMES: Readonly<Record<string, ReadonlyArray<keyof typeof GROUPS>>> = {
  "apps/desktop/src/app/DesktopAppIdentity.test.ts": [
    "PROFILE",
    "DESKTOP_NAME",
    "DESKTOP_SHOWN_NAME",
  ],
  "apps/desktop/src/app/DesktopClerk.test.ts": ["PROFILE"],
  "apps/desktop/src/app/DesktopCliCommand.test.ts": ["HOME", "WSL_RUNTIME", "COMMAND"],
  "apps/desktop/src/app/DesktopEnvironment.test.ts": ["HOME"],
  "apps/desktop/src/app/DesktopLinuxUrlHandler.test.ts": ["DESKTOP_SHOWN_NAME"],
  "apps/desktop/src/app/DesktopPreReadyPlatform.test.ts": ["DESKTOP_SHOWN_NAME"],
  "apps/desktop/src/app/DesktopUserData.test.ts": ["PROFILE"],
  "apps/desktop/src/ipc/methods/window.test.ts": ["RELAY_TRACING"],
  "apps/desktop/src/preview/BrowserSession.test.ts": ["PARTITIONS"],
  "apps/desktop/src/updates/DesktopUpdates.test.ts": ["UPDATER"],
  "apps/desktop/src/window/DesktopWindow.test.ts": ["PARTITIONS"],
  "apps/desktop/src/wsl/DesktopWslEnvironment.test.ts": ["HOME"],
  "packages/shared/src/desktopAppControl.test.ts": ["SOCKET"],
  "packages/shared/src/managedPolicyFile.test.ts": ["HOME"],
  "packages/shared/src/otelEnvironment.test.ts": ["USAGE_DATA"],
  "packages/shared/src/paletteSearch.test.ts": ["PALETTE"],
  "scripts/dev-runner.test.ts": ["DEV_HOME", "DEV_PORTS"],
  "apps/server/src/auth/EnvironmentAuth.test.ts": ["COOKIES"],
  "apps/server/src/auth/EnvironmentAuthPolicy.test.ts": ["COOKIES"],
  "apps/server/src/auth/http.test.ts": ["COOKIES"],
  "apps/server/src/auth/utils.test.ts": ["COOKIES"],
  "apps/server/src/cli/app.test.ts": ["HOME"],
  "apps/server/src/cli/config.test.ts": ["SERVER_PORT"],
  "apps/server/src/cloud/bootService.test.ts": ["HOME", "UNIT"],
  "apps/server/src/cloud/relayTracing.test.ts": ["RELAY_TRACING"],
  "apps/server/src/cloud/selfUpdate.test.ts": ["UNIT"],
  "apps/server/src/device/sshDeviceScript.test.ts": ["HOME"],
  "apps/server/src/entrypoint.test.ts": ["UNIT"],
  "apps/server/src/mcp/McpHttpServer.test.ts": ["AGENT_FEEDBACK"],
  "apps/server/src/orchestration-v2/ThreadLaunchService.test.ts": ["BRANCHES"],
  "apps/server/src/policy/policyTemplates.test.ts": ["POLICY"],
  "apps/server/src/serverRuntimeState.test.ts": ["HOME", "UNIT"],
  "apps/server/src/serverSettings.test.ts": ["USAGE_DATA"],
  "apps/server/src/telemetry/AnalyticsService.test.ts": ["USAGE_DATA"],
  "packages/contracts/src/server.test.ts": ["UPDATE_CHECKS"],
  "apps/server/src/provider/ModelManifest.test.ts": ["UPDATE_CHECKS"],
  "apps/server/src/provider/Drivers/AntigravityDriver.test.ts": ["UPDATE_CHECKS"],
  "apps/server/src/provider/Drivers/CodexDriver.test.ts": ["UPDATE_CHECKS"],
  "apps/server/src/provider/providerMaintenanceRunner.test.ts": ["UPDATE_CHECKS"],
  "apps/web/src/components/ChatMarkdown.browser.test.tsx": ["LINK_FAVICONS"],
  "apps/web/src/components/settings/SettingInheritance.test.ts": ["AGENT_FEEDBACK"],
};

/** Which of NAMES a file is, wherever the checkout lies, and its rules. */
function rulesFor(id: string): ReadonlyArray<Rule> | undefined {
  const file = id.split("?")[0]!.replaceAll("\\", "/");
  for (const [name, groups] of Object.entries(NAMES))
    if (file.endsWith(`/${name}`)) return groups.flatMap((group) => GROUPS[group]);
  return undefined;
}

export function testNames(text: string, rules: ReadonlyArray<Rule>): string {
  return rules.reduce(
    (out, [from, to]) =>
      typeof from === "string" ? out.replaceAll(from, to) : out.replace(from, to),
    text,
  );
}

export function testNamesPlugin() {
  return {
    name: "invincible:test-names",
    enforce: "pre" as const,
    // Tests only: a build never sees it.
    apply: "serve" as const,
    transform(code: string, id: string) {
      const rules = rulesFor(id);
      if (rules === undefined) return null;
      const out = testNames(code, rules);
      return out === code ? null : { code: out, map: null };
    },
  };
}
