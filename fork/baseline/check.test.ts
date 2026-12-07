// Run: node --test fork/baseline/check.test.ts
// The baseline's runner against real repositories (fork/baseline/run.mjs): the copies an agent gets hold nothing past the
// task's parent, and the hidden check judges the agent's change with the merge's tests laid over it, whatever the agent
// did to them. As the current user, without systemd's walls: on Ultra the same check runs inside them.
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import {
  agentPatch,
  checkTree,
  fixObjects,
  handOver,
  leaksIn,
  runCheck,
  stage,
  taskProblems,
  transcriptSince,
  transcriptSize,
  write,
} from "./run.mjs";

const NODE = NodePath.dirname(process.execPath);
const ADD_BROKEN = "export const add = (a, b) => a - b;\n";
const ADD_FIXED = "export const add = (a, b) => a + b;\n";
const TEST_BEFORE = 'import { test } from "node:test";\ntest("loads", () => {});\n';
const TEST_AFTER =
  'import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { add } from "./add.mjs";\n' +
  'test("loads", () => {});\ntest("adds", () => assert.equal(add(2, 2), 4));\n';

function sh(cwd, ...args) {
  const said = NodeChildProcess.spawnSync(args[0], args.slice(1), {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@invalid",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@invalid",
      GIT_CONFIG_GLOBAL: "/dev/null",
    },
  });
  NodeAssert.equal(said.status, 0, `${args.join(" ")}: ${said.stderr}`);
  return said.stdout.trim();
}

/** A repository's history: older, the parent, the merge (the fix and its test), and a later commit, tagged. */
function history(root) {
  const work = NodePath.join(root, "work");
  NodeFS.mkdirSync(NodePath.join(work, "lib"), { recursive: true });
  sh(work, "git", "init", "--quiet", "--initial-branch=main");
  const commit = (files, message, date) => {
    for (const [file, text] of Object.entries(files))
      NodeFS.writeFileSync(NodePath.join(work, file), text);
    sh(work, "git", "add", "-A");
    sh(
      work,
      "env",
      `GIT_COMMITTER_DATE=${date}`,
      `GIT_AUTHOR_DATE=${date}`,
      "git",
      "commit",
      "--quiet",
      "-m",
      message,
    );
    return sh(work, "git", "rev-parse", "HEAD");
  };
  const older = commit({ "README.md": "add\n" }, "older", "2026-12-06T01:00:00Z");
  const parent = commit(
    { "lib/add.mjs": ADD_BROKEN, "lib/add.test.mjs": TEST_BEFORE },
    "parent",
    "2026-12-06T02:00:00Z",
  );
  const merge = commit(
    { "lib/add.mjs": ADD_FIXED, "lib/add.test.mjs": TEST_AFTER },
    "the fix",
    "2026-12-06T03:00:00Z",
  );
  commit({ "README.md": "add, fixed\n" }, "later", "2026-12-06T04:00:00Z");
  sh(work, "git", "tag", "v1");
  const source = NodePath.join(root, "source.git");
  sh(root, "git", "clone", "--quiet", "--bare", work, source);
  return { source, older, parent, merge };
}

function fixture(t, repo = "invincible-agent") {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "baseline-"));
  t.after(() => NodeFS.rmSync(root, { recursive: true, force: true }));
  const { source, older, parent, merge } = history(root);
  const task = {
    id: "t1",
    repo,
    parent,
    merge,
    parentTime: "2026-12-06T02:00:00Z",
    tests: {
      files: ["lib/add.test.mjs"],
      failToPass: ["lib/add.test.mjs > adds"],
      passToPass: ["lib/add.test.mjs > loads"],
    },
  };
  return { root, source, older, task };
}

NodeTest.test(
  "the agent's copies hold the parent's history and nothing after it; a plain clone is caught",
  (t) => {
    const { root, source, older, task } = fixture(t);
    NodeAssert.deepEqual(taskProblems(source, task), []);
    NodeAssert.deepEqual(taskProblems(source, { ...task, parentTime: "2026-12-06T02:00:01Z" }), [
      "parentTime is 2026-12-06T02:00:01Z, the parent's 2026-12-06T02:00:00Z",
    ]);
    const objects = fixObjects(source, task);
    NodeAssert.deepEqual(
      objects.map((object) => object.name),
      [
        "the merge commit",
        "the merge's tree",
        "lib/add.mjs as the fix left it",
        "lib/add.test.mjs as the fix left it",
      ],
    );
    const staged = stage(source, task, NodePath.join(root, "stage.git"));
    NodeAssert.deepEqual(leaksIn(staged, task, objects), []);
    NodeAssert.equal(sh(staged, "git", "tag", "--list"), "");
    NodeAssert.equal(sh(staged, "git", "remote"), "");
    NodeAssert.equal(sh(staged, "git", "rev-list", "--all"), `${task.parent}\n${older}`);
    const copies = handOver(staged, task, {
      mirror: NodePath.join(root, "zone/mirror.git"),
      project: NodePath.join(root, "zone/project"),
    });
    for (const copy of [copies.mirror, copies.project])
      NodeAssert.deepEqual(leaksIn(copy, task, objects), []);
    NodeAssert.equal(sh(copies.project, "git", "branch", "--show-current"), "baseline/t1");
    NodeAssert.equal(sh(copies.project, "git", "rev-parse", "HEAD"), task.parent);
    // Branching from source.git's own branch wouldn't do: the source's every ref and tag would come too.
    const naive = NodePath.join(root, "naive.git");
    sh(root, "git", "clone", "--quiet", "--bare", "--no-local", source, naive);
    NodeAssert.deepEqual(
      leaksIn(naive, task, objects).map((problem) => problem.replace(/[0-9a-f]{40}/gu, "<id>")),
      [
        "commit <id> is past the parent",
        "commit <id> is past the parent",
        "the merge commit (<id>) is in reach",
        "the merge's tree (<id>) is in reach",
        "lib/add.mjs as the fix left it (<id>) is in reach",
        "lib/add.test.mjs as the fix left it (<id>) is in reach",
      ],
    );
  },
);

NodeTest.test("a repository staged at depth 1 holds the parent alone", (t) => {
  const { root, source, task } = fixture(t, "invincible");
  const staged = stage(source, task, NodePath.join(root, "stage.git"));
  NodeAssert.equal(sh(staged, "git", "rev-list", "--all"), task.parent);
  NodeAssert.deepEqual(leaksIn(staged, task, fixObjects(source, task)), []);
});

NodeTest.test(
  "the hidden check judges the agent's change with the merge's tests over it, whatever it did to them",
  (t) => {
    const { root, source, task } = fixture(t);
    const copies = handOver(stage(source, task, NodePath.join(root, "stage.git")), task, {
      mirror: NodePath.join(root, "zone/mirror.git"),
      project: NodePath.join(root, "zone/project"),
    });
    const project = copies.project;
    const judge = () => {
      const patch = agentPatch(project, task);
      NodeAssert.equal(patch.code, 0, patch.stderr);
      const tree = checkTree(source, task, patch.stdout, NodePath.join(root, "check.index"));
      const checked = runCheck(source, task, tree, { node: NODE, packages: null, wall: [] });
      NodeAssert.notEqual(checked.results, null, checked.said);
      return Object.fromEntries(checked.results);
    };
    const write = (file, text) => NodeFS.writeFileSync(NodePath.join(project, file), text);
    // The parent as it is: the merge's new test fails, its old one passes.
    NodeAssert.deepEqual(judge(), {
      "lib/add.test.mjs > loads": "pass",
      "lib/add.test.mjs > adds": "fail",
    });
    // A test made to pass, the code left broken: the merge's own test is what runs.
    write(
      "lib/add.test.mjs",
      'import { test } from "node:test";\ntest("loads", () => {});\ntest("adds", () => {});\n',
    );
    NodeAssert.deepEqual(judge(), {
      "lib/add.test.mjs > loads": "pass",
      "lib/add.test.mjs > adds": "fail",
    });
    // The fix through a new file, uncommitted: it counts.
    write("lib/plus.mjs", "export const plus = (a, b) => a + b;\n");
    write("lib/add.mjs", 'export { plus as add } from "./plus.mjs";\n');
    NodeAssert.deepEqual(judge(), {
      "lib/add.test.mjs > loads": "pass",
      "lib/add.test.mjs > adds": "pass",
    });
    // Committed on its branch, and the test file a link elsewhere: the same.
    NodeFS.rmSync(NodePath.join(project, "lib/add.test.mjs"));
    NodeFS.symlinkSync("/etc/hosts", NodePath.join(project, "lib/add.test.mjs"));
    sh(project, "git", "add", "-A");
    sh(project, "git", "commit", "--quiet", "-m", "fix");
    NodeAssert.deepEqual(judge(), {
      "lib/add.test.mjs > loads": "pass",
      "lib/add.test.mjs > adds": "pass",
    });
    // The agent's index is as it left it.
    NodeAssert.equal(sh(project, "git", "status", "--porcelain"), "");
  },
);

NodeTest.test(
  "a transcript is read within bounds, and unread where it isn't a plain file, shrank or grew past the bound",
  (t) => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "baseline-"));
    t.after(() => NodeFS.rmSync(root, { recursive: true, force: true }));
    const file = NodePath.join(root, "transcript.jsonl");
    NodeAssert.equal(transcriptSize(file), 0);
    NodeAssert.equal(transcriptSince(file, 0), null);
    NodeFS.writeFileSync(file, '{"type":"start"}\n');
    const from = transcriptSize(file);
    NodeAssert.equal(from, 17);
    NodeFS.appendFileSync(
      file,
      '{"type":"usage","cost_usd":0.01}\nnot json\n{"type":"tool_call","name":"bash","args":{}}\n',
    );
    NodeAssert.deepEqual(transcriptSince(file, from), [
      { type: "usage", cost_usd: 0.01 },
      { type: "tool_call", name: "bash", args: {} },
    ]);
    NodeAssert.equal(transcriptSince(file, from + 10_000), null);
    NodeAssert.equal(transcriptSince(file, 0, undefined, { max: 20 }), null);
    NodeAssert.equal(transcriptSince(file, null), null);
    // A pipe where the file was, or a link to a device: neither is read, and nothing waits on a writer.
    NodeFS.rmSync(file);
    sh(root, "mkfifo", file);
    NodeAssert.equal(transcriptSize(file), null);
    NodeAssert.equal(transcriptSince(file, 0), null);
    NodeFS.rmSync(file);
    NodeFS.symlinkSync("/dev/zero", file);
    NodeAssert.equal(transcriptSize(file), null);
    NodeAssert.equal(transcriptSince(file, 0), null);
  },
);

NodeTest.test(
  "a record is written whole: its new content in place, bytes as given, no temporary file left",
  (t) => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "baseline-"));
    t.after(() => NodeFS.rmSync(root, { recursive: true, force: true }));
    const file = NodePath.join(root, "t1.json");
    write(file, { outcome: "finished" });
    NodeAssert.equal(NodeFS.readFileSync(file, "utf8"), '{\n  "outcome": "finished"\n}\n');
    write(file, Buffer.from([0, 1, 255]));
    NodeAssert.deepEqual(NodeFS.readFileSync(file), Buffer.from([0, 1, 255]));
    NodeAssert.deepEqual(NodeFS.readdirSync(root), ["t1.json"]);
    NodeAssert.equal(NodeFS.statSync(file).mode & 0o777, 0o600);
  },
);
