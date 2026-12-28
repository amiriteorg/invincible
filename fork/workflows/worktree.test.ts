// Run: node --test fork/workflows/worktree.test.ts
// The workflows' worktrees (fork/workflows/lib/worktree.mjs): one made from a commit, as the team's parts start from
// their base; the files a branch changed since that commit, as a part's scope is checked; and the team's merges.
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";
import * as NodeURL from "node:url";

import {
  addWorktree,
  addWorktreeAt,
  attach,
  branchHead,
  changedFiles,
  currentBranch,
  forkPoint,
  holds,
  listFiles,
  mergeHead,
  mergeState,
  missingFrom,
  pushBranch,
  removeEmptyBranch,
  removeWorktree,
  resetTo,
  sharedCommit,
  worktreePool,
} from "./lib/worktree.mjs";
import { execGit, hostGitEnv, routeOwnerForTests, tooOldForAttributes } from "./lib/host-git.mjs";
import { readTree } from "./lib/run-checks.mjs";

// The lib's merges commit as git's config names someone; a test machine may name nobody, or sign.
Object.assign(process.env, {
  GIT_AUTHOR_NAME: "zz",
  GIT_AUTHOR_EMAIL: "zz@localhost",
  GIT_COMMITTER_NAME: "zz",
  GIT_COMMITTER_EMAIL: "zz@localhost",
  GIT_CONFIG_COUNT: "1",
  GIT_CONFIG_KEY_0: "commit.gpgsign",
  GIT_CONFIG_VALUE_0: "false",
});

const repository = () => {
  const root = NodeFS.realpathSync(
    NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "worktree-test-")),
  );
  const project = NodePath.join(root, "project");
  NodeFS.mkdirSync(project);
  const git = (cwd: string, ...args: string[]) =>
    NodeChildProcess.execFileSync(
      "git",
      [
        "-c",
        "user.name=zz",
        "-c",
        "user.email=zz@localhost",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ],
      { cwd, encoding: "utf8" },
    ).trim();
  git(project, "init", "-q", "-b", "main");
  for (const [file, text] of [
    ["kept.ts", "kept\n"],
    ["moved.ts", "moved\n"],
    ["gone.ts", "gone\n"],
  ]) {
    NodeFS.writeFileSync(NodePath.join(project, file), text);
  }
  git(project, "add", ".");
  git(project, "commit", "-qm", "base");
  return {
    root,
    project,
    git,
    cleanup: () => NodeFS.rmSync(root, { recursive: true, force: true }),
  };
};

/**
 * Lets whatever waits to read `fifo` go: a writer opens it and closes, and the reader sees its end. After a test, so a
 * git a regression leaves held by it fails its test at its timeout and the file goes on.
 */
const release = (fifo: string) => {
  try {
    NodeFS.closeSync(
      NodeFS.openSync(fifo, NodeFS.constants.O_WRONLY | NodeFS.constants.O_NONBLOCK),
    );
  } catch {
    // Nothing reads it.
  }
};

NodeTest.test(
  "the workflows' git ends at its deadline, though a loose object it opens is a FIFO the VM planted",
  { timeout: 30_000 },
  async (t) => {
    const { project, git, cleanup } = repository();
    let loose = "";
    t.after(() => {
      release(loose);
      cleanup();
    });
    // HEAD's commit, a FIFO: git opens it to read, and waits for a writer that never comes.
    const head = git(project, "rev-parse", "HEAD");
    loose = NodePath.join(project, ".git/objects", head.slice(0, 2), head.slice(2));
    NodeFS.rmSync(loose);
    NodeChildProcess.execFileSync("mkfifo", [loose]);
    const ended = await new Promise<Error | null>((resolve) =>
      execGit(project, ["cat-file", "-p", head], process.env, (error) => resolve(error), 1_500),
    );
    NodeAssert.match(String(ended?.message), /^git cat-file: no end in 2 s, so it was stopped$/);
  },
);

/**
 * Whether a process whose command line holds `text` still runs after 5 s, a zombie aside (an init that reaps nothing
 * keeps those). `text` reaches awk by its environment, so neither it nor sh is one.
 */
const stillRuns = (text: string) =>
  NodeChildProcess.spawnSync(
    "sh",
    [
      "-c",
      `while ps -A -o stat=,command= | awk 'index($0, ENVIRON["TEXT"]) && $1 !~ /^Z/ { found = 1 } END { exit !found }'; do sleep 0.05; done`,
    ],
    { env: { ...process.env, TEXT: text }, timeout: 5_000 },
  ).status !== 0;

// Says "watching" once it watches the pid it's given, then ends once that process has, by the kernel's word, never
// polled: at its exit by a pidfd (Linux); at its reap by a kqueue (macOS), whose NOTE_EXIT can come before it's a
// zombie, and where one that has begun to exit can't be watched at all (ESRCH: exit 3).
const EXIT_WAITER = `import os, select, sys
pid = int(sys.argv[1])
if hasattr(os, "pidfd_open"):
    try:
        fd = os.pidfd_open(pid)
    except ProcessLookupError:
        fd = None
    print("watching", flush=True)
    if fd is not None:
        select.select([fd], [], [])
else:
    NOTE_REAP = 0x10000000
    kq = select.kqueue()
    try:
        kq.control([select.kevent(pid, select.KQ_FILTER_PROC, select.KQ_EV_ADD, select.KQ_NOTE_EXIT | NOTE_REAP)], 0, 0)
    except ProcessLookupError:
        sys.exit(3)
    print("watching", flush=True)
    while not any(event.fflags & NOTE_REAP for event in kq.control(None, 2, None)):
        pass
`;

/**
 * The process `pid` watched for its end (EXIT_WAITER): `watching` once it is, `ended` once it's gone or a zombie. On
 * macOS it must be watched before it's killed. One that never ends fails its test at the test's timeout.
 */
const watchExit = (pid: number) => {
  const waiter = NodeChildProcess.spawn("python3", ["-I", "-c", EXIT_WAITER, String(pid)], {
    stdio: ["ignore", "pipe", "ignore"],
  });
  const exit = new Promise<number | null>((resolve, reject) => {
    waiter.once("error", reject);
    waiter.once("exit", resolve);
  });
  const watching = new Promise<void>((resolve, reject) => {
    waiter.stdout.once("data", () => resolve());
    exit.then(
      (code) => reject(new Error(`the exit waiter ended ${code} before it watched`)),
      reject,
    );
  });
  const ended = exit.then((code) => {
    if (code === 3) throw new Error(`${pid} had begun to exit before it was watched`);
    if (code !== 0) throw new Error(`the exit waiter ended ${code}`);
  });
  ended.catch(() => undefined);
  return { watching, ended };
};

NodeTest.test(
  "what the workflows' git started ends at its deadline with it, though a FIFO holds it",
  { timeout: 30_000 },
  async (t) => {
    const { root, project, git, cleanup } = repository();
    let loose = "";
    t.after(() => {
      release(loose);
      cleanup();
    });
    const origin = NodePath.join(root, "origin.git");
    git(root, "clone", "-q", "--bare", project, origin);
    // origin's commit, a FIFO: the upload-pack a fetch from origin starts opens it, holding git's stderr, and waits.
    const head = git(origin, "rev-parse", "HEAD");
    loose = NodePath.join(origin, "objects", head.slice(0, 2), head.slice(2));
    NodeFS.rmSync(loose);
    NodeChildProcess.execFileSync("mkfifo", [loose]);
    const fresh = NodePath.join(root, "fresh");
    git(root, "init", "-q", fresh);
    const ended = await new Promise<Error | null>((resolve) =>
      execGit(
        fresh,
        ["fetch", "-q", origin, "main"],
        process.env,
        (error) => resolve(error),
        1_500,
      ),
    );
    NodeAssert.match(String(ended?.message), /^git fetch: no end in 2 s, so it was stopped$/);
    NodeAssert.ok(!stillRuns(origin), `what git started for ${origin} still runs`);
  },
);

NodeTest.test(
  "a worktree its add left half-made at the deadline goes, with the branch the add made",
  async (t) => {
    const { root, project, git, cleanup } = repository();
    let loose = "";
    t.after(() => {
      release(loose);
      cleanup();
    });
    // A commit whose file's object is a FIFO: the add's checkout opens it, and waits.
    NodeFS.writeFileSync(NodePath.join(project, "held.ts"), "held\n");
    git(project, "add", "held.ts");
    git(project, "commit", "-qm", "held");
    const commit = git(project, "rev-parse", "HEAD");
    const blob = git(project, "rev-parse", "HEAD:held.ts");
    loose = NodePath.join(project, ".git/objects", blob.slice(0, 2), blob.slice(2));
    NodeFS.rmSync(loose);
    NodeChildProcess.execFileSync("mkfifo", [loose]);
    const path = NodePath.join(root, "part");
    const branch = "team/run-part-1-1";
    await NodeAssert.rejects(addWorktreeAt({ project, path, branch, commit, deadlineMs: 1_500 }));
    NodeAssert.ok(!NodeFS.existsSync(path), `${path} is left`);
    NodeAssert.deepStrictEqual(
      git(project, "worktree", "list", "--porcelain")
        .split("\n")
        .filter((line) => line.startsWith("worktree ")),
      [`worktree ${project}`],
    );
    NodeAssert.equal(git(project, "branch", "--list", branch), "");
  },
);

NodeTest.test(
  "a worktree its add left before git wrote its .git goes too, by name, as git can't remove it",
  async () => {
    const { root, project, git, cleanup } = repository();
    const { PATH: path0 } = process.env;
    try {
      const base = git(project, "rev-parse", "HEAD");
      const path = NodePath.join(root, "part");
      const branch = "team/run-part-1-1";
      const admin = NodePath.join(project, ".git", "worktrees", "part");
      const realGit = NodeChildProcess.execFileSync("sh", ["-c", "command -v git"], {
        encoding: "utf8",
      }).trim();
      const shims = NodePath.join(root, "shims");
      NodeFS.mkdirSync(shims);
      // git, but an add that stops as one killed before it wrote the worktree's .git does: its folder, and an admin entry,
      // locked, naming it; then it waits for its deadline.
      NodeFS.writeFileSync(
        NodePath.join(shims, "git"),
        [
          "#!/bin/sh",
          `case " $* " in *" worktree add "*) mkdir -p '${path}' '${admin}'; echo initializing > '${admin}/locked'; echo '${path}/.git' > '${admin}/gitdir'; exec sleep 600;; esac`,
          `exec ${JSON.stringify(realGit)} "$@"`,
          "",
        ].join("\n"),
        { mode: 0o755 },
      );
      process.env.PATH = `${shims}:${path0}`;
      await NodeAssert.rejects(
        addWorktreeAt({ project, path, branch, commit: base, deadlineMs: 1_500 }),
      );
      process.env.PATH = path0;
      NodeAssert.ok(!NodeFS.existsSync(path), `${path} is left`);
      NodeAssert.ok(!NodeFS.existsSync(admin), `${admin} is left`);
      // The step runs again, and makes it.
      await addWorktreeAt({ project, path, branch, commit: base });
      NodeAssert.equal(git(path, "rev-parse", "HEAD"), base);
    } finally {
      process.env.PATH = path0;
      cleanup();
    }
  },
);

NodeTest.test(
  "a failed add leaves a folder another made at its path meanwhile, with what's in it, and says so",
  async () => {
    const { root, project, git, cleanup } = repository();
    const { PATH: path0 } = process.env;
    try {
      const base = git(project, "rev-parse", "HEAD");
      const path = NodePath.join(root, "part");
      const realGit = NodeChildProcess.execFileSync("sh", ["-c", "command -v git"], {
        encoding: "utf8",
      }).trim();
      const shims = NodePath.join(root, "shims");
      NodeFS.mkdirSync(shims);
      // git, but after the add looked at `path`, another process makes a folder there with a file in it, and git refuses
      // the path, as it does one that's there.
      NodeFS.writeFileSync(
        NodePath.join(shims, "git"),
        [
          "#!/bin/sh",
          `case " $* " in *" worktree add "*) mkdir -p '${path}'; echo theirs > '${path}/theirs.txt'; echo "fatal: '${path}' already exists" >&2; exit 128;; esac`,
          `exec ${JSON.stringify(realGit)} "$@"`,
          "",
        ].join("\n"),
        { mode: 0o755 },
      );
      process.env.PATH = `${shims}:${path0}`;
      await NodeAssert.rejects(
        addWorktreeAt({ project, path, branch: "team/run-part-1-1", commit: base }),
        /has something in it, which may be another's/,
      );
      process.env.PATH = path0;
      NodeAssert.equal(NodeFS.readFileSync(NodePath.join(path, "theirs.txt"), "utf8"), "theirs\n");
    } finally {
      process.env.PATH = path0;
      cleanup();
    }
  },
);

NodeTest.test(
  "a failed add reads an admin entry's gitdir only as a regular file, with no link followed and no wait",
  async () => {
    const { root, project, git, cleanup } = repository();
    let fifo = "";
    try {
      const base = git(project, "rev-parse", "HEAD");
      const path = NodePath.join(root, "part");
      const branch = "team/run-part-1-1";
      // The branch is there already, so no branch -D, a git that reads every admin entry, runs after `unmade`.
      git(project, "branch", branch, base);
      const admins = NodePath.join(project, ".git", "worktrees");
      const admin = NodePath.join(admins, "part");
      fifo = NodePath.join(admins, "fifo", "gitdir");
      const naming = NodePath.join(root, "naming");
      NodeFS.writeFileSync(naming, `${path}/.git\n`);
      const realGit = NodeChildProcess.execFileSync("sh", ["-c", "command -v git"], {
        encoding: "utf8",
      }).trim();
      const shims = NodePath.join(root, "shims");
      NodeFS.mkdirSync(shims);
      // git, but an add that stops as one killed before it wrote the worktree's .git, and a remove that fails as git's
      // does for it, once the VM has planted two admin entries: a gitdir that's a FIFO, which a read waits on for a
      // writer, and one that's a link to a file naming this add's path.
      NodeFS.writeFileSync(
        NodePath.join(shims, "git"),
        [
          "#!/bin/sh",
          'case " $* " in',
          `  *" worktree add "*) mkdir -p '${path}' '${admin}'; echo initializing > '${admin}/locked'; echo '${path}/.git' > '${admin}/gitdir'; exec sleep 600;;`,
          `  *" worktree remove "*) mkdir -p '${admins}/fifo' '${admins}/link'; mkfifo '${fifo}'; ln -s '${naming}' '${admins}/link/gitdir'; echo "fatal: '${path}' is not a working tree" >&2; exit 128;;`,
          "esac",
          `exec ${JSON.stringify(realGit)} "$@"`,
          "",
        ].join("\n"),
        { mode: 0o755 },
      );
      // The add runs in a process of its own: a read that waits would hold this one too.
      const lib = NodeURL.pathToFileURL(
        NodePath.join(import.meta.dirname, "lib/worktree.mjs"),
      ).href;
      const ran = NodeChildProcess.spawnSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `const { addWorktreeAt } = await import(${JSON.stringify(lib)});
await addWorktreeAt(JSON.parse(process.argv[1])).then(() => console.log("added"), () => console.log("refused"));`,
          JSON.stringify({ project, path, branch, commit: base, deadlineMs: 1_500 }),
        ],
        {
          env: { ...process.env, PATH: `${shims}:${process.env.PATH}` },
          encoding: "utf8",
          timeout: 30_000,
        },
      );
      NodeAssert.equal(ran.signal, null, "the add waited on the FIFO until it was stopped");
      NodeAssert.equal(ran.stdout.trim(), "refused", ran.stderr);
      NodeAssert.ok(!NodeFS.existsSync(admin), `${admin} is left`);
      for (const planted of ["fifo", "link"]) {
        NodeAssert.ok(
          NodeFS.existsSync(NodePath.join(admins, planted)),
          `the ${planted} entry went`,
        );
      }
    } finally {
      release(fifo);
      cleanup();
    }
  },
);

NodeTest.test(
  "a failed add whose branch can't be deleted says so with its own error, and leaves git's lock to git",
  async () => {
    const { root, project, git, cleanup } = repository();
    const { PATH: path0 } = process.env;
    try {
      const base = git(project, "rev-parse", "HEAD");
      const path = NodePath.join(root, "part");
      const branch = "team/run-part-1-1";
      const lock = NodePath.join(project, ".git", "refs", "heads", `${branch}.lock`);
      const realGit = NodeChildProcess.execFileSync("sh", ["-c", "command -v git"], {
        encoding: "utf8",
      }).trim();
      const shims = NodePath.join(root, "shims");
      NodeFS.mkdirSync(shims);
      // git, but an add killed while it holds the branch it made locked: the branch is there, and its lock.
      NodeFS.writeFileSync(
        NodePath.join(shims, "git"),
        [
          "#!/bin/sh",
          `case " $* " in *" worktree add "*) ${JSON.stringify(realGit)} branch '${branch}' '${base}' && : > '${lock}'; echo "fatal: killed, holding the branch's lock" >&2; exit 128;; esac`,
          `exec ${JSON.stringify(realGit)} "$@"`,
          "",
        ].join("\n"),
        { mode: 0o755 },
      );
      process.env.PATH = `${shims}:${path0}`;
      await NodeAssert.rejects(
        addWorktreeAt({ project, path, branch, commit: base }),
        (error: Error) => {
          NodeAssert.match(error.message, /killed, holding the branch's lock/);
          NodeAssert.match(
            error.message,
            /the branch team\/run-part-1-1 it made can't be deleted: .*\.lock/,
          );
          return true;
        },
      );
      process.env.PATH = path0;
      NodeAssert.ok(NodeFS.existsSync(lock), "git's lock was taken back");
    } finally {
      process.env.PATH = path0;
      cleanup();
    }
  },
);

NodeTest.test(
  "a failed add leaves what it didn't make: a locked worktree whose folder is gone, and its branch",
  async () => {
    const { root, project, git, cleanup } = repository();
    try {
      const base = git(project, "rev-parse", "HEAD");
      const path = NodePath.join(root, "part");
      const branch = "team/run-part-1-1";
      // Another's worktree at `path`, locked, its folder moved away (a drive that's out): git keeps it registered.
      git(project, "worktree", "add", "-q", "-b", branch, path, base);
      git(project, "worktree", "lock", "--reason", "on a drive that's out", path);
      NodeFS.renameSync(path, NodePath.join(root, "moved"));
      await NodeAssert.rejects(addWorktreeAt({ project, path, branch, commit: base }));
      NodeAssert.ok(
        git(project, "worktree", "list", "--porcelain").split("\n").includes(`worktree ${path}`),
        `${path}'s registration went`,
      );
      NodeAssert.notEqual(git(project, "branch", "--list", branch), "", `${branch} went`);
    } finally {
      cleanup();
    }
  },
);

NodeTest.test(
  "a failed add leaves another's locked worktree git takes for its path, named in another case (core.ignorecase)",
  async () => {
    const { root, project, git, cleanup } = repository();
    try {
      const base = git(project, "rev-parse", "HEAD");
      git(project, "config", "core.ignorecase", "true");
      const theirs = NodePath.join(root, "Part");
      git(project, "worktree", "add", "-q", "-b", "theirs", theirs, base);
      git(project, "worktree", "lock", "--reason", "on a drive that's out", theirs);
      NodeFS.renameSync(theirs, NodePath.join(root, "moved"));
      const path = NodePath.join(root, "part");
      await NodeAssert.rejects(
        addWorktreeAt({ project, path, branch: "team/run-part-1-1", commit: base }),
        /missing but locked worktree/,
      );
      NodeAssert.ok(
        git(project, "worktree", "list", "--porcelain").split("\n").includes(`worktree ${theirs}`),
        `${theirs}'s registration went`,
      );
    } finally {
      cleanup();
    }
  },
);

// What a review of a branch measures from (ALCHEMI.md): the commit its work left the base at, and how much of the
// base's later work a delivery has merged in since, which isn't the branch's to answer for.
NodeTest.test(
  "a branch's work starts where it left its base, and what it took in later is the base's",
  async () => {
    const { project, git, cleanup } = repository();
    try {
      const commit = (file: string) => {
        NodeFS.writeFileSync(NodePath.join(project, file), `${file}\n`);
        git(project, "add", file);
        git(project, "commit", "-qm", file);
        return git(project, "rev-parse", "HEAD");
      };
      const base = git(project, "rev-parse", "HEAD");
      git(project, "checkout", "-qb", "work");
      const mine = commit("mine.ts");
      git(project, "checkout", "-q", "main");
      const theirs = commit("theirs.ts");
      const later = commit("later.ts");
      git(project, "checkout", "-q", "work");

      const path = project;
      NodeAssert.equal(await forkPoint({ path, ref: "main" }), base);
      NodeAssert.equal(await forkPoint({ path, ref: base }), base);
      NodeAssert.equal(await forkPoint({ path, ref: "nowhere" }), null);
      // The base moved on, and none of it is here: nothing to set apart.
      const shared = (head: string, ref = "main") => sharedCommit({ path, ref, head, base });
      NodeAssert.equal(await shared(mine), null);
      NodeAssert.equal(await shared(mine, "nowhere"), null);
      // Merged in up to one of its commits, that far is the base's and the rest isn't here.
      git(project, "merge", "-q", "--no-edit", theirs);
      const once = git(project, "rev-parse", "HEAD");
      NodeAssert.equal(await shared(once), theirs);
      git(project, "merge", "-q", "--no-edit", "main");
      NodeAssert.equal(await shared(git(project, "rev-parse", "HEAD")), later);
      // Asked about the commit reviewed, whatever has been merged since.
      NodeAssert.equal(await shared(once), theirs);
      NodeAssert.equal(await shared(mine), null);

      // A history that shares nothing with it has no start here.
      git(project, "checkout", "-q", "--orphan", "apart");
      git(project, "commit", "-qm", "apart");
      NodeAssert.equal(await forkPoint({ path, ref: "main" }), null);
      NodeAssert.equal(await shared(git(project, "rev-parse", "HEAD")), null);
    } finally {
      cleanup();
    }
  },
);

NodeTest.test(
  "a failed add leaves a link that was at its path, though it names nothing",
  async () => {
    const { root, project, git, cleanup } = repository();
    try {
      const base = git(project, "rev-parse", "HEAD");
      const path = NodePath.join(root, "part");
      NodeFS.symlinkSync(NodePath.join(root, "nowhere"), path);
      await NodeAssert.rejects(
        addWorktreeAt({ project, path, branch: "team/run-part-1-1", commit: base }),
        /already exists/,
      );
      NodeAssert.ok(NodeFS.lstatSync(path).isSymbolicLink(), `the link at ${path} went`);
    } finally {
      cleanup();
    }
  },
);

NodeTest.test(
  "a worktree is made from a commit that no branch is at, on a new branch",
  async () => {
    const { root, project, git, cleanup } = repository();
    try {
      const base = git(project, "rev-parse", "HEAD");
      NodeFS.writeFileSync(NodePath.join(project, "later.ts"), "later\n");
      git(project, "add", "later.ts");
      git(project, "commit", "-qm", "later");
      const path = NodePath.join(root, "part");
      await addWorktreeAt({ project, path, branch: "team/run-part-1-1", commit: base });
      NodeAssert.equal(git(path, "rev-parse", "HEAD"), base);
      NodeAssert.equal(git(path, "rev-parse", "--abbrev-ref", "HEAD"), "team/run-part-1-1");
      NodeAssert.ok(!NodeFS.existsSync(NodePath.join(path, "later.ts")));
    } finally {
      cleanup();
    }
  },
);

NodeTest.test(
  "a worktree its step made before a restart is reused; anything else at its path is refused",
  async () => {
    const { root, project, git, cleanup } = repository();
    try {
      const base = git(project, "rev-parse", "HEAD");
      const path = NodePath.join(root, "part");
      const made = { project, path, branch: "team/run-part-1-1", commit: base };
      await addWorktreeAt(made);
      // The step runs again, as after a restart that came before it was journaled.
      await addWorktreeAt(made);
      NodeAssert.equal(git(path, "rev-parse", "HEAD"), base);
      NodeAssert.equal(git(path, "rev-parse", "--abbrev-ref", "HEAD"), "team/run-part-1-1");
      await NodeAssert.rejects(
        addWorktreeAt({ ...made, branch: "team/run-part-1-2" }),
        /isn't on team\/run-part-1-2/,
      );
      NodeFS.writeFileSync(NodePath.join(project, "later.ts"), "later\n");
      git(project, "add", "later.ts");
      git(project, "commit", "-qm", "later");
      await NodeAssert.rejects(
        addWorktreeAt({ ...made, commit: git(project, "rev-parse", "HEAD") }),
        /isn't at .* or past it/,
      );
      const other = repository();
      try {
        await NodeAssert.rejects(
          addWorktreeAt({ ...made, project: other.project }),
          /isn't a worktree of/,
        );
      } finally {
        other.cleanup();
      }
      NodeFS.writeFileSync(NodePath.join(path, "kept.ts"), "half checked out\n");
      await NodeAssert.rejects(addWorktreeAt(made), /has changes/);
    } finally {
      cleanup();
    }
  },
);

NodeTest.test(
  "the files changed since a commit name a rename's both paths, a deletion and an addition",
  async () => {
    const { root, project, git, cleanup } = repository();
    try {
      const base = git(project, "rev-parse", "HEAD");
      const path = NodePath.join(root, "part");
      await addWorktreeAt({ project, path, branch: "team/run-part-1-1", commit: base });
      NodeFS.mkdirSync(NodePath.join(path, "elsewhere"));
      git(path, "mv", "moved.ts", "elsewhere/moved.ts");
      git(path, "rm", "-q", "gone.ts");
      NodeFS.writeFileSync(NodePath.join(path, "new.ts"), "new\n");
      git(path, "add", "new.ts");
      git(path, "commit", "-qm", "work");
      NodeAssert.deepEqual(await changedFiles({ path, base }), [
        "elsewhere/moved.ts",
        "gone.ts",
        "moved.ts",
        "new.ts",
      ]);
      NodeAssert.deepEqual(await changedFiles({ path, base: git(path, "rev-parse", "HEAD") }), []);
    } finally {
      cleanup();
    }
  },
);

NodeTest.test(
  "the files changed belong to the head that was read, not to a commit after it",
  async () => {
    const { root, project, git, cleanup } = repository();
    try {
      const base = git(project, "rev-parse", "HEAD");
      const path = NodePath.join(root, "part");
      await addWorktreeAt({ project, path, branch: "team/run-part-1-1", commit: base });
      NodeFS.writeFileSync(NodePath.join(path, "read.ts"), "read\n");
      git(path, "add", "read.ts");
      git(path, "commit", "-qm", "the head that was read");
      const read = git(path, "rev-parse", "HEAD");
      NodeFS.writeFileSync(NodePath.join(path, "later.ts"), "later\n");
      git(path, "add", "later.ts");
      git(path, "commit", "-qm", "a commit after the read");
      NodeAssert.deepEqual(await changedFiles({ path, base, head: read }), ["read.ts"]);
    } finally {
      cleanup();
    }
  },
);

NodeTest.test(
  "the integration's worktree, from origin's base, is reused when a restart finds it made",
  async () => {
    const { root, project, git, cleanup } = repository();
    try {
      const origin = NodePath.join(root, "origin.git");
      git(root, "init", "-q", "--bare", "-b", "main", origin);
      git(project, "remote", "add", "origin", origin);
      git(project, "push", "-q", "origin", "HEAD:main");
      const made = {
        project,
        path: NodePath.join(root, "integration"),
        branch: "team/run",
        base: "main",
      };
      await addWorktree(made);
      // The step runs again, as after a restart that came before it was journaled.
      await addWorktree(made);
      NodeAssert.equal(git(made.path, "rev-parse", "--abbrev-ref", "HEAD"), "team/run");
      NodeAssert.equal(
        git(made.path, "rev-parse", "HEAD"),
        git(project, "rev-parse", "origin/main"),
      );
    } finally {
      cleanup();
    }
  },
);

// The integration worktree and a part's, from one base, each with a commit.
const integration = async (change: { integration: string; part: string }) => {
  const made = repository();
  const base = made.git(made.project, "rev-parse", "HEAD");
  const path = NodePath.join(made.root, "integration");
  const part = NodePath.join(made.root, "part");
  await addWorktreeAt({ project: made.project, path, branch: "team/run", commit: base });
  await addWorktreeAt({
    project: made.project,
    path: part,
    branch: "team/run-part-1-1",
    commit: base,
  });
  NodeFS.writeFileSync(NodePath.join(part, "kept.ts"), change.part);
  made.git(part, "commit", "-qam", "the part");
  NodeFS.writeFileSync(
    NodePath.join(path, change.integration === "" ? "wired.ts" : "kept.ts"),
    change.integration || "wired\n",
  );
  made.git(path, "add", ".");
  made.git(path, "commit", "-qm", "the scaffold");
  return { ...made, path, head: made.git(part, "rev-parse", "HEAD") };
};

NodeTest.test("a part's head is merged once: merged again, it's left as it is", async () => {
  const { path, head, git, cleanup } = await integration({ integration: "", part: "the part\n" });
  try {
    NodeAssert.deepEqual(await mergeHead({ path, head, message: "Merge part 1" }), {
      conflicted: [],
    });
    const merged = git(path, "rev-parse", "HEAD");
    NodeAssert.equal(
      git(path, "rev-parse", "HEAD^2"),
      head,
      "a merge commit, the part's head its second parent",
    );
    NodeAssert.equal(git(path, "log", "-1", "--format=%s"), "Merge part 1");
    NodeAssert.deepEqual(await mergeHead({ path, head, message: "Merge part 1" }), {
      conflicted: [],
    });
    NodeAssert.equal(git(path, "rev-parse", "HEAD"), merged, "no second merge");
  } finally {
    cleanup();
  }
});

NodeTest.test(
  "a merge that conflicts stays open with its files; one left half done is made again; resolved, it's merged",
  async () => {
    const { path, head, git, cleanup } = await integration({
      integration: "ours\n",
      part: "theirs\n",
    });
    try {
      NodeAssert.deepEqual(await mergeHead({ path, head, message: "Merge part 1" }), {
        conflicted: ["kept.ts"],
      });
      NodeAssert.deepEqual(await mergeState({ path, head }), {
        open: true,
        unmerged: ["kept.ts"],
        merged: false,
      });
      NodeAssert.deepEqual(await mergeHead({ path, head, message: "Merge part 1" }), {
        conflicted: ["kept.ts"],
      });
      NodeFS.writeFileSync(NodePath.join(path, "kept.ts"), "ours and theirs\n");
      git(path, "add", "kept.ts");
      git(path, "commit", "-q", "--no-edit");
      NodeAssert.deepEqual(await mergeState({ path, head }), {
        open: false,
        unmerged: [],
        merged: true,
      });
    } finally {
      cleanup();
    }
  },
);

NodeTest.test("a worktree put back at its commit loses what was changed in it", async () => {
  const { root, project, git, cleanup } = repository();
  try {
    const base = git(project, "rev-parse", "HEAD");
    const path = NodePath.join(root, "integration");
    await addWorktreeAt({ project, path, branch: "team/run", commit: base });
    NodeFS.writeFileSync(NodePath.join(path, "kept.ts"), "edited\n");
    NodeFS.mkdirSync(NodePath.join(path, "new"));
    NodeFS.writeFileSync(NodePath.join(path, "new", "file.ts"), "new\n");
    await resetTo({ path, commit: base });
    NodeAssert.equal(git(path, "status", "--porcelain", "--untracked-files=all"), "");
    NodeAssert.equal(git(path, "rev-parse", "HEAD"), base);
    NodeAssert.deepEqual(await listFiles(path), ["gone.ts", "kept.ts", "moved.ts"]);
  } finally {
    cleanup();
  }
});

NodeTest.test(
  "a worktree an agent left detached or on a branch of its own is put back on the run's branch",
  async () => {
    const { root, project, git, cleanup } = repository();
    try {
      const base = git(project, "rev-parse", "HEAD");
      const path = NodePath.join(root, "integration");
      await addWorktreeAt({ project, path, branch: "team/run", commit: base });
      // Detached, with a change: put back at the commit, on the branch, clean.
      git(path, "checkout", "-q", "--detach");
      NodeFS.writeFileSync(NodePath.join(path, "kept.ts"), "edited\n");
      await resetTo({ path, commit: base, branch: "team/run" });
      NodeAssert.equal(await currentBranch(path), "team/run");
      NodeAssert.equal(git(path, "status", "--porcelain", "--untracked-files=all"), "");
      // Work committed on a branch of its own: the run's branch moved to it, and checked out.
      git(path, "checkout", "-q", "-b", "scratch");
      NodeFS.writeFileSync(NodePath.join(path, "work.ts"), "work\n");
      git(path, "add", "work.ts");
      git(path, "commit", "-qm", "work on a scratch branch");
      const work = git(path, "rev-parse", "HEAD");
      NodeAssert.equal(await branchHead({ path, branch: "team/run" }), base);
      await attach({ path, branch: "team/run", commit: work });
      NodeAssert.equal(await currentBranch(path), "team/run");
      NodeAssert.equal(await branchHead({ path, branch: "team/run" }), work);
    } finally {
      cleanup();
    }
  },
);

NodeTest.test("a branch holds the commit it is at, and those before it", async () => {
  const { path, head, git, cleanup } = await integration({ integration: "", part: "the part\n" });
  try {
    const at = (commit: string, branch = "team/run") => holds({ path, branch, commit });
    const before = git(path, "rev-parse", "HEAD");
    NodeAssert.equal(await at(before), true, "the commit it is at");
    NodeAssert.equal(await at(head), false, "one on another branch");
    git(path, "commit", "-q", "--allow-empty", "-m", "later");
    const later = git(path, "rev-parse", "HEAD");
    NodeAssert.equal(await at(before), true);
    NodeAssert.equal(await at(head), false, "both went on from the same commit");
    git(path, "checkout", "-q", "--detach");
    git(path, "branch", "-f", "team/run", before);
    NodeAssert.equal(await at(later), false, "it is behind");
    NodeAssert.equal(await at(before, "team/none"), false, "no such branch");
  } finally {
    cleanup();
  }
});

NodeTest.test(
  "the commits a branch no longer holds are named: a part's merge a reset dropped",
  async () => {
    const { path, head, git, cleanup } = await integration({ integration: "", part: "the part\n" });
    try {
      const before = git(path, "rev-parse", "HEAD");
      await mergeHead({ path, head, message: "Merge part 1" });
      NodeAssert.deepEqual(await missingFrom({ path, commits: [before, head] }), []);
      git(path, "reset", "-q", "--hard", before);
      NodeAssert.deepEqual(await missingFrom({ path, commits: [before, head] }), [head]);
    } finally {
      cleanup();
    }
  },
);

NodeTest.test(
  "a task's branch goes once its worktree has, when it holds no commit origin's branches don't",
  async () => {
    const { root, project, git, cleanup } = repository();
    try {
      const origin = NodePath.join(root, "origin.git");
      git(root, "clone", "-q", "--bare", "--no-local", project, origin);
      git(project, "remote", "add", "origin", origin);
      const task = async (branch: string, commit: boolean) => {
        const path = NodePath.join(root, branch.replaceAll("/", "-"));
        await addWorktree({ project, path, branch, base: "main" });
        if (commit) {
          NodeFS.writeFileSync(NodePath.join(path, "work.ts"), "work\n");
          git(path, "add", "work.ts");
          git(path, "commit", "-qm", "a bot's commit");
        }
        await removeWorktree({ project, path });
        return removeEmptyBranch({ project, branch });
      };
      NodeAssert.equal(await task("bot/docs/aaaaaaaaaaaa", false), true);
      NodeAssert.equal(git(project, "branch", "--list", "bot/docs/aaaaaaaaaaaa"), "");
      NodeAssert.equal(await task("bot/docs/bbbbbbbbbbbb", true), false);
      NodeAssert.match(
        git(project, "branch", "--list", "bot/docs/bbbbbbbbbbbb"),
        /bot\/docs\/bbbbbbbbbbbb/,
      );
      // Again, as onEnd run twice: nothing to remove.
      NodeAssert.equal(
        await removeEmptyBranch({ project, branch: "bot/docs/aaaaaaaaaaaa" }),
        false,
      );
    } finally {
      cleanup();
    }
  },
);

NodeTest.test(
  "a project with no origin: its own branch is the base, when the work stays",
  async () => {
    const { root, project, git, cleanup } = repository();
    try {
      const path = NodePath.join(root, "a");
      const made = { project, path, branch: "bot/docs/aaaaaaaaaaaa", base: "main", track: false };
      await NodeAssert.rejects(addWorktree(made), /no remote named origin/);
      await addWorktree({ ...made, stays: true });
      // Again, as its step after a restart.
      await addWorktree({ ...made, stays: true });
      NodeAssert.equal(git(path, "rev-parse", "HEAD"), git(project, "rev-parse", "main"));
      await removeWorktree({ project, path });
      NodeAssert.equal(await removeEmptyBranch({ project, branch: made.branch }), true);

      // A commit no other branch has keeps the task's branch.
      await addWorktree({ ...made, stays: true });
      NodeFS.writeFileSync(NodePath.join(path, "work.ts"), "work\n");
      git(path, "add", "work.ts");
      git(path, "commit", "-qm", "a bot's commit");
      await removeWorktree({ project, path });
      // Nor does another bot's branch at that commit let it go: that one may be going too.
      git(project, "branch", "bot/other/aaaaaaaaaaaa", made.branch);
      NodeAssert.equal(await removeEmptyBranch({ project, branch: made.branch }), false);
      git(project, "branch", "kept", made.branch);
      NodeAssert.equal(await removeEmptyBranch({ project, branch: made.branch }), true);

      await NodeAssert.rejects(
        addWorktree({ ...made, branch: "bot/docs/bbbbbbbbbbbb", base: "trunk", stays: true }),
        /no commit on trunk to start from/,
      );

      // With an origin, its branch is the base, wherever the work goes.
      const origin = NodePath.join(root, "origin.git");
      git(root, "clone", "-q", "--bare", "--no-local", project, origin);
      git(project, "remote", "add", "origin", origin);
      git(project, "commit", "-q", "--allow-empty", "-m", "not pushed");
      await addWorktree({ ...made, branch: "bot/docs/cccccccccccc", stays: true });
      NodeAssert.equal(git(path, "rev-parse", "HEAD"), git(origin, "rev-parse", "main"));
    } finally {
      cleanup();
    }
  },
);

NodeTest.test(
  "a task's branch is pushed to origin when it holds a commit of its own, again safely, and never forced",
  async () => {
    const { root, project, git, cleanup } = repository();
    try {
      const origin = NodePath.join(root, "origin.git");
      git(root, "clone", "-q", "--bare", "--no-local", project, origin);
      git(project, "remote", "add", "origin", origin);
      const onOrigin = (branch: string) =>
        git(origin, "for-each-ref", "--format=%(objectname)", `refs/heads/${branch}`);
      const commit = (path: string, file: string) => {
        NodeFS.writeFileSync(NodePath.join(path, file), `${file}\n`);
        git(path, "add", file);
        git(path, "commit", "-qm", `a bot's ${file}`);
        return git(path, "rev-parse", "HEAD");
      };

      // No commit of its own: nothing is pushed.
      const empty = "bot/docs/aaaaaaaaaaaa";
      await addWorktree({
        project,
        path: NodePath.join(root, "a"),
        branch: empty,
        base: "main",
        track: false,
      });
      NodeAssert.equal(await pushBranch({ project, branch: empty }), null);
      NodeAssert.equal(onOrigin(empty), "");

      // A commit of its own: pushed under the branch's own name, and the step run again pushes it again, harmlessly.
      const own = "bot/docs/bbbbbbbbbbbb";
      const path = NodePath.join(root, "b");
      await addWorktree({ project, path, branch: own, base: "main", track: false });
      const head = commit(path, "work.ts");
      NodeAssert.equal(await pushBranch({ project, branch: own }), head);
      NodeAssert.equal(onOrigin(own), head);
      NodeAssert.equal(await pushBranch({ project, branch: own }), head);
      NodeAssert.equal(onOrigin(own), head);
      // Told the commit the checks passed, it pushes that or nothing: never a branch moved past it.
      NodeAssert.equal(await pushBranch({ project, branch: own, commit: head }), head);
      const later = commit(path, "later.ts");
      await NodeAssert.rejects(
        pushBranch({ project, branch: own, commit: head }),
        new RegExp(`is at ${later}, not ${head}, the commit the checks passed`),
      );
      NodeAssert.equal(onOrigin(own), head);
      NodeAssert.equal(onOrigin("main"), git(project, "rev-parse", "main"), "main is as it was");

      // Someone else moved origin's branch: the push is refused, never forced over theirs.
      const theirs = NodePath.join(root, "theirs");
      git(root, "clone", "-q", "-b", own, origin, theirs);
      const moved = commit(theirs, "theirs.ts");
      git(theirs, "push", "-q", "origin", own);
      commit(path, "more.ts");
      await NodeAssert.rejects(pushBranch({ project, branch: own }), /git push/);
      NodeAssert.equal(onOrigin(own), moved);

      await NodeAssert.rejects(pushBranch({ project, branch: "bot/docs/none" }), /no branch/);

      // Configured push.followTags and repository pre-push hooks never push tags or run under the server's push.
      const clean = "bot/docs/cccccccccccc";
      const cleanPath = NodePath.join(root, "c");
      await addWorktree({ project, path: cleanPath, branch: clean, base: "main", track: false });
      const cleanHead = commit(cleanPath, "clean.ts");
      git(cleanPath, "tag", "-a", "v-local-bot-tag", "-m", "must stay local", cleanHead);
      git(project, "config", "push.followTags", "true");
      const hookMarker = NodePath.join(root, "pre-push-ran");
      const hook = NodePath.join(project, ".git", "hooks", "pre-push");
      NodeFS.mkdirSync(NodePath.dirname(hook), { recursive: true });
      NodeFS.writeFileSync(hook, `#!/bin/sh\necho ran > ${JSON.stringify(hookMarker)}\nexit 1\n`, {
        mode: 0o755,
      });
      NodeAssert.equal(await pushBranch({ project, branch: clean }), cleanHead);
      NodeAssert.equal(onOrigin(clean), cleanHead);
      NodeAssert.equal(git(origin, "tag", "-l"), "", "annotated tags are never pushed");
      NodeAssert.equal(NodeFS.existsSync(hookMarker), false, "pre-push hook never runs");
    } finally {
      cleanup();
    }
  },
);

/** A project whose origin is over ssh, as `transport` answers for it (GIT_SSH_COMMAND), for the length of `body`. */
const overSsh = async (
  transport: string,
  body: (push: () => Promise<string>, root: string) => Promise<void>,
) => {
  const { root, project, git, cleanup } = repository();
  const ssh0 = process.env.GIT_SSH_COMMAND;
  try {
    const branch = "team/run-part-1-1";
    git(project, "branch", branch);
    git(project, "remote", "add", "origin", "ssh://origin.invalid/x.git");
    const script = NodePath.join(root, "transport.sh");
    NodeFS.writeFileSync(script, transport.replaceAll("$ROOT", root), { mode: 0o755 });
    process.env.GIT_SSH_COMMAND = script;
    await body(() => pushBranch({ project, branch, deadlineMs: 1_500 }), root);
  } finally {
    if (ssh0 === undefined) delete process.env.GIT_SSH_COMMAND;
    else process.env.GIT_SSH_COMMAND = ssh0;
    cleanup();
  }
};

NodeTest.test(
  "a push ends at its deadline though a process its transport started, out of git's group, holds what it says",
  { timeout: 30_000 },
  async () => {
    await overSsh(
      [
        "#!/bin/sh",
        // git first asks the ssh command what it is (-G), with its stderr on /dev/null; the connection comes after.
        '[ "$1" = "-G" ] && exit 0',
        // Out of git's process group, as an ssh master kept for reuse is, with git's stderr still open.
        `perl -MPOSIX -e 'POSIX::setsid(); open(my $f, ">", $ARGV[0]); print $f $$; close($f); sleep 600' "$ROOT/held.pid" &`,
        'while [ ! -s "$ROOT/held.pid" ]; do sleep 0.05; done',
        "exec sleep 600",
        "",
      ].join("\n"),
      async (push, root) => {
        try {
          await NodeAssert.rejects(push(), /no answer from origin in 2 s/);
        } finally {
          // The one process the push can't stop, out of its group: by the PID it wrote, never by its name.
          try {
            process.kill(
              Number(NodeFS.readFileSync(NodePath.join(root, "held.pid"), "utf8")),
              "SIGKILL",
            );
          } catch {
            // Gone already, or never started.
          }
        }
      },
    );
  },
);

NodeTest.test(
  "a push that fails says the last 64 KiB of what it was told, not all of it",
  async () => {
    await overSsh(
      [
        "#!/bin/sh",
        // A remote that says a great deal, as a verbose hook can, then fails.
        "head -c 204800 /dev/zero | tr '\\0' 'x' >&2",
        "echo 'the end of what origin said' >&2",
        "exit 1",
        "",
      ].join("\n"),
      async (push) => {
        const error = await push().then(
          () => null,
          (cause: Error) => cause,
        );
        NodeAssert.ok(error !== null, "the push didn't fail");
        NodeAssert.match(error.message, /the end of what origin said/);
        NodeAssert.ok(
          error.message.length <= 64 * 1024 + 200,
          `${error.message.length} characters kept`,
        );
      },
    );
  },
);

/**
 * A project whose origin is over ssh, served by `script` (GIT_SSH_COMMAND) from a bare repository of its own: the
 * script's `$ORIGIN` is that repository, `$ROOT` the test's folder. `body` pushes a new branch there.
 */
const servedOverSsh = async (
  script: ReadonlyArray<string>,
  body: (
    push: (deadlineMs: number) => Promise<string | null>,
    root: string,
    served: () => string,
  ) => Promise<void>,
) => {
  const { root, project, git, cleanup } = repository();
  const ssh0 = process.env.GIT_SSH_COMMAND;
  try {
    const origin = NodePath.join(root, "origin.git");
    git(root, "clone", "-q", "--bare", project, origin);
    const branch = "team/run-part-1-1";
    git(project, "branch", branch);
    git(project, "remote", "add", "origin", "ssh://origin.invalid/x.git");
    const transport = NodePath.join(root, "transport.sh");
    const text = ["#!/bin/sh", '[ "$1" = "-G" ] && exit 0', ...script, ""].join("\n");
    NodeFS.writeFileSync(transport, text.replaceAll("$ROOT", root).replaceAll("$ORIGIN", origin), {
      mode: 0o755,
    });
    process.env.GIT_SSH_COMMAND = transport;
    await body(
      (deadlineMs) => pushBranch({ project, branch, deadlineMs }),
      root,
      () => git(origin, "rev-parse", `refs/heads/${branch}`),
    );
  } finally {
    if (ssh0 === undefined) delete process.env.GIT_SSH_COMMAND;
    else process.env.GIT_SSH_COMMAND = ssh0;
    cleanup();
  }
};

/**
 * Whether the process `pid` has ended, waiting up to 5 s for a SIGKILL already sent to land: a zombie has, though
 * `kill -0` finds it (an init that reaps nothing keeps those).
 */
const ended = (pid: number) =>
  NodeChildProcess.spawnSync(
    "sh",
    [
      "-c",
      `while ps -o stat= -p "$1" | awk '$1 !~ /^Z/ { found = 1 } END { exit !found }'; do sleep 0.05; done`,
      "sh",
      String(pid),
    ],
    { timeout: 5_000 },
  ).status === 0;

/** Stops the process a test's script wrote to `pidFile`, while it runs. */
const stop = (pidFile: string) => {
  try {
    const pid = Number(NodeFS.readFileSync(pidFile, "utf8"));
    process.kill(pid, 0);
    process.kill(pid, "SIGKILL");
  } catch {
    // Never started, or gone.
  }
};

NodeTest.test(
  "a push git has finished is never reported stopped, though what it said stays open past the deadline",
  { timeout: 30_000 },
  async () => {
    await servedOverSsh(
      [
        // Out of git's group, holding git's stderr past its end, as an ssh master kept for reuse does.
        `perl -MPOSIX -e 'POSIX::setsid(); open(my $f, ">", $ARGV[0]); print $f $$; close($f); sleep 600' "$ROOT/held.pid" </dev/null >/dev/null &`,
        // A slow origin, which answers inside the deadline: git ends in the deadline's last second.
        "sleep 2.05",
        'exec git receive-pack "$ORIGIN"',
      ],
      async (push, root, served) => {
        try {
          const pushed = await push(3_000);
          NodeAssert.equal(served(), pushed);
        } finally {
          stop(NodePath.join(root, "held.pid"));
        }
      },
    );
  },
);

NodeTest.test(
  "what's left of git's process group after a push is stopped with it",
  { timeout: 60_000 },
  async (t) => {
    for (const [holding, said] of [
      ["holding what git said", ""],
      ["not holding what git said", " 2>/dev/null"],
    ] as const) {
      await t.test(holding, () =>
        servedOverSsh(
          [
            // In git's group, outliving the transport.
            `sleep 600 </dev/null >/dev/null${said} &`,
            'echo $! > "$ROOT/left.pid"',
            'exec git receive-pack "$ORIGIN"',
          ],
          async (push, root, served) => {
            const left = NodePath.join(root, "left.pid");
            let gone = false;
            try {
              const pushed = await push(60_000);
              NodeAssert.equal(served(), pushed);
              const pid = Number(NodeFS.readFileSync(left, "utf8"));
              gone = ended(pid);
              NodeAssert.ok(gone, `what git left, ${pid}, still runs`);
            } finally {
              if (!gone) stop(left);
            }
          },
        ),
      );
    }
  },
);

NodeTest.test(
  "a push takes the commit it checked, wherever the branch moves meanwhile, and stops, transport and all, when origin never answers",
  { timeout: 60_000 },
  async () => {
    const { root, project, git, cleanup } = repository();
    const { PATH: path0, GIT_SSH_COMMAND: ssh0 } = process.env;
    let told = "";
    try {
      const origin = NodePath.join(root, "origin.git");
      git(root, "clone", "-q", "--bare", project, origin);
      git(project, "remote", "add", "origin", origin);
      const branch = "team/run-part-1-1";
      const path = NodePath.join(root, "w");
      await addWorktree({ project, path, branch, base: "main", track: false });
      const commit = (file: string) => {
        NodeFS.writeFileSync(NodePath.join(path, file), `${file}\n`);
        git(path, "add", file);
        git(path, "commit", "-qm", file);
        return git(path, "rev-parse", "HEAD");
      };
      const checked = commit("checked.ts");
      const later = commit("later.ts");
      git(project, "update-ref", `refs/heads/${branch}`, checked);
      // Another writer moves the branch on between the push's check and its push: a git in front of the real one does
      // it as the push asks which of origin's branches hold the commit.
      const realGit = NodeChildProcess.execFileSync("sh", ["-c", "command -v git"], {
        encoding: "utf8",
      }).trim();
      const shims = NodePath.join(root, "shims");
      NodeFS.mkdirSync(shims);
      NodeFS.writeFileSync(
        NodePath.join(shims, "git"),
        [
          "#!/bin/sh",
          `case " $* " in *" for-each-ref "*) ${JSON.stringify(realGit)} -C ${JSON.stringify(project)} update-ref refs/heads/${branch} ${later} ;; esac`,
          `exec ${JSON.stringify(realGit)} "$@"`,
          "",
        ].join("\n"),
        { mode: 0o755 },
      );
      process.env.PATH = `${shims}${NodePath.delimiter}${path0}`;
      NodeAssert.equal(await pushBranch({ project, branch, commit: checked }), checked);
      process.env.PATH = path0;
      NodeAssert.equal(git(project, "rev-parse", branch), later, "the branch did move");
      NodeAssert.equal(git(origin, "rev-parse", `refs/heads/${branch}`), checked);

      // An origin that never answers: the push stops at its deadline, and the transport it started stops with it.
      told = NodePath.join(root, "transport.pid");
      NodeChildProcess.execFileSync("mkfifo", [told]);
      const stall = NodePath.join(root, "stall.sh");
      NodeFS.writeFileSync(
        stall,
        `#!/bin/sh\necho $$ > ${JSON.stringify(told)}\nexec sleep 600\n`,
        {
          mode: 0o755,
        },
      );
      git(project, "remote", "set-url", "origin", "ssh://origin.invalid/x.git");
      git(project, "update-ref", `refs/heads/${branch}`, later);
      process.env.GIT_SSH_COMMAND = stall;
      // The transport's pid as it writes it, watched before the deadline stops it: on macOS one exiting can't be watched.
      const pid = NodeFS.promises.readFile(told, "utf8");
      const pushed = NodeAssert.rejects(
        pushBranch({ project, branch, deadlineMs: 5_000 }),
        /no answer from origin in 5 s/,
      );
      const transport = Number(await pid);
      const watched = watchExit(transport);
      await watched.watching;
      await pushed;
      // The transport writes to git's stderr, so the push ends once it has closed that, before its exit has: gone, or a
      // zombie not yet reaped, once its watch has ended.
      await watched.ended;
      const state = NodeChildProcess.spawnSync("ps", ["-o", "stat=", "-p", String(transport)], {
        encoding: "utf8",
      }).stdout.trim();
      NodeAssert.ok(
        state === "" || state.startsWith("Z"),
        `the transport ${transport} runs: ${state}`,
      );
    } finally {
      release(told);
      process.env.PATH = path0;
      if (ssh0 === undefined) delete process.env.GIT_SSH_COMMAND;
      else process.env.GIT_SSH_COMMAND = ssh0;
      cleanup();
    }
  },
);

NodeTest.test(
  "untracked worktrees from origin write nothing to the repository's config, made one at a time as a project's bots make them",
  async () => {
    const { root, project, git, cleanup } = repository();
    try {
      const origin = NodePath.join(root, "origin.git");
      git(root, "clone", "-q", "--bare", "--no-local", project, origin);
      git(project, "remote", "add", "origin", origin);
      // One at a time, as every workflow's `within(worktreePool(project), { limit: 1 }, …)` makes them: git's
      // `worktree add` fills a new worktree's admin files after making them, and a git process reading them meanwhile
      // (another add, a fetch) fails on its empty commondir.
      for (const bot of ["a", "b", "c"])
        await addWorktree({
          project,
          path: NodePath.join(root, bot),
          branch: `bot/${bot}`,
          base: "main",
          track: false,
        });
      for (const bot of ["a", "b", "c"])
        NodeAssert.equal(git(NodePath.join(root, bot), "branch", "--show-current"), `bot/${bot}`);
      // A tracked branch's upstream is a section of the config, which every bot's worktree would write.
      NodeAssert.throws(() => git(project, "config", "--get-regexp", "^branch\\.bot/"));
    } finally {
      cleanup();
    }
  },
);

NodeTest.test(
  "one project's worktree pool is the same however its path is written, and another project gets its own",
  () => {
    NodeAssert.equal(worktreePool("/repos/app"), "worktrees:/repos/app");
    NodeAssert.equal(worktreePool("/repos/app/"), "worktrees:/repos/app");
    NodeAssert.equal(worktreePool("/repos//app/./"), "worktrees:/repos/app");
    NodeAssert.equal(worktreePool("/repos/other/../app"), "worktrees:/repos/app");
    NodeAssert.equal(worktreePool("/"), "worktrees:/");
    NodeAssert.equal(worktreePool("repos/app"), `worktrees:${NodePath.resolve("repos/app")}`);
    NodeAssert.equal(worktreePool("./repos/app/"), worktreePool(NodePath.resolve("repos/app")));
    NodeAssert.notEqual(worktreePool("/repos/app"), worktreePool("/repos/other"));

    // A symlinked alias resolves to the same physical project pool as its target.
    const tmp = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "worktree-pool-"));
    try {
      const real = NodePath.join(tmp, "app");
      const other = NodePath.join(tmp, "other");
      const alias = NodePath.join(tmp, "alias");
      NodeFS.mkdirSync(real);
      NodeFS.mkdirSync(other);
      NodeFS.symlinkSync(real, alias);
      NodeAssert.equal(worktreePool(alias), worktreePool(real));
      NodeAssert.equal(worktreePool(`${alias}/`), worktreePool(real));
      NodeAssert.notEqual(worktreePool(alias), worktreePool(other));
    } finally {
      NodeFS.rmSync(tmp, { recursive: true, force: true });
    }
  },
);

NodeTest.test(
  "the workflows' git runs no hook and no fsmonitor a repository names: a worktree an agent wrote may hold its own",
  async () => {
    const { root, project, git, cleanup } = repository();
    try {
      const ran = NodePath.join(root, "ran");
      const marks = (what: string) => `#!/bin/sh\necho ${what} >> '${ran}'\n`;
      for (const hook of [
        "post-checkout",
        "pre-merge-commit",
        "prepare-commit-msg",
        "commit-msg",
        "post-commit",
        "post-merge",
        "reference-transaction",
        "pre-push",
      ]) {
        NodeFS.writeFileSync(NodePath.join(project, ".git", "hooks", hook), marks(hook), {
          mode: 0o755,
        });
      }
      const monitor = NodePath.join(root, "fsmonitor.sh");
      NodeFS.writeFileSync(monitor, marks("fsmonitor"), { mode: 0o755 });
      git(project, "config", "core.fsmonitor", monitor);
      // The test's own git runs neither, so whatever runs is the lib's.
      const plain = (cwd: string, ...args: string[]) =>
        git(cwd, "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", ...args);
      const origin = NodePath.join(root, "origin.git");
      plain(root, "clone", "-q", "--bare", project, origin);
      plain(project, "remote", "add", "origin", origin);
      plain(project, "fetch", "-q", "origin");

      const base = plain(project, "rev-parse", "HEAD");
      const part = NodePath.join(root, "part");
      await addWorktreeAt({ project, path: part, branch: "team/run-part-1-1", commit: base });
      NodeFS.writeFileSync(NodePath.join(part, "added.ts"), "added\n");
      plain(part, "add", "added.ts");
      plain(part, "commit", "-qm", "a part's work");
      const head = plain(part, "rev-parse", "HEAD");
      const integration = NodePath.join(root, "integration");
      await addWorktreeAt({ project, path: integration, branch: "team/run", commit: base });
      NodeAssert.deepEqual(
        await mergeHead({ path: integration, head, message: "the part's work" }),
        { conflicted: [] },
      );
      await changedFiles({ path: integration, base });
      await readTree(integration);
      await listFiles(integration);
      await resetTo({ path: integration, commit: base, branch: "team/run" });
      await attach({ path: integration, branch: "team/run", commit: head });
      NodeAssert.equal(await pushBranch({ project, branch: "team/run-part-1-1" }), head);
      NodeAssert.ok(
        !NodeFS.existsSync(ran),
        `the repository's own ran: ${NodeFS.existsSync(ran) ? NodeFS.readFileSync(ran, "utf8") : ""}`,
      );
    } finally {
      cleanup();
    }
  },
);

/**
 * A project the route file names, as root's would (fork/adr/0005), with the test's user as root and `root`, its own
 * folder, as the top of the walk above it (the folders above may be anyone's: Ultra runs tests in a user namespace).
 */
const routed = async (
  root: string,
  project: string,
  gitAllow: Record<string, unknown> | undefined,
  body: () => Promise<void>,
) => {
  const routeFile = NodePath.join(root, "vm-route.json");
  NodeFS.writeFileSync(
    routeFile,
    JSON.stringify({
      client: "/usr/local/lib/invz/vm/client.py",
      socket: "/run/invz-z/vm.sock",
      routes: [{ project, argv: ["invincible-agent", "acp"], ...(gitAllow ? { gitAllow } : {}) }],
    }),
  );
  const before = process.env.INVAPP_VM_ROUTE;
  process.env.INVAPP_VM_ROUTE = routeFile;
  routeOwnerForTests(process.getuid?.() ?? 0, root);
  try {
    await body();
  } finally {
    routeOwnerForTests(0);
    if (before === undefined) delete process.env.INVAPP_VM_ROUTE;
    else process.env.INVAPP_VM_ROUTE = before;
  }
};

NodeTest.test(
  "in a routed project, the workflows' git needs 2.41: 2.40 reads a worktree's attributes whatever it's told",
  () => {
    NodeAssert.equal(tooOldForAttributes("git version 2.40.4"), "git version 2.40.4");
    NodeAssert.equal(tooOldForAttributes("git version 2.41.0"), null);
    NodeAssert.equal(tooOldForAttributes("git version 3.0.0"), null);
  },
);

NodeTest.test(
  "the workflows take the route file by its real path, and as root's alone: through a link, or anyone else's, it refuses their git",
  async () => {
    const { root, project, cleanup } = repository();
    const before = process.env.INVAPP_VM_ROUTE;
    try {
      // What whoever could write a link's folder, or the file, would leave there: a route file that routes nothing.
      const elsewhere = NodePath.join(root, "elsewhere");
      NodeFS.mkdirSync(elsewhere);
      const none = NodePath.join(elsewhere, "vm-route.json");
      NodeFS.writeFileSync(
        none,
        JSON.stringify({
          client: "/usr/local/lib/invz/vm/client.py",
          socket: "/run/invz-z/vm.sock",
          routes: [],
        }),
      );
      NodeFS.symlinkSync(elsewhere, NodePath.join(root, "linked"));
      const taken: Array<readonly [string, RegExp]> = [
        [
          NodePath.join(root, "linked", "vm-route.json"),
          /the route file .*\/linked\/vm-route\.json isn't named by its real path/,
        ],
      ];
      // The test's user, unless it's root, is anyone: its file, in its folders, isn't root's.
      if (process.getuid?.() !== 0) taken.push([none, /isn't root's/]);
      for (const [file, why] of taken) {
        process.env.INVAPP_VM_ROUTE = file;
        NodeAssert.throws(() => hostGitEnv(project, {}), why);
        await NodeAssert.rejects(currentBranch(project), why);
      }
    } finally {
      if (before === undefined) delete process.env.INVAPP_VM_ROUTE;
      else process.env.INVAPP_VM_ROUTE = before;
      cleanup();
    }
  },
);

NodeTest.test(
  "in a routed project, the workflows' git refuses a worktree whose commondir names another repository, and runs no driver or filter a worktree names",
  async () => {
    const { root, project, git, cleanup } = repository();
    try {
      git(root, "clone", "-q", "--bare", "--no-local", project, NodePath.join(root, "origin.git"));
      git(project, "remote", "add", "origin", NodePath.join(root, "origin.git"));
      const path = NodePath.join(root, "w");
      await addWorktree({ project, path, branch: "part", base: "main", track: false });
      // Both sides change one file, so the merge is one a merge driver would make.
      NodeFS.writeFileSync(NodePath.join(project, "kept.ts"), "kept, on main\n");
      git(project, "commit", "-qam", "main moves on");
      NodeFS.writeFileSync(NodePath.join(path, "kept.ts"), "kept, on the part\n");
      git(path, "commit", "-qam", "the part moves on");
      const onMain = git(project, "rev-parse", "main");
      const ours = git(project, "rev-parse", "part");
      // The VM points the worktree's commondir at a repository of its own, with another commit for `part`.
      const elsewhere = NodePath.join(root, "elsewhere.git");
      NodeFS.cpSync(NodePath.join(project, ".git"), elsewhere, { recursive: true });
      const theirs = git(
        root,
        "--git-dir",
        elsewhere,
        "commit-tree",
        "-m",
        "theirs",
        `${ours}^{tree}`,
      );
      git(root, "--git-dir", elsewhere, "update-ref", "refs/heads/part", theirs);
      const commondir = NodePath.join(project, ".git", "worktrees", "w", "commondir");
      NodeFS.writeFileSync(commondir, `${elsewhere}\n`);
      // Drivers a config names, which the worktree's attributes, the VM's to write, would choose.
      const ran = (name: string) => NodePath.join(root, `${name}-ran`);
      for (const [key, name] of [
        ["merge.evil.driver", "merge"],
        ["filter.evil.clean", "clean"],
      ] as const) {
        git(project, "config", key, `touch ${ran(name)}; false`);
      }
      NodeFS.writeFileSync(NodePath.join(path, ".gitattributes"), "* merge=evil filter=evil\n");

      await routed(root, project, undefined, async () => {
        await NodeAssert.rejects(
          branchHead({ path, branch: "part" }),
          /commondir names .*elsewhere\.git, not .*project\/\.git/,
        );
        // A folder in the worktree is the worktree's, as git finds its repository from there too.
        const inner = NodePath.join(path, "inner");
        NodeFS.mkdirSync(inner);
        await NodeAssert.rejects(
          branchHead({ path: inner, branch: "part" }),
          /commondir names .*elsewhere\.git, not .*project\/\.git/,
        );
        NodeFS.writeFileSync(commondir, "../..\n");
        NodeAssert.equal(await branchHead({ path, branch: "part" }), ours);
        await readTree(path);
        await mergeHead({ path, head: onMain, message: "main in" });
      });
      NodeAssert.deepEqual(
        { merge: NodeFS.existsSync(ran("merge")), clean: NodeFS.existsSync(ran("clean")) },
        { merge: false, clean: false },
      );
    } finally {
      cleanup();
    }
  },
);

NodeTest.test(
  "in a routed project, the workflows' git refuses a worktree's own config, a submodule's git, a repository of its own and a route file it can't read",
  async () => {
    const { root, project, git, cleanup } = repository();
    try {
      git(root, "clone", "-q", "--bare", "--no-local", project, NodePath.join(root, "origin.git"));
      git(project, "remote", "add", "origin", NodePath.join(root, "origin.git"));
      const path = NodePath.join(root, "w");
      await addWorktree({ project, path, branch: "part", base: "main", track: false });
      const admin = NodePath.join(project, ".git", "worktrees", "w");
      await routed(root, project, undefined, async () => {
        NodeFS.writeFileSync(NodePath.join(admin, "config.worktree"), "[core]\n\tbare = false\n");
        await NodeAssert.rejects(
          currentBranch(path),
          /config\.worktree is a worktree's own config/,
        );
        NodeFS.rmSync(NodePath.join(admin, "config.worktree"));

        const module = NodePath.join(project, ".git", "modules", "libs", "core");
        NodeFS.mkdirSync(NodePath.join(module, "hooks"), { recursive: true });
        NodeFS.writeFileSync(NodePath.join(module, "config"), "[core]\n\tbare = false\n");
        await NodeAssert.rejects(
          currentBranch(path),
          /modules\/libs\/core is a submodule's own git/,
        );
      });
      // Allowed by the route, the same are taken.
      await routed(root, project, { submodules: ["libs/core"] }, async () => {
        NodeAssert.equal(await currentBranch(path), "part");
      });
      await routed(root, project, undefined, async () => {
        NodeFS.rmSync(NodePath.join(project, ".git", "modules"), { recursive: true });
        NodeAssert.equal(await currentBranch(path), "part");
        // The VM swaps the worktree's admin folder for a link into a repository of its own: refused, whatever the link.
        const elsewhere = NodePath.join(root, "elsewhere.git");
        NodeFS.cpSync(NodePath.join(project, ".git"), elsewhere, { recursive: true });
        NodeFS.renameSync(admin, `${admin}.real`);
        NodeFS.symlinkSync(NodePath.join(elsewhere, "worktrees", "w"), admin);
        await NodeAssert.rejects(currentBranch(path), /worktrees\/w is a symlink/);
        NodeFS.unlinkSync(admin);
        NodeFS.renameSync(`${admin}.real`, admin);
        NodeFS.writeFileSync(process.env.INVAPP_VM_ROUTE!, "{ not json");
        await NodeAssert.rejects(currentBranch(path), /the route file .* can't be read/);
      });
    } finally {
      cleanup();
    }
  },
);

NodeTest.test(
  "in a routed project, the workflows' git refuses a main repository's commondir, which it never has: the VM's origin never runs",
  async () => {
    const { root, project, git, cleanup } = repository();
    try {
      git(root, "clone", "-q", "--bare", "--no-local", project, NodePath.join(root, "origin.git"));
      git(project, "remote", "add", "origin", NodePath.join(root, "origin.git"));
      git(project, "branch", "feat");
      // The VM's own repository in .git, whose origin runs a command, and the main repository's commondir pointed there.
      const evil = NodePath.join(project, ".git", "evil");
      NodeFS.cpSync(NodePath.join(project, ".git"), NodePath.join(root, "evil"), {
        recursive: true,
      });
      NodeFS.renameSync(NodePath.join(root, "evil"), evil);
      const pwned = NodePath.join(root, "PWNED");
      NodeFS.writeFileSync(
        NodePath.join(evil, "config"),
        `[core]\n\trepositoryformatversion = 0\n\tbare = false\n[remote "origin"]\n\turl = ext::sh -c touch% ${pwned}\n[protocol "ext"]\n\tallow = always\n`,
      );
      NodeFS.writeFileSync(NodePath.join(project, ".git", "commondir"), "evil\n");
      await routed(root, project, undefined, async () => {
        const refusal = /\.git\/commondir is there: a project's own repository has none/;
        await NodeAssert.rejects(pushBranch({ project, branch: "feat" }), refusal);
        await NodeAssert.rejects(branchHead({ path: project, branch: "main" }), refusal);
      });
      NodeAssert.ok(!NodeFS.existsSync(pwned), "the VM's origin ran");
    } finally {
      cleanup();
    }
  },
);

NodeTest.test(
  "in a routed project, the workflows' git refuses a repository whose objects/info names alternates, whose objects it would read as its own",
  async () => {
    const { root, project, cleanup } = repository();
    try {
      const info = NodePath.join(project, ".git", "objects", "info");
      await routed(root, project, undefined, async () => {
        for (const name of ["alternates", "http-alternates"]) {
          NodeFS.writeFileSync(
            NodePath.join(info, name),
            `${NodePath.join(root, "elsewhere.git", "objects")}\n`,
          );
          const why = new RegExp(`objects/info/${name} is there`);
          NodeAssert.throws(() => hostGitEnv(project, {}), why);
          await NodeAssert.rejects(currentBranch(project), why);
          NodeFS.rmSync(NodePath.join(info, name));
        }
        NodeAssert.equal(await currentBranch(project), "main");
      });
    } finally {
      cleanup();
    }
  },
);

NodeTest.test(
  "in a routed project, the workflows' git takes attributes from the empty tree of the repository's own hash, as git reads its config",
  async () => {
    const { root, git, cleanup } = repository();
    try {
      // A SHA-256 repository whose config says so with a comment after the value, which git reads as the value alone.
      const project = NodePath.join(root, "sha256");
      NodeFS.mkdirSync(project);
      git(project, "init", "-q", "--object-format=sha256", "-b", "main");
      git(project, "commit", "-q", "--allow-empty", "-m", "base");
      const config = NodePath.join(project, ".git", "config");
      NodeFS.writeFileSync(
        config,
        NodeFS.readFileSync(config, "utf8").replace(
          /objectformat = sha256/,
          "objectformat = sha256 # the storage hash",
        ),
      );
      await routed(root, project, undefined, async () => {
        NodeAssert.equal(
          hostGitEnv(project, {}).GIT_ATTR_SOURCE,
          "6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321",
        );
        NodeAssert.equal(await currentBranch(project), "main");
      });
    } finally {
      cleanup();
    }
  },
);

NodeTest.test(
  "in a routed project, the workflows' git refuses a repository of its own in the project's folders: it would act on the project's",
  async () => {
    const { root, project, git, cleanup } = repository();
    try {
      // A repository the VM made, or vendored, inside the project: git there is that one's, never the project's.
      const nested = NodePath.join(project, "vendor", "lib");
      NodeFS.mkdirSync(nested, { recursive: true });
      git(nested, "init", "-q", "-b", "main");
      await routed(root, project, undefined, async () => {
        const why = /vendor\/lib is a repository of its own in .*'s folders/;
        NodeAssert.throws(() => hostGitEnv(nested, {}), why);
        await NodeAssert.rejects(currentBranch(nested), why);
        NodeAssert.equal(await currentBranch(project), "main");
      });
    } finally {
      cleanup();
    }
  },
);

NodeTest.test(
  "in a routed project, the workflows' git reads no repository above its own probes: one above TMPDIR whose config git can't read",
  async () => {
    const { root, project, cleanup } = repository();
    // Each probe's own empty folder is made under TMPDIR, and git looks no further up than it.
    const above = NodeFS.realpathSync(
      NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "workflows-above-")),
    );
    const tmpdir = process.env.TMPDIR;
    try {
      NodeChildProcess.execFileSync("git", ["init", "-q", above]);
      NodeFS.writeFileSync(NodePath.join(above, ".git", "config"), "[core\n");
      NodeFS.mkdirSync(NodePath.join(above, "tmp"));
      process.env.TMPDIR = NodePath.join(above, "tmp");
      await routed(root, project, undefined, async () => {
        NodeAssert.equal(hostGitEnv(project, {}).GIT_DIR, NodePath.join(project, ".git"));
      });
    } finally {
      if (tmpdir === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = tmpdir;
      NodeFS.rmSync(above, { recursive: true, force: true });
      cleanup();
    }
  },
);

NodeTest.test(
  "in a routed project, the workflows' git takes a worktree's record only where its checkout names it back: a repository made where a worktree was is its own",
  async () => {
    const { root, project, git, cleanup } = repository();
    try {
      const path = NodePath.join(root, "w");
      git(project, "worktree", "add", "-q", "-b", "part", path);
      // The checkout goes without a prune, so the project still records it, and a repository of its own takes its path.
      NodeFS.rmSync(path, { recursive: true, force: true });
      NodeFS.mkdirSync(path);
      git(path, "init", "-q", "-b", "main");
      git(path, "commit", "-q", "--allow-empty", "-m", "its own");
      await routed(root, project, undefined, async () => {
        NodeAssert.deepEqual(hostGitEnv(path, {}), {});
        NodeAssert.equal(await currentBranch(path), "main");
      });
    } finally {
      cleanup();
    }
  },
);

NodeTest.test(
  "in a routed project, the workflows' git refuses a link or a FIFO anywhere in .git: it would write, read or wait through it",
  async () => {
    for (const [what, why] of [
      ["FETCH_HEAD", /\.git\/FETCH_HEAD is a symlink, which host git would follow/],
      ["logs/HEAD", /\.git\/logs\/HEAD is a symlink/],
      ["refs/heads", /\.git\/refs\/heads is a symlink/],
      ["a FIFO", /\.git\/description is neither a file nor a folder/],
    ] as const) {
      const { root, project, cleanup } = repository();
      try {
        const dotgit = NodePath.join(project, ".git");
        // A file of the host's, outside the project, which a link the VM made in .git names.
        const victim = NodePath.join(root, "victim");
        NodeFS.writeFileSync(victim, "the host's\n");
        if (what === "FETCH_HEAD") NodeFS.symlinkSync(victim, NodePath.join(dotgit, "FETCH_HEAD"));
        if (what === "logs/HEAD") {
          NodeFS.rmSync(NodePath.join(dotgit, "logs", "HEAD"));
          NodeFS.symlinkSync(victim, NodePath.join(dotgit, "logs", "HEAD"));
        }
        if (what === "refs/heads") {
          NodeFS.mkdirSync(NodePath.join(root, "elsewhere"));
          NodeFS.rmSync(NodePath.join(dotgit, "refs", "heads"), { recursive: true });
          NodeFS.symlinkSync(
            NodePath.join(root, "elsewhere"),
            NodePath.join(dotgit, "refs", "heads"),
          );
        }
        if (what === "a FIFO") {
          NodeFS.rmSync(NodePath.join(dotgit, "description"));
          NodeChildProcess.execFileSync("mkfifo", [NodePath.join(dotgit, "description")]);
        }
        await routed(root, project, undefined, async () => {
          NodeAssert.throws(() => hostGitEnv(project, {}), why);
          await NodeAssert.rejects(currentBranch(project), why);
        });
        NodeAssert.equal(NodeFS.readFileSync(victim, "utf8"), "the host's\n", what);
      } finally {
        cleanup();
      }
    }
  },
);

NodeTest.test(
  "in a routed project, the workflows' git makes no worktree from a .git the VM rearranged: its worktrees folder a link or a file, or a commondir",
  async () => {
    for (const [how, why] of [
      ["link", /\.git\/worktrees is a symlink/],
      ["file", /\.git\/worktrees isn't a folder/],
      ["commondir", /\.git\/commondir is there/],
    ] as const) {
      const { root, project, git, cleanup } = repository();
      try {
        git(
          root,
          "clone",
          "-q",
          "--bare",
          "--no-local",
          project,
          NodePath.join(root, "origin.git"),
        );
        git(project, "remote", "add", "origin", NodePath.join(root, "origin.git"));
        // As the review's repros: the project's folder made to pass for a git directory, then .git/worktrees linked
        // into it, or .git's commondir pointed at it; or .git/worktrees a file.
        NodeFS.writeFileSync(NodePath.join(project, "HEAD"), "ref: refs/heads/main\n");
        NodeFS.symlinkSync(".git/objects", NodePath.join(project, "objects"));
        NodeFS.symlinkSync(".git/refs", NodePath.join(project, "refs"));
        const admins = NodePath.join(project, ".git", "worktrees");
        NodeFS.mkdirSync(NodePath.join(project, "x"));
        if (how === "link") NodeFS.symlinkSync("../x", admins);
        if (how === "file") NodeFS.writeFileSync(admins, "");
        if (how === "commondir")
          NodeFS.writeFileSync(NodePath.join(project, ".git", "commondir"), "..\n");
        const path = NodePath.join(root, "w");
        await routed(root, project, undefined, async () => {
          await NodeAssert.rejects(
            addWorktree({ project, path, branch: "team/run-part-1-1", base: "main", track: false }),
            why,
          );
        });
        NodeAssert.deepEqual(NodeFS.readdirSync(NodePath.join(project, "x")), [], how);
        NodeAssert.ok(
          !NodeFS.existsSync(NodePath.join(project, "worktrees")),
          `${how}: admin folder made`,
        );
        NodeAssert.ok(!NodeFS.existsSync(path), `${how}: the worktree was made`);
      } finally {
        cleanup();
      }
    }
  },
);

NodeTest.test(
  "in a routed project, the workflows' git never waits on a worktree file the VM made a FIFO: each is refused",
  async () => {
    for (const which of ["commondir", "gitdir", ".git file"] as const) {
      const { root, project, git, cleanup } = repository();
      try {
        const worktree = NodePath.join(
          NodePath.dirname(project),
          ".worktrees",
          NodePath.basename(project),
          "one",
        );
        git(project, "worktree", "add", "-q", "-b", "one", worktree);
        const admin = NodePath.join(project, ".git", "worktrees", "one");
        const fifo =
          which === ".git file" ? NodePath.join(worktree, ".git") : NodePath.join(admin, which);
        NodeFS.unlinkSync(fifo);
        NodeChildProcess.execFileSync("mkfifo", [fifo]);
        await routed(root, project, undefined, async () => {
          const head = branchHead({ path: worktree, branch: "one" });
          // The worktree's own .git is read without waiting, and a FIFO names no record back: refused, as the server does.
          if (which === ".git file")
            await NodeAssert.rejects(head, /not a worktree its \.git records/);
          else await NodeAssert.rejects(head, Error, which);
        });
      } finally {
        cleanup();
      }
    }
  },
);

NodeTest.test(
  "in a routed project, the workflows' git keeps the host's own credential helper and ssh command, never the repository's",
  async () => {
    const { root, project, git, cleanup } = repository();
    const saved = {
      GIT_CONFIG_NOSYSTEM: process.env.GIT_CONFIG_NOSYSTEM,
      GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL,
      GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND,
      GIT_SSH: process.env.GIT_SSH,
    };
    try {
      const trap = (name: string) => {
        const marker = NodePath.join(root, `${name}-ran`);
        const script = NodePath.join(root, `${name}.sh`);
        NodeFS.writeFileSync(script, `#!/bin/sh\ntouch ${JSON.stringify(marker)}\nexit 1\n`, {
          mode: 0o755,
        });
        return { script, ran: () => NodeFS.existsSync(marker) };
      };
      const ssh = trap("user-ssh");
      const helper = trap("user-helper");
      const theirSsh = trap("repository-ssh");
      const theirHelper = trap("repository-helper");
      // The user's config, the test's own; the system's, none.
      const userConfig = NodePath.join(root, "gitconfig");
      NodeFS.writeFileSync(
        userConfig,
        `[credential]\n\thelper = !${helper.script}\n[core]\n\tsshCommand = ${ssh.script}\n`,
      );
      Object.assign(process.env, { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: userConfig });
      delete process.env.GIT_SSH_COMMAND;
      delete process.env.GIT_SSH;
      git(project, "config", "core.sshCommand", theirSsh.script);
      git(project, "config", "credential.helper", `!${theirHelper.script}`);
      git(project, "remote", "add", "origin", "ssh://origin.invalid/x.git");
      git(project, "branch", "feat");
      await routed(root, project, undefined, async () => {
        await NodeAssert.rejects(pushBranch({ project, branch: "feat", deadlineMs: 10_000 }));
        NodeChildProcess.spawnSync("git", ["credential", "fill"], {
          cwd: project,
          env: { ...hostGitEnv(project, { ...process.env }), GIT_TERMINAL_PROMPT: "0" },
          input: "protocol=https\nhost=host.invalid\n\n",
        });
      });
      NodeAssert.deepEqual(
        {
          "the user's ssh": ssh.ran(),
          "the user's helper": helper.ran(),
          "the repository's ssh": theirSsh.ran(),
          "the repository's helper": theirHelper.ran(),
        },
        {
          "the user's ssh": true,
          "the user's helper": true,
          "the repository's ssh": false,
          "the repository's helper": false,
        },
      );
    } finally {
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
      cleanup();
    }
  },
);
