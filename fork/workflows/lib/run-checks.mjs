// The one place the checks gate runs a command: here, in the checkout, at nice 10, in its own process group, which the
// timeout or an abort kills whole. The verdict is the shell's exit; what it leaves running gets a short grace, then goes.
// The engine doesn't interrupt a step in flight, so a cancelled run's check runs on until it ends or times out. A
// microVM replaces this file alone. It never throws: a command that can't start comes back with its error.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";

import { execGit, routedProject } from "./host-git.mjs";

const KEEP_BYTES = 64 * 1024;
const GRACE_MS = 3000;
// The server's secrets stay out of the checks, and so out of their output, which goes to the agent.
const SECRET_NAME = /key|token|secret|password|credential|auth/i;
// Git's config from the environment goes whole: its values can carry credentials, and a count whose keys are gone stops git.
const GIT_CONFIG = /^GIT_CONFIG_(?:COUNT|KEY_\d+|VALUE_\d+|PARAMETERS)$/;
// Git's location from the environment would point git at another repository than the checkout's.
export const GIT_LOCATION = new Set([
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_COMMON_DIR",
  "GIT_INDEX_FILE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_NAMESPACE",
  "GIT_CEILING_DIRECTORIES",
  "GIT_PREFIX",
]);
export const environment = () =>
  Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !SECRET_NAME.test(name) && !GIT_CONFIG.test(name) && !GIT_LOCATION.has(name),
    ),
  );

// A zone that keeps an installed agent from what its arms run (the team benchmark's, fork/baseline/zone.sh) names the
// shell that does so: a check runs an arm's code. Not named: sh. Named and not runnable: null, and no check runs unhidden.
const checkShell = () => {
  const shell = process.env.INVAPP_CHECK_SHELL;
  if (!shell) return "sh";
  try {
    NodeFS.accessSync(shell, NodeFS.constants.X_OK);
    return shell;
  } catch {
    return null;
  }
};

/** What is checked: the commit, and whether the tree holds nothing beside it. A tree git can't read is no commit, unclean. */
export function readTree(cwd) {
  const env = environment();
  const git = (args) =>
    new Promise((resolve) => {
      try {
        execGit(cwd, args, env, (error, stdout) => resolve(error ? null : stdout));
      } catch {
        // Refused (a routed project's git that could read what its VM wrote): no commit, as any tree git can't read.
        resolve(null);
      }
    });
  return Promise.all([
    git(["rev-parse", "HEAD"]),
    git(["status", "--porcelain", "--untracked-files=all"]),
  ]).then(([head, status]) => ({
    head: head === null ? null : head.trim(),
    clean: head !== null && status !== null && status.trim() === "",
  }));
}

export function runChecks({ command, cwd, timeoutMs, signal }) {
  // A routed project's checks run what its VM wrote: on the host, never, until they run in its VM (sandbox step 4).
  let refused = null;
  try {
    const project = routedProject(cwd);
    if (project !== null) {
      refused = `${cwd} is ${project}'s, whose agents run in its microVM: its checks would run on the host, so they're refused until they run in the VM`;
    }
  } catch (error) {
    refused = error.message;
  }
  if (refused !== null) {
    return Promise.resolve({
      exitCode: null,
      signal: null,
      timedOut: false,
      error: `invz-vm: ${refused}`,
      output: "",
      durationMs: 0,
    });
  }
  const shell = checkShell();
  if (shell === null) {
    return Promise.resolve({
      exitCode: null,
      signal: null,
      timedOut: false,
      error: `the zone's check shell can't run: ${process.env.INVAPP_CHECK_SHELL}`,
      output: "",
      durationMs: 0,
    });
  }
  return new Promise((resolve) => {
    const started = Date.now();
    let output = Buffer.alloc(0);
    let timedOut = false;
    let done = false;
    let exited;
    let grace;
    const child = NodeChildProcess.spawn("nice", ["-n", "10", shell, "-c", command], {
      cwd,
      env: environment(),
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stop = () => {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {}
    };
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, timeoutMs);
    signal?.addEventListener("abort", stop, { once: true });
    const finish = (result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearTimeout(grace);
      signal?.removeEventListener("abort", stop);
      resolve({ ...result, output: output.toString("utf8"), durationMs: Date.now() - started });
    };
    const keep = (chunk) => {
      output = Buffer.concat([output, chunk]);
      if (output.length > KEEP_BYTES) output = output.subarray(output.length - KEEP_BYTES);
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    child.on("error", (error) =>
      finish({ exitCode: null, signal: null, timedOut, error: error.code ?? error.message }),
    );
    child.on("exit", (exitCode, killedBy) => {
      clearTimeout(timer);
      exited = { exitCode, signal: timedOut ? null : killedBy, timedOut, error: null };
      grace = setTimeout(() => {
        stop();
        child.stdout.destroy();
        child.stderr.destroy();
        finish(exited);
      }, GRACE_MS);
    });
    // Every pipe closed. What the shell left behind with its output redirected still goes before the verdict.
    child.on("close", () => {
      if (exited === undefined) return;
      stop();
      finish(exited);
    });
    if (signal?.aborted) stop();
  });
}
