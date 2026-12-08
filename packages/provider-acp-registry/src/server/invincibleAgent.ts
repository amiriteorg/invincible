/**
 * Invincible-Agent beside the ACP Registry's agents (FORK.md, "How it differs"). npm installs the
 * version a release pins from the npm registry into a folder of its own, checked against the
 * tarball's integrity the release pins too; a release moves the pin. Its model and API key are
 * its own environment variables.
 */
import type { AcpRegistrySearchAgent, AcpRegistrySearchResult } from "@t3tools/contracts";
import { collectUint8StreamText } from "@t3tools/provider-core/server/collectStreamText";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveSpawnCommand, SpawnExecutableResolution } from "@t3tools/shared/shell";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import type { AcpRegistrySettings } from "../settings.ts";
// Types alone: AcpRegistrySupport builds its catalog with this file, and passes its error in.
import type * as AcpRegistrySupport from "./AcpRegistrySupport.ts";

export const INVINCIBLE_AGENT_ID = "invincible-agent";
const PACKAGE_NAME = "invincible-agent";
/** The npm version every server of a release installs; only a reviewed change moves it. */
export const INVINCIBLE_AGENT_VERSION = "0.2.0";
/**
 * That version's tarball as the npm registry gives it (`dist.integrity`): npm checks the tarball
 * against the registry's, and the install against this. 0.2.0 isn't on npm yet: this placeholder
 * matches no tarball, so every install refuses until the published one's integrity replaces it.
 */
export const INVINCIBLE_AGENT_INTEGRITY = "sha512-TODO-at-publish";
const REPOSITORY = "https://github.com/amiriteorg/invincible-agent";
const NAME = "Invincible-Agent";
const AUTHORS = ["amiriteorg"];
const DESCRIPTION =
  "Invincible's own coding agent: it plans, edits, runs and checks its work until the task is done. API keys only, on any OpenAI- or Anthropic-compatible endpoint.";
const MODEL_VARIABLE = "INVINCIBLE_AGENT_MODEL";
const INSTALL_TIMEOUT = "20 minutes";
const VERSION_TIMEOUT = "30 seconds";
// npm prints the actionable error last.
const MAX_ERROR_TAIL_CHARS = 1_000;
// Older clients omit the limit and check a reply against 20 agents, as the catalog's search does.
const DEFAULT_SEARCH_LIMIT = 20;

const SEARCH_AGENT: AcpRegistrySearchAgent = {
  id: INVINCIBLE_AGENT_ID,
  name: NAME,
  version: INVINCIBLE_AGENT_VERSION,
  description: DESCRIPTION,
  authors: AUTHORS,
  license: "Apache-2.0",
  website: null,
  repository: REPOSITORY,
  icon: null,
  // npm installs it, at the exact version and tarball the release pins.
  distribution: "npx",
  integrity: "registry",
};

const Receipt = Schema.Struct({ version: Schema.String, integrity: Schema.String });
const decodeReceipt = Schema.decodeUnknownOption(Schema.fromJsonString(Receipt));
const encodeReceipt = Schema.encodeSync(Schema.fromJsonString(Receipt));
const encodeLaunchIdentity = Schema.encodeSync(
  Schema.fromJsonString(
    Schema.Struct({ version: Schema.String, commandOverride: Schema.optionalKey(Schema.String) }),
  ),
);
const decodeManifest = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ name: Schema.String, version: Schema.String })),
);
// npm writes the tarball it installed, and its integrity, in the prefix's hidden lockfile, also
// with package-lock off.
const decodeHiddenLockfile = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      packages: Schema.Record(
        Schema.String,
        Schema.Struct({ integrity: Schema.optionalKey(Schema.String) }),
      ),
    }),
  ),
);

function matches(query: string): boolean {
  const text = [INVINCIBLE_AGENT_ID, NAME, ...AUTHORS, DESCRIPTION].join(" ").toLowerCase();
  return query
    .trim()
    .toLowerCase()
    .split(/\s+/u)
    .filter((term) => term.length > 0)
    .every((term) => text.includes(term));
}

const isInvincibleAgent = (settings: AcpRegistrySettings) =>
  settings.source !== "local" && settings.agentId.trim() === INVINCIBLE_AGENT_ID;

export interface InvincibleAgentOptions {
  readonly toolsDir: string;
  readonly fail: (
    reason: AcpRegistrySupport.AcpRegistryErrorReason,
    detail: string,
    cause?: unknown,
  ) => AcpRegistrySupport.AcpRegistryError;
}

/** The catalog, with Invincible-Agent's id answered here and every other one left to it. */
export const withInvincibleAgent = Effect.fn("withInvincibleAgent")(function* (
  catalog: AcpRegistrySupport.AcpRegistryCatalog["Service"],
  options: InvincibleAgentOptions,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const platform = yield* HostProcess.Platform;
  const hostEnvironment = yield* HostProcess.Environment;
  const executableResolver = yield* SpawnExecutableResolution;
  const { settings: hostSettings } = yield* ProviderHost.ProviderHost;
  const installPermit = yield* Semaphore.make(1);
  const { fail } = options;

  const agentDirectory = path.join(options.toolsDir, INVINCIBLE_AGENT_ID);
  const installRoot = path.join(agentDirectory, INVINCIBLE_AGENT_VERSION);
  const packageRoot = (prefix: string) => path.join(prefix, "node_modules", PACKAGE_NAME);
  const cliPath = (prefix: string) => path.join(packageRoot(prefix), "dist", "cli.js");

  const resolveExecutable = (command: string, environment: NodeJS.ProcessEnv) =>
    Effect.promise(async () => executableResolver(command, platform, environment));

  const requireModel = (environment: NodeJS.ProcessEnv) =>
    environment[MODEL_VARIABLE]?.trim()
      ? Effect.void
      : Effect.fail(
          fail(
            "agent_not_configured",
            `Invincible-Agent needs a model: set ${MODEL_VARIABLE} in this agent's environment variables, and its API key (DEEPSEEK_API_KEY, ANTHROPIC_API_KEY and the like) as a secret. An OpenAI-compatible endpoint also needs INVINCIBLE_AGENT_BASE_URL.`,
          ),
        );

  const run = Effect.fn("InvincibleAgent.run")(function* (
    command: string,
    args: ReadonlyArray<string>,
    env: NodeJS.ProcessEnv,
    timeout: Duration.Input,
  ) {
    const resolved = yield* resolveSpawnCommand(command, args, { env });
    return yield* Effect.gen(function* () {
      const child = yield* spawner.spawn(
        // In the agent's own folder: never a project's .npmrc.
        ChildProcess.make(resolved.command, resolved.args, {
          cwd: agentDirectory,
          env,
          shell: resolved.shell,
        }),
      );
      yield* Effect.addFinalizer(() => child.kill().pipe(Effect.ignore));
      const [stdout, stderr, exitCode] = yield* Effect.all(
        [
          collectUint8StreamText({ stream: child.stdout, maxBytes: 64 * 1_024 }),
          child.stderr.pipe(
            Stream.decodeText(),
            Stream.runFold(
              () => "",
              (tail, text) => `${tail}${text}`.slice(-MAX_ERROR_TAIL_CHARS),
            ),
          ),
          child.exitCode,
        ],
        { concurrency: "unbounded" },
      );
      return { stdout: stdout.text.trim(), stderr: stderr.trim(), exitCode: Number(exitCode) };
    }).pipe(
      Effect.scoped,
      Effect.timeoutOrElse({
        duration: timeout,
        orElse: () => Effect.fail(fail("install_failed", `Timed out running '${command}'.`)),
      }),
    );
  });

  const isInstalled = Effect.gen(function* () {
    const receipt = yield* fileSystem.readFileString(path.join(installRoot, "installed.json")).pipe(
      Effect.map(decodeReceipt),
      Effect.orElseSucceed(() => Option.none()),
    );
    if (
      Option.isNone(receipt) ||
      receipt.value.version !== INVINCIBLE_AGENT_VERSION ||
      receipt.value.integrity !== INVINCIBLE_AGENT_INTEGRITY
    ) {
      return false;
    }
    return yield* fileSystem.exists(cliPath(installRoot)).pipe(Effect.orElseSucceed(() => false));
  });

  // Installed in a folder of its own and moved into place whole, so a stopped install never looks
  // installed; the tarball must be the pinned one, and its own --version must name the pin.
  const install = Effect.fn("InvincibleAgent.install")(function* (environment: NodeJS.ProcessEnv) {
    if (yield* isInstalled) return;
    const npm = yield* resolveExecutable("npm", environment);
    if (npm === undefined) {
      return yield* fail(
        "runner_unavailable",
        "Invincible-Agent is installed with npm, which isn't on this server's PATH.",
      );
    }
    const node = yield* resolveExecutable("node", environment);
    if (node === undefined) {
      return yield* fail(
        "runner_unavailable",
        "Invincible-Agent runs on Node.js, which isn't on this server's PATH.",
      );
    }
    yield* fileSystem.makeDirectory(agentDirectory, { recursive: true });
    yield* Effect.acquireUseRelease(
      fileSystem.makeTempDirectory({ directory: agentDirectory, prefix: ".install-" }),
      (staging) =>
        Effect.gen(function* () {
          // A project install into the folder. A server started by npm has npm_config_* variables
          // that would point it elsewhere.
          const npmEnvironment = Object.fromEntries(
            Object.entries(environment).filter(
              ([key]) => !/^npm_config_(?:prefix|global|location)$/iu.test(key),
            ),
          );
          // The published package carries its build, so no script of it or its dependencies runs.
          const installed = yield* run(
            npm,
            [
              "install",
              "--ignore-scripts",
              "--no-audit",
              "--no-fund",
              "--prefix",
              staging,
              `${PACKAGE_NAME}@${INVINCIBLE_AGENT_VERSION}`,
            ],
            npmEnvironment,
            INSTALL_TIMEOUT,
          );
          if (installed.exitCode !== 0) {
            return yield* fail(
              "install_failed",
              `npm could not install Invincible-Agent ${INVINCIBLE_AGENT_VERSION} (exit code ${installed.exitCode}): ${installed.stderr}`,
            );
          }
          const manifest = yield* fileSystem
            .readFileString(path.join(packageRoot(staging), "package.json"))
            .pipe(
              Effect.map(decodeManifest),
              Effect.orElseSucceed(() => Option.none()),
            );
          if (
            Option.isNone(manifest) ||
            manifest.value.name !== PACKAGE_NAME ||
            manifest.value.version !== INVINCIBLE_AGENT_VERSION
          ) {
            const found = Option.isSome(manifest)
              ? `${manifest.value.name} ${manifest.value.version}`
              : "no package";
            return yield* fail(
              "install_failed",
              `npm installed ${found}, not ${PACKAGE_NAME} ${INVINCIBLE_AGENT_VERSION}.`,
            );
          }
          const lockfile = yield* fileSystem
            .readFileString(path.join(staging, "node_modules", ".package-lock.json"))
            .pipe(
              Effect.map(decodeHiddenLockfile),
              Effect.orElseSucceed(() => Option.none()),
            );
          const integrity = Option.isSome(lockfile)
            ? lockfile.value.packages[`node_modules/${PACKAGE_NAME}`]?.integrity
            : undefined;
          if (integrity !== INVINCIBLE_AGENT_INTEGRITY) {
            return yield* fail(
              "install_failed",
              `npm installed ${PACKAGE_NAME} ${INVINCIBLE_AGENT_VERSION} from a tarball whose integrity is ${integrity ?? "unknown"}, not the pinned ${INVINCIBLE_AGENT_INTEGRITY}.`,
            );
          }
          const reported = yield* run(
            node,
            [cliPath(staging), "--version"],
            environment,
            VERSION_TIMEOUT,
          );
          if (reported.exitCode !== 0 || reported.stdout !== INVINCIBLE_AGENT_VERSION) {
            return yield* fail(
              "install_failed",
              `The installed Invincible-Agent reports version "${reported.stdout}", not ${INVINCIBLE_AGENT_VERSION}: ${reported.stderr}`,
            );
          }
          yield* fileSystem.writeFileString(
            path.join(staging, "installed.json"),
            `${encodeReceipt({ version: INVINCIBLE_AGENT_VERSION, integrity: INVINCIBLE_AGENT_INTEGRITY })}\n`,
          );
          // A copy without a valid receipt is an install that stopped part way.
          yield* fileSystem.remove(installRoot, { recursive: true, force: true });
          yield* fileSystem.rename(staging, installRoot);
        }),
      (staging) => fileSystem.remove(staging, { recursive: true, force: true }).pipe(Effect.ignore),
    );
  });
  const ensureInstalled = (environment: NodeJS.ProcessEnv) =>
    installPermit
      .withPermits(1)(install(environment))
      .pipe(
        Effect.catchTags({
          PlatformError: (cause) =>
            Effect.fail(fail("install_failed", "Could not install Invincible-Agent.", cause)),
        }),
      );

  const search: AcpRegistrySupport.AcpRegistryCatalog["Service"]["search"] = Effect.fn(
    "InvincibleAgent.search",
  )(function* (input) {
    // The pinned agent stands for the id, should the registry list one by it too.
    const others = (result: AcpRegistrySearchResult) =>
      result.agents.filter((agent) => agent.id !== INVINCIBLE_AGENT_ID);
    if (!matches(input.query) || (yield* resolveExecutable("npm", hostEnvironment)) === undefined) {
      return { agents: others(yield* catalog.search(input)) };
    }
    // Offered even while the registry can't be reached: nothing of it comes from there.
    const listed = yield* catalog.search(input).pipe(
      Effect.map(others),
      Effect.orElseSucceed((): ReadonlyArray<AcpRegistrySearchAgent> => []),
    );
    return { agents: [SEARCH_AGENT, ...listed].slice(0, input.limit ?? DEFAULT_SEARCH_LIMIT) };
  });

  const prepare: AcpRegistrySupport.AcpRegistryCatalog["Service"]["prepare"] = Effect.fn(
    "InvincibleAgent.prepare",
  )(function* (input) {
    if (input.agentId.trim() !== INVINCIBLE_AGENT_ID) return yield* catalog.prepare(input);
    yield* ensureInstalled(hostEnvironment);
    return {
      agentId: INVINCIBLE_AGENT_ID,
      version: INVINCIBLE_AGENT_VERSION,
      distribution: "npx" as const,
      prepared: true as const,
    };
  });

  const inspect: AcpRegistrySupport.AcpRegistryCatalog["Service"]["inspect"] = Effect.fn(
    "InvincibleAgent.inspect",
  )(function* (settings, environment) {
    if (!isInvincibleAgent(settings)) return yield* catalog.inspect(settings, environment);
    const env = environment ?? hostEnvironment;
    yield* requireModel(env);
    const override = settings.commandPath.trim();
    // The settings' executable override runs in place of the installed copy, as for any agent.
    // A copy not yet installed is installed with the server's own npm and node (as `resolve`
    // installs it), and runs on the agent's node.
    const runners: ReadonlyArray<readonly [string, NodeJS.ProcessEnv]> = override
      ? [[override, env]]
      : (yield* isInstalled)
        ? [["node", env]]
        : [
            ["npm", hostEnvironment],
            ["node", hostEnvironment],
            ["node", env],
          ];
    for (const [runner, from] of runners) {
      if ((yield* resolveExecutable(runner, from)) === undefined) {
        return {
          status: "missing_runner",
          agentId: INVINCIBLE_AGENT_ID,
          version: INVINCIBLE_AGENT_VERSION,
          distribution: "npx",
          runner,
        } as const;
      }
    }
    return {
      status: "ready",
      agentId: INVINCIBLE_AGENT_ID,
      version: override ? null : INVINCIBLE_AGENT_VERSION,
      distribution: "npx",
      launchIdentity: encodeLaunchIdentity({
        version: INVINCIBLE_AGENT_VERSION,
        ...(override ? { commandOverride: override } : {}),
      }),
      documentationUrl: REPOSITORY,
    } as const;
  });

  const resolve: AcpRegistrySupport.AcpRegistryCatalog["Service"]["resolve"] = Effect.fn(
    "InvincibleAgent.resolve",
  )(function* (settings, cwd, environment) {
    if (!isInvincibleAgent(settings)) return yield* catalog.resolve(settings, cwd, environment);
    const env = environment ?? hostEnvironment;
    yield* requireModel(env);
    const override = settings.commandPath.trim();
    // Installed with the server's own variables: the agent's hold its keys.
    if (!override) yield* ensureInstalled(hostEnvironment);
    const command = yield* resolveExecutable(override || "node", env);
    if (command === undefined) {
      return yield* fail(
        "runner_unavailable",
        override
          ? `Invincible-Agent's executable '${override}' isn't on this agent's PATH.`
          : "Invincible-Agent runs on Node.js, which isn't on this agent's PATH.",
      );
    }
    return {
      distribution: "npx" as const,
      spawn: {
        command,
        args: override ? ["acp"] : [cliPath(installRoot), "acp"],
        cwd,
        env,
      },
    };
  });

  const uninstallManagedBinary: AcpRegistrySupport.AcpRegistryCatalog["Service"]["uninstallManagedBinary"] =
    (input) => {
      if (input.agentId.trim() !== INVINCIBLE_AGENT_ID) {
        return catalog.uninstallManagedBinary(input);
      }
      return hostSettings
        .withSnapshot((settings) =>
          installPermit.withPermits(1)(
            Effect.gen(function* () {
              const referenced = Object.values(settings.providerInstances).some((instance) => {
                const config = instance.config;
                return (
                  instance.driver === "acpRegistry" &&
                  typeof config === "object" &&
                  config !== null &&
                  (config as Record<string, unknown>).source !== "local" &&
                  String((config as Record<string, unknown>).agentId ?? "").trim() ===
                    INVINCIBLE_AGENT_ID
                );
              });
              if (referenced) return { agentId: INVINCIBLE_AGENT_ID, removed: false };
              const existed = yield* fileSystem.exists(agentDirectory);
              if (existed) yield* fileSystem.remove(agentDirectory, { recursive: true });
              return { agentId: INVINCIBLE_AGENT_ID, removed: existed };
            }),
          ),
        )
        .pipe(
          Effect.mapError((cause) =>
            fail("install_failed", "Could not remove Invincible-Agent's install.", cause),
          ),
        );
    };

  return {
    ...catalog,
    search,
    prepare,
    inspect,
    resolve,
    uninstallManagedBinary,
  } satisfies AcpRegistrySupport.AcpRegistryCatalog["Service"];
});
