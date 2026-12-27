// What the evaluators here share (fixture.mjs, omnid.mjs): git with none of the caller's settings, and a contestant's
// round, timed and weighed from outside it.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

export const MIB = 1024 * 1024;

// Nothing of the caller's: no git config, no credential, and no mark of a test runner this was started by.
export const ENVIRONMENT = {
  PATH: process.env.PATH,
  // The desktop app's own binary runs a script only when told to be Node.
  ELECTRON_RUN_AS_NODE: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@invalid",
  GIT_AUTHOR_DATE: "2025-12-25T00:00:00Z",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@invalid",
  GIT_COMMITTER_DATE: "2025-12-25T00:00:00Z",
};
export const git = (cwd, ...args) =>
  NodeChildProcess.execFileSync("git", args, { cwd, env: ENVIRONMENT, maxBuffer: 64 * MIB });
/** `files` written in the repository at `cwd` and committed there. The commit's full id. */
export const commit = (cwd, files, message) => {
  for (const [name, text] of Object.entries(files)) {
    NodeFS.writeFileSync(NodePath.join(cwd, name), text);
  }
  git(cwd, "add", "--", ...Object.keys(files));
  git(cwd, "commit", "--quiet", "-m", message);
  return git(cwd, "rev-parse", "HEAD").toString().trim();
};

// Around it, so the most memory it held is what the system says, not what it says itself.
const WATCH = `import os, resource, subprocess, sys
code = subprocess.run(sys.argv[1:], stderr=subprocess.DEVNULL).returncode
peak = resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss
os.write(3, str(peak if sys.platform == "darwin" else peak * 1024).encode())
sys.exit(code != 0)
`;

const running = new Set();
const killGroup = (pid) => {
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // Gone already.
  }
};

/**
 * One contestant's round in a process of its own, `command` in `folder`: told `first` and heard once it is ready, then
 * asked each of `queries`, `{ query, ask }`, in `warmUp` passes nobody times and in `passes` that are. A question is a
 * line of JSON in, its answer one out. Null when it ends early or takes longer than `timeoutMs`, after which nothing of
 * it is left running.
 */
export async function runRound(folder, { command, first, queries, warmUp, passes, timeoutMs }) {
  const child = NodeChildProcess.spawn("python3", ["-I", "-c", WATCH, ...command], {
    cwd: folder,
    env: ENVIRONMENT,
    detached: true,
    stdio: ["pipe", "pipe", "ignore", "pipe"],
  });
  let waiting;
  let held = "";
  let peak = "";
  const ended = new Promise((resolve) => {
    child.once("error", resolve);
    child.once("close", resolve);
  }).then(() => waiting?.(null));
  child.stdin.on("error", () => {});
  child.stdio[3].on("data", (chunk) => (peak += chunk));
  child.stdout.setEncoding("utf8").on("data", (chunk) => {
    held += chunk;
    const end = held.indexOf("\n");
    if (end === -1) return;
    const line = held.slice(0, end);
    held = held.slice(end + 1);
    waiting?.(line);
  });
  const { pid } = child;
  if (pid !== undefined) running.add(pid);
  const stop = () => pid !== undefined && killGroup(pid);
  const timer = setTimeout(stop, timeoutMs);
  const ask = async (question) => {
    const answer = new Promise((resolve) => (waiting = resolve));
    const from = process.hrtime.bigint();
    child.stdin.write(`${JSON.stringify(question)}\n`);
    const line = await answer;
    const us = Number((process.hrtime.bigint() - from + 999n) / 1000n);
    waiting = undefined;
    if (line === null) throw new Error("it ended");
    try {
      return { ids: JSON.parse(line), us };
    } catch {
      return { ids: line, us };
    }
  };
  try {
    await ask(first);
    const timed = [];
    for (let pass = 0; pass < warmUp + passes; pass++) {
      const answers = [];
      for (const one of queries) answers.push({ query: one.query, ...(await ask(one.ask)) });
      if (pass >= warmUp) timed.push({ answers });
    }
    child.stdin.end();
    await ended;
    return { passes: timed, peakRssBytes: Number(peak) };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    stop();
    running.delete(pid);
  }
}

/** Stops every contestant still running, when the evaluator is stopped itself: each is in a group of its own. */
export const stopAll = () => {
  for (const pid of running) killGroup(pid);
};
