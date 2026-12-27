// The one place the checks gate runs a command, or Alchemi beside it: here, in the checkout, at nice 10, in its own
// process group, which the timeout or an abort kills whole. The verdict is its exit; what it leaves running gets a short
// grace, then goes. The engine doesn't interrupt a step in flight, so a cancelled run's check runs on until it ends or
// times out. A microVM replaces this file alone. It never throws: a command that can't start comes back with its error.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { execGit, routedProject } from "./host-git.mjs";

const KEEP_BYTES = 64 * 1024;
// Alchemi's answer is kept whole or not at all: half of one decides nothing.
const ANSWER_BYTES = 16 * 1024 * 1024;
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

// `argv` at nice 10 in `cwd`, given `input` on its stdin, if any. `keep(chunk, stream)` takes what it says, and `stop`,
// which kills its whole group.
function launch(argv, { cwd, timeoutMs, signal, input, keep }) {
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
      stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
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
    for (const stream of ["stdout", "stderr"]) {
      child[stream].on("data", (chunk) => keep(chunk, stream, stop));
    }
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
    if (input !== undefined) {
      // One that ends before it has read this says so with its exit.
      child.stdin.on("error", () => {});
      child.stdin.end(input);
    }
    if (signal?.aborted) stop();
  });
}

/**
 * `command` run once in `cwd`: how it ended, and the last of its output. With `redact`, a run of Alchemi
 * (`redaction`, alchemi.mjs), that output has the credentials of the work's files taken out.
 */
export async function runChecks({ command, cwd, timeoutMs, signal, redact }) {
  const refused = refusedHere(
    cwd,
    "its checks would run on the host, so they're refused until they run in the VM",
  );
  if (refused !== null) return { ...notRun(refused), output: "" };
  let output = Buffer.alloc(0);
  let cut = false;
  const keep = (chunk) => {
    output = Buffer.concat([output, chunk]);
    cut ||= output.length > KEEP_BYTES;
    if (cut) output = output.subarray(output.length - KEEP_BYTES);
  };
  const ran = await launch(["sh", "-c", command], { cwd, timeoutMs, signal, keep });
  if (redact === undefined || output.length === 0)
    return { ...ran, output: output.toString("utf8") };
  const cleaned = await runAlchemi({ ...redact, input: output, cwd, signal });
  if (cleaned.exitCode === 0 && cleaned.stdout !== "") {
    if (!cut) return { ...ran, output: cleaned.stdout };
    // What a cut leaves of a value can be too short to know, so the line it cut goes whole, even when that is all.
    const end = cleaned.stdout.indexOf("\n");
    const rest = end === -1 ? "" : cleaned.stdout.slice(end + 1);
    return {
      ...ran,
      output:
        rest === ""
          ? "The output isn't kept: its last 64 KiB are one line, and where that was cut a part of a secret could be left.\n"
          : rest,
    };
  }
  // It could hold a secret then, so none of it is kept.
  const said = cleaned.stderr.split("\n")[0].replace(/^alchemi: /, "");
  const why = cleaned.timedOut ? "it ran past its time" : said || `exit ${cleaned.exitCode}`;
  return {
    ...ran,
    output: `The output isn't kept: Alchemi couldn't take the secrets out of it (${cleaned.error ?? why}).\n`,
  };
}

// The operator's `binary` as a real path: an absolute one, or a bare name from PATH's absolute folders. None in `cwd`,
// which the agent writes. Null when there is none.
function binaryOf(binary, cwd) {
  const own = NodeFS.realpathSync(cwd);
  const found = NodePath.isAbsolute(binary)
    ? [binary]
    : /^[^/]+$/.test(binary)
      ? (process.env.PATH ?? "")
          .split(NodePath.delimiter)
          .filter((folder) => NodePath.isAbsolute(folder))
          .map((folder) => NodePath.join(folder, binary))
      : [];
  for (const path of found) {
    try {
      const real = NodeFS.realpathSync(path);
      NodeFS.accessSync(real, NodeFS.constants.X_OK);
      if (NodeFS.statSync(real).isFile() && !real.startsWith(`${own}/`)) return real;
    } catch {
      // Not there, or not to be run.
    }
  }
  return null;
}

/**
 * Alchemi run once in `cwd` with `args`, no shell between, `input` on its stdin: its answer whole, or `overflow`, and
 * the start of what it says beside it. It reads commits and runs nothing of the project's.
 */
export async function runAlchemi({ binary, args, input, cwd, timeoutMs, signal }) {
  const none = (error) => ({ ...notRun(error), stdout: "", stderr: "", overflow: false });
  const refused = refusedHere(
    cwd,
    "Alchemi would read on the host what its VM wrote, so it's refused until it runs in the VM",
  );
  if (refused !== null) return none(refused);
  let path;
  try {
    path = binaryOf(binary, cwd);
  } catch (error) {
    return none(error.message);
  }
  if (path === null) {
    return none(
      `no ${binary} to run: name it by an absolute path outside the worktree, or on PATH`,
    );
  }
  const said = { stdout: [], stderr: [] };
  const sizes = { stdout: 0, stderr: 0 };
  let overflow = false;
  const keep = (chunk, stream, stop) => {
    sizes[stream] += chunk.length;
    if (sizes[stream] <= (stream === "stdout" ? ANSWER_BYTES : KEEP_BYTES))
      said[stream].push(chunk);
    else if (stream === "stdout" && !overflow) {
      overflow = true;
      stop();
    }
  };
  const ran = await launch([path, ...args], { cwd, timeoutMs, signal, input, keep });
  const text = (stream) => Buffer.concat(said[stream]).toString("utf8");
  return { ...ran, stdout: overflow ? "" : text("stdout"), stderr: text("stderr"), overflow };
}
