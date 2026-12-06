// Run: node --test fork/ultra/zone-drift.test.ts
// A zone's settings against the versioned policy (fork/ultra/zone-policy.json, fork/ultra/zone-drift.py): each key it lists,
// ok or drift with the value the zone has, from its settings.json, its unit's environment and its user's git config; and
// nothing else of them, a secret beside a listed key included. It only reports, unless --strict.
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

const SCRIPT = NodePath.join(import.meta.dirname, "zone-drift.py");
const POLICY = NodePath.join(import.meta.dirname, "zone-policy.json");
const SECRET = "zz-secret";

const POLICY_ZZ = {
  settings: {
    defaultRuntimeMode: "full-access",
    workflowsEnabled: true,
    guestSharingEnabled: false,
    "storageCleanup.logsAfterDays": 14,
    "providerInstances.claude.apiKey": "set",
  },
  unit: { INVAPP_FEATURE_FLAGS: ["secret_providers"], INVAPP_RELAY_TOKEN: "unset" },
  git: { "invapp.pullRequestRepository": ["amiriteorg/*", "wckdboy/*"] },
};

function zone(
  settings: unknown,
  unit = `PATH=/usr/bin LANG=C.UTF-8 INVAPP_FEATURE_FLAGS=secret_providers INVAPP_RELAY_TOKEN=${SECRET}`,
  policy: unknown = POLICY_ZZ,
) {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "inv-drift-"));
  const file = (name: string, text: string) => {
    NodeFS.writeFileSync(NodePath.join(dir, name), text);
    return NodePath.join(dir, name);
  };
  return {
    policy: file("policy.json", JSON.stringify({ zz: policy })),
    settings: file("settings.json", JSON.stringify(settings)),
    gitconfig: file(
      "gitconfig",
      `[invapp]\n\tpullRequestRepository = wckdboy/*\n\tpullRequestRepository = amiriteorg/*\n[user]\n\temail = ${SECRET}@example.com\n`,
    ),
    unit,
    done: () => NodeFS.rmSync(dir, { recursive: true, force: true }),
  };
}

const drift = (
  fixture: ReturnType<typeof zone>,
  ...extra: ReadonlyArray<string>
): NodeChildProcess.SpawnSyncReturns<string> =>
  NodeChildProcess.spawnSync(
    "python3",
    [
      "-I",
      SCRIPT,
      "zz",
      "--policy",
      fixture.policy,
      "--settings",
      fixture.settings,
      "--gitconfig",
      fixture.gitconfig,
      "--unit-environment",
      fixture.unit,
      ...extra,
    ],
    { encoding: "utf8" },
  );

NodeTest.test("says, key by key, where the zone drifts from its policy, and nothing else", () => {
  const fixture = zone({
    defaultRuntimeMode: "full-access",
    workflowsEnabled: false,
    storageCleanup: { logsAfterDays: 14 },
    providerInstances: {
      claude: { apiKey: `${SECRET}-token`, environment: [{ name: "TOKEN", value: SECRET }] },
    },
    threadTitleInstructions: SECRET,
  });
  try {
    const result = drift(fixture);
    NodeAssert.equal(result.stderr, "");
    NodeAssert.equal(result.status, 0);
    NodeAssert.equal(
      result.stdout,
      [
        'ok     settings defaultRuntimeMode = "full-access"',
        "drift  settings workflowsEnabled = false; the policy says true",
        "drift  settings guestSharingEnabled is unset (the server's default); the policy says false",
        "ok     settings storageCleanup.logsAfterDays = 14",
        "ok     settings providerInstances.claude.apiKey is set",
        "ok     unit INVAPP_FEATURE_FLAGS = secret_providers",
        "drift  unit INVAPP_RELAY_TOKEN is set; the policy says unset",
        "ok     git invapp.pullRequestRepository = amiriteorg/*, wckdboy/*",
        "zone zz: 3 of 8 drift from the policy",
        "",
      ].join("\n"),
    );
    NodeAssert.ok(!`${result.stdout}${result.stderr}`.includes(SECRET));
    NodeAssert.equal(drift(fixture, "--strict").status, 1);
  } finally {
    fixture.done();
  }
});

NodeTest.test("under --strict, a zone that matches its policy passes", () => {
  const fixture = zone(
    {
      defaultRuntimeMode: "full-access",
      workflowsEnabled: true,
      guestSharingEnabled: false,
      storageCleanup: { logsAfterDays: 14 },
      providerInstances: { claude: { apiKey: `${SECRET}-token` } },
    },
    "INVAPP_FEATURE_FLAGS=secret_providers",
  );
  try {
    const result = drift(fixture, "--strict");
    NodeAssert.equal(result.status, 0);
    NodeAssert.match(result.stdout, /^zone zz: 0 of 8 drift from the policy$/m);
  } finally {
    fixture.done();
  }
});

NodeTest.test("a key whose name says secret is only ever set or unset, in the policy too", () => {
  const fixture = zone({}, "INVAPP_FEATURE_FLAGS=secret_providers", {
    settings: { "providerInstances.claude.apiKey": `${SECRET}-token` },
  });
  try {
    const result = drift(fixture);
    NodeAssert.equal(result.status, 2);
    NodeAssert.equal(result.stdout, "");
    NodeAssert.match(result.stderr, /names a secret: write "set" or "unset"/);
    NodeAssert.ok(!result.stderr.includes(SECRET));
  } finally {
    fixture.done();
  }
});

NodeTest.test("the shipped policy names only settings the server has", () => {
  const policy = JSON.parse(NodeFS.readFileSync(POLICY, "utf8")) as Record<
    string,
    { readonly settings?: Record<string, unknown> }
  >;
  const schema = NodeFS.readFileSync(
    NodePath.join(import.meta.dirname, "..", "..", "packages/contracts/src/settings.ts"),
    "utf8",
  );
  NodeAssert.ok(Object.keys(policy).length > 0);
  for (const [name, zonePolicy] of Object.entries(policy)) {
    for (const key of Object.keys(zonePolicy.settings ?? {})) {
      const field = key.split(".")[0]!;
      NodeAssert.match(schema, new RegExp(`^  ${field}: `, "m"), `${name}: ${key}`);
    }
  }
});
