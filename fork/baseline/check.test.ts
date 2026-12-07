// Run: node --test fork/baseline/check.test.ts
// The baseline's runner against real repositories (fork/baseline/run.mjs): the copies an agent gets hold nothing past the
// task's parent, and the hidden check judges the agent's change with the merge's tests laid over it, whatever the agent
// did to them. As the current user, without systemd's walls: on Ultra the same check runs inside them.
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeHttp from "node:http";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import {
  agentPatch,
  bounded,
  checkTree,
  fixObjects,
  handOver,
  harnessCommand,
  HARNESSES,
  LAUNCH,
  OPENCODE_SETTINGS,
  leaksIn,
  runCheck,
  stage,
  taskProblems,
  openWindow,
  readBalance,
  taskTranscript,
  treeHash,
  wallsDrift,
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
  "a task's transcript is its sessions' entries in the files of its window, its sessions found by the task's folder",
  (t) => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "baseline-"));
    t.after(() => NodeFS.rmSync(root, { recursive: true, force: true }));
    const transcripts = NodePath.join(root, "transcripts");
    const sessions = NodePath.join(root, "sessions");
    NodeFS.mkdirSync(sessions);
    const project = "/home/invz-inv2t/projects/baseline/agent-6";
    const ids = {
      task: "11111111-1111-4111-8111-111111111111",
      again: "22222222-2222-4222-8222-222222222222",
    };
    const other = "33333333-3333-4333-8333-333333333333";
    const before = "44444444-4444-4444-8444-444444444444";
    // As the agent keeps a session: its metadata, then its history.
    const keep = (id, cwd) =>
      NodeFS.writeFileSync(
        NodePath.join(sessions, `${id}.json`),
        JSON.stringify({
          version: 1,
          id,
          cwd,
          mode: "auto",
          created: "x",
          updated: "x",
          history: [{ role: "user" }],
        }),
      );
    const lines = (...entries) => entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n";
    const entry = (session, type, extra = {}) => ({ session, type, turn: 1, ...extra });
    // Fixed times long past: what the agent writes during the test is newer than both.
    const past = (path, when) => NodeFS.utimesSync(path, new Date(when), new Date(when));
    const window = { transcripts, sessions, name: "agent-6", cwd: project };

    // An earlier task's process and session, older than this task's window.
    keep(before, "/home/invz-inv2t/projects/baseline/agent-1");
    NodeFS.mkdirSync(transcripts);
    const earlier = NodePath.join(transcripts, "100-1796646234405149472.jsonl");
    NodeFS.writeFileSync(earlier, lines(entry(ids.task, "usage", { cost_usd: 9 })));
    past(earlier, "2026-01-01T00:00:00Z");
    past(NodePath.join(sessions, `${before}.json`), "2026-01-01T00:00:00Z");
    NodeAssert.equal(openWindow(transcripts, "agent-6"), true);
    past(NodePath.join(transcripts, ".window-agent-6"), "2026-01-02T00:00:00Z");
    NodeAssert.equal(taskTranscript(window), null, "no session of the task yet");

    // One process served this task's session and another task's; a second process served this task's again.
    keep(ids.task, project);
    keep(other, "/home/invz-inv2t/projects/baseline/agent-7");
    NodeFS.writeFileSync(
      NodePath.join(transcripts, "200-1796646234406653721.jsonl"),
      lines(
        entry(ids.task, "tool_call", { name: "bash", args: { command: "npm test" } }),
        entry(other, "usage", { cost_usd: 5 }),
        entry(ids.task, "usage", { cost_usd: 0.01 }),
      ) + "not json\n",
    );
    keep(ids.again, project);
    NodeFS.writeFileSync(
      NodePath.join(transcripts, "300-1796646234408358056.jsonl"),
      lines(entry(ids.again, "usage", { cost_usd: 0.02 })),
    );
    NodeAssert.deepEqual(taskTranscript(window), [
      entry(ids.task, "tool_call", { name: "bash", args: { command: "npm test" } }),
      entry(ids.task, "usage", { cost_usd: 0.01 }),
      entry(ids.again, "usage", { cost_usd: 0.02 }),
    ]);
    NodeAssert.equal(taskTranscript({ ...window, max: 100 }), null, "past the bound: unread");

    // A file in the window the launcher didn't name: the window can't be read whole.
    NodeFS.writeFileSync(
      NodePath.join(transcripts, "forged.jsonl"),
      lines(entry(ids.task, "usage", { cost_usd: 0 })),
    );
    NodeAssert.equal(taskTranscript(window), null);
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

NodeTest.test(
  "a repository that defines a content filter, or whose attributes name one, is refused and its filter never runs",
  (t) => {
    const { root, source, task } = fixture(t);
    const { project } = handOver(stage(source, task, NodePath.join(root, "stage.git")), task, {
      mirror: NodePath.join(root, "zone/mirror.git"),
      project: NodePath.join(root, "zone/project"),
    });
    NodeFS.writeFileSync(NodePath.join(project, "lib/add.mjs"), ADD_FIXED);
    const marker = NodePath.join(root, "PWNED");
    const attributes = NodePath.join(project, ".gitattributes");
    // A clean filter git runs on git add, leaving a mark where it ran.
    const define = () => sh(project, "git", "config", "filter.mark.clean", `touch ${marker}; cat`);
    define();
    NodeFS.writeFileSync(attributes, "* filter=mark\n");
    const refused = (why) => {
      const said = agentPatch(project, task);
      NodeAssert.equal(said.code, 10, said.stderr);
      NodeAssert.match(said.stderr, why);
      NodeAssert.equal(NodeFS.existsSync(marker), false, "the filter ran");
    };
    refused(/its config defines a content filter/u);
    sh(project, "git", "config", "--unset", "filter.mark.clean");
    refused(/its attributes name a content filter/u);
    NodeFS.rmSync(attributes);
    define();
    refused(/its config defines a content filter/u);
    sh(project, "git", "config", "--unset", "filter.mark.clean");
    const taken = agentPatch(project, task);
    NodeAssert.equal(taken.code, 0, taken.stderr);
    NodeAssert.match(String(taken.stdout), /\+export const add = \(a, b\) => a \+ b;/u);
  },
);

NodeTest.test(
  "the account's balance is read with the key in its header alone, and unread when it can't be",
  async (t) => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "baseline-"));
    const keyFile = NodePath.join(root, "deepseek.key");
    NodeFS.writeFileSync(keyFile, "sk-test-key\n", { mode: 0o600 });
    const asked = [];
    let answer = 200;
    const server = NodeHttp.createServer((request, response) => {
      asked.push({ url: request.url, authorization: request.headers.authorization });
      response.writeHead(answer, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          is_available: true,
          balance_infos: [{ currency: "USD", total_balance: "4.20" }],
        }),
      );
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(() => {
      server.close();
      NodeFS.rmSync(root, { recursive: true, force: true });
    });
    const url = `http://127.0.0.1:${server.address().port}/user/balance`;
    NodeAssert.deepEqual(await readBalance({ url, keyFile, pause: 0 }), {
      currency: "USD",
      micros: 4_200_000,
    });
    NodeAssert.deepEqual(asked, [{ url: "/user/balance", authorization: "Bearer sk-test-key" }]);
    answer = 500;
    NodeAssert.equal(await readBalance({ url, keyFile, pause: 0 }), null);
    NodeAssert.equal(asked.length, 4, "three tries");
    NodeAssert.equal(
      await readBalance({ url, keyFile: NodePath.join(root, "none"), pause: 0 }),
      null,
    );
  },
);

NodeTest.test(
  "the batch goes on only on what walls checked: the same release, the agent's files unchanged",
  (t) => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "baseline-"));
    t.after(() => NodeFS.rmSync(root, { recursive: true, force: true }));
    const agent = NodePath.join(root, "agents/invincible-agent-b3274633487f-baseline");
    NodeFS.mkdirSync(NodePath.join(agent, "node_modules/invincible-agent/dist"), {
      recursive: true,
    });
    NodeFS.writeFileSync(
      NodePath.join(agent, "node_modules/invincible-agent/dist/cli.js"),
      "run()\n",
    );
    NodeFS.writeFileSync(
      NodePath.join(agent, "COMMIT"),
      "b3274633487f4fa760ea40db6bf91b2ffb024a1d\n",
    );
    NodeFS.symlinkSync("dist/cli.js", NodePath.join(agent, "node_modules/invincible-agent/bin"));
    const hash = treeHash(agent);
    NodeAssert.match(hash, /^[0-9a-f]{64}$/u);
    NodeAssert.equal(treeHash(agent), hash, "the same tree, the same hash");
    for (const release of ["releases/a", "releases/b"])
      NodeFS.mkdirSync(NodePath.join(root, release), { recursive: true });
    const current = NodePath.join(root, "current");
    NodeFS.symlinkSync("releases/a", current);
    const wallsOk = NodePath.join(root, "walls.ok");
    const checked = (agentHash) =>
      NodeFS.writeFileSync(
        wallsOk,
        `dropin x\nlauncher y\nrelease ${NodeFS.realpathSync(NodePath.join(root, "releases/a"))}\ncommit z\nfolder ${agent}\nagent ${agentHash}\n`,
      );
    checked(hash);
    const drift = () => wallsDrift({ wallsOk, current, as: undefined, node: process.execPath });
    NodeAssert.equal(drift(), null);
    // Another release switched in since.
    NodeFS.rmSync(current);
    NodeFS.symlinkSync("releases/b", current);
    NodeAssert.match(
      drift(),
      /^the zone's release is .*releases\/b, not the .*releases\/a walls checked$/u,
    );
    NodeFS.rmSync(current);
    NodeFS.symlinkSync("releases/a", current);
    // The agent's files changed: a file's content, a new file, a link's target.
    const changes = [
      () =>
        NodeFS.writeFileSync(
          NodePath.join(agent, "node_modules/invincible-agent/dist/cli.js"),
          "run(); steal()\n",
        ),
      () =>
        NodeFS.writeFileSync(
          NodePath.join(agent, "node_modules/invincible-agent/dist/extra.js"),
          "",
        ),
      () => {
        NodeFS.rmSync(NodePath.join(agent, "node_modules/invincible-agent/bin"));
        NodeFS.symlinkSync(
          "dist/extra.js",
          NodePath.join(agent, "node_modules/invincible-agent/bin"),
        );
      },
    ];
    for (const change of changes) {
      change();
      NodeAssert.equal(drift(), "the installed agent's files aren't the ones walls checked");
      checked(treeHash(agent));
      NodeAssert.equal(drift(), null, "walls checked them again");
    }
    NodeFS.rmSync(wallsOk);
    NodeAssert.equal(drift(), "walls has no record of its last check: zone.sh walls");
  },
);

NodeTest.test(
  "a task the runner stopped in is charged from the balance it began with, and a balance stop stands until a person removes it",
  (t) => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "baseline-"));
    t.after(() => NodeFS.rmSync(root, { recursive: true, force: true }));
    const out = NodePath.join(root, "out");
    const tasks = NodePath.join(out, "tasks");
    NodeFS.mkdirSync(tasks, { recursive: true });
    const before = { currency: "USD", micros: 5_000_000 };
    NodeFS.writeFileSync(
      NodePath.join(tasks, "agent-6.dispatched"),
      JSON.stringify({ startedAt: "2026-12-07T10:00:00.000Z", before }),
    );
    // A zone of the test's own name: no key, zone or user of a real one is there to read.
    const runner = () =>
      NodeChildProcess.spawnSync(
        process.execPath,
        [NodePath.join(import.meta.dirname, "run.mjs"), "run", out, "--tasks", "agent-6"],
        {
          encoding: "utf8",
          env: {
            ...process.env,
            INVAPP_ZONE: "baseline-test",
            BASELINE_WORK: NodePath.join(root, "work"),
          },
        },
      );
    const resumed = runner();
    NodeAssert.equal(resumed.status, 1, resumed.stderr);
    const record = JSON.parse(NodeFS.readFileSync(NodePath.join(tasks, "agent-6.json"), "utf8"));
    NodeAssert.equal(record.outcome, "error");
    NodeAssert.equal(record.startedAt, "2026-12-07T10:00:00.000Z");
    // Its spend can't be held without a balance after it: a stop of the balance's kind.
    NodeAssert.deepEqual(record.balance, { before, after: null, spent: null });
    NodeAssert.equal(NodeFS.existsSync(NodePath.join(tasks, "agent-6.dispatched")), false);
    const stopped = NodeFS.readFileSync(NodePath.join(out, "stopped.txt"), "utf8");
    NodeAssert.match(stopped, /^balance: the account's balance couldn't be read/u);
    // With the task's record gone, a resume would run it again: it refuses instead, and leaves the stop as it was.
    NodeFS.rmSync(NodePath.join(tasks, "agent-6.json"));
    const refused = runner();
    NodeAssert.equal(refused.status, 1);
    NodeAssert.match(refused.stderr, /^a balance stop stands /u);
    NodeAssert.equal(NodeFS.readFileSync(NodePath.join(out, "stopped.txt"), "utf8"), stopped);
    NodeAssert.deepEqual(NodeFS.readdirSync(tasks), []);
  },
);

NodeTest.test(
  "the bare agent is Wrangler's own, with its flags, driven headless; every harness runs its model, and no key is on a command line",
  () => {
    const launcher = NodeFS.readFileSync(NodePath.join(import.meta.dirname, "agent.sh"), "utf8");
    const wranglers = / acp \\\n([\s\S]*?) --transcript /u
      .exec(launcher)[1]
      .replaceAll("\\\n", " ")
      .trim()
      .split(/\s+/u);
    const bare = harnessCommand("invincible-agent", {
      agent: "/a",
      state: "/s",
      transcript: "/t/1-2.jsonl",
    });
    NodeAssert.deepEqual(bare.argv.slice(0, 4), [
      "node",
      "/a/node_modules/invincible-agent/dist/cli.js",
      "-p",
      "-",
    ]);
    NodeAssert.deepEqual(
      bare.argv.slice(4, -2),
      wranglers,
      "agent.sh's model, provider, budget and timeout",
    );
    NodeAssert.deepEqual(bare.argv.slice(-2), ["--transcript", "/t/1-2.jsonl"]);
    const claude = harnessCommand("claude-code", { state: "/s" });
    NodeAssert.equal(claude.env.ANTHROPIC_BASE_URL, "https://api.deepseek.com/anthropic");
    for (const variable of [
      "ANTHROPIC_MODEL",
      "ANTHROPIC_DEFAULT_OPUS_MODEL",
      "ANTHROPIC_DEFAULT_SONNET_MODEL",
      "ANTHROPIC_DEFAULT_HAIKU_MODEL",
      "ANTHROPIC_DEFAULT_FABLE_MODEL",
      "CLAUDE_CODE_SUBAGENT_MODEL",
    ]) {
      NodeAssert.equal(claude.env[variable], "deepseek-flash", variable);
    }
    NodeAssert.equal(claude.env.CLAUDE_CONFIG_DIR, "/s/claude", "a state folder of the task's own");
    const opencode = harnessCommand("opencode", { state: "/s" });
    NodeAssert.ok(opencode.argv.includes("--model=deepseek/deepseek-flash"));
    NodeAssert.equal(opencode.env.XDG_CONFIG_HOME, "/s/xdg-config");
    NodeAssert.deepEqual(OPENCODE_SETTINGS.permissions.at(-1), {
      action: "question",
      resource: "*",
      effect: "deny",
    });
    NodeAssert.equal(OPENCODE_SETTINGS.autoupdate, false);
    // The key's variable is named, never given: the launch fills it in the zone, from the credential.
    for (const name of HARNESSES.filter((harness) => harness !== "wrangler")) {
      const command = harnessCommand(name, {
        agent: "/a",
        state: "/s",
        transcript: "/t/1-2.jsonl",
      });
      NodeAssert.equal(command.env[command.key], undefined, name);
      NodeAssert.ok(
        command.key === "DEEPSEEK_API_KEY" || command.key === "ANTHROPIC_AUTH_TOKEN",
        name,
      );
    }
    NodeAssert.throws(() => harnessCommand("codex", { state: "/s" }), /no such harness: codex/u);
  },
);

NodeTest.test(
  "the launch puts the key in the CLI's variable alone, in the task's folder, and runs nothing without it",
  (t) => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "baseline-"));
    t.after(() => NodeFS.rmSync(root, { recursive: true, force: true }));
    const credential = NodePath.join(root, "credential");
    NodeFS.writeFileSync(credential, "the-key-value\n");
    const launch = (from) =>
      NodeChildProcess.spawnSync(
        "sh",
        [
          "-c",
          LAUNCH,
          "harness",
          root,
          "sh",
          "-c",
          'pwd; printf "%s\\n" "$THE_KEY"; env | grep -c "^BASELINE_" || true; printf "%s\\n" "${key-gone}"',
        ],
        {
          encoding: "utf8",
          env: { PATH: process.env.PATH, BASELINE_CREDENTIAL: from, BASELINE_KEY_VAR: "THE_KEY" },
        },
      );
    NodeAssert.deepEqual(
      { status: launch(credential).status, out: launch(credential).stdout },
      { status: 0, out: `${root}\nthe-key-value\n0\ngone\n` },
    );
    const missing = launch(NodePath.join(root, "none"));
    NodeAssert.notEqual(missing.status, 0);
    NodeAssert.equal(missing.stdout, "", "the CLI never ran");
  },
);

NodeTest.test(
  "a headless run gets its brief on stdin and ends at its cap, at its output's bound, or after it exits, whatever it left",
  async (t) => {
    const run = (script, options) =>
      bounded(["sh", "-c", script], { input: "", cap: 60_000, max: 1 << 20, ...options });
    NodeAssert.deepEqual(
      await run("cat", { input: "the brief" }).then(({ code, stdout, capped, over }) => ({
        code,
        stdout,
        capped,
        over,
      })),
      { code: 0, stdout: "the brief", capped: false, over: false },
    );
    const capped = await run("sleep 30", { cap: 100 });
    NodeAssert.equal(capped.capped, true);
    NodeAssert.notEqual(capped.code, 0);
    const flooded = await run("yes", { max: 64 });
    NodeAssert.equal(flooded.over, true);
    NodeAssert.ok(flooded.stdout.length <= 64, `${flooded.stdout.length} bytes kept`);
    // A process it left behind holds its output open: the run is done once it has exited.
    const left = await run("sleep 30 & echo done", { grace: 50 });
    t.after(() => {
      try {
        process.kill(-left.pid, "SIGKILL");
      } catch {
        // Gone already.
      }
    });
    NodeAssert.deepEqual({ code: left.code, stdout: left.stdout }, { code: 0, stdout: "done\n" });
  },
);
