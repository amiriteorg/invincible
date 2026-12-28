// The workflows' worktrees (pr-loop.ts, and the team's: TEAM.md): made for one run, removed when it ends; the branches
// stay. The team's merges are made here too. This is the workflows' own git, not the repository's code, so it keeps
// the server's credentials; only git's location variables go, which would point git at another repository.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { execGit, spawnGit } from "./host-git.mjs";
import { GIT_LOCATION, environment } from "./run-checks.mjs";

/**
 * The pool every workflow makes a project's worktrees in, one at a time (`within(worktreePool(project), { limit: 1 },
 * …)`): the bots, the PR loop and the team, its parts too. git's `worktree add` fills a new worktree's admin files after
 * making them, and another git process of the repository reading them meanwhile fails on its empty commondir. Existing
 * directories are canonicalized via `realpathSync.native` so symlinked aliases share one pool.
 */
export function worktreePool(project) {
  const resolved = NodePath.resolve(project);
  try {
    return `worktrees:${NodeFS.realpathSync.native(resolved)}`;
  } catch {
    return `worktrees:${resolved}`;
  }
}

const own = () =>
  Object.fromEntries(Object.entries(process.env).filter(([name]) => !GIT_LOCATION.has(name)));

// execGit throws a refusal (host-git.mjs) before git starts; in a promise's executor, it rejects that promise.
const git = (cwd, args, env = own(), deadlineMs = undefined) =>
  new Promise((resolve, reject) =>
    execGit(
      cwd,
      args,
      env,
      (error, stdout, stderr) =>
        error
          ? reject(new Error(`git ${args[0]}: ${(stderr || error.message).trim()}`))
          : resolve(stdout.trim()),
      deadlineMs,
    ),
  );

// Whether git's answer is yes (0) or no (1); anything else is an error.
const yes = (cwd, args) =>
  new Promise((resolve, reject) =>
    execGit(cwd, args, own(), (error, _stdout, stderr) =>
      error === null
        ? resolve(true)
        : error.code === 1
          ? resolve(false)
          : reject(new Error(`git ${args[0]}: ${(stderr || error.message).trim()}`)),
    ),
  );
// Long enough for a large push on a slow link: a transport that never answers ends here, not never.
const PUSH_DEADLINE_MS = 10 * 60 * 1000;
// What a push said, its last 64 KiB: a remote's hook can say a great deal, for as long as the push runs.
const PUSH_SAID_KEPT = 64 * 1024;
// How long a push that has ended waits for the rest of what it said, which a process it left behind may keep open.
const PUSH_SAID_GRACE_MS = 1000;

// git in a process group of its own, so a push given up on stops the transport it started (ssh) with it. It settles
// when git itself has ended, not when its stderr closes: a process its transport started outside the group (an ssh
// master kept for reuse) can hold that open long after.
const pushWithin = (cwd, args, deadlineMs) =>
  new Promise((resolve, reject) => {
    const child = spawnGit(cwd, args, own(), {
      detached: true,
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    let expired = false;
    let settled = false;
    let grace;
    child.stderr.setEncoding("utf8").on("data", (text) => {
      stderr = (stderr + text).slice(-PUSH_SAID_KEPT);
    });
    const settle = (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(grace);
      child.stderr.destroy();
      // What git left in its group goes with it, and nothing outside it: while one of the group lives, no new
      // process can take its number.
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        // None left.
      }
      if (code === 0) resolve();
      else if (expired) {
        const seconds = Math.round(deadlineMs / 1000);
        reject(
          new Error(`git push: no answer from origin in ${seconds} s, so the push was stopped`),
        );
      } else reject(new Error(`git push: ${stderr.trim() || `ended ${code ?? signal}`}`));
    };
    const timer = setTimeout(() => {
      expired = true;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        // Gone already: its exit says how it ended.
      }
    }, deadlineMs);
    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`git push: ${error.message}`));
    });
    // Once git has ended, its deadline is past: the push ended as git did, whatever holds its stderr after.
    child.on("exit", (code, signal) => {
      clearTimeout(timer);
      grace = setTimeout(() => settle(code, signal), PUSH_SAID_GRACE_MS);
    });
    child.on("close", (code, signal) => settle(code, signal));
  });

const commonDir = (cwd) =>
  git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]).then((dir) =>
    NodeFS.realpathSync(dir),
  );

// A worktree its step made before a restart is reused: this repository's, on `branch`, at `commit` or past it, and
// clean, as git leaves one it finished making. Anything else at `path` is refused.
async function madeBefore({ project, path, branch, commit }) {
  if (!NodeFS.existsSync(path)) return false;
  const [theirs, ours] = await Promise.all([commonDir(path).catch(() => null), commonDir(project)]);
  if (theirs !== ours)
    throw new Error(`${path} is there already, and isn't a worktree of ${project}`);
  if ((await git(path, ["rev-parse", "--abbrev-ref", "HEAD"])) !== branch) {
    throw new Error(`${path} is there already, and isn't on ${branch}`);
  }
  if (!(await yes(path, ["merge-base", "--is-ancestor", commit, "HEAD"]))) {
    throw new Error(`${path} is there already, and isn't at ${commit} or past it`);
  }
  if ((await git(path, ["status", "--porcelain"])) !== "") {
    throw new Error(`${path} is there already, and has changes`);
  }
  return true;
}

const hasOrigin = (project) => yes(project, ["config", "--get", "remote.origin.url"]);

// The ref a new worktree starts from: origin's `base`, or the repository's own where it has no origin and the work stays.
async function startOf({ project, base, stays }) {
  if (await hasOrigin(project)) return `origin/${base}`;
  if (!stays) {
    throw new Error("the project has no remote named origin, which this work is pushed to");
  }
  const own = `refs/heads/${base}`;
  if (await yes(project, ["rev-parse", "--verify", "--quiet", own])) return own;
  throw new Error(
    `the project has no commit on ${base} to start from: make its first one, or name another base`,
  );
}

/**
 * A new worktree at `path` on a new `branch`, from `origin`'s `base` as just fetched. Safe to run again, as below. With
 * `track: false` the branch has no upstream, which git would write to the repository's config (a bot's, BOTS.md). With
 * `stays: true` nothing of it is pushed, so a project with no origin starts from its own `base`. A repository's worktrees are made one at a time in `worktreePool(project)`: git's `worktree add` fills a new worktree's
 * admin files after making them, and another git process reading them meanwhile fails ("failed to read .../commondir").
 */
export async function addWorktree({
  project,
  path,
  branch,
  base,
  track = true,
  stays = false,
  deadlineMs = undefined,
}) {
  const from = await startOf({ project, base, stays });
  if (await madeBefore({ project, path, branch, commit: from })) return;
  if (from === `origin/${base}`) await git(project, ["fetch", "--quiet", "origin", base]);
  await addOrUndo({
    project,
    path,
    branch,
    deadlineMs,
    args: [
      "worktree",
      "add",
      "--quiet",
      ...(track ? [] : ["--no-track"]),
      "-b",
      branch,
      path,
      from,
    ],
  });
}

/**
 * A new worktree at `path` on a new `branch`, from `commit`, which the repository has: a team part's base. Safe to run
 * again: one its step made before a restart is reused. Made one at a time per repository in `worktreePool(project)`.
 */
export async function addWorktreeAt({ project, path, branch, commit, deadlineMs = undefined }) {
  if (await madeBefore({ project, path, branch, commit })) return;
  await addOrUndo({
    project,
    path,
    branch,
    deadlineMs,
    args: ["worktree", "add", "--quiet", "-b", branch, path, commit],
  });
}

// core.ignorecase's value in the repository at `cwd`: unset, git's default, is false.
const ignoresCase = (cwd) =>
  new Promise((resolve, reject) =>
    execGit(
      cwd,
      ["config", "--type=bool", "--get", "core.ignorecase"],
      own(),
      (error, stdout, stderr) =>
        error === null
          ? resolve(stdout.trim() === "true")
          : error.code === 1
            ? resolve(false)
            : reject(new Error(`git config: ${(stderr || error.message).trim()}`)),
    ),
  );

/**
 * Whether the repository at `project` has a worktree registered at `path`, its folder there or not, as git matches a
 * path to one (fspathcmp): by ASCII letters in either case where core.ignorecase is set.
 */
async function registered(project, path) {
  let parent = NodePath.dirname(path);
  try {
    parent = NodeFS.realpathSync(parent);
  } catch {
    // Gone: git registered the path as it was given.
  }
  const fold = (await ignoresCase(project))
    ? (text) => text.replace(/[A-Z]+/g, (letters) => letters.toLowerCase())
    : (text) => text;
  const forms = new Set(
    [NodePath.resolve(path), NodePath.join(parent, NodePath.basename(path))].map(fold),
  );
  return (await git(project, ["worktree", "list", "--porcelain", "-z"]))
    .split("\0")
    .some(
      (field) => field.startsWith("worktree ") && forms.has(fold(field.slice("worktree ".length))),
    );
}

/**
 * `git worktree add` (`args`), making `branch` and the worktree at `path`, where nothing is. Stopped at its deadline,
 * by a signal git's own cleanup can't catch, it leaves the worktree half-made and locked, and the branch made: on a
 * failure what this add made goes, so the step can run again, and nothing else. A worktree already registered at `path`
 * (one locked, its folder moved away) and a branch already there are another's.
 */
async function addOrUndo({ project, path, branch, args, deadlineMs }) {
  const hadBranch = await yes(project, [
    "rev-parse",
    "--verify",
    "--quiet",
    `refs/heads/${branch}`,
  ]);
  const hadWorktree = await registered(project, path);
  // Anything there, a link that names nothing too, which existsSync would take for nothing.
  const hadFolder = NodeFS.lstatSync(path, { throwIfNoEntry: false }) !== undefined;
  try {
    await git(project, args, own(), deadlineMs);
  } catch (error) {
    let left = null;
    if (!hadWorktree) {
      // Forced twice: git locks a worktree while it fills it, and one --force stops at a lock.
      const removed = await git(project, ["worktree", "remove", "--force", "--force", path]).then(
        () => true,
        () => false,
      );
      if (!removed && !hadFolder) {
        left = await unmade(project, path).catch(
          (cleanup) =>
            `what the add left at ${path} can't be removed: ${cleanup.message ?? cleanup}`,
        );
      }
    }
    // A branch git still holds locked (killed holding it) stays, and is said: its lock is git's to take back.
    const unbranched = hadBranch
      ? null
      : await git(project, ["branch", "-D", branch]).then(
          () => null,
          (failure) => `the branch ${branch} it made can't be deleted: ${failure.message}`,
        );
    const said = [left, unbranched].filter((one) => one !== null);
    if (said.length > 0) throw new Error([error.message, ...said].join("\n"), { cause: error });
    throw error;
  }
}

// The most of an admin entry's gitdir `unmade` reads: a path, as git writes one, is far less.
const GITDIR_BYTES = 8192;

/**
 * `path`'s text, at most GITDIR_BYTES of it, where it's a regular file: opened with no link followed and no wait, as the
 * VM writes a routed repository's admin entries (a FIFO holds a plain read for a writer that never comes). Null else.
 */
function smallFile(path) {
  let fd;
  try {
    fd = NodeFS.openSync(
      path,
      NodeFS.constants.O_RDONLY | NodeFS.constants.O_NONBLOCK | NodeFS.constants.O_NOFOLLOW,
    );
  } catch {
    return null;
  }
  try {
    if (!NodeFS.fstatSync(fd).isFile()) return null;
    const text = Buffer.alloc(GITDIR_BYTES);
    return text.subarray(0, NodeFS.readSync(fd, text, 0, GITDIR_BYTES, 0)).toString("utf8");
  } catch {
    return null;
  } finally {
    NodeFS.closeSync(fd);
  }
}

/**
 * What an add killed before git wrote the worktree's .git leaves, which git can't remove: the admin entry naming `path`,
 * and the folder there, empty as git made it, removed by name (neither was there before the add). A folder with
 * something in it may be another's, made since: it stays, and is said. Null once gone.
 */
async function unmade(project, path) {
  const admins = NodePath.join(await commonDir(project), "worktrees");
  const named = new Set([
    NodePath.join(NodePath.resolve(path), ".git"),
    NodePath.join(NodeFS.realpathSync(NodePath.dirname(path)), NodePath.basename(path), ".git"),
  ]);
  for (const name of NodeFS.existsSync(admins) ? NodeFS.readdirSync(admins) : []) {
    const gitdir = smallFile(NodePath.join(admins, name, "gitdir"))?.trim();
    if (gitdir !== undefined && named.has(gitdir))
      NodeFS.rmSync(NodePath.join(admins, name), { recursive: true, force: true });
  }
  try {
    NodeFS.rmdirSync(path);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    if (error.code !== "ENOTEMPTY" && error.code !== "EEXIST") throw error;
    return `${path} has something in it, which may be another's, made since: it stays`;
  }
  return null;
}

/**
 * The files changed from `base` to `head`, the worktree's HEAD when not given, sorted: a rename's two paths, a
 * deletion's one. A caller that read the head passes it, so the files belong to that head.
 */
export async function changedFiles({ path, base, head = "HEAD" }) {
  const named = await git(
    path,
    ["diff", "--name-only", "--no-renames", "-z", base, head],
    environment(),
  );
  return named
    .split("\0")
    .filter((file) => file !== "")
    .toSorted();
}

/** Of `commits`, those the worktree's HEAD doesn't hold: a merge an agent's reset dropped, say. */
export async function missingFrom({ path, commits }) {
  const missing = [];
  for (const commit of commits) {
    if (!(await yes(path, ["merge-base", "--is-ancestor", commit, "HEAD"]))) missing.push(commit);
  }
  return missing;
}

/** The worktree's folder goes and its branch stays. Nothing to do for a run that made none. */
export async function removeWorktree({ project, path }) {
  if (!NodeFS.existsSync(path)) return;
  await git(project, ["worktree", "remove", "--force", path]);
}

/**
 * Whether `branch` is there and holds no commit of its own: none that origin's branches, as last fetched, don't hold, or,
 * in a repository with no origin, its other branches. A bot's branch doesn't count there: two bots that end
 * together would each find the commit in the other's branch, and delete both.
 */
export async function isEmptyBranch({ project, branch }) {
  const ref = `refs/heads/${branch}`;
  if (!(await yes(project, ["rev-parse", "--verify", "--quiet", ref]))) return false;
  const holders = await git(project, [
    "for-each-ref",
    "--contains",
    ref,
    "--format=%(refname)",
    (await hasOrigin(project)) ? "refs/remotes/origin/" : "refs/heads/",
  ]);
  return holders
    .split("\n")
    .some((one) => one !== "" && one !== ref && !one.startsWith("refs/heads/bot/"));
}

/** Whether origin has a branch of the same name, as last fetched or pushed. */
export const isOnOrigin = ({ project, branch }) =>
  yes(project, ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${branch}`]);

/**
 * `branch` deleted when it holds no commit of its own (`isEmptyBranch`). For a task that only answered (BOTS.md), once
 * its worktree has gone. Whether it went.
 */
export async function removeEmptyBranch({ project, branch }) {
  if (!(await isEmptyBranch({ project, branch }))) return false;
  await git(project, ["branch", "--quiet", "-D", branch]);
  return true;
}

/**
 * `branch` pushed to origin under its own name when it holds a commit of its own, one origin's other branches, as last
 * fetched, don't: a code task's delivery (BOTS.md). Never forced, never follows tags, and skips repository push hooks.
 * The commit pushed, or null when there was nothing to push. Run again after a push, it pushes the same commit again,
 * which changes nothing. A push origin doesn't finish within `deadlineMs` is stopped, and fails.
 */
export async function pushBranch({ project, branch, commit, deadlineMs = PUSH_DEADLINE_MS }) {
  const ref = `refs/heads/${branch}`;
  if (!(await yes(project, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]))) {
    throw new Error(`there is no branch ${branch}`);
  }
  const head = await git(project, ["rev-parse", `${ref}^{commit}`]);
  // The commit a check passed, when one did: a branch moved past it is never what is pushed.
  if (commit !== undefined && head !== commit) {
    throw new Error(`${branch} is at ${head}, not ${commit}, the commit the checks passed`);
  }
  const holders = (
    await git(project, [
      "for-each-ref",
      "--contains",
      head,
      "--format=%(refname)",
      "refs/remotes/origin/",
    ])
  )
    .split("\n")
    .filter((one) => one !== "" && one !== `refs/remotes/origin/${branch}`);
  if (holders.length > 0) return null;
  await pushWithin(
    project,
    [
      "push",
      "--quiet",
      "--no-verify",
      "--no-follow-tags",
      "origin",
      // The commit checked, by its name: the branch may have moved since.
      `${head}:${ref}`,
    ],
    deadlineMs,
  );
  return head;
}

/** The repository's records of worktrees whose folders are gone, dropped. */
export async function pruneWorktrees(project) {
  await git(project, ["worktree", "prune"]);
}

/** The address the worktree's `origin` names, read as the checks gate reads git: none of the server's secrets. */
export function originOf(path) {
  return git(path, ["remote", "get-url", "origin"], environment());
}

const contains = (path, commit) => yes(path, ["merge-base", "--is-ancestor", commit, "HEAD"]);
const mergeOpen = (path) => yes(path, ["rev-parse", "-q", "--verify", "MERGE_HEAD"]);
const unmerged = async (path) =>
  (await git(path, ["diff", "--name-only", "--diff-filter=U", "-z"]))
    .split("\0")
    .filter((file) => file !== "")
    .toSorted();

/**
 * `head` merged into the worktree's branch with `--no-ff`, safe to run again: a head already merged is left as it is,
 * and a merge left half done is aborted and made again. A conflict leaves the merge open and returns its files.
 */
export async function mergeHead({ path, head, message }) {
  if (await contains(path, head)) return { conflicted: [] };
  if (await mergeOpen(path)) await git(path, ["merge", "--abort"]);
  try {
    await git(path, ["merge", "--no-ff", "--no-edit", "-m", message, head]);
    return { conflicted: [] };
  } catch (error) {
    const conflicted = await unmerged(path);
    if (conflicted.length === 0) throw error;
    return { conflicted };
  }
}

/** Where a merge stands, as after the integrator's turn: still open, files still unmerged, and whether `head` is in. */
export async function mergeState({ path, head }) {
  return {
    open: await mergeOpen(path),
    unmerged: await unmerged(path),
    merged: await contains(path, head),
  };
}

/** The files of the worktree's commit, sorted. */
export async function listFiles(path) {
  return (await git(path, ["ls-tree", "-r", "--name-only", "-z", "HEAD"], environment()))
    .split("\0")
    .filter((file) => file !== "")
    .toSorted();
}

/**
 * The worktree put back at `commit`, clean: for one an agent was told to leave as it was. With `branch`, on that branch
 * again, moved to `commit`, so a turn that detached it or left on a branch of its own leaves nothing behind.
 */
export async function resetTo({ path, commit, branch }) {
  if (branch === undefined) await git(path, ["reset", "--hard", "--quiet", commit]);
  else await git(path, ["checkout", "--quiet", "--force", "-B", branch, commit]);
  await git(path, ["clean", "-fdq"]);
}

/** The branch the worktree has checked out, or null when its HEAD is detached. */
export async function currentBranch(path) {
  return (await yes(path, ["symbolic-ref", "--quiet", "HEAD"]))
    ? git(path, ["symbolic-ref", "--quiet", "--short", "HEAD"])
    : null;
}

/** Where the work checked out in `path` left `ref`, a branch or a commit; null when it names none, or none shared. */
export async function forkPoint({ path, ref }) {
  if (!(await yes(path, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]))) return null;
  if (!(await yes(path, ["merge-base", ref, "HEAD"]))) return null;
  return git(path, ["merge-base", ref, "HEAD"]);
}

/**
 * The last commit of `ref` that `head` holds, when it is past `base`: where a branch started from `base` took its base
 * branch in again. Null where it didn't, or there is no such ref.
 */
export async function sharedCommit({ path, ref, head, base }) {
  if (!(await yes(path, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]))) return null;
  if (!(await yes(path, ["merge-base", ref, head]))) return null;
  const shared = await git(path, ["merge-base", ref, head]);
  const past = shared !== base && (await yes(path, ["merge-base", "--is-ancestor", base, shared]));
  return past ? shared : null;
}

/** The commit `branch` points at, or null when there is no such branch. */
export async function branchHead({ path, branch }) {
  return (await yes(path, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]))
    ? git(path, ["rev-parse", `refs/heads/${branch}^{commit}`])
    : null;
}

/** Whether `branch` holds `commit`, with work that came after it or without. */
export async function holds({ path, branch, commit }) {
  const head = await branchHead({ path, branch });
  return head !== null && (await yes(path, ["merge-base", "--is-ancestor", commit, head]));
}

/** The commit the worktree is on and the tree it holds, both null when it has no commit. */
export async function headAndTree(path) {
  if (!(await yes(path, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]))) {
    return { head: null, tree: null };
  }
  const [head, tree] = (await git(path, ["rev-parse", "HEAD", "HEAD^{tree}"])).split("\n");
  return { head, tree };
}

/**
 * The worktree on `branch` at `commit`: the branch moved there and checked out, what the tree holds kept. For an agent's
 * turn that left the worktree detached, or committed on a branch of its own. Whether it had to move anything.
 */
export async function attach({ path, branch, commit }) {
  if ((await currentBranch(path)) === branch && (await branchHead({ path, branch })) === commit) {
    return false;
  }
  await git(path, ["checkout", "--quiet", "-B", branch, commit]);
  return true;
}
