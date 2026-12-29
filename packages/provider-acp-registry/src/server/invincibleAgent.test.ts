// oxlint-disable-next-line effecttsgo/node-builtin-import -- the stand-in npm is a subprocess, and expect.poll reads its log as it runs.
import * as NodeFS from "node:fs";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Digest from "effect/crypto/Digest";
import * as Hex from "effect/encoding/Hex";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { AcpRegistrySettings } from "../settings.ts";
import * as AcpRegistrySupport from "./AcpRegistrySupport.ts";
import { buildCheckedAcpRegistrySnapshot } from "./driver.ts";
import {
  INVINCIBLE_AGENT_ID,
  INVINCIBLE_AGENT_INTEGRITY,
  INVINCIBLE_AGENT_VERSION,
} from "./invincibleAgent.ts";
import { ManagedNode } from "./managedNode.ts";

// Invincible-Agent as a server's catalog offers it beside the ACP Registry's agents: built through
// layerFromHost, as the server builds it, with a stand-in npm that "installs" the version it is
// asked for, records the tarball's integrity as npm does, and whose CLI prints that version.

const decodeSettings = Schema.decodeSync(AcpRegistrySettings);
// As a client receives it: what the wire's schema doesn't name never arrives.
const encodeProvider = Schema.encodeSync(ServerProvider);
const decodeProvider = Schema.decodeSync(ServerProvider);
const overTheWire = (provider: ServerProvider) => decodeProvider(encodeProvider(provider));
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
[ -z "$FAKE_NPM_HOLD" ] || while [ ! -e "$FAKE_NPM_LOG.release" ]; do sleep 0.05; done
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
eval "acp=\\\${FAKE_IA_ACP_$(printf %s "$version" | tr . _):-answer}"
sed -e "s/__VERSION__/$built/" -e "s/__ACP__/$acp/" "$FAKE_IA_CLI" > "$root/dist/cli.js"
# As npm 11 keys it: from the prefix to the package's real path, so a prefix reached through a
# symlink gets "../../<real path>/node_modules/invincible-agent".
key=$(node -e 'const path = require("node:path"); process.stdout.write(path.relative(process.argv[1], path.join(require("node:fs").realpathSync(process.argv[1]), "node_modules", "invincible-agent")))' "$prefix")
printf '{"lockfileVersion":3,"packages":{"%s":{"version":"%s","integrity":"%s"}}}\\n' "$key" "$built" "$integrity" > "$prefix/node_modules/.package-lock.json"
`;

// The stand-in package's CLI: --version prints its version, and `acp` answers initialize as
// invincible-agent (FAKE_IA_ACP_<version> unset), exits without a word ("exit"), or answers as
// another agent ("other").
const FAKE_CLI = [
  'const version = "__VERSION__";',
  'const acp = "__ACP__";',
  'if (process.argv[2] !== "acp") process.stdout.write(version + "\\n");',
  'else if (acp === "exit") process.exit(0);',
  "else {",
  '  let buffered = "";',
  '  process.stdin.on("data", (chunk) => {',
  "    buffered += chunk;",
  '    const lines = buffered.split("\\n");',
  "    buffered = lines.pop();",
  "    for (const line of lines) {",
  "      const request = JSON.parse(line);",
  '      if (request.method !== "initialize") continue;',
  '      const name = acp === "other" ? "another-agent" : "invincible-agent";',
  "      const result = { protocolVersion: 1, agentInfo: { name, version } };",
  '      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\\n");',
  "    }",
  "  });",
  "}",
].join("\n");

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
  yield* fileSystem.writeFileString(path.join(root, "cli.js"), FAKE_CLI);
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
      FAKE_IA_CLI: path.join(root, "cli.js"),
      ...Object.fromEntries(
        [INVINCIBLE_AGENT_VERSION, "0.9.0", "1.0.0", "1.1.0"].map((version) => [
          `FAKE_IA_INTEGRITY_${version.replaceAll(".", "_")}`,
          integrityOf(version),
        ]),
      ),
      ...extra,
    } satisfies NodeJS.ProcessEnv,
  };
});

/** The npm registry's answer for the package's latest version, as `/<name>/latest` gives it. */
const npmLatest = (version: string) => () =>
  Response.json({ name: "invincible-agent", version, dist: { integrity: integrityOf(version) } });

function catalogLayer(
  environment: NodeJS.ProcessEnv,
  registry: () => Response = () => new Response(REGISTRY),
  npm: () => Response = npmLatest(INVINCIBLE_AGENT_VERSION),
  /** A Mac, and the Node.js nodejs.org gives it; else a Linux server. */
  mac?: { readonly node: AcpRegistrySupport.AcpRegistryAgent; readonly archive: () => Response },
) {
  const platform = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
  return AcpRegistrySupport.layerFromHost.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        platform,
        TestProviderHost.layer().pipe(Layer.provide(platform)),
        Layer.succeed(HostProcess.Platform, mac ? "darwin" : "linux"),
        Layer.succeed(HostProcess.Architecture, mac ? "arm64" : "x64"),
        mac ? Layer.succeed(ManagedNode, mac.node) : Layer.empty,
        Layer.succeed(HostProcess.LinuxLibc, "gnu"),
        Layer.succeed(HostProcess.Environment, environment),
        Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make((request) =>
            Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                request.url === "https://registry.npmjs.org/invincible-agent/latest"
                  ? npm()
                  : request.url.startsWith("https://nodejs.org/")
                    ? mac!.archive()
                    : registry(),
              ),
            ),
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

const cliOf = (version: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const directory = yield* agentDirectory;
    return path.join(directory, version, "node_modules", "invincible-agent", "dist", "cli.js");
  });

/** What the driver publishes for a ready agent, which the catalog adds its version advisory to. */
const readySnapshot = (version: string): ServerProvider => ({
  instanceId: ProviderInstanceId.make("invincible"),
  driver: ProviderDriverKind.make("acpRegistry"),
  enabled: true,
  installed: true,
  version,
  status: "ready",
  auth: { status: "unknown" },
  checkedAt: "2026-12-08T00:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
});

/** Invincible-Agent's own version management, as the driver takes it from the catalog. */
const managedVersion = Effect.gen(function* () {
  const catalog = yield* AcpRegistrySupport.AcpRegistryCatalog;
  const managed = catalog.managedVersion?.(settings());
  if (managed === undefined) return yield* Effect.die("Invincible-Agent manages no version");
  return managed;
});

/** The user turns agents' update checks on: the fork's servers start with them off (FORK.md). */
const updateChecksOn = Effect.gen(function* () {
  const hostSettings = yield* TestProviderHost.TestProviderHostSettings;
  yield* hostSettings.set({ ...DEFAULT_SERVER_SETTINGS, enableProviderUpdateChecks: true });
});

const back = Effect.gen(function* () {
  const managed = yield* managedVersion;
  const { managedUpdate } = yield* managed.maintenance();
  yield* managedUpdate!.installVersion!(INVINCIBLE_AGENT_VERSION, () => Effect.void);
});

const update = Effect.gen(function* () {
  const managed = yield* managedVersion;
  const maintenance = yield* managed.maintenance({ fresh: true });
  const progress: Array<string> = [];
  yield* maintenance.managedUpdate!.run((line) => Effect.sync(() => progress.push(line)));
  return progress;
});

/** A computer with no Node.js: only the tools an archive and the stand-in npm need. */
const withoutNode = Effect.fn("invincibleAgent.test.withoutNode")(function* (
  environment: NodeJS.ProcessEnv,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-without-node-" });
  const tools = path.join(root, "bin");
  yield* fileSystem.makeDirectory(tools);
  for (const tool of ["env", "gzip", "mkdir", "sed", "sh", "sleep", "tar", "tr"]) {
    const inBin = yield* fileSystem.exists(`/bin/${tool}`);
    yield* fileSystem.symlink(`${inBin ? "/bin" : "/usr/bin"}/${tool}`, path.join(tools, tool));
  }
  // nodejs.org's archive: node and npm in one folder.
  const node = (yield* ManagedNode).distribution.binary!["darwin-aarch64"]!;
  const bin = path.dirname(path.join(root, "archive", node.cmd));
  yield* fileSystem.makeDirectory(bin, { recursive: true });
  yield* fileSystem.writeFileString(
    path.join(bin, "node"),
    `#!/bin/sh\nexec "${process.execPath}" "$@"\n`,
  );
  yield* fileSystem.writeFileString(path.join(bin, "npm"), FAKE_NPM);
  yield* fileSystem.chmod(path.join(bin, "node"), 0o755);
  yield* fileSystem.chmod(path.join(bin, "npm"), 0o755);
  const packed = path.join(root, "node.tar.gz");
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const tar = yield* spawner.spawn(
    ChildProcess.make("tar", ["-czf", packed, "-C", path.join(root, "archive"), "."]),
  );
  expect(yield* tar.exitCode).toBe(0);
  const archive = yield* fileSystem.readFile(packed);
  const digester = yield* Digest.Digest;
  const sha256 = Hex.encode(yield* digester.digest(Digest.sha256, archive));
  return {
    environment: { ...environment, PATH: tools } satisfies NodeJS.ProcessEnv as NodeJS.ProcessEnv,
    archive,
    node: (pin: string = sha256): AcpRegistrySupport.AcpRegistryAgent => ({
      ...ManagedNode.defaultValue(),
      distribution: { binary: { "darwin-aarch64": { ...node, sha256: pin } } },
    }),
  };
});

describe("Invincible-Agent in a server's agent catalog", () => {
  const onMacWithoutNode = Effect.gen(function* () {
    const toolchain = yield* makeToolchain();
    const bare = yield* withoutNode(toolchain.environment);
    let downloads = 0;
    const layer = (pin?: string) =>
      catalogLayer(bare.environment, undefined, undefined, {
        node: bare.node(pin),
        archive: () => {
          downloads += 1;
          return new Response(bare.archive);
        },
      });
    return { toolchain, environment: bare.environment, layer, downloads: () => downloads };
  });
  const nodeFolder = Effect.gen(function* () {
    const path = yield* Path.Path;
    return path.join(path.dirname(yield* agentDirectory), ManagedNode.defaultValue().id);
  });

  it.effect("on a Mac without Node.js, lists npm's agents and gets one Node.js for them all", () =>
    Effect.gen(function* () {
      const mac = yield* onMacWithoutNode;

      yield* Effect.gen(function* () {
        const catalog = yield* AcpRegistrySupport.AcpRegistryCatalog;
        expect((yield* catalog.search({ query: "" })).agents.map((agent) => agent.id)).toEqual([
          INVINCIBLE_AGENT_ID,
          "example-agent",
        ]);
        // Looking at the list, or at an agent, fetches nothing, and says what it lacks: its Install
        // gets this one the Node.js it needs.
        expect(yield* catalog.inspect(settings())).toMatchObject({ status: "unprepared" });
        expect(yield* catalog.inspect(settings({ agentId: "example-agent" }))).toMatchObject({
          status: "missing_runner",
        });
        expect(mac.downloads()).toBe(0);
        const refused = yield* Effect.flip(catalog.prepare({ agentId: INVINCIBLE_AGENT_ID }));
        expect(refused.reason).toBe("checksum_mismatch");
        expect(refused.detail).toContain("isn't the Node.js that was expected");
        expect(yield* mac.toolchain.npmCalls).toHaveLength(0);
      }).pipe(Effect.provide(mac.layer("0".repeat(64))));

      const before = mac.downloads();
      yield* Effect.gen(function* () {
        const catalog = yield* AcpRegistrySupport.AcpRegistryCatalog;
        // The registry's own agent gets as far as npm, which the stand-in doesn't play for it.
        const [other] = yield* Effect.all(
          [
            Effect.flip(catalog.prepare({ agentId: "example-agent" })),
            catalog.prepare({ agentId: INVINCIBLE_AGENT_ID }),
          ],
          { concurrency: "unbounded" },
        );
        expect(other.reason).not.toBe("runner_unavailable");
        expect(mac.downloads()).toBe(before + 1);
        expect(yield* catalog.inspect(settings())).toMatchObject({ status: "ready" });
      }).pipe(Effect.provide(mac.layer()));
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect(
    "keeps that Node.js when the login shell's PATH arrives, and the user's before it",
    () =>
      Effect.gen(function* () {
        const mac = yield* onMacWithoutNode;
        yield* Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const catalog = yield* AcpRegistrySupport.AcpRegistryCatalog;
          const start = (environment?: NodeJS.ProcessEnv) =>
            catalog.resolve(settings(), "/workspace", environment).pipe(Effect.scoped);
          yield* catalog.prepare({ agentId: INVINCIBLE_AGENT_ID });

          // An agent holds the environment it was set up with; the desktop then replaces the server's.
          const early = { ...mac.environment };
          mac.environment.PATH = `/usr/local/some-tool:${early.PATH}`;
          for (const environment of [undefined, early]) {
            const { spawn } = yield* start(environment);
            expect(spawn.command).toMatch(/\.nodejs\/.*\/bin\/node$/u);
            expect(spawn.env?.PATH?.split(":")).toContain("/usr/local/some-tool");
            expect(spawn.env?.PATH).toMatch(/\.nodejs\/[^:]*\/bin$/u);
          }

          // So does a registry agent's start: as far as npm, which the stand-in doesn't play for it.
          const other = yield* Effect.flip(
            catalog.resolve(settings({ agentId: "example-agent" }), "/workspace", early),
          ).pipe(Effect.scoped);
          expect(other.reason).not.toBe("runner_unavailable");

          // Another version of it, as an update leaves, keeps agents ready; the next start gets the current one.
          const { version } = ManagedNode.defaultValue();
          const versions = yield* nodeFolder;
          yield* fileSystem.rename(path.join(versions, version), path.join(versions, "1.0.0"));
          for (const agentId of [INVINCIBLE_AGENT_ID, "example-agent"])
            expect(yield* catalog.inspect(settings({ agentId }))).toMatchObject({
              status: "ready",
            });
          expect((yield* start()).spawn.command).toContain(version);
          expect(mac.downloads()).toBe(2);

          // Its Node.js gone, the next start gets it again.
          yield* fileSystem.remove(yield* nodeFolder, { recursive: true });
          expect(yield* catalog.inspect(settings())).toMatchObject({ status: "missing_runner" });
          expect((yield* start()).spawn.command).toMatch(/\.nodejs\//u);
          expect(mac.downloads()).toBe(3);

          // The user's own, on the PATH that arrives, is used by an agent set up before it.
          mac.environment.PATH = mac.toolchain.environment.PATH;
          expect((yield* start(early)).spawn.command).not.toMatch(/\.nodejs\//u);
          yield* fileSystem.remove(yield* nodeFolder, { recursive: true });
          expect(yield* catalog.inspect(settings(), early)).toMatchObject({ status: "ready" });
          yield* start(early);
          expect(mac.downloads()).toBe(3);
        }).pipe(Effect.provide(mac.layer()));
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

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
          // Its launch says whose it is, so a project's microVM route takes it, its executable overridden or not.
          expect(resolved.spawn.agent).toBe(INVINCIBLE_AGENT_ID);
          const overridden = yield* catalog
            .resolve(settings({ commandPath: "node" }), "/workspace", agentEnvironment)
            .pipe(Effect.scoped);
          expect(overridden.spawn.args).toEqual(["acp"]);
          expect(overridden.spawn.agent).toBe(INVINCIBLE_AGENT_ID);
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
        // What releases before this one installed: a commit npm built from git, and a version
        // chosen over that release's pin, which this release's pin replaces.
        const previous = path.join(directory, "0".repeat(40));
        yield* fileSystem.makeDirectory(previous, { recursive: true });
        yield* fileSystem.writeFileString(path.join(previous, "installed.json"), "{}");
        yield* fileSystem.makeDirectory(path.join(directory, "0.1.5"), { recursive: true });
        yield* fileSystem.writeFileString(
          path.join(directory, "chosen.json"),
          JSON.stringify({ version: "0.1.5", integrity: integrityOf("0.1.5"), pin: "0.1.0" }),
        );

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
        // Nothing uses what the earlier releases left, so it goes once the new pin is in place.
        expect(yield* fileSystem.readDirectory(directory)).toEqual([INVINCIBLE_AGENT_VERSION]);
      }).pipe(Effect.provide(catalogLayer(toolchain.environment)));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  // The release's pin is 0.8.0; each choice was made under a release before it, pinned at 0.1.0.
  it.effect.each([
    { name: "newer than the pin it moved to, is kept", chosen: "0.9.0", runs: "0.9.0" },
    { name: "the pin it moved to, is dropped", chosen: INVINCIBLE_AGENT_VERSION, runs: null },
    { name: "older than the pin it moved to, is dropped", chosen: "0.1.5", runs: null },
  ])("a version chosen before the pin moved, $name", ({ chosen, runs }) =>
    Effect.gen(function* () {
      const toolchain = yield* makeToolchain({ INVINCIBLE_AGENT_MODEL: "deepseek-flash" });
      yield* Effect.gen(function* () {
        const catalog = yield* AcpRegistrySupport.AcpRegistryCatalog;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const directory = yield* agentDirectory;
        yield* fileSystem.makeDirectory(directory, { recursive: true });
        yield* fileSystem.writeFileString(
          path.join(directory, "chosen.json"),
          JSON.stringify({ version: chosen, integrity: integrityOf(chosen), pin: "0.1.0" }),
        );
        const version = runs ?? INVINCIBLE_AGENT_VERSION;
        expect(yield* catalog.inspect(settings())).toMatchObject({ status: "ready", version });
        const resolved = yield* catalog.resolve(settings(), "/workspace").pipe(Effect.scoped);
        expect(resolved.spawn.args).toEqual([yield* cliOf(version), "acp"]);
        expect((yield* fileSystem.readDirectory(directory)).toSorted()).toEqual(
          runs === null ? [INVINCIBLE_AGENT_VERSION] : [runs, "chosen.json"],
        );
      }).pipe(Effect.provide(catalogLayer(toolchain.environment)));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("waits for its Install button on a server that never had it, and asks for npm", () =>
    Effect.gen(function* () {
      const toolchain = yield* makeToolchain();
      const inspect = (environment: NodeJS.ProcessEnv) =>
        Effect.gen(function* () {
          const catalog = yield* AcpRegistrySupport.AcpRegistryCatalog;
          return yield* catalog.inspect(settings());
        }).pipe(Effect.provide(catalogLayer(environment)));
      const inspection = yield* inspect(toolchain.environment);
      expect(inspection).toMatchObject({ status: "unprepared" });
      // Clients leave out the account, and the Install button with it, of an agent they can't sign in.
      expect(
        overTheWire(
          buildCheckedAcpRegistrySnapshot({
            instanceId: ProviderInstanceId.make("acpRegistry_invincible_agent"),
            displayName: "Invincible-Agent",
            accentColor: undefined,
            continuationKey: "acpRegistry",
            settings: settings(),
            checkedAt: "2026-12-29T00:00:00.000Z",
            inspection,
          }),
        ),
      ).toMatchObject({ installed: false, setup: { canInstall: true, canAuthenticate: true } });
      expect(yield* inspect({ ...toolchain.environment, PATH: toolchain.nodeOnly })).toMatchObject({
        status: "missing_runner",
        agentId: INVINCIBLE_AGENT_ID,
        runner: "npm",
      });
      expect(yield* toolchain.npmCalls).toHaveLength(0);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect.each(["binary", "uvx"] as const)(
    "refuses an agent whose settings choose the %s distribution, and installs nothing",
    (distribution) =>
      Effect.gen(function* () {
        const toolchain = yield* makeToolchain({ INVINCIBLE_AGENT_MODEL: "deepseek-flash" });
        yield* Effect.gen(function* () {
          const catalog = yield* AcpRegistrySupport.AcpRegistryCatalog;
          const chosen = settings({ distribution });
          const unready = yield* Effect.flip(catalog.inspect(chosen));
          expect(unready.reason).toBe("agent_not_configured");
          expect(unready.detail).toContain(distribution);
          const unstarted = yield* Effect.flip(
            catalog.resolve(chosen, "/workspace").pipe(Effect.scoped),
          );
          expect(unstarted.reason).toBe("agent_not_configured");
          expect(yield* toolchain.npmCalls).toHaveLength(0);
          // npm's own distribution, named or left to the catalog, is the one it runs.
          expect(yield* catalog.inspect(settings({ distribution: "npx" }))).toMatchObject({
            status: "unprepared",
          });
        }).pipe(Effect.provide(catalogLayer(toolchain.environment)));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("checks the tarball also where the server's home is reached through a symlink", () =>
    Effect.gen(function* () {
      const toolchain = yield* makeToolchain();
      yield* Effect.gen(function* () {
        const catalog = yield* AcpRegistrySupport.AcpRegistryCatalog;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { paths } = yield* ProviderHost.ProviderHost;
        // As macOS's temporary folders are (/var is /private/var), and a home on a linked disk.
        const real = path.join(paths.baseDir, "real-tools");
        yield* fileSystem.makeDirectory(real, { recursive: true });
        yield* fileSystem.symlink(real, path.join(paths.baseDir, "tools"));
        expect(yield* catalog.prepare({ agentId: INVINCIBLE_AGENT_ID })).toMatchObject({
          version: INVINCIBLE_AGENT_VERSION,
        });
        expect(yield* fileSystem.readDirectory(path.join(real, INVINCIBLE_AGENT_ID))).toEqual([
          INVINCIBLE_AGENT_VERSION,
        ]);
      }).pipe(Effect.provide(catalogLayer(toolchain.environment)));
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
        yield* catalog.prepare({ agentId: INVINCIBLE_AGENT_ID });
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
      says: `didn't install invincible-agent ${INVINCIBLE_AGENT_VERSION}`,
      raw: "9.9.9",
    },
    {
      name: "a tarball other than the pinned one",
      extra: { FAKE_IA_INTEGRITY: "sha512-c29tZXRoaW5nIGVsc2U=" },
      says: "a tarball other than the one expected",
      raw: "sha512-c29tZXRoaW5nIGVsc2U=",
    },
    {
      name: "a failed npm",
      extra: { FAKE_NPM_FAIL: "ETARGET" },
      says: "exit code 1",
      raw: "ETARGET",
    },
  ])("refuses $name and leaves nothing installed", ({ extra, says, raw }) =>
    Effect.gen(function* () {
      const toolchain = yield* makeToolchain(extra);
      yield* Effect.gen(function* () {
        const catalog = yield* AcpRegistrySupport.AcpRegistryCatalog;
        const fileSystem = yield* FileSystem.FileSystem;
        const directory = yield* agentDirectory;
        const failure = yield* Effect.flip(catalog.prepare({ agentId: INVINCIBLE_AGENT_ID }));
        expect(failure.reason).toBe("install_failed");
        expect(failure.detail).toContain(says);
        // What npm or the package printed stays in the cause, never in the message the app shows.
        expect(failure.detail).not.toContain(raw);
        expect(String(failure.cause)).toContain(raw);
        expect(yield* fileSystem.readDirectory(directory)).toEqual([]);
      }).pipe(Effect.provide(catalogLayer(toolchain.environment)));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  // Live: the install is a subprocess (the stand-in npm, held), which the removal must not wait on.
  it.live(
    "leaves an install under way alone: a removal never waits on it, and a start waiting on it can stop",
    () =>
      Effect.gen(function* () {
        const toolchain = yield* makeToolchain({ FAKE_NPM_HOLD: "1" });
        yield* Effect.gen(function* () {
          const catalog = yield* AcpRegistrySupport.AcpRegistryCatalog;
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const directory = yield* agentDirectory;
          const preparing = yield* Effect.forkChild(
            catalog.prepare({ agentId: INVINCIBLE_AGENT_ID }),
          );
          // npm has started (its call is in the log): the install holds its permit.
          yield* Effect.promise(() =>
            expect
              .poll(() => NodeFS.readFileSync(toolchain.log, "utf8").trim().length)
              .toBeGreaterThan(0),
          );
          // npm holds until the test lets it go, so the install is under way throughout the removal;
          // a removal that waited on it would never return (the timeout stands in for that).
          const removal = yield* catalog
            .uninstallManagedBinary({ agentId: INVINCIBLE_AGENT_ID })
            .pipe(Effect.timeoutOption("10 seconds"));
          expect(removal).toEqual(Option.some({ agentId: INVINCIBLE_AGENT_ID, removed: false }));
          // A start waits on the install's permit; it must stop when its caller goes away, not when
          // npm finishes (the timeout stands in for a stop that never comes).
          const starting = yield* catalog
            .resolve(settings(), "/workspace", {
              ...toolchain.environment,
              INVINCIBLE_AGENT_MODEL: "deepseek-flash",
            })
            .pipe(Effect.scoped, Effect.forkScoped({ startImmediately: true }));
          const stopping = yield* Fiber.interrupt(starting).pipe(Effect.forkScoped);
          const stopped = yield* Fiber.await(stopping).pipe(Effect.timeoutOption("10 seconds"));
          yield* fileSystem.writeFileString(`${toolchain.log}.release`, "");
          expect(Option.isSome(stopped)).toBe(true);
          yield* Fiber.join(preparing);
          const receipt = path.join(directory, INVINCIBLE_AGENT_VERSION, "installed.json");
          expect(yield* fileSystem.exists(receipt)).toBe(true);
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

  it.effect("offers npm's newest version, and Update installs it for the agent's next start", () =>
    Effect.gen(function* () {
      const toolchain = yield* makeToolchain({ INVINCIBLE_AGENT_MODEL: "deepseek-flash" });
      yield* Effect.gen(function* () {
        const catalog = yield* AcpRegistrySupport.AcpRegistryCatalog;
        yield* updateChecksOn;
        const managed = yield* managedVersion;
        const offered = yield* managed.withVersionAdvisory(readySnapshot(INVINCIBLE_AGENT_VERSION));
        expect(offered.versionAdvisory).toMatchObject({
          status: "behind_latest",
          currentVersion: INVINCIBLE_AGENT_VERSION,
          latestVersion: "0.9.0",
          canUpdate: true,
        });

        expect(yield* update).toContain("Installing Invincible-Agent 0.9.0");
        expect((yield* toolchain.npmCalls).at(-1)).toMatch(/ invincible-agent@0\.9\.0$/u);
        expect(yield* catalog.inspect(settings())).toMatchObject({
          status: "ready",
          version: "0.9.0",
        });
        const resolved = yield* catalog.resolve(settings(), "/workspace").pipe(Effect.scoped);
        expect(resolved.spawn.args).toEqual([yield* cliOf("0.9.0"), "acp"]);
        const updated = yield* managed.withVersionAdvisory(readySnapshot("0.9.0"));
        expect(updated.versionAdvisory).toMatchObject({
          status: "current",
          latestVersion: "0.9.0",
        });
        // Nothing installed the pin, which the agent no longer runs.
        expect(yield* toolchain.npmCalls).toHaveLength(1);
      }).pipe(Effect.provide(catalogLayer(toolchain.environment, undefined, npmLatest("0.9.0"))));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("asks npm for no newest version until the user turns update checks on", () =>
    Effect.gen(function* () {
      const toolchain = yield* makeToolchain({ INVINCIBLE_AGENT_MODEL: "deepseek-flash" });
      let asked = 0;
      const npm = () => {
        asked += 1;
        return npmLatest("0.9.0")();
      };
      yield* Effect.gen(function* () {
        const managed = yield* managedVersion;
        const offered = yield* managed.withVersionAdvisory(readySnapshot(INVINCIBLE_AGENT_VERSION));
        expect(offered.versionAdvisory).toMatchObject({ latestVersion: null });
        expect(asked).toBe(0);
      }).pipe(Effect.provide(catalogLayer(toolchain.environment, undefined, npm)));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("with update checks off, offers the version a check the user asked for found", () =>
    Effect.gen(function* () {
      const toolchain = yield* makeToolchain({ INVINCIBLE_AGENT_MODEL: "deepseek-flash" });
      let asked = 0;
      const npm = () => {
        asked += 1;
        return npmLatest("0.9.0")();
      };
      yield* Effect.gen(function* () {
        const managed = yield* managedVersion;
        // The check, as the maintenance runner makes it: maintenance read afresh, then the lookup.
        const maintenance = yield* managed.maintenance({ fresh: true });
        expect(yield* maintenance.lookupLatestVersion!).toBe("0.9.0");
        expect(asked).toBe(1);
        const offered = yield* managed.withVersionAdvisory(readySnapshot(INVINCIBLE_AGENT_VERSION));
        expect(offered.versionAdvisory).toMatchObject({
          status: "behind_latest",
          latestVersion: "0.9.0",
          canUpdate: true,
        });
        // A later refresh reads maintenance afresh too, and still asks npm nothing.
        yield* managed.maintenance({ fresh: true });
        const later = yield* managed.withVersionAdvisory(readySnapshot(INVINCIBLE_AGENT_VERSION));
        expect(later.versionAdvisory).toMatchObject({ latestVersion: "0.9.0" });
        expect(asked).toBe(1);
      }).pipe(Effect.provide(catalogLayer(toolchain.environment, undefined, npm)));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("offers no update while the npm registry can't be reached, and runs the pin", () =>
    Effect.gen(function* () {
      const toolchain = yield* makeToolchain({ INVINCIBLE_AGENT_MODEL: "deepseek-flash" });
      yield* Effect.gen(function* () {
        const catalog = yield* AcpRegistrySupport.AcpRegistryCatalog;
        const managed = yield* managedVersion;
        const offered = yield* managed.withVersionAdvisory(readySnapshot(INVINCIBLE_AGENT_VERSION));
        expect(offered.versionAdvisory).toMatchObject({ status: "unknown", latestVersion: null });

        const failure = yield* Effect.flip(update);
        expect(failure.message).toContain("npm registry");
        const resolved = yield* catalog.resolve(settings(), "/workspace").pipe(Effect.scoped);
        expect(resolved.spawn.args).toEqual([yield* cliOf(INVINCIBLE_AGENT_VERSION), "acp"]);
        expect(yield* toolchain.npmCalls).toHaveLength(1);
      }).pipe(
        Effect.provide(
          catalogLayer(
            toolchain.environment,
            undefined,
            () => new Response("unavailable", { status: 503 }),
          ),
        ),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect.each([
    {
      name: "a build of another version",
      extra: { FAKE_IA_VERSION: "9.9.9" },
      says: "didn't install invincible-agent 0.9.0",
      raw: "9.9.9",
    },
    {
      name: "a tarball other than the registry's",
      extra: { FAKE_IA_INTEGRITY_0_9_0: "sha512-c29tZXRoaW5nIGVsc2U=" },
      says: "a tarball other than the one expected",
      raw: "sha512-c29tZXRoaW5nIGVsc2U=",
    },
  ])("refuses an update to $name, and keeps the version it ran", ({ extra, says, raw }) =>
    Effect.gen(function* () {
      const toolchain = yield* makeToolchain({ INVINCIBLE_AGENT_MODEL: "m", ...extra });
      yield* Effect.gen(function* () {
        const catalog = yield* AcpRegistrySupport.AcpRegistryCatalog;
        const fileSystem = yield* FileSystem.FileSystem;
        const failure = yield* Effect.flip(update);
        expect(failure.message).toContain(says);
        expect(failure.message).not.toContain(raw);
        expect(String(failure.cause)).toContain(raw);
        expect(yield* fileSystem.readDirectory(yield* agentDirectory)).toEqual([]);
        expect(yield* catalog.inspect(settings())).toMatchObject({
          version: INVINCIBLE_AGENT_VERSION,
        });
      }).pipe(Effect.provide(catalogLayer(toolchain.environment, undefined, npmLatest("0.9.0"))));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "keeps the version chosen before and one a session runs, and removes what nothing runs",
    () =>
      Effect.gen(function* () {
        const toolchain = yield* makeToolchain({ INVINCIBLE_AGENT_MODEL: "deepseek-flash" });
        let latest = "0.9.0";
        yield* Effect.gen(function* () {
          const catalog = yield* AcpRegistrySupport.AcpRegistryCatalog;
          const fileSystem = yield* FileSystem.FileSystem;
          const directory = yield* agentDirectory;
          const installed = fileSystem
            .readDirectory(directory)
            .pipe(Effect.map((entries) => entries.toSorted()));
          yield* catalog.prepare({ agentId: INVINCIBLE_AGENT_ID });
          yield* update;
          expect(yield* installed).toEqual([
            INVINCIBLE_AGENT_VERSION,
            "0.9.0",
            "chosen.json",
            "previous.json",
          ]);

          // A session started on 0.9.0 runs while 1.0.0, then 1.1.0, replace it.
          const session = yield* Scope.make();
          yield* catalog.resolve(settings(), "/workspace").pipe(Scope.provide(session));
          latest = "1.0.0";
          yield* update;
          latest = "1.1.0";
          yield* update;
          // 1.0.0 was chosen just before 1.1.0; the session alone keeps 0.9.0.
          expect(yield* installed).toEqual([
            INVINCIBLE_AGENT_VERSION,
            "0.9.0",
            "1.0.0",
            "1.1.0",
            "chosen.json",
            "previous.json",
          ]);

          yield* Scope.close(session, Exit.void);
          yield* back;
          // The pin, for every agent to go back to, and 1.1.0, chosen just before it.
          expect(yield* installed).toEqual([INVINCIBLE_AGENT_VERSION, "1.1.0", "previous.json"]);
        }).pipe(
          Effect.provide(catalogLayer(toolchain.environment, undefined, () => npmLatest(latest)())),
        );
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("goes back to the release's version, which its page offers while it runs another", () =>
    Effect.gen(function* () {
      const toolchain = yield* makeToolchain({ INVINCIBLE_AGENT_MODEL: "deepseek-flash" });
      yield* Effect.gen(function* () {
        const catalog = yield* AcpRegistrySupport.AcpRegistryCatalog;
        const fileSystem = yield* FileSystem.FileSystem;
        yield* updateChecksOn;
        const managed = yield* managedVersion;
        const atPin = yield* managed.withVersionAdvisory(readySnapshot(INVINCIBLE_AGENT_VERSION));
        expect(overTheWire(atPin).versionAdvisory).not.toHaveProperty("releaseVersion");
        yield* update;
        const updated = yield* managed.withVersionAdvisory(readySnapshot("0.9.0"));
        expect(overTheWire(updated).versionAdvisory).toMatchObject({
          status: "current",
          releaseVersion: INVINCIBLE_AGENT_VERSION,
        });

        const { managedUpdate } = yield* managed.maintenance();
        const refused = yield* Effect.flip(
          managedUpdate!.installVersion!("0.9.0", () => Effect.void),
        );
        expect(refused.message).toContain(INVINCIBLE_AGENT_VERSION);
        yield* managedUpdate!.installVersion!(INVINCIBLE_AGENT_VERSION, () => Effect.void);
        expect(yield* catalog.inspect(settings())).toMatchObject({
          version: INVINCIBLE_AGENT_VERSION,
        });
        const resolved = yield* catalog.resolve(settings(), "/workspace").pipe(Effect.scoped);
        expect(resolved.spawn.args).toEqual([yield* cliOf(INVINCIBLE_AGENT_VERSION), "acp"]);
        // 0.9.0, chosen just before going back, stays.
        expect((yield* fileSystem.readDirectory(yield* agentDirectory)).toSorted()).toEqual([
          INVINCIBLE_AGENT_VERSION,
          "0.9.0",
          "previous.json",
        ]);
      }).pipe(Effect.provide(catalogLayer(toolchain.environment, undefined, npmLatest("0.9.0"))));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect.each([
    { name: "exits without answering initialize", acp: "exit", raw: "no answer" },
    { name: "answers initialize as another agent", acp: "other", raw: "another-agent" },
  ])("refuses an update whose new version $name, and keeps the one it chose", ({ acp, raw }) =>
    Effect.gen(function* () {
      const toolchain = yield* makeToolchain({
        INVINCIBLE_AGENT_MODEL: "m",
        FAKE_IA_ACP_1_0_0: acp,
      });
      let latest = "0.9.0";
      yield* Effect.gen(function* () {
        const catalog = yield* AcpRegistrySupport.AcpRegistryCatalog;
        const fileSystem = yield* FileSystem.FileSystem;
        yield* update;
        latest = "1.0.0";
        const failure = yield* Effect.flip(update);
        expect(failure.message).toContain("initialize");
        expect(failure.message).not.toContain(raw);
        expect(String(failure.cause)).toContain(raw);
        expect(yield* catalog.inspect(settings())).toMatchObject({ version: "0.9.0" });
        expect(yield* fileSystem.readDirectory(yield* agentDirectory)).not.toContain("1.0.0");
      }).pipe(
        Effect.provide(catalogLayer(toolchain.environment, undefined, () => npmLatest(latest)())),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect.each([
    { name: "back below the version it chose", latest: "0.7.5" },
    { name: "back to the release's pin", latest: INVINCIBLE_AGENT_VERSION },
  ])("refuses an update once npm's latest moves $name, and changes nothing", ({ latest: back }) =>
    Effect.gen(function* () {
      const toolchain = yield* makeToolchain({ INVINCIBLE_AGENT_MODEL: "deepseek-flash" });
      let latest = "0.9.0";
      yield* Effect.gen(function* () {
        const catalog = yield* AcpRegistrySupport.AcpRegistryCatalog;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const directory = yield* agentDirectory;
        const state = Effect.all([
          fileSystem.readDirectory(directory).pipe(Effect.map((entries) => entries.toSorted())),
          fileSystem.readFileString(path.join(directory, "chosen.json")),
          toolchain.npmCalls,
        ]);
        yield* update;
        const before = yield* state;
        latest = back;
        const failure = yield* Effect.flip(update);
        expect(failure.message).toContain("already on the newest version");
        expect(yield* state).toEqual(before);
        expect(yield* catalog.inspect(settings())).toMatchObject({ version: "0.9.0" });
      }).pipe(
        Effect.provide(catalogLayer(toolchain.environment, undefined, () => npmLatest(latest)())),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect.each([
    { name: "its record of the version it replaces", blocked: "previous.json.tmp" },
    { name: "its choice", blocked: "chosen.json.tmp" },
  ])(
    "a switch that can't write $name keeps the version that ran, and a retry completes it",
    ({ blocked }) =>
      Effect.gen(function* () {
        const toolchain = yield* makeToolchain({ INVINCIBLE_AGENT_MODEL: "deepseek-flash" });
        let latest = "0.9.0";
        yield* Effect.gen(function* () {
          const catalog = yield* AcpRegistrySupport.AcpRegistryCatalog;
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const directory = yield* agentDirectory;
          yield* update;
          // A folder where the record's temporary file goes: that write fails, as a stop would.
          yield* fileSystem.makeDirectory(path.join(directory, blocked));
          latest = "1.0.0";
          yield* Effect.flip(update);
          // A later clean-up (each install runs one) leaves the version that ran in place.
          yield* catalog.prepare({ agentId: INVINCIBLE_AGENT_ID });
          expect(yield* fileSystem.exists(path.join(directory, "0.9.0"))).toBe(true);

          yield* fileSystem.remove(path.join(directory, blocked), { recursive: true });
          yield* update;
          expect(yield* catalog.inspect(settings())).toMatchObject({ version: "1.0.0" });
          expect(yield* fileSystem.exists(path.join(directory, "0.9.0"))).toBe(true);
        }).pipe(
          Effect.provide(catalogLayer(toolchain.environment, undefined, () => npmLatest(latest)())),
        );
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
