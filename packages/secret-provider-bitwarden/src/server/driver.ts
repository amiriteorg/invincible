import {
  isCommandMissingCause,
  spawnAndCollect,
} from "@t3tools/provider-core/server/snapshotProbe";
import { defineSecretProviderDriver } from "@t3tools/secret-provider-core/server/driver";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { ChildProcess } from "effect/process";

import {
  definition,
  secretIdOf,
  type BitwardenAccessToken,
  type BitwardenSecretsManagerConfig,
} from "../shared/definition.ts";

const BWS_BINARY = "bws";
// As long as 1Password's: one deadline for every read a rebuild asks for.
const READ_TIMEOUT = Duration.seconds(45);

/** Why a read failed, as the server log says it. Never anything `bws` printed. */
type BitwardenReadFailure =
  | "cli-missing"
  | "token-invalid"
  | "token-rejected"
  | "not-found"
  | "no-access"
  | "rate-limited"
  | "unexpected-output"
  | "failed";

const FAILURE_MESSAGES: Readonly<Record<BitwardenReadFailure, string>> = {
  "cli-missing":
    "bws, the Bitwarden Secrets Manager CLI, is not installed or not on this server's PATH.",
  "token-invalid": "The access token is not a valid machine account access token.",
  "token-rejected":
    "Bitwarden rejected the machine account access token: it may be revoked or expired, or meant for another server.",
  "not-found": "Bitwarden has no secret with this ID that the machine account can read.",
  "no-access": "The machine account has no access to this secret.",
  "rate-limited":
    "Bitwarden refused too many requests from this server; the next read tries again.",
  "unexpected-output": "bws printed unexpected output instead of a secret.",
  failed: "bws failed to read the secret.",
};

// Read for its kind only: stderr can carry the token or a value, so none of it is ever logged.
const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;
function classifyStderr(stderr: string): BitwardenReadFailure {
  const text = stderr.replace(ANSI, "");
  if (/\[404\b|not found/i.test(text)) return "not-found";
  if (/\[403\b|forbidden/i.test(text)) return "no-access";
  if (/\[429\b|too many requests/i.test(text)) return "rate-limited";
  if (/access token is not in a valid format|invalid access token/i.test(text)) {
    return "token-invalid";
  }
  if (/invalid_client|invalid_grant|\[401\b|unauthori[sz]ed/i.test(text)) return "token-rejected";
  return "failed";
}

// `bws secret get` prints one secret as JSON; other fields are ignored.
const decodeSecret = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ value: Schema.String })),
);

// The server's own BWS_* settings (another server URL, profile, config file or token) would decide
// where the token goes, so the child gets none of them: only the token this provider holds.
const bwsEnvironment = Effect.fn("BitwardenDriver.environment")(function* (
  accessToken: BitwardenAccessToken,
) {
  const inherited = yield* HostProcess.Environment;
  const env: Record<string, string | Redacted.Redacted<string>> = {};
  for (const [name, value] of Object.entries(inherited)) {
    if (value !== undefined && !name.toUpperCase().startsWith("BWS_")) env[name] = value;
  }
  return {
    inherited: { ...env } as NodeJS.ProcessEnv,
    env: { ...env, BWS_ACCESS_TOKEN: Redacted.make(accessToken) },
  };
});

type ReadOutcome =
  | { readonly _tag: "Read"; readonly value: string | undefined }
  | { readonly _tag: "Failed"; readonly reason: BitwardenReadFailure; readonly exitCode?: number };

const readOne = Effect.fn("BitwardenDriver.readOne")(function* (
  binary: string,
  config: BitwardenSecretsManagerConfig,
  secretId: string,
) {
  const args = [
    "secret",
    "get",
    secretId,
    "--output",
    "json",
    ...(config.serverUrl === undefined ? [] : ["--server-url", config.serverUrl]),
  ];
  const { inherited, env } = yield* bwsEnvironment(config.accessToken);
  const spawnCommand = yield* resolveSpawnCommand(binary, args, {
    env: inherited,
    extendEnv: false,
  });
  const result = yield* spawnAndCollect(
    binary,
    ChildProcess.make(spawnCommand.command, spawnCommand.args, {
      shell: spawnCommand.shell,
      env,
      extendEnv: false,
    }),
  );
  if (result.code !== 0) {
    return {
      _tag: "Failed",
      reason: classifyStderr(result.stderr),
      exitCode: result.code,
    } satisfies ReadOutcome;
  }
  const secret = decodeSecret(result.stdout);
  if (Option.isNone(secret)) {
    return { _tag: "Failed", reason: "unexpected-output", exitCode: 0 } satisfies ReadOutcome;
  }
  // A secret is passed on verbatim; surrounding whitespace can be part of it.
  const value = secret.value.value;
  return { _tag: "Read", value: value.trim().length > 0 ? value : undefined } satisfies ReadOutcome;
});

const readLogged = Effect.fn("BitwardenDriver.readLogged")(function* (
  binary: string,
  config: BitwardenSecretsManagerConfig,
  reference: string,
) {
  const secretId = secretIdOf(reference);
  if (secretId === undefined) return undefined;
  const outcome: ReadOutcome = yield* readOne(binary, config, secretId).pipe(
    Effect.catch((error) =>
      Effect.succeed<ReadOutcome>({
        _tag: "Failed",
        reason: isCommandMissingCause(error) ? "cli-missing" : "failed",
      }),
    ),
  );
  if (outcome._tag === "Read") return outcome.value;
  yield* Effect.logWarning("Could not read a secret from Bitwarden Secrets Manager", {
    reason: outcome.reason,
    detail: FAILURE_MESSAGES[outcome.reason],
    ...(outcome.exitCode === undefined ? {} : { exitCode: outcome.exitCode }),
  });
  return undefined;
});

/** The driver, running `binary` for `bws`; the server's runs `bws` from its PATH. */
export const makeDriver = (options: { readonly binary: string }) =>
  defineSecretProviderDriver({
    kind: definition.kind,
    definition,
    read: Effect.fn("BitwardenDriver.read")(function* (config, references) {
      // `bws secret get` takes one id, so one call per secret, one at a time: Bitwarden limits the
      // rate of sign-ins from one address. One deadline covers them all.
      const values: Array<string | undefined> = references.map(() => undefined);
      const outcome = yield* Effect.forEach(
        references,
        (reference, index) =>
          readLogged(options.binary, config, reference).pipe(
            Effect.map((value) => {
              values[index] = value;
            }),
          ),
        { discard: true },
      ).pipe(Effect.timeoutOption(READ_TIMEOUT));
      if (Option.isNone(outcome)) {
        yield* Effect.logWarning("Bitwarden Secrets Manager did not answer in time", {
          references: references.length,
        });
      }
      return values;
    }),
  });

export const driver = makeDriver({ binary: BWS_BINARY });
