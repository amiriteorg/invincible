// The PR loop's worktree (fork/workflows/pr-loop.ts): made from the base for one run, removed when the run ends; its
// branch stays. This is the loop's own git, not the repository's code, so it keeps the server's credentials; only git's
// location variables go, which would point git at another repository than the project's.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";

import { GIT_LOCATION, environment } from "./run-checks.mjs";

const own = () =>
  Object.fromEntries(Object.entries(process.env).filter(([name]) => !GIT_LOCATION.has(name)));

const git = (cwd, args, env = own()) =>
  new Promise((resolve, reject) =>
    NodeChildProcess.execFile("git", args, { cwd, env }, (error, stdout, stderr) =>
      error
        ? reject(new Error(`git ${args[0]}: ${(stderr || error.message).trim()}`))
        : resolve(stdout.trim()),
    ),
  );

/** A new worktree at `path` on a new `branch`, from `origin`'s `base` as just fetched. */
export async function addWorktree({ project, path, branch, base }) {
  await git(project, ["fetch", "--quiet", "origin", base]);
  await git(project, ["worktree", "add", "--quiet", "-b", branch, path, `origin/${base}`]);
}

/** The worktree's folder goes and its branch stays. Nothing to do for a run that made none. */
export async function removeWorktree({ project, path }) {
  if (!NodeFS.existsSync(path)) return;
  await git(project, ["worktree", "remove", "--force", path]);
}

/** The address the worktree's `origin` names, read as the checks gate reads git: none of the server's secrets. */
export function originOf(path) {
  return git(path, ["remote", "get-url", "origin"], environment());
}
