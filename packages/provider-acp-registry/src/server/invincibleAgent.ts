/**
 * Invincible-Agent beside the ACP Registry's agents (FORK.md, "How it differs"). It is on neither
 * the registry nor npm, so npm builds the pinned commit from GitHub into a folder of its own; a
 * release moves the pin. Its model and API key are its own environment variables.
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
/** The commit every server of a release installs; only a reviewed change moves it. */
export const INVINCIBLE_AGENT_COMMIT = "d591f77838e67e87d42833c4352ec008eb45535c";
/** Its package.json's at that commit, which the installed copy must report. */
const PACKAGE_VERSION = "0.1.0";
const PACKAGE_NAME = "invincible-agent";
/** As the app shows it: the package's version with the commit, so two commits never read alike. */
export const INVINCIBLE_AGENT_VERSION = `${PACKAGE_VERSION}+${INVINCIBLE_AGENT_COMMIT.slice(0, 12)}`;
// Over HTTPS, which a server without GitHub SSH keys reaches too.
const PACKAGE_SPEC = `git+https://github.com/amiriteorg/invincible-agent.git#${INVINCIBLE_AGENT_COMMIT}`;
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
  // npm installs it, from a commit git's hash pins as an npx package's exact version would.
  distribution: "npx",
  integrity: "registry",
};

const Receipt = Schema.Struct({ commit: Schema.String, version: Schema.String });
const decodeReceipt = Schema.decodeUnknownOption(Schema.fromJsonString(Receipt));
const encodeReceipt = Schema.encodeSync(Schema.fromJsonString(Receipt));
const encodeLaunchIdentity = Schema.encodeSync(
  Schema.fromJsonString(
    Schema.Struct({ commit: Schema.String, commandOverride: Schema.optionalKey(Schema.String) }),
  ),
);
const decodeManifest = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ name: Schema.String, version: Schema.String })),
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
  const installRoot = path.join(agentDirectory, INVINCIBLE_AGENT_COMMIT);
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
      receipt.value.commit !== INVINCIBLE_AGENT_COMMIT ||
      receipt.value.version !== PACKAGE_VERSION
    ) {
      return false;
    }
    return yield* fileSystem.exists(cliPath(installRoot)).pipe(Effect.orElseSucceed(() => false));
  });

  // Built in a folder of its own and moved into place whole, so a stopped install never looks
  // installed; then its own --version must name the pinned version.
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
          // A project install into the folder: npm 11 installs a git package globally without
          // the dev dependencies its prepare script builds with. A server started by npm has
          // npm_config_* variables that would point it elsewhere.
          const npmEnvironment = Object.fromEntries(
            Object.entries(environment).filter(
              ([key]) => !/^npm_config_(?:prefix|global|location)$/iu.test(key),
            ),
          );
          // npm 12 fetches no git package unless allowed (EALLOWGIT); npm 11 knows the setting, npm 10 ignores it.
          const installed = yield* run(
            npm,
            [
              "install",
              "--allow-git=root",
              "--no-audit",
              "--no-fund",
              "--prefix",
              staging,
              PACKAGE_SPEC,
            ],
            npmEnvironment,
            INSTALL_TIMEOUT,
          );
          if (installed.exitCode !== 0) {
            // What npm printed goes in the cause only (docs/internals/02_effect-services.md, "Safe values").
            return yield* fail(
              "install_failed",
              `npm could not install Invincible-Agent ${INVINCIBLE_AGENT_VERSION} (exit code ${installed.exitCode}).`,
              new Error(`npm install: ${installed.stderr}`),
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
            manifest.value.version !== PACKAGE_VERSION
          ) {
            const found = Option.isSome(manifest)
              ? `${manifest.value.name} ${manifest.value.version}`
              : "no package";
            return yield* fail(
              "install_failed",
              `npm didn't install ${PACKAGE_NAME} ${PACKAGE_VERSION}.`,
              new Error(`npm installed ${found}`),
            );
          }
          const reported = yield* run(
            node,
            [cliPath(staging), "--version"],
            environment,
            VERSION_TIMEOUT,
          );
          if (reported.exitCode !== 0 || reported.stdout !== PACKAGE_VERSION) {
            return yield* fail(
              "install_failed",
              `The installed Invincible-Agent doesn't report version ${PACKAGE_VERSION} (exit code ${reported.exitCode}).`,
              new Error(`--version printed "${reported.stdout}": ${reported.stderr}`),
            );
          }
          yield* fileSystem.writeFileString(
            path.join(staging, "installed.json"),
            `${encodeReceipt({ commit: INVINCIBLE_AGENT_COMMIT, version: PACKAGE_VERSION })}\n`,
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
    // A copy not yet installed is built with the server's own npm and node (as `resolve` builds
    // it), and runs on the agent's node.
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
        commit: INVINCIBLE_AGENT_COMMIT,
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
    // Built with the server's own variables: npm runs every package's install scripts, and the
    // agent's hold its keys.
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
      const kept = { agentId: INVINCIBLE_AGENT_ID, removed: false };
      return hostSettings
        .withSnapshot((settings) => {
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
          if (referenced) return Effect.succeed(kept);
          // An install under way is someone preparing it: left alone, so nothing here waits on npm
          // while it holds the server's settings.
          return installPermit
            .withPermitsIfAvailable(1)(
              Effect.gen(function* () {
                const existed = yield* fileSystem.exists(agentDirectory);
                if (existed) yield* fileSystem.remove(agentDirectory, { recursive: true });
                return { agentId: INVINCIBLE_AGENT_ID, removed: existed };
              }),
            )
            .pipe(Effect.map(Option.getOrElse(() => kept)));
        })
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
