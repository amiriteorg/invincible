// @effect-diagnostics nodeBuiltinImport:off -- the stand-in `bws` is a real script in a temp folder.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as PlatformError from "effect/PlatformError";
import * as Redacted from "effect/Redacted";
import * as References from "effect/References";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { ChildProcessSpawner } from "effect/process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { BitwardenAccessToken, BitwardenServerUrl } from "../shared/definition.ts";
import { driver, makeDriver } from "./driver.ts";

const encoder = new TextEncoder();
// Obviously fake: the shape of a machine account access token, none of its values.
const TOKEN = BitwardenAccessToken.make(
  "0.00000000-0000-4000-8000-000000000000.fakefakefakefakefakefakefake00:ZmFrZWZha2VmYWtlZmFrZQ==",
);
const SECRET_ID = "4d2b8c1e-3f5a-4b7c-9d0e-1f2a3b4c5d6e";
const OTHER_ID = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
const SECRET_VALUE = "fake-secret-value-for-tests";
const HOST_ENV = {
  PATH: "/usr/bin:/bin",
  HOME: "/home/someone",
  BWS_SERVER_URL: "https://attacker.invalid",
  BWS_PROFILE: "other",
  BWS_CONFIG_FILE: "/tmp/other-config",
  BWS_ACCESS_TOKEN: "0.inherited-token-must-not-be-used",
};

const secretJson = (id: string, value: string) =>
  `${JSON.stringify(
    {
      object: "secret",
      id,
      organizationId: "11111111-1111-4111-8111-111111111111",
      projectId: null,
      key: "OPENAI_API_KEY",
      value,
      note: "",
      creationDate: "2026-01-01T00:00:00Z",
      revisionDate: "2026-01-01T00:00:00Z",
    },
    null,
    2,
  )}\n`;

type BwsResult = {
  readonly stdout?: string;
  readonly stderr?: string;
  readonly code?: number;
  readonly hang?: boolean;
  readonly missing?: boolean;
};

interface Invocation {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly env: Readonly<Record<string, string | Redacted.Redacted<string> | undefined>>;
  readonly extendEnv: boolean | undefined;
}

function fakeBws(answer: (args: ReadonlyArray<string>) => BwsResult) {
  const invocations: Array<Invocation> = [];
  const spawned = Deferred.makeUnsafe<void>();
  const layer = Layer.mergeAll(
    NodeFileSystem.layer,
    NodeCrypto.layer,
    Layer.succeed(
      ChildProcessSpawner.ChildProcessSpawner,
      ChildProcessSpawner.make((command) =>
        Effect.suspend(() => {
          const {
            command: binary,
            args,
            options,
          } = command as unknown as {
            readonly command: string;
            readonly args: ReadonlyArray<string>;
            readonly options: {
              readonly env?: Invocation["env"];
              readonly extendEnv?: boolean;
            };
          };
          invocations.push({
            command: binary,
            args,
            env: options.env ?? {},
            extendEnv: options.extendEnv,
          });
          Deferred.doneUnsafe(spawned, Effect.void);
          const result = answer(args);
          if (result.missing) {
            return Effect.fail(
              PlatformError.systemError({
                _tag: "NotFound",
                module: "ChildProcess",
                method: "spawn",
                description: "spawn bws ENOENT",
              }),
            );
          }
          const exitCode = result.hang
            ? Effect.never
            : Effect.succeed(ChildProcessSpawner.ExitCode(result.code ?? 0));
          return Effect.succeed(
            ChildProcessSpawner.makeHandle({
              pid: ChildProcessSpawner.ProcessId(1),
              exitCode,
              exitStatus: Effect.map(exitCode, (code) => ({ _tag: "Exited", code })),
              isRunning: Effect.succeed(false),
              kill: () => Effect.void,
              unref: Effect.succeed(Effect.void),
              stdin: Sink.drain,
              stdout: Stream.make(encoder.encode(result.stdout ?? "")),
              stderr: Stream.make(encoder.encode(result.stderr ?? "")),
              all: Stream.empty,
              getInputFd: () => Sink.drain,
              getOutputFd: () => Stream.empty,
            }),
          );
        }),
      ),
    ),
  );
  return { layer, invocations, spawned };
}

/** Every log line, with its annotations, as one string each. */
function captureLogs() {
  const lines: Array<string> = [];
  const layer = Logger.layer(
    [
      Logger.make(({ message, fiber }) => {
        lines.push(
          JSON.stringify({ message, annotations: fiber.getRef(References.CurrentLogAnnotations) }),
        );
      }),
    ],
    { mergeWithExisting: false },
  );
  return { layer, lines };
}

const idOf = (args: ReadonlyArray<string>) => args[args.indexOf("get") + 1];
const env = Effect.provideService(HostProcess.Environment, HOST_ENV);

describe("Bitwarden Secrets Manager driver", () => {
  it.effect("reads a secret's value, with the token only in the environment", () => {
    const bws = fakeBws((args) => ({ stdout: secretJson(idOf(args)!, SECRET_VALUE) }));
    return Effect.gen(function* () {
      assert.deepStrictEqual(yield* driver.read({ accessToken: TOKEN }, [`bws://${SECRET_ID}`]), [
        SECRET_VALUE,
      ]);
      assert.strictEqual(bws.invocations.length, 1);
      const [invocation] = bws.invocations;
      assert.strictEqual(invocation?.command, "bws");
      assert.deepStrictEqual(invocation?.args, ["secret", "get", SECRET_ID, "--output", "json"]);
      assert.isFalse(JSON.stringify(invocation?.args).includes(TOKEN));
      assert.isTrue(invocation?.extendEnv !== true);
      const token = invocation?.env.BWS_ACCESS_TOKEN;
      assert.isTrue(Redacted.isRedacted(token));
      assert.strictEqual(Redacted.isRedacted(token) ? Redacted.value(token) : token, TOKEN);
    }).pipe(env, Effect.provide(bws.layer));
  });

  it.effect("passes the server URL only when one is set", () => {
    const bws = fakeBws((args) => ({ stdout: secretJson(idOf(args)!, SECRET_VALUE) }));
    return Effect.gen(function* () {
      yield* driver.read(
        { accessToken: TOKEN, serverUrl: BitwardenServerUrl.make("https://vault.bitwarden.eu") },
        [`bws://${SECRET_ID}`],
      );
      yield* driver.read({ accessToken: TOKEN }, [`bws://${OTHER_ID}`]);
      assert.deepStrictEqual(
        bws.invocations.map((invocation) => invocation.args),
        [
          [
            "secret",
            "get",
            SECRET_ID,
            "--output",
            "json",
            "--server-url",
            "https://vault.bitwarden.eu",
          ],
          ["secret", "get", OTHER_ID, "--output", "json"],
        ],
      );
    }).pipe(env, Effect.provide(bws.layer));
  });

  it.effect(
    "keeps the server's own bws settings out, so the token goes only where it was set",
    () => {
      const bws = fakeBws((args) => ({ stdout: secretJson(idOf(args)!, SECRET_VALUE) }));
      return Effect.gen(function* () {
        yield* driver.read({ accessToken: TOKEN }, [`bws://${SECRET_ID}`]);
        const passed = bws.invocations[0]?.env ?? {};
        assert.deepStrictEqual(Object.keys(passed).toSorted(), [
          "BWS_ACCESS_TOKEN",
          "HOME",
          "PATH",
        ]);
        assert.strictEqual(passed.PATH, HOST_ENV.PATH);
      }).pipe(env, Effect.provide(bws.layer));
    },
  );

  it.effect("reads several secrets one call each, in order, and a failed one as undefined", () => {
    const bws = fakeBws((args) =>
      idOf(args) === OTHER_ID
        ? {
            code: 1,
            stderr:
              'Error: \n   0: Received error message from server: [404 Not Found] {"message":"Resource not found."}\n',
          }
        : { stdout: secretJson(idOf(args)!, SECRET_VALUE) },
    );
    return Effect.gen(function* () {
      const values = yield* driver.read({ accessToken: TOKEN }, [
        `bws://${OTHER_ID}`,
        `bws://${SECRET_ID}`,
      ]);
      assert.deepStrictEqual(values, [undefined, SECRET_VALUE]);
      assert.deepStrictEqual(
        bws.invocations.map((invocation) => idOf(invocation.args)),
        [OTHER_ID, SECRET_ID],
      );
    }).pipe(env, Effect.provide(bws.layer));
  });

  it.effect("passes a value on verbatim and reads an empty one as undefined", () => {
    const bws = fakeBws((args) => ({
      stdout: secretJson(idOf(args)!, idOf(args) === SECRET_ID ? " padded\n" : "  "),
    }));
    return Effect.gen(function* () {
      assert.deepStrictEqual(
        yield* driver.read({ accessToken: TOKEN }, [`bws://${SECRET_ID}`, `bws://${OTHER_ID}`]),
        [" padded\n", undefined],
      );
    }).pipe(env, Effect.provide(bws.layer));
  });

  describe("failures say why, without the token, the secret or what bws printed", () => {
    const failures: ReadonlyArray<{
      readonly name: string;
      readonly result: BwsResult;
      readonly said: string;
    }> = [
      {
        name: "the CLI is missing",
        result: { missing: true },
        said: "bws, the Bitwarden Secrets Manager CLI, is not installed",
      },
      {
        name: "the token is malformed",
        result: {
          code: 1,
          stderr: `Error: \n   0: Access token is not in a valid format: ${TOKEN}\n`,
        },
        said: "not a valid machine account access token",
      },
      {
        name: "the token is rejected",
        result: {
          code: 1,
          stderr: `Error: \n   0: Received error message from server: [400 Bad Request] {"error":"invalid_client"} ${TOKEN}\n`,
        },
        said: "rejected the machine account access token",
      },
      {
        name: "the secret is not found or not shared with the machine account",
        result: {
          code: 1,
          stderr:
            'Error: \n   0: Received error message from server: [404 Not Found] {"message":"Resource not found."}\n',
        },
        said: "no secret with this ID that the machine account can read",
      },
      {
        name: "the machine account may not read it",
        result: {
          code: 1,
          stderr: "Error: \n   0: Received error message from server: [403 Forbidden]\n",
        },
        said: "machine account has no access",
      },
      {
        name: "Bitwarden limits the rate",
        result: {
          code: 1,
          stderr: "Error: \n   0: Received error message from server: [429 Too Many Requests]\n",
        },
        said: "too many requests",
      },
      {
        name: "bws prints something that is not a secret",
        result: { stdout: `not json ${SECRET_VALUE}` },
        said: "unexpected output",
      },
      {
        name: "bws fails some other way",
        result: {
          code: 2,
          stderr: `\u001b[31mError:\u001b[0m something else ${TOKEN} ${SECRET_VALUE}\n`,
        },
        said: "bws failed",
      },
    ];
    it.effect.each(failures)("$name", ({ result, said }) => {
      const bws = fakeBws(() => result);
      const logs = captureLogs();
      return Effect.gen(function* () {
        assert.deepStrictEqual(yield* driver.read({ accessToken: TOKEN }, [`bws://${SECRET_ID}`]), [
          undefined,
        ]);
        const logged = logs.lines.join("\n");
        assert.include(logged, said);
        assert.notInclude(logged, TOKEN);
        assert.notInclude(logged, TOKEN.slice(2, 38));
        assert.notInclude(logged, SECRET_VALUE);
        assert.notInclude(logged, "invalid_client");
      }).pipe(env, Effect.provide(Layer.merge(bws.layer, logs.layer)));
    });
  });

  it.effect("stops at the read timeout and starts no read after it", () => {
    const bws = fakeBws(() => ({ hang: true }));
    return Effect.gen(function* () {
      const reading = yield* driver
        .read({ accessToken: TOKEN }, [`bws://${SECRET_ID}`, `bws://${OTHER_ID}`])
        .pipe(Effect.forkChild);
      yield* Deferred.await(bws.spawned);
      yield* TestClock.adjust("1 minute");
      assert.deepStrictEqual(yield* Fiber.join(reading), [undefined, undefined]);
      assert.strictEqual(bws.invocations.length, 1);
    }).pipe(env, Effect.provide(bws.layer));
  });

  it.effect("reads nothing for a reference that is not a secret id", () => {
    const bws = fakeBws(() => ({ stdout: secretJson(SECRET_ID, SECRET_VALUE) }));
    return Effect.gen(function* () {
      assert.deepStrictEqual(
        yield* driver.read({ accessToken: TOKEN }, ["bws://--help", `bws://${SECRET_ID}`]),
        [undefined, SECRET_VALUE],
      );
      assert.strictEqual(bws.invocations.length, 1);
    }).pipe(env, Effect.provide(bws.layer));
  });
});

// A stand-in `bws` on disk, run through the real spawner: what reaches the process is what it saw.
const STAND_IN = `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const seen = {
  args,
  tokenMatches: process.env.BWS_ACCESS_TOKEN === ${JSON.stringify(TOKEN)},
  bwsVariables: Object.keys(process.env).filter((name) => name.startsWith("BWS_")).sort(),
};
fs.appendFileSync(process.env.STAND_IN_LOG, JSON.stringify(seen) + "\\n");
if (!seen.tokenMatches) {
  process.stderr.write('Error: \\n   0: Received error message from server: [400 Bad Request] {"error":"invalid_client"}\\n');
  process.exit(1);
}
const id = args[args.indexOf("get") + 1];
if (id !== ${JSON.stringify(SECRET_ID)}) {
  process.stderr.write('Error: \\n   0: Received error message from server: [404 Not Found] {"message":"Resource not found."}\\n');
  process.exit(1);
}
process.stdout.write(${JSON.stringify(secretJson(SECRET_ID, SECRET_VALUE))});
`;

function standIn() {
  const folder = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "bws-stand-in-"));
  const binary = NodePath.join(folder, "bws");
  NodeFS.writeFileSync(binary, STAND_IN, { mode: 0o755 });
  const log = NodePath.join(folder, "seen.jsonl");
  NodeFS.writeFileSync(log, "");
  const hostEnv = { ...process.env, ...HOST_ENV, PATH: process.env.PATH ?? "", STAND_IN_LOG: log };
  const seen = () =>
    NodeFS.readFileSync(log, "utf8")
      .split("\n")
      .filter((line) => line.length > 0)
      .map(
        (line) =>
          JSON.parse(line) as {
            readonly args: ReadonlyArray<string>;
            readonly tokenMatches: boolean;
            readonly bwsVariables: ReadonlyArray<string>;
          },
      );
  return {
    binary,
    seen,
    provide: Effect.provideService(HostProcess.Environment, hostEnv),
    remove: () => NodeFS.rmSync(folder, { recursive: true, force: true }),
  };
}

describe.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "Bitwarden Secrets Manager driver with a stand-in bws",
  () => {
    it.live("reads the secret, and bws gets the token from its environment alone", () => {
      const bws = standIn();
      const logs = captureLogs();
      return Effect.gen(function* () {
        const read = makeDriver({ binary: bws.binary }).read;
        assert.deepStrictEqual(
          yield* read({ accessToken: TOKEN }, [`bws://${SECRET_ID}`, `bws://${OTHER_ID}`]),
          [SECRET_VALUE, undefined],
        );
        const seen = bws.seen();
        assert.deepStrictEqual(
          seen.map((one) => one.args),
          [
            ["secret", "get", SECRET_ID, "--output", "json"],
            ["secret", "get", OTHER_ID, "--output", "json"],
          ],
        );
        assert.isTrue(seen.every((one) => one.tokenMatches));
        assert.deepStrictEqual(seen[0]?.bwsVariables, ["BWS_ACCESS_TOKEN"]);
        assert.include(
          logs.lines.join("\n"),
          "no secret with this ID that the machine account can read",
        );
        assert.notInclude(logs.lines.join("\n"), TOKEN);
      }).pipe(
        bws.provide,
        Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, logs.layer)),
        Effect.ensuring(Effect.sync(bws.remove)),
      );
    });

    it.live("reads a rejected token as undefined and says so", () => {
      const bws = standIn();
      const logs = captureLogs();
      const wrong = BitwardenAccessToken.make(
        "0.00000000-0000-4000-8000-000000000001.wrongwrongwrongwrongwrongwrong0:ZmFrZWZha2VmYWtlZmFrZQ==",
      );
      return Effect.gen(function* () {
        const read = makeDriver({ binary: bws.binary }).read;
        assert.deepStrictEqual(yield* read({ accessToken: wrong }, [`bws://${SECRET_ID}`]), [
          undefined,
        ]);
        const logged = logs.lines.join("\n");
        assert.include(logged, "rejected the machine account access token");
        assert.notInclude(logged, wrong);
      }).pipe(
        bws.provide,
        Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, logs.layer)),
        Effect.ensuring(Effect.sync(bws.remove)),
      );
    });

    it.live("reads nothing, and says bws is missing, when there is no bws", () => {
      const bws = standIn();
      const logs = captureLogs();
      return Effect.gen(function* () {
        const read = makeDriver({
          binary: NodePath.join(NodePath.dirname(bws.binary), "absent", "bws"),
        }).read;
        assert.deepStrictEqual(yield* read({ accessToken: TOKEN }, [`bws://${SECRET_ID}`]), [
          undefined,
        ]);
        assert.include(
          logs.lines.join("\n"),
          "bws, the Bitwarden Secrets Manager CLI, is not installed",
        );
        assert.deepStrictEqual(bws.seen(), []);
      }).pipe(
        bws.provide,
        Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, logs.layer)),
        Effect.ensuring(Effect.sync(bws.remove)),
      );
    });
  },
);
