// @effect-diagnostics nodeBuiltinImport:off
/**
 * A routed project's checkpoints (fork/adr/0006, PR 2b), in the host's own repository, never in or through the VM's
 * .git. A capture reads the folder as data and imports it (hostRepository.ts); each read-back runs against that
 * repository; the shortcuts that read the project in place give way to a capture; a restore is refused until it runs
 * in the VM (PR 3). A folder no route names goes to the driver's own operations, as it was.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { VcsProcessExitError, VcsProcessOutputLimitError } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";

import * as VcsDriver from "../vcs/VcsDriver.ts";
import { objectFormatOf } from "./hostGit.ts";
import { captureWorkTree, git, hostRepositoryPath, makeHostRepository } from "./hostRepository.ts";
import { routedProjectOf, type Routed } from "./vmScope.ts";
import type { WorkTreeBounds } from "./vmWorkTree.ts";

const REFUSED = 78;

// What a capture may read of a folder, which it holds whole until it's imported: past any of it, the capture is refused.
const CAPTURE_BOUNDS: WorkTreeBounds = {
  fileBytes: 64 * 1024 * 1024,
  entries: 200_000,
  totalBytes: 1024 * 1024 * 1024,
};

interface HostPlace {
  readonly route: Routed;
  /** The host's own repository for the route's project. */
  readonly gitDir: string;
}

const refusal = (operation: string, cwd: string, reason: string) =>
  new VcsProcessExitError({
    operation,
    command: "git",
    cwd,
    exitCode: REFUSED,
    detail: `invz-vm: ${reason}`,
  });

/** `ref`'s commit in the host's own repository at `gitDir`, its tree and its time: null where there's none. */
const commitOf = (gitDir: string, ref: string) =>
  Effect.map(
    git(gitDir, ["log", "--no-walk", "--format=%H %T %ct", `${ref}^{commit}`, "--"]),
    (run) => {
      const [commit = "", tree = "", capturedAt = ""] = run.stdout
        .toString("utf8")
        .trim()
        .split(" ");
      return run.code === 0 && commit !== "" ? { commit, tree, capturedAt } : null;
    },
  );

/** VcsDriver's checkpoint operations, a routed project's run against the host's own repository (fork/adr/0006). */
export const routing = Effect.fn("HostCheckpoints.routing")(function* (
  checkpoints: VcsDriver.VcsCheckpointOps,
) {
  const named = (yield* HostProcess.Environment).INVAPP_VM_ROUTE?.trim();
  if (named === undefined || named === "") return checkpoints;
  const platform = yield* HostProcess.Platform;

  /** `run` in the host's own repository where `cwd` is a routed project's, `asIs` where it's no route's. */
  const routed = Effect.fn("HostCheckpoints.routed")(function* <A, E>(
    operation: string,
    cwd: string,
    run: (place: HostPlace) => Effect.Effect<A, E | VcsProcessExitError>,
    asIs: () => Effect.Effect<A, E>,
  ) {
    const place = yield* routedProjectOf(cwd);
    if (place.kind === "unrouted") return yield* asIs();
    if (place.kind === "refused") return yield* refusal(operation, cwd, place.reason);
    const home = (yield* HostProcess.Environment).HOME;
    if (home === undefined || home === "") {
      return yield* refusal(
        operation,
        cwd,
        "the zone's home, where its host repositories are, isn't named",
      );
    }
    return yield* run({
      route: place.route,
      gitDir: hostRepositoryPath(home, place.route.project),
    });
  });

  /** Whether `gitDir` is a host repository yet: none before the project's first capture. */
  const made = (gitDir: string) => NodeFS.existsSync(NodePath.join(gitDir, "HEAD"));

  const captureCheckpoint = (input: VcsDriver.VcsCaptureCheckpointInput) =>
    routed(
      "HostCheckpoints.captureCheckpoint",
      input.cwd,
      (place) =>
        Effect.gen(function* () {
          const operation = "HostCheckpoints.captureCheckpoint";
          const format = yield* objectFormatOf(place.route.git);
          if (format === null) {
            return yield* refusal(
              operation,
              input.cwd,
              `${place.route.git}/config names an object format git can't read here`,
            );
          }
          const repository = yield* makeHostRepository(place.gitDir, format);
          if (repository.kind === "refused") {
            return yield* refusal(operation, input.cwd, repository.reason);
          }
          const previous =
            input.previousCheckpointRef === undefined
              ? null
              : yield* commitOf(place.gitDir, input.previousCheckpointRef);
          const excluded = (input.excludePaths ?? []).map((path) => path.replace(/\/+$/, ""));
          const captured = yield* captureWorkTree({
            gitDir: place.gitDir,
            project: input.cwd,
            ref: input.checkpointRef,
            bounds: CAPTURE_BOUNDS,
            platform,
            when: Math.floor((yield* Clock.currentTimeMillis) / 1000),
            leaveOut: (path) => excluded.some((one) => path === one || path.startsWith(`${one}/`)),
          });
          if (captured.kind === "refused")
            return yield* refusal(operation, input.cwd, captured.reason);
          if (previous === null) return null;
          // A routed checkpoint has no parent: its HEAD would be read from the VM's .git.
          const range: VcsDriver.VcsCheckpointRange = {
            from: previous.commit,
            to: captured.commit,
            fromCapturedAt: previous.capturedAt,
            startHead: "",
            endHead: "",
            unchanged: previous.tree === captured.tree,
          };
          return range;
        }),
      () => checkpoints.captureCheckpoint(input),
    );

  const hasCheckpointRef: VcsDriver.VcsCheckpointOps["hasCheckpointRef"] = (input) =>
    routed(
      "HostCheckpoints.hasCheckpointRef",
      input.cwd,
      (place) =>
        made(place.gitDir)
          ? Effect.map(commitOf(place.gitDir, input.checkpointRef), (commit) => commit !== null)
          : Effect.succeed(false),
      () => checkpoints.hasCheckpointRef(input),
    );

  const copyCheckpointRef: VcsDriver.VcsCheckpointOps["copyCheckpointRef"] = (input) =>
    routed(
      "HostCheckpoints.copyCheckpointRef",
      input.cwd,
      (place) =>
        Effect.gen(function* () {
          if (!made(place.gitDir)) return false;
          const from = yield* commitOf(place.gitDir, input.fromCheckpointRef);
          if (from === null) return false;
          // An empty old value: made only where there's none, as the driver's own copy keeps an existing one.
          const copied = yield* git(place.gitDir, [
            "update-ref",
            input.toCheckpointRef,
            from.commit,
            "",
          ]);
          if (copied.code === 0) return true;
          if ((yield* commitOf(place.gitDir, input.toCheckpointRef)) !== null) return true;
          return yield* new VcsProcessExitError({
            operation: "HostCheckpoints.copyCheckpointRef",
            command: "git update-ref",
            cwd: input.cwd,
            exitCode: copied.code ?? 1,
            detail: copied.stderr.trim() || "The checkpoint ref couldn't be copied.",
          });
        }),
      () => checkpoints.copyCheckpointRef(input),
    );

  const diffCheckpoints: VcsDriver.VcsCheckpointOps["diffCheckpoints"] = (input) =>
    routed(
      "HostCheckpoints.diffCheckpoints",
      input.cwd,
      (place) =>
        Effect.gen(function* () {
          const operation = "HostCheckpoints.diffCheckpoints";
          if (input.filePaths?.length === 0) return "";
          const unavailable = new VcsProcessExitError({
            operation,
            command: "git diff",
            cwd: input.cwd,
            exitCode: 1,
            detail: "Checkpoint ref is unavailable for diff operation.",
          });
          if (!made(place.gitDir)) return yield* unavailable;
          // No checkpoint here has a turn start, nor a HEAD to fall back to: the VM's own reflog and HEAD aren't read.
          const from = input.range?.from ?? input.fromCheckpointRef;
          const exclusions = (input.excludePaths ?? []).map((path) => `:(exclude,literal)${path}`);
          const maxBytes = input.maxOutputBytes ?? VcsDriver.CHECKPOINT_DIFF_MAX_OUTPUT_BYTES;
          const diffed = yield* git(
            place.gitDir,
            [
              "-c",
              "diff.relative=false",
              "-c",
              "diff.suppressBlankEmpty=false",
              "diff",
              ...(input.format === "numstat" ? ["--numstat", "-z"] : ["--patch"]),
              "--no-color",
              "--no-ext-diff",
              "--no-textconv",
              "--submodule=short",
              "--src-prefix=a/",
              "--dst-prefix=b/",
              ...(input.ignoreWhitespace ? ["--ignore-all-space"] : []),
              `${from}^{commit}`,
              `${input.range?.to ?? input.toCheckpointRef}^{commit}`,
              ...(input.filePaths
                ? ["--", ...input.filePaths.map((file) => `:(top,literal)${file}`), ...exclusions]
                : exclusions.length > 0
                  ? ["--", ":(top)", ...exclusions]
                  : []),
            ],
            undefined,
            {},
            maxBytes,
          );
          if (diffed.code !== 0) {
            return yield* new VcsProcessExitError({
              operation,
              command: "git diff",
              cwd: input.cwd,
              exitCode: diffed.code ?? 1,
              detail: diffed.stderr.trim() || unavailable.detail,
            });
          }
          // As the driver's own: numstat past the bound fails, a patch is cut at it.
          if (input.format === "numstat" && diffed.stdoutDropped > 0) {
            return yield* new VcsProcessOutputLimitError({
              operation,
              command: "git diff",
              cwd: input.cwd,
              stream: "stdout",
              maxBytes,
              observedBytes: diffed.stdout.length + diffed.stdoutDropped,
            });
          }
          return diffed.stdout.toString("utf8");
        }),
      () => checkpoints.diffCheckpoints(input),
    );

  const deleteCheckpointRefs: VcsDriver.VcsCheckpointOps["deleteCheckpointRefs"] = (input) =>
    routed(
      "HostCheckpoints.deleteCheckpointRefs",
      input.cwd,
      (place) =>
        made(place.gitDir)
          ? Effect.forEach(
              input.checkpointRefs,
              (ref) => git(place.gitDir, ["update-ref", "-d", ref]),
              { discard: true },
            )
          : Effect.void,
      () => checkpoints.deleteCheckpointRefs(input),
    );

  const ops: VcsDriver.VcsCheckpointOps = {
    captureCheckpoint,
    // Each would read the project in place (its status, its HEAD): a routed checkpoint is always a capture.
    resolveCleanHead: (cwd) =>
      routed(
        "HostCheckpoints.resolveCleanHead",
        cwd,
        () => Effect.succeed(null),
        () => checkpoints.resolveCleanHead(cwd),
      ),
    copyCheckpointRefIfUnchanged: (input) =>
      routed(
        "HostCheckpoints.copyCheckpointRefIfUnchanged",
        input.cwd,
        () => Effect.succeed(false),
        () => checkpoints.copyCheckpointRefIfUnchanged(input),
      ),
    captureHeadCheckpoint: (input) =>
      routed(
        "HostCheckpoints.captureHeadCheckpoint",
        input.cwd,
        () =>
          Effect.fail(
            refusal(
              "HostCheckpoints.captureHeadCheckpoint",
              input.cwd,
              "a routed project's checkpoint is captured from its files, never from its HEAD alone",
            ),
          ),
        () => checkpoints.captureHeadCheckpoint(input),
      ),
    hasCheckpointRef,
    copyCheckpointRef,
    restoreCheckpoint: (input) =>
      routed(
        "HostCheckpoints.restoreCheckpoint",
        input.cwd,
        () =>
          Effect.fail(
            refusal(
              "HostCheckpoints.restoreCheckpoint",
              input.cwd,
              "a checkpoint of a project whose agents run in its microVM is restored in the VM, which isn't possible yet",
            ),
          ),
        () => checkpoints.restoreCheckpoint(input),
      ),
    diffCheckpoints,
    // Which commits a turn made itself, and which it fetched, is told by the VM's reflogs and remote refs, which the
    // host's repository doesn't hold: none, so every changed path is the turn's own.
    listAuthoredPaths: (input) =>
      routed(
        "HostCheckpoints.listAuthoredPaths",
        input.cwd,
        () => Effect.succeed(null),
        () => checkpoints.listAuthoredPaths(input),
      ),
    deleteCheckpointRefs,
  };
  return ops;
});
