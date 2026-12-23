// The one place the checks gate runs a command: here, in the checkout, at nice 10, in its own process group, which the
// timeout or an abort kills whole. The verdict is the shell's exit; what it leaves running gets a short grace, then goes.
// The engine doesn't interrupt a step in flight, so a cancelled run's check runs on until it ends or times out. A
// microVM replaces this file alone. It never throws: a command that can't start comes back with its error.
import * as NodeChildProcess from "node:child_process";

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

// Why nothing runs in `cwd` on this host, or null. A routed project's checks run what its VM wrote: on the host, never,
// until they run in its VM (sandbox step 4).
const refusedHere = (cwd, why) => {
  try {
    const project = routedProject(cwd);
    return project === null
      ? null
      : `invz-vm: ${cwd} is ${project}'s, whose agents run in its microVM: ${why}`;
  } catch (error) {
    return `invz-vm: ${error.message}`;
  }
};
const notRun = (error) => ({
  exitCode: null,
  signal: null,
  timedOut: false,
  error,
  durationMs: 0,
});

// `argv` at nice 10 in `cwd`. `keep(chunk)` takes what it says.
function launch(argv, { cwd, timeoutMs, signal, keep }) {
  return new Promise((resolve) => {
    const started = Date.now();
    let timedOut = false;
    let done = false;
    let exited;
    let grace;
    const child = NodeChildProcess.spawn("nice", ["-n", "10", ...argv], {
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
      resolve({ ...result, durationMs: Date.now() - started });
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

export async function runChecks({ command, cwd, timeoutMs, signal }) {
  const refused = refusedHere(
    cwd,
    "its checks would run on the host, so they're refused until they run in the VM",
  );
  if (refused !== null) return { ...notRun(refused), output: "" };
  let output = Buffer.alloc(0);
  const keep = (chunk) => {
    output = Buffer.concat([output, chunk]);
    if (output.length > KEEP_BYTES) output = output.subarray(output.length - KEEP_BYTES);
  };
  const ran = await launch(["sh", "-c", command], { cwd, timeoutMs, signal, keep });
  return { ...ran, output: output.toString("utf8") };
}
