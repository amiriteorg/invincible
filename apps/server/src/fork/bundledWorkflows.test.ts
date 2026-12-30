/* oxlint-disable effecttsgo/node-builtin-import -- bundled workflows test inspects installed files on disk */
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";

import { loadDefinitions } from "../workflows/WorkflowRuntime.ts";
import {
  bundledWorkflowsNear,
  installBundledWorkflows,
  installBundledWorkflowsHere,
  installLogLines,
} from "./bundledWorkflows.ts";

const BUNDLED = NodePath.resolve(import.meta.dirname, "../../../../fork/workflows");

const IS_WINDOWS = HostProcess.Platform.defaultValue() === "win32";

const tempFolder = Effect.acquireRelease(
  Effect.sync(() =>
    NodeFS.realpathSync.native(
      NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "bundled-workflows-")),
    ),
  ),
  (dir) =>
    Effect.sync(() => {
      if (!IS_WINDOWS) {
        const makeWritable = (at: string) => {
          const stat = NodeFS.lstatSync(at);
          if (stat.isDirectory()) {
            NodeFS.chmodSync(at, 0o700);
            for (const name of NodeFS.readdirSync(at)) makeWritable(NodePath.join(at, name));
          } else if (stat.isFile()) {
            NodeFS.chmodSync(at, 0o600);
          }
        };
        if (NodeFS.existsSync(dir)) makeWritable(dir);
      }
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }),
);

it.live("a fresh server's empty workflows folder gets the release's bots, and they register", () =>
  Effect.gen(function* () {
    const into = NodePath.join(yield* tempFolder, "workflows");
    const report = yield* installBundledWorkflows(BUNDLED, into);
    assert.include(report.installed, "bot.ts");
    assert.include(report.installed, "lib/bot.mjs");
    assert.deepStrictEqual(report.kept, []);
    assert.include(installLogLines(report), "bot.ts: installed");
    const names = (yield* loadDefinitions(NodePath.join(into, "bot.ts"))).map((one) => one.name);
    assert.deepStrictEqual([...names].sort(), ["bot", "room", "room-open"]);
    for (const name of ["chain", "spec", "triage", "debate"]) {
      assert.include(report.installed, `${name}.ts`);
      const defined = yield* loadDefinitions(NodePath.join(into, `${name}.ts`));
      assert.deepStrictEqual(
        defined.map((one) => one.name),
        [name],
      );
    }
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.live(
  "a release upgrades what the server installed, keeps what someone edited, and leaves a deleted file out",
  () =>
    Effect.gen(function* () {
      const root = yield* tempFolder;
      const release = NodePath.join(root, "release");
      NodeFS.mkdirSync(NodePath.join(release, "lib"), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(release, "bot.ts"), "// bot v1\n");
      NodeFS.writeFileSync(NodePath.join(release, "lib", "bot.mjs"), "// lib v1\n");
      NodeFS.writeFileSync(NodePath.join(release, "lib", "team.mjs"), "// team v1\n");
      const into = NodePath.join(root, "workflows");
      yield* installBundledWorkflows(release, into);

      // The owner edits the bot and deletes a helper; then the next release changes all three.
      NodeFS.writeFileSync(NodePath.join(into, "bot.ts"), "// my own bot\n");
      NodeFS.rmSync(NodePath.join(into, "lib", "team.mjs"));
      NodeFS.writeFileSync(NodePath.join(release, "bot.ts"), "// bot v2\n");
      NodeFS.writeFileSync(NodePath.join(release, "lib", "bot.mjs"), "// lib v2\n");
      NodeFS.writeFileSync(NodePath.join(release, "lib", "team.mjs"), "// team v2\n");
      const report = yield* installBundledWorkflows(release, into);

      assert.deepStrictEqual(report.upgraded, ["lib/bot.mjs"]);
      assert.deepStrictEqual(report.kept, ["bot.ts"]);
      assert.deepStrictEqual(report.installed, []);
      assert.deepStrictEqual(report.stillDeleted, ["lib/team.mjs"]);
      assert.deepStrictEqual(installLogLines(report), [
        "lib/bot.mjs: upgraded to this release's",
        "bot.ts: kept as edited, not upgraded",
        "lib/team.mjs: deleted, stays deleted",
      ]);
      assert.strictEqual(
        NodeFS.readFileSync(NodePath.join(into, "bot.ts"), "utf8"),
        "// my own bot\n",
      );
      assert.strictEqual(
        NodeFS.readFileSync(NodePath.join(into, "lib", "bot.mjs"), "utf8"),
        "// lib v2\n",
      );
      assert.isFalse(NodeFS.existsSync(NodePath.join(into, "lib", "team.mjs")));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.live(
  "a copy put in by hand that matches the release is taken as the server's, so later releases upgrade it",
  () =>
    Effect.gen(function* () {
      const root = yield* tempFolder;
      const release = NodePath.join(root, "release");
      NodeFS.mkdirSync(NodePath.join(release, "lib"), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(release, "bot.ts"), "// bot v1\n");
      const into = NodePath.join(root, "workflows");
      NodeFS.mkdirSync(into, { recursive: true });
      NodeFS.writeFileSync(NodePath.join(into, "bot.ts"), "// bot v1\n");
      const first = yield* installBundledWorkflows(release, into);
      assert.deepStrictEqual([first.installed, first.upgraded, first.kept], [[], [], []]);
      assert.deepStrictEqual(first.adopted, ["bot.ts"]);
      assert.deepStrictEqual(installLogLines(first), [
        "bot.ts: adopted (it matched this release's), upgraded from now on",
      ]);
      NodeFS.writeFileSync(NodePath.join(release, "bot.ts"), "// bot v2\n");
      const second = yield* installBundledWorkflows(release, into);
      assert.deepStrictEqual(second.upgraded, ["bot.ts"]);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.live(
  "a release inside an app's archive, where a folder seems not to exist, puts lib/ in too",
  () =>
    Effect.gen(function* () {
      const root = yield* tempFolder;
      const release = NodePath.join(root, "server.asar", "fork", "workflows");
      const lib = NodePath.join(release, "lib");
      NodeFS.mkdirSync(lib, { recursive: true });
      NodeFS.writeFileSync(NodePath.join(release, "bot.ts"), "// bot\n");
      const into = NodePath.join(root, "workflows");
      // As the Windows app before this left it: the bot recorded, without its lib/.
      yield* installBundledWorkflows(release, into);
      NodeFS.writeFileSync(NodePath.join(lib, "bot.mjs"), "// lib\n");

      // Electron's fs.access finds an archive's files, but not its folders, which readdir lists all the same.
      const baseFs = yield* FileSystem.FileSystem;
      const archiveFs = Layer.succeed(
        FileSystem.FileSystem,
        FileSystem.makeNoop({
          ...baseFs,
          exists: (target) => (target === lib ? Effect.succeed(false) : baseFs.exists(target)),
        }),
      );
      const report = yield* installBundledWorkflows(release, into).pipe(Effect.provide(archiveFs));
      assert.deepStrictEqual(report.installed, ["lib/bot.mjs"]);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it("finds the release's fork/workflows above the running server, in its source or its build", () => {
  const found = bundledWorkflowsNear(NodePath.join(import.meta.dirname, "x.ts"));
  assert.strictEqual(Option.getOrUndefined(found), BUNDLED);
  assert.isTrue(Option.isNone(bundledWorkflowsNear(NodePath.join(NodeOS.tmpdir(), "a", "b.mjs"))));
});

it.live(
  "finds fork/workflows in a Mac app's Contents/Resources above app.asar/apps/server/dist",
  () =>
    Effect.gen(function* () {
      const root = yield* tempFolder;
      const resources = NodePath.join(root, "Invincible.app", "Contents", "Resources");
      const workflows = NodePath.join(resources, "fork", "workflows");
      NodeFS.mkdirSync(workflows, { recursive: true });
      NodeFS.writeFileSync(NodePath.join(workflows, "bot.ts"), "// bundled bot\n");
      const serverEntry = NodePath.join(resources, "app.asar", "apps", "server", "dist", "bin.mjs");
      assert.strictEqual(Option.getOrUndefined(bundledWorkflowsNear(serverEntry)), workflows);
    }).pipe(Effect.scoped),
);

it.live(
  "upgrades read-only workflow files and installs new helpers into a read-only lib folder",
  () =>
    Effect.gen(function* () {
      const root = yield* tempFolder;
      const release = NodePath.join(root, "release");
      NodeFS.mkdirSync(NodePath.join(release, "lib"), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(release, "bot.ts"), "// bot v1\n");
      NodeFS.writeFileSync(NodePath.join(release, "lib", "bot.mjs"), "// lib v1\n");
      const into = NodePath.join(root, "workflows");
      yield* installBundledWorkflows(release, into);

      // Read-only copies left from a read-only release tree (0444 files inside a 0555 lib/).
      NodeFS.chmodSync(NodePath.join(into, "bot.ts"), 0o444);
      NodeFS.chmodSync(NodePath.join(into, "lib", "bot.mjs"), 0o444);
      if (!IS_WINDOWS) {
        NodeFS.chmodSync(NodePath.join(into, "lib"), 0o555);
      }

      NodeFS.writeFileSync(NodePath.join(release, "bot.ts"), "// bot v2\n");
      NodeFS.writeFileSync(NodePath.join(release, "lib", "bot.mjs"), "// lib v2\n");
      NodeFS.writeFileSync(NodePath.join(release, "lib", "extra.mjs"), "// extra v2\n");
      const report = yield* installBundledWorkflows(release, into);

      assert.deepStrictEqual(report.upgraded, ["bot.ts", "lib/bot.mjs"]);
      assert.deepStrictEqual(report.installed, ["lib/extra.mjs"]);
      assert.strictEqual(read(into, "bot.ts"), "// bot v2\n");
      assert.strictEqual(read(into, "lib/bot.mjs"), "// lib v2\n");
      assert.strictEqual(read(into, "lib/extra.mjs"), "// extra v2\n");
      assert.deepStrictEqual(
        NodeFS.readdirSync(into).filter((name) => name.endsWith(".tmp")),
        [],
      );
      assert.deepStrictEqual(
        NodeFS.readdirSync(NodePath.join(into, "lib")).filter((name) => name.endsWith(".tmp")),
        [],
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.live(
  "continues upgrading owned files when chmod is refused on a folder owned by another user",
  () =>
    Effect.gen(function* () {
      const root = yield* tempFolder;
      const release = NodePath.join(root, "release");
      NodeFS.mkdirSync(NodePath.join(release, "lib"), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(release, "bot.ts"), "// bot v1\n");
      const into = NodePath.join(root, "workflows");
      yield* installBundledWorkflows(release, into);
      NodeFS.writeFileSync(NodePath.join(release, "bot.ts"), "// bot v2\n");

      const baseFs = yield* FileSystem.FileSystem;
      const foreignFolderFs = Layer.succeed(
        FileSystem.FileSystem,
        FileSystem.makeNoop({
          ...baseFs,
          stat: (target) =>
            baseFs
              .stat(target)
              .pipe(
                Effect.map((info) =>
                  target === into ? { ...info, mode: info.mode & ~0o200 } : info,
                ),
              ),
          chmod: (target, mode) =>
            target === into
              ? Effect.fail(
                  PlatformError.systemError({
                    _tag: "PermissionDenied",
                    module: "FileSystem",
                    method: "chmod",
                    pathOrDescriptor: target,
                    description: "EPERM",
                  }),
                )
              : baseFs.chmod(target, mode),
          writeFile: (target, data, options) =>
            NodePath.dirname(target) === into && target.endsWith(".tmp")
              ? Effect.fail(
                  PlatformError.systemError({
                    _tag: "PermissionDenied",
                    module: "FileSystem",
                    method: "writeFile",
                    pathOrDescriptor: target,
                    description: "EACCES",
                  }),
                )
              : baseFs.writeFile(target, data, options),
        }),
      );

      const report = yield* installBundledWorkflows(release, into).pipe(
        Effect.provide(foreignFolderFs),
      );
      assert.deepStrictEqual(report.upgraded, ["bot.ts"]);
      assert.strictEqual(read(into, "bot.ts"), "// bot v2\n");
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.live("a T3CODE_WORKFLOWS that names one file gets nothing put beside it", () =>
  Effect.gen(function* () {
    const root = yield* tempFolder;
    const single = NodePath.join(root, "release.ts");
    NodeFS.writeFileSync(single, "// one file\n");
    yield* installBundledWorkflowsHere(single);
    assert.deepStrictEqual(NodeFS.readdirSync(root), ["release.ts"]);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

/** A release folder with every file at `version`: bot.ts, the PR loop's and team's files, and one shared helper. */
const writeRelease = (release: string, version: string) => {
  NodeFS.mkdirSync(NodePath.join(release, "lib"), { recursive: true });
  for (const file of ["bot.ts", "pr-loop.ts", "team.ts", "lib/loop.mjs"]) {
    NodeFS.writeFileSync(NodePath.join(release, file), `// ${file} ${version}\n`);
  }
};
const read = (into: string, file: string) => NodeFS.readFileSync(NodePath.join(into, file), "utf8");

it.live(
  "the PR loop and team, present and unedited, upgrade together with the lib they share",
  () =>
    Effect.gen(function* () {
      const root = yield* tempFolder;
      const release = NodePath.join(root, "release");
      const into = NodePath.join(root, "workflows");
      writeRelease(release, "v1");
      // Put in by hand at v1, as the PR loop and team are installed.
      NodeFS.mkdirSync(into, { recursive: true });
      NodeFS.copyFileSync(NodePath.join(release, "pr-loop.ts"), NodePath.join(into, "pr-loop.ts"));
      NodeFS.copyFileSync(NodePath.join(release, "team.ts"), NodePath.join(into, "team.ts"));
      yield* installBundledWorkflows(release, into);
      writeRelease(release, "v2");
      const report = yield* installBundledWorkflows(release, into);
      assert.deepStrictEqual(report.upgraded, ["bot.ts", "lib/loop.mjs", "pr-loop.ts", "team.ts"]);
      assert.deepStrictEqual(report.heldBackBy, []);
      for (const file of ["bot.ts", "lib/loop.mjs", "pr-loop.ts", "team.ts"]) {
        assert.strictEqual(read(into, file), `// ${file} v2\n`);
      }
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.live(
  "an edited PR loop holds the release's set back, the lib it shares and bot.ts with it, naming the file",
  () =>
    Effect.gen(function* () {
      const root = yield* tempFolder;
      const release = NodePath.join(root, "release");
      const into = NodePath.join(root, "workflows");
      writeRelease(release, "v1");
      NodeFS.mkdirSync(into, { recursive: true });
      NodeFS.copyFileSync(NodePath.join(release, "pr-loop.ts"), NodePath.join(into, "pr-loop.ts"));
      yield* installBundledWorkflows(release, into);
      NodeFS.writeFileSync(NodePath.join(into, "pr-loop.ts"), "// my own loop\n");
      writeRelease(release, "v2");
      // New in v2, and importing what v2's lib exports: it waits as well.
      NodeFS.writeFileSync(NodePath.join(release, "spec.ts"), "// spec.ts v2\n");
      const report = yield* installBundledWorkflows(release, into);
      assert.isFalse(NodeFS.existsSync(NodePath.join(into, "spec.ts")));
      assert.strictEqual(read(into, "lib/loop.mjs"), "// lib/loop.mjs v1\n");
      assert.strictEqual(read(into, "pr-loop.ts"), "// my own loop\n");
      // bot.ts imports the same lib: a new one on the old lib could fail to load, so it waits for the lib too.
      assert.strictEqual(read(into, "bot.ts"), "// bot.ts v1\n");
      assert.deepStrictEqual(report.heldBackBy, ["pr-loop.ts"]);
      assert.deepStrictEqual(report.kept, ["pr-loop.ts"]);
      assert.include(installLogLines(report), "lib/: held back, as pr-loop.ts was edited");
      // Once the edit is undone, the next start upgrades them together.
      NodeFS.copyFileSync(NodePath.join(release, "pr-loop.ts"), NodePath.join(into, "pr-loop.ts"));
      const after = yield* installBundledWorkflows(release, into);
      assert.deepStrictEqual(after.heldBackBy, []);
      assert.strictEqual(read(into, "lib/loop.mjs"), "// lib/loop.mjs v2\n");
      assert.strictEqual(read(into, "bot.ts"), "// bot.ts v2\n");
      assert.strictEqual(read(into, "spec.ts"), "// spec.ts v2\n");
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.live("a workflow new in the release waits while a lib file is the owner's own", () =>
  Effect.gen(function* () {
    const root = yield* tempFolder;
    const release = NodePath.join(root, "release");
    const into = NodePath.join(root, "workflows");
    writeRelease(release, "v1");
    yield* installBundledWorkflows(release, into);
    NodeFS.writeFileSync(NodePath.join(into, "lib", "loop.mjs"), "// my own lib\n");
    writeRelease(release, "v2");
    NodeFS.writeFileSync(NodePath.join(release, "spec.ts"), "// spec.ts v2\n");
    const report = yield* installBundledWorkflows(release, into);
    assert.isFalse(NodeFS.existsSync(NodePath.join(into, "spec.ts")));
    assert.strictEqual(read(into, "lib/loop.mjs"), "// my own lib\n");
    assert.include(installLogLines(report), "spec.ts: waits, as lib/ isn't this release's yet");

    NodeFS.copyFileSync(
      NodePath.join(release, "lib", "loop.mjs"),
      NodePath.join(into, "lib", "loop.mjs"),
    );
    yield* installBundledWorkflows(release, into);
    assert.strictEqual(read(into, "spec.ts"), "// spec.ts v2\n");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.live("the PR loop and team are never put in fresh, and one taken out stays out", () =>
  Effect.gen(function* () {
    const root = yield* tempFolder;
    const release = NodePath.join(root, "release");
    const into = NodePath.join(root, "workflows");
    writeRelease(release, "v1");
    const fresh = yield* installBundledWorkflows(release, into);
    assert.isFalse(NodeFS.existsSync(NodePath.join(into, "pr-loop.ts")));
    assert.isFalse(NodeFS.existsSync(NodePath.join(into, "team.ts")));
    assert.deepStrictEqual(fresh.installed, ["bot.ts", "lib/loop.mjs"]);

    NodeFS.copyFileSync(NodePath.join(release, "team.ts"), NodePath.join(into, "team.ts"));
    yield* installBundledWorkflows(release, into);
    NodeFS.rmSync(NodePath.join(into, "team.ts"));
    writeRelease(release, "v2");
    const after = yield* installBundledWorkflows(release, into);
    assert.isFalse(NodeFS.existsSync(NodePath.join(into, "team.ts")));
    assert.deepStrictEqual(after.stillDeleted, ["team.ts"]);
    assert.deepStrictEqual(after.heldBackBy, []);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);
