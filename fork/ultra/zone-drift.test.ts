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
    branchNamePrefix: "inv/",
  },
  unit: { INVAPP_FEATURE_FLAGS: ["secret_providers"], INVAPP_RELAY_TOKEN: "unset" },
  git: { "invapp.pullRequestRepository": ["amiriteorg/*", "wckdboy/*"] },
};

function zone(
  settings: unknown,
  unit = `PATH=/usr/bin LANG=C.UTF-8 INVAPP_FEATURE_FLAGS=secret_providers INVAPP_RELAY_TOKEN=${SECRET}`,
  policy: unknown = POLICY_ZZ,
  gitExtra = "",
) {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "inv-drift-"));
  const file = (name: string, text: string) => {
    NodeFS.writeFileSync(NodePath.join(dir, name), text);
    return NodePath.join(dir, name);
  };
  return {
    policy: file("policy.json", JSON.stringify({ zz: policy })),
    settings: file(
      "settings.json",
      typeof settings === "string" ? settings : JSON.stringify(settings),
    ),
    gitconfig: file(
      "gitconfig",
      `[invapp]\n\tpullRequestRepository = wckdboy/*\n\tpullRequestRepository = amiriteorg/*\n${gitExtra}[user]\n\temail = ${SECRET}@example.com\n`,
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
  const fixture = zone(
    {
      defaultRuntimeMode: "full-access",
      workflowsEnabled: false,
      storageCleanup: { logsAfterDays: 14 },
      providerInstances: {
        claude: { apiKey: `${SECRET}-token`, environment: [{ name: "TOKEN", value: SECRET }] },
      },
      threadTitleInstructions: SECRET,
      branchNamePrefix: `${SECRET} prefix with spaces`,
    },
    undefined,
    undefined,
    `\tpullRequestRepository = ${SECRET} not a repository\n`,
  );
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
        'drift  settings branchNamePrefix = a string of 28 characters; the policy says "inv/"',
        "ok     unit INVAPP_FEATURE_FLAGS = secret_providers",
        "drift  unit INVAPP_RELAY_TOKEN is set; the policy says unset",
        "drift  git invapp.pullRequestRepository = amiriteorg/*, wckdboy/*, +1 of another shape; the policy says amiriteorg/*, wckdboy/*",
        "zone zz: 5 of 9 drift from the policy",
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
      branchNamePrefix: "inv/",
    },
    "INVAPP_FEATURE_FLAGS=secret_providers",
  );
  try {
    const result = drift(fixture, "--strict");
    NodeAssert.equal(result.status, 0);
    NodeAssert.match(result.stdout, /^zone zz: 0 of 9 drift from the policy$/m);
  } finally {
    fixture.done();
  }
});

NodeTest.test("reads settings.json as the server does, and never takes 1 for true", () => {
  // A BOM, comments and trailing commas, which the server's fromLenientJson takes.
  const fixture = zone(
    `\uFEFF{\n  // the zone's own\n  "defaultRuntimeMode": "full-access", /* pinned */\n  "workflowsEnabled": 1,\n  "guestSharingEnabled": false,\n  "storageCleanup": { "logsAfterDays": 14, },\n  "providerInstances": { "claude": { "apiKey": "${SECRET}-token" } },\n  "branchNamePrefix": "inv/",\n}\n`,
    "INVAPP_FEATURE_FLAGS=secret_providers",
  );
  try {
    const result = drift(fixture);
    NodeAssert.equal(result.status, 0);
    NodeAssert.match(result.stdout, /^ok     settings defaultRuntimeMode = "full-access"$/m);
    NodeAssert.match(
      result.stdout,
      /^drift  settings workflowsEnabled = 1; the policy says true$/m,
    );
    NodeAssert.match(result.stdout, /^zone zz: 1 of 9 drift from the policy$/m);
  } finally {
    fixture.done();
  }
});

NodeTest.test("reads the git list as the server does: included files, and each value whole", () => {
  const only = (list: ReadonlyArray<string>) => ({
    git: { "invapp.pullRequestRepository": list },
  });
  // An entry kept in a file the global config includes is the server's too.
  const included = zone(
    {},
    undefined,
    only(["acme/*", "amiriteorg/*", "wckdboy/*"]),
    "[include]\n\tpath = included.gitconfig\n",
  );
  // A value with a newline is one entry, as the server reads it with -z, not two that match the policy.
  const split = zone(
    {},
    undefined,
    only(["acme/a", "acme/b", "amiriteorg/*", "wckdboy/*"]),
    '\tpullRequestRepository = "acme/a\\nacme/b"\n',
  );
  try {
    NodeFS.writeFileSync(
      NodePath.join(NodePath.dirname(included.gitconfig), "included.gitconfig"),
      "[invapp]\n\tpullRequestRepository = acme/*\n",
    );
    NodeAssert.match(
      drift(included).stdout,
      /^ok     git invapp\.pullRequestRepository = acme\/\*, amiriteorg\/\*, wckdboy\/\*$/m,
    );
    NodeAssert.match(
      drift(split).stdout,
      /^drift  git invapp\.pullRequestRepository = amiriteorg\/\*, wckdboy\/\*, \+1 of another shape; the policy says acme\/a, acme\/b, amiriteorg\/\*, wckdboy\/\*$/m,
    );
  } finally {
    included.done();
    split.done();
  }
});

NodeTest.test("reads the unit's flags as the server does, split on commas only", () => {
  // Two names a space apart are one name the server doesn't know, which leaves secret providers off.
  const fixture = zone({}, 'INVAPP_FEATURE_FLAGS="secret_providers secret_providers"', {
    unit: { INVAPP_FEATURE_FLAGS: ["secret_providers"] },
  });
  try {
    NodeAssert.match(
      drift(fixture).stdout,
      /^drift  unit INVAPP_FEATURE_FLAGS = \+1 of another shape; the policy says secret_providers$/m,
    );
  } finally {
    fixture.done();
  }
});

NodeTest.test("reads a zone's own settings only as the zone's user", () => {
  const fixture = zone({});
  try {
    const result = NodeChildProcess.spawnSync(
      "python3",
      ["-I", SCRIPT, "zz", "--policy", fixture.policy, "--unit-environment", fixture.unit],
      { encoding: "utf8" },
    );
    NodeAssert.equal(result.status, 2);
    NodeAssert.match(result.stderr, /run as invz-zz/);
    NodeAssert.equal(result.stdout, "");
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

NodeTest.test("holds the machine's managed policy to what the zone's policy says of it", () => {
  const wanted = { value: false, locked: true };
  const fixture = zone({}, undefined, { managed: { "settings.mcpGatewayEnabled": wanted } });
  const managed = NodePath.join(NodePath.dirname(fixture.policy), "managed.json");
  const line = (written?: string) => {
    if (written !== undefined) NodeFS.writeFileSync(managed, written);
    const result = drift(fixture, "--managed-policy", managed);
    NodeAssert.equal(result.stderr, "");
    return result.stdout.split("\n")[0];
  };
  const says = 'the policy says {"value": false, "locked": true}';
  try {
    NodeAssert.equal(line(), `drift  managed settings.mcpGatewayEnabled is unset; ${says}`);
    NodeAssert.equal(
      line(JSON.stringify({ settings: { mcpGatewayEnabled: wanted } })),
      'ok     managed settings.mcpGatewayEnabled = {"value": false, "locked": true}',
    );
    // Not locked, the server leaves the gateway on.
    NodeAssert.equal(
      line(JSON.stringify({ settings: { mcpGatewayEnabled: { value: false, locked: false } } })),
      `drift  managed settings.mcpGatewayEnabled = an object; ${says}`,
    );
    NodeAssert.equal(
      line(`{ "${SECRET}": `),
      `drift  managed settings.mcpGatewayEnabled: the managed policy can't be read; ${says}`,
    );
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
