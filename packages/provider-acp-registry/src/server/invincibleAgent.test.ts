import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  ProviderDriverKind,
  ProviderInstanceId,
} from "@t3tools/contracts";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import { AcpRegistrySettings } from "../settings.ts";
import * as AcpRegistrySupport from "./AcpRegistrySupport.ts";
import {
  INVINCIBLE_AGENT_ID,
  INVINCIBLE_AGENT_INTEGRITY,
  INVINCIBLE_AGENT_VERSION,
} from "./invincibleAgent.ts";

// Invincible-Agent as a server's catalog offers it beside the ACP Registry's agents: built through
// layerFromHost, as the server builds it, with a stand-in npm that "installs" the version it is
// asked for, records the tarball's integrity as npm does, and whose CLI prints that version.

const decodeSettings = Schema.decodeSync(AcpRegistrySettings);
const REGISTRY = JSON.stringify({
  version: "1.0.0",
  agents: [
    {
      id: "example-agent",
      name: "Example Agent",
      version: "1.2.3",
      description: "ACP Registry test agent",
      distribution: { npx: { package: "@example/acp@1.2.3" } },
    },
  ],
});
/** A tarball's integrity as the stand-in registry and npm give it: the pin's is the source's. */
const integrityOf = (version: string) =>
  version === INVINCIBLE_AGENT_VERSION
    ? INVINCIBLE_AGENT_INTEGRITY
    : `sha512-${Buffer.from(`fake tarball ${version}`).toString("base64")}`;
const FAKE_NPM = `#!/bin/sh
printf '%s\\n' "$*" >> "$FAKE_NPM_LOG"
env > "$FAKE_NPM_LOG.env"
[ "$1" = install ] || exit 64
prefix= previous= spec=
for arg in "$@"; do [ "$previous" = --prefix ] && prefix=$arg; previous=$arg; spec=$arg; done
[ -n "$prefix" ] || exit 64
case "$spec" in invincible-agent@*) version=\${spec#invincible-agent@} ;; *) exit 64 ;; esac
if [ -n "$FAKE_NPM_FAIL" ]; then printf 'npm error %s\\n' "$FAKE_NPM_FAIL" >&2; exit 1; fi
eval "integrity=\\\${FAKE_IA_INTEGRITY:-\\\${FAKE_IA_INTEGRITY_$(printf %s "$version" | tr . _)}}"
built=\${FAKE_IA_VERSION:-$version}
root="$prefix/node_modules/invincible-agent"
mkdir -p "$root/dist"
printf '{"name":"invincible-agent","version":"%s"}\\n' "$built" > "$root/package.json"
printf 'process.stdout.write("%s\\\\n");\\n' "$built" > "$root/dist/cli.js"
printf '{"lockfileVersion":3,"packages":{"node_modules/invincible-agent":{"version":"%s","integrity":"%s"}}}\\n' "$built" "$integrity" > "$prefix/node_modules/.package-lock.json"
`;

const settings = (input: Partial<AcpRegistrySettings> = {}) =>
  decodeSettings({ agentId: INVINCIBLE_AGENT_ID, ...input });

const makeToolchain = Effect.fn("invincibleAgent.test.makeToolchain")(function* (
  extra: NodeJS.ProcessEnv = {},
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-invincible-agent-" });
  const bin = path.join(root, "bin");
  const log = path.join(root, "npm.log");
  yield* fileSystem.makeDirectory(bin, { recursive: true });
  yield* fileSystem.writeFileString(path.join(bin, "npm"), FAKE_NPM);
  yield* fileSystem.chmod(path.join(bin, "npm"), 0o755);
  yield* fileSystem.writeFileString(log, "");
  // A PATH with node and nothing else: no npm, whatever the host has.
  const nodeOnly = path.join(root, "node-only");
  yield* fileSystem.makeDirectory(nodeOnly, { recursive: true });
  yield* fileSystem.symlink(process.execPath, path.join(nodeOnly, "node"));
  // The stand-in npm runs on the real host, beside its node; a model the developer's shell exports isn't the test's.
  const host = { ...HostProcess.Environment.defaultValue() };
  delete host.INVINCIBLE_AGENT_MODEL;
  return {
    log,
    nodeOnly,
    npmCalls: fileSystem
      .readFileString(log)
      .pipe(Effect.map((text) => text.split("\n").filter((line) => line.length > 0))),
    environment: {
      ...host,
      PATH: `${bin}:${host.PATH ?? ""}`,
      FAKE_NPM_LOG: log,
      ...Object.fromEntries(
        [INVINCIBLE_AGENT_VERSION, "0.3.0", "0.4.0"].map((version) => [
          `FAKE_IA_INTEGRITY_${version.replaceAll(".", "_")}`,
          integrityOf(version),
        ]),
      ),
      ...extra,
    } satisfies NodeJS.ProcessEnv,
  };
});

function catalogLayer(
  environment: NodeJS.ProcessEnv,
  registry: () => Response = () => new Response(REGISTRY),
) {
  const platform = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
  return AcpRegistrySupport.layerFromHost.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        platform,
        TestProviderHost.layer().pipe(Layer.provide(platform)),
        Layer.succeed(HostProcess.Platform, "linux"),
        Layer.succeed(HostProcess.Architecture, "x64"),
        Layer.succeed(HostProcess.LinuxLibc, "gnu"),
        Layer.succeed(HostProcess.Environment, environment),
        Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make((request) =>
            Effect.succeed(HttpClientResponse.fromWeb(request, registry())),
          ),
        ),
      ),
    ),
  );
}

const agentDirectory = Effect.gen(function* () {
  const { paths } = yield* ProviderHost.ProviderHost;
  const path = yield* Path.Path;
  return path.join(paths.baseDir, "tools", INVINCIBLE_AGENT_ID);
});

describe("Invincible-Agent in a server's agent catalog", () => {
  it.effect("is listed first at its pinned version, also while the registry is down", () =>
    Effect.gen(function* () {
      const toolchain = yield* makeToolchain();
      yield* Effect.gen(function* () {
        const catalog = yield* AcpRegistrySupport.AcpRegistryCatalog;
        const all = yield* catalog.search({ query: "" });
        expect(all.agents.map((agent) => agent.id)).toEqual([INVINCIBLE_AGENT_ID, "example-agent"]);
        expect(all.agents[0]).toMatchObject({
          name: "Invincible-Agent",
          version: INVINCIBLE_AGENT_VERSION,
          distribution: "npx",
          license: "Apache-2.0",
          repository: "https://github.com/amiriteorg/invincible-agent",
        });
        const other = yield* catalog.search({ query: "example" });
        expect(other.agents.map((agent) => agent.id)).toEqual(["example-agent"]);
      }).pipe(Effect.provide(catalogLayer(toolchain.environment)));

      yield* Effect.gen(function* () {
        const catalog = yield* AcpRegistrySupport.AcpRegistryCatalog;
        const found = yield* catalog.search({ query: "invincible" });
        expect(found.agents.map((agent) => agent.id)).toEqual([INVINCIBLE_AGENT_ID]);
      }).pipe(
        Effect.provide(
          catalogLayer(toolchain.environment, () => new Response("down", { status: 503 })),
        ),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "installs the pinned npm version once, and starts it in ACP with its agent's variables",
    () =>
      Effect.gen(function* () {
        const toolchain = yield* makeToolchain();
        // An agent's variables as the server resolves them: its key from the secret store.
        const agentEnvironment = {
          ...toolchain.environment,
          INVINCIBLE_AGENT_MODEL: "deepseek-flash",
          INVINCIBLE_AGENT_BASE_URL: "https://api.deepseek.com",
          DEEPSEEK_API_KEY: "test-fake-key-not-real",
        };
        yield* Effect.gen(function* () {
          const catalog = yield* AcpRegistrySupport.AcpRegistryCatalog;
          const path = yield* Path.Path;
          const directory = yield* agentDirectory;

          expect(yield* catalog.prepare({ agentId: INVINCIBLE_AGENT_ID })).toEqual({
            agentId: INVINCIBLE_AGENT_ID,
            version: INVINCIBLE_AGENT_VERSION,
            distribution: "npx",
            prepared: true,
          });
          yield* catalog.prepare({ agentId: INVINCIBLE_AGENT_ID });
          const calls = yield* toolchain.npmCalls;
          expect(calls).toHaveLength(1);
          // A published package carries its build: no script runs, and no git is fetched.
          expect(calls[0]).toMatch(
            new RegExp(
              `^install --ignore-scripts --no-audit --no-fund --prefix \\S+ invincible-agent@${INVINCIBLE_AGENT_VERSION.replaceAll(".", "\\.")}$`,
              "u",
            ),
          );

          expect(yield* catalog.inspect(settings(), agentEnvironment)).toMatchObject({
            status: "ready",
            agentId: INVINCIBLE_AGENT_ID,
            version: INVINCIBLE_AGENT_VERSION,
            distribution: "npx",
          });
          const resolved = yield* catalog
            .resolve(settings(), "/workspace", agentEnvironment)
            .pipe(Effect.scoped);
          const cli = path.join(
            directory,
            INVINCIBLE_AGENT_VERSION,
            "node_modules",
            "invincible-agent",
            "dist",
            "cli.js",
          );
          expect(resolved.distribution).toBe("npx");
          expect(path.basename(resolved.spawn.command)).toBe("node");
          expect(resolved.spawn.args).toEqual([cli, "acp"]);
          expect(resolved.spawn.cwd).toBe("/workspace");
          expect(resolved.spawn.env).toMatchObject({
            INVINCIBLE_AGENT_MODEL: "deepseek-flash",
            DEEPSEEK_API_KEY: "test-fake-key-not-real",
          });
          expect(yield* toolchain.npmCalls).toHaveLength(1);
        }).pipe(Effect.provide(catalogLayer(toolchain.environment)));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("builds with the server's environment, never its agent's secrets", () =>
    Effect.gen(function* () {
      const toolchain = yield* makeToolchain();
      const agentEnvironment = {
        ...toolchain.environment,
        INVINCIBLE_AGENT_MODEL: "deepseek-flash",
        DEEPSEEK_API_KEY: "test-fake-key-not-real",
      };
      yield* Effect.gen(function* () {
        const catalog = yield* AcpRegistrySupport.AcpRegistryCatalog;
        const fileSystem = yield* FileSystem.FileSystem;
        // Started before anything installed it, so the start builds it: npm runs every package's
        // install scripts, which must not see the agent's keys.
        const resolved = yield* catalog
          .resolve(settings(), "/workspace", agentEnvironment)
          .pipe(Effect.scoped);
        expect(resolved.spawn.env?.DEEPSEEK_API_KEY).toBe("test-fake-key-not-real");
        expect(yield* toolchain.npmCalls).toHaveLength(1);
        const seen = yield* fileSystem.readFileString(`${toolchain.log}.env`);
        expect(seen).toContain("FAKE_NPM_LOG=");
        expect(seen).not.toContain("test-fake-key-not-real");
      }).pipe(Effect.provide(catalogLayer(toolchain.environment)));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("takes a newly pinned version at the agent's next start", () =>
    Effect.gen(function* () {
      const toolchain = yield* makeToolchain({ INVINCIBLE_AGENT_MODEL: "deepseek-flash" });
      yield* Effect.gen(function* () {
        const catalog = yield* AcpRegistrySupport.AcpRegistryCatalog;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const directory = yield* agentDirectory;
        // What a release before this one installed: a commit npm built from git.
        const previous = path.join(directory, "0".repeat(40));
        yield* fileSystem.makeDirectory(previous, { recursive: true });
        yield* fileSystem.writeFileString(path.join(previous, "installed.json"), "{}");

        expect(yield* catalog.inspect(settings())).toMatchObject({
          status: "ready",
          version: INVINCIBLE_AGENT_VERSION,
        });
        const resolved = yield* catalog.resolve(settings(), "/workspace").pipe(Effect.scoped);
        expect(resolved.spawn.args[0]).toBe(
          path.join(
            directory,
            INVINCIBLE_AGENT_VERSION,
            "node_modules",
            "invincible-agent",
            "dist",
            "cli.js",
          ),
        );
        expect(yield* toolchain.npmCalls).toHaveLength(1);
      }).pipe(Effect.provide(catalogLayer(toolchain.environment)));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("asks for a model, and for npm while the server has none to build it with", () =>
    Effect.gen(function* () {
      const toolchain = yield* makeToolchain();
      const serverWithoutNpm = { ...toolchain.environment, PATH: toolchain.nodeOnly };
      yield* Effect.gen(function* () {
        const catalog = yield* AcpRegistrySupport.AcpRegistryCatalog;
        const unconfigured = yield* Effect.flip(catalog.inspect(settings()));
        expect(unconfigured.reason).toBe("agent_not_configured");
        expect(unconfigured.detail).toContain("INVINCIBLE_AGENT_MODEL");
        const unstarted = yield* Effect.flip(
          catalog.resolve(settings(), "/workspace").pipe(Effect.scoped),
        );
        expect(unstarted.reason).toBe("agent_not_configured");

        const configured = { ...serverWithoutNpm, INVINCIBLE_AGENT_MODEL: "m" };
        expect(yield* catalog.inspect(settings(), configured)).toMatchObject({
          status: "missing_runner",
          agentId: INVINCIBLE_AGENT_ID,
          runner: "npm",
        });
        expect(yield* toolchain.npmCalls).toHaveLength(0);
      }).pipe(Effect.provide(catalogLayer(serverWithoutNpm)));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("is ready on a server with npm, though its agent's PATH holds node alone", () =>
    Effect.gen(function* () {
      const toolchain = yield* makeToolchain();
      // The server builds it (with its own variables) and the agent only runs node.
      const agentEnvironment = {
        ...toolchain.environment,
        PATH: toolchain.nodeOnly,
        INVINCIBLE_AGENT_MODEL: "deepseek-flash",
      };
      yield* Effect.gen(function* () {
        const catalog = yield* AcpRegistrySupport.AcpRegistryCatalog;
        const path = yield* Path.Path;
        expect(yield* catalog.inspect(settings(), agentEnvironment)).toMatchObject({
          status: "ready",
          version: INVINCIBLE_AGENT_VERSION,
        });
        const resolved = yield* catalog
          .resolve(settings(), "/workspace", agentEnvironment)
          .pipe(Effect.scoped);
        expect(resolved.spawn.command).toBe(path.join(toolchain.nodeOnly, "node"));
        expect(yield* toolchain.npmCalls).toHaveLength(1);
      }).pipe(Effect.provide(catalogLayer(toolchain.environment)));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect.each([
    {
      name: "a build of another version",
      extra: { FAKE_IA_VERSION: "9.9.9" },
      says: `9.9.9, not invincible-agent ${INVINCIBLE_AGENT_VERSION}`,
    },
    {
      name: "a tarball other than the pinned one",
      extra: { FAKE_IA_INTEGRITY: "sha512-c29tZXRoaW5nIGVsc2U=" },
      says: "sha512-c29tZXRoaW5nIGVsc2U=",
    },
    { name: "a failed npm", extra: { FAKE_NPM_FAIL: "ETARGET" }, says: "ETARGET" },
  ])("refuses $name and leaves nothing installed", ({ extra, says }) =>
    Effect.gen(function* () {
      const toolchain = yield* makeToolchain(extra);
      yield* Effect.gen(function* () {
        const catalog = yield* AcpRegistrySupport.AcpRegistryCatalog;
        const fileSystem = yield* FileSystem.FileSystem;
        const directory = yield* agentDirectory;
        const failure = yield* Effect.flip(catalog.prepare({ agentId: INVINCIBLE_AGENT_ID }));
        expect(failure.reason).toBe("install_failed");
        expect(failure.detail).toContain(says);
        expect(yield* fileSystem.readDirectory(directory)).toEqual([]);
      }).pipe(Effect.provide(catalogLayer(toolchain.environment)));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("is removed only when no agent on the server uses it", () =>
    Effect.gen(function* () {
      const toolchain = yield* makeToolchain();
      yield* Effect.gen(function* () {
        const catalog = yield* AcpRegistrySupport.AcpRegistryCatalog;
        const fileSystem = yield* FileSystem.FileSystem;
        const hostSettings = yield* TestProviderHost.TestProviderHostSettings;
        const directory = yield* agentDirectory;
        yield* catalog.prepare({ agentId: INVINCIBLE_AGENT_ID });
        yield* hostSettings.set({
          ...DEFAULT_SERVER_SETTINGS,
          providerInstances: {
            [ProviderInstanceId.make("invincible")]: {
              driver: ProviderDriverKind.make("acpRegistry"),
              enabled: true,
              config: { agentId: INVINCIBLE_AGENT_ID, distribution: "auto" },
            },
          },
        });
        expect(yield* catalog.uninstallManagedBinary({ agentId: INVINCIBLE_AGENT_ID })).toEqual({
          agentId: INVINCIBLE_AGENT_ID,
          removed: false,
        });
        expect(yield* fileSystem.exists(directory)).toBe(true);

        yield* hostSettings.set(DEFAULT_SERVER_SETTINGS);
        expect(yield* catalog.uninstallManagedBinary({ agentId: INVINCIBLE_AGENT_ID })).toEqual({
          agentId: INVINCIBLE_AGENT_ID,
          removed: true,
        });
        expect(yield* fileSystem.exists(directory)).toBe(false);
      }).pipe(Effect.provide(catalogLayer(toolchain.environment)));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
