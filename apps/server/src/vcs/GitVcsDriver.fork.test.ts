import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { CheckpointRef } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as GitVcsDriver from "./GitVcsDriver.ts";
import * as VcsProcess from "./VcsProcess.ts";

const layer = Layer.mergeAll(GitVcsDriver.layerVcs, GitVcsDriver.layer).pipe(
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-git-vcs-fork-" })),
  Layer.provideMerge(VcsProcess.layer),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

// core.ignorecase as git sets it on a case-insensitive volume (macOS's default): set here, so Linux runs it too.
it.effect(
  "restores a nested workspace on a case-insensitive volume, its last file taken away, and keeps the folder",
  () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const driver = yield* GitVcsDriver.makeVcsDriverShape();
      const git = (cwd: string, args: ReadonlyArray<string>) =>
        driver.execute({ operation: "GitVcsDriver.fork.test", cwd, args, timeoutMs: 10_000 });
      const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-ignorecase-restore-" });
      yield* git(root, ["init"]);
      yield* git(root, ["config", "user.email", "test@test.com"]);
      yield* git(root, ["config", "user.name", "Test"]);
      yield* git(root, ["config", "core.ignorecase", "true"]);
      yield* git(root, ["commit", "--allow-empty", "-m", "initial"]);
      const cwd = path.join(root, "nested");
      yield* fileSystem.makeDirectory(cwd);
      const checkpointRef = CheckpointRef.make("refs/t3/checkpoints/empty");
      yield* driver.checkpoints.captureCheckpoint({ cwd, checkpointRef });
      yield* fileSystem.writeFileString(path.join(cwd, "added.txt"), "new\n");
      yield* git(cwd, ["add", "added.txt"]);
      assert.isTrue(
        yield* driver.checkpoints.restoreCheckpoint({ cwd, checkpointRef, fallbackToHead: false }),
      );
      assert.isTrue(yield* fileSystem.exists(cwd));
      assert.isFalse(yield* fileSystem.exists(path.join(cwd, "added.txt")));
    }).pipe(Effect.scoped, Effect.provide(layer)),
);
