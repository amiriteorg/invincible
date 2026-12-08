// Run: node --test fork/workflows/worktree.test.ts
// The workflows' worktrees (fork/workflows/lib/worktree.mjs): one made from a commit, as the team's parts start from
// their base, and the files a branch changed since that commit, as a part's scope is checked.
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import { addWorktreeAt, changedFiles } from "./lib/worktree.mjs";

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
