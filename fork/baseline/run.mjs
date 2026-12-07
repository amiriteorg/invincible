#!/usr/bin/env node
// The baseline's runner, as root on Ultra (fork/baseline/README.md, "Running it"; fork/baseline/zone.sh starts it):
//   run.mjs validate|run|report <out> [--tasks a,b] [--node <bin>] [--manifest <file>] [--write]
// The zone gets a task's history up to its parent alone, checked; the hidden tests never enter it, and root reads the
// agent's work only as bytes it stores (the zone's user diffs it; the check, walled, applies it).
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  REPOS,
  branchOf,
  brief,
  cost,
  differences,
  leakProblems,
  looks,
  manifestProblems,
  parseResults,
  patchFlags,
  summarize,
  validationLists,
  verdict,
} from "./lib.mjs";

const HERE = import.meta.dirname;
const ZONE = process.env.INVAPP_ZONE ?? "inv2t";
const PORT = process.env.INVAPP_PORT ?? "7491";
const USER = `invz-${ZONE}`;
const HOME = `/home/${USER}`;
const CLI = `/usr/local/bin/invapp-${ZONE}`;
const INVZ_LIB = "/usr/local/lib/invz";
const WORK = process.env.BASELINE_WORK ?? "/var/lib/invz-baseline";
/** The zone's provider instance (fork/baseline/zone.sh writes it) and the model, the TB2 comparison's. */
export const INSTANCE = "invincible-baseline";
export const MODEL = "deepseek-flash";
/** The agent's own transcript, every session's, tagged with its session (fork/baseline/agent.sh passes --transcript). */
const TRANSCRIPT = `${HOME}/baseline/transcript.jsonl`;
/** A wait on a person this long stops the task; a task this long is stopped whatever it does. The agent's own limit
 * (agent.sh's --timeout, 45 minutes) ends its turn first; this is the backstop. */
const WAIT_MS = 10 * 60_000;
const CAP_MS = 50 * 60_000;
const LOOK_MS = 15_000;
const SETTLED = new Set(["completed", "interrupted", "failed", "cancelled", "rolled_back"]);
const GIT = [
  "-c",
  "core.fsmonitor=false",
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "protocol.file.allow=always",
];
/** The check's walls: a dynamic user, no network, nothing of the host's homes, its own /tmp, bounded. */
const WALL = [
  "systemd-run",
  "--quiet",
  "--pipe",
  "--wait",
  "--collect",
  "--setenv=HOME=/tmp",
  "--setenv=LANG=C.UTF-8",
  ...[
    "DynamicUser=yes",
    "PrivateNetwork=yes",
    "ProtectSystem=strict",
    "ProtectHome=yes",
    "PrivateTmp=yes",
  ]
    .concat([
      "NoNewPrivileges=yes",
      "RuntimeMaxSec=1800",
      "MemoryMax=8G",
      "TasksMax=4096",
      "Nice=10",
    ])
    .flatMap((property) => ["-p", property]),
];

/** A command's result; `as` runs it as that user, from /, with a clean environment. Never through a shell of ours. */
export function exec(command, args, { input, as, cwd, env = {}, max = 1 << 30, timeout } = {}) {
  const pairs = Object.entries(env).map(([key, value]) => `${key}=${value}`);
  const [file, argv] =
    as === undefined
      ? [command, args]
      : [
          "runuser",
          ["-u", as, "--", "env", "-i", `HOME=/home/${as}`, `USER=${as}`, "LANG=C.UTF-8"]
            .concat([
              `PATH=${env.PATH ?? "/usr/bin:/bin"}`,
              ...pairs.filter((pair) => !pair.startsWith("PATH=")),
            ])
            .concat([command, ...args]),
        ];
  const result = NodeChildProcess.spawnSync(file, argv, {
    input,
    cwd: as === undefined ? cwd : "/",
    env: as === undefined ? { ...process.env, ...env } : undefined,
    maxBuffer: max,
    timeout,
  });
  return {
    // Past `max` spawnSync says ENOBUFS yet may keep the exit status and the whole output: an error is a failure.
    code: result.error === undefined ? (result.status ?? -1) : -1,
    stdout: result.stdout ?? Buffer.alloc(0),
    stderr: String(result.stderr ?? result.error ?? ""),
  };
}

function must(result, what) {
  if (result.code !== 0)
    throw new Error(`${what}: exit ${result.code}: ${result.stderr.trim().slice(0, 500)}`);
  return result;
}

const lines = (buffer) =>
  String(buffer)
    .split("\n")
    .filter((line) => line.length > 0);

export function git(repo, args, options = {}) {
  return exec("git", ["-C", repo, ...GIT, ...args], options);
}

/**
 * Root's folders: the zone's user may pass through (to the staged copy it clones, and the packages a check reads), never
 * list them, and never enter root's copies of the repositories or the runs.
 */
export function workFolders(work) {
  for (const [dir, mode] of [
    [work, 0o711],
    ["source", 0o700],
    ["runs", 0o700],
    ["stage", 0o755],
    ["packages", 0o755],
  ]) {
    const path = NodePath.resolve(work, dir);
    NodeFS.mkdirSync(path, { recursive: true });
    NodeFS.chmodSync(path, mode);
  }
}

/** Root's copy of a repository, all of it, kept current: the zone never sees it. */
export function sourceOf(work, repo) {
  const dir = NodePath.join(work, "source", `${repo}.git`);
  if (!NodeFS.existsSync(dir)) {
    must(exec("git", ["clone", "--bare", "--quiet", REPOS[repo].url, dir]), `clone ${repo}`);
  } else {
    must(
      git(dir, ["fetch", "--quiet", "--prune", "origin", "+refs/heads/*:refs/heads/*"]),
      `fetch ${repo}`,
    );
  }
  return dir;
}

/** Whether a task's commits are what the manifest says: the merge's first parent, and the parent's time. */
export function taskProblems(source, task) {
  const parents = git(source, ["rev-list", "--parents", "-n", "1", task.merge]);
  if (parents.code !== 0) return [`the merge ${task.merge} isn't in ${task.repo}`];
  const problems = [];
  if (lines(parents.stdout)[0]?.split(" ")[1] !== task.parent)
    problems.push("the parent isn't the merge's first parent");
  const time = Number(
    String(must(git(source, ["show", "-s", "--format=%ct", task.parent]), "parent time").stdout),
  );
  const iso = new Date(time * 1000).toISOString().replace(/\.\d{3}Z$/u, "Z");
  if (iso !== task.parentTime)
    problems.push(`parentTime is ${task.parentTime}, the parent's ${iso}`);
  return problems;
}

/**
 * What of the fix the leak check looks for: the merge commit, its tree, and each file as the fix left it, unless the
 * parent's tree holds that same content already (a file moved, or put back as it was).
 */
export function fixObjects(source, task) {
  const before = new Set(
    lines(must(git(source, ["ls-tree", "-r", task.parent]), "parent tree").stdout).map(
      (line) => line.split(/\s+/u)[2],
    ),
  );
  const objects = [
    { name: "the merge commit", id: task.merge },
    {
      name: "the merge's tree",
      id: String(must(git(source, ["rev-parse", `${task.merge}^{tree}`]), "tree").stdout).trim(),
    },
  ];
  const changed = must(
    git(source, ["diff-tree", "-r", "--no-commit-id", "--no-renames", task.parent, task.merge]),
    "diff",
  );
  for (const line of lines(changed.stdout)) {
    const [meta, path] = line.split("\t");
    const id = meta.split(" ")[3];
    if (!/^0+$/u.test(id) && !before.has(id))
      objects.push({ name: `${path} as the fix left it`, id });
  }
  return objects;
}

/** What a copy of a task's repository holds past its parent, looked at as `as` would see it. */
export function leaksIn(repo, task, objects, as) {
  const all = lines(must(git(repo, ["rev-list", "--all"], { as }), "rev-list --all").stdout);
  const ancestry = lines(
    must(git(repo, ["rev-list", task.parent], { as }), "rev-list parent").stdout,
  );
  const found = objects.map((object) => ({
    ...object,
    exists: git(repo, ["cat-file", "-e", object.id], { as }).code === 0,
  }));
  return leakProblems({ parent: task.parent, all, ancestry, objects: found });
}

/**
 * Root's staged copy of a task's repository: the parent's history alone (its last commit alone where the repository says
 * depth 1), no tags, no remote, its one branch main. The zone's user clones it; it goes once that's done.
 */
export function stage(source, task, dir) {
  const branch = branchOf(task);
  NodeFS.rmSync(dir, { recursive: true, force: true });
  must(git(source, ["branch", "--force", "--quiet", branch, task.parent]), "stage branch");
  try {
    const depth = REPOS[task.repo].depth > 0 ? ["--depth", String(REPOS[task.repo].depth)] : [];
    must(
      exec(
        "git",
        [
          ...GIT,
          "clone",
          "--bare",
          "--quiet",
          "--single-branch",
          "--no-tags",
          "--branch",
          branch,
          ...depth,
        ].concat([`file://${source}`, dir]),
      ),
      "stage clone",
    );
  } finally {
    git(source, ["branch", "--quiet", "-D", branch]);
  }
  must(git(dir, ["branch", "--quiet", "-m", branch, "main"]), "stage main");
  must(git(dir, ["symbolic-ref", "HEAD", "refs/heads/main"]), "stage HEAD");
  must(git(dir, ["remote", "remove", "origin"]), "stage remote");
  return dir;
}

/** The zone's copies, made as its user: a bare mirror (the agent's remote) and the project, on the task's branch. */
export function handOver(staged, task, { mirror, project, as }) {
  // A task tried before and errored: its copies go first, as their user.
  must(exec("rm", ["-rf", "--", mirror, project], { as }), "earlier copies");
  for (const dir of [NodePath.dirname(mirror), NodePath.dirname(project)]) {
    must(exec("mkdir", ["-p", dir], { as }), `mkdir ${dir}`);
  }
  must(
    exec(
      "git",
      [...GIT, "clone", "--bare", "--quiet", "--no-local", "--no-tags", `file://${staged}`, mirror],
      { as },
    ),
    "mirror",
  );
  must(git(mirror, ["remote", "remove", "origin"], { as }), "mirror remote");
  must(
    exec("git", [...GIT, "clone", "--quiet", "--no-local", `file://${mirror}`, project], { as }),
    "project",
  );
  must(git(project, ["switch", "--quiet", "-c", branchOf(task)], { as }), "branch");
  must(git(project, ["config", "user.name", "Invincible baseline"], { as }), "name");
  must(git(project, ["config", "user.email", "baseline@invalid"], { as }), "email");
  return { mirror, project };
}

/**
 * What the agent changed against the parent, committed or not, as git diffs it: made as the zone's user (its repository,
 * its git config), from a temporary index of its own so the agent's index stays as it left it.
 */
export function agentPatch(project, task, as) {
  const script = [
    'cd "$1" && export GIT_INDEX_FILE="$(git rev-parse --absolute-git-dir)/baseline-index" && rm -f "$GIT_INDEX_FILE"',
    'git read-tree "$2" && git add -A',
    'git diff --cached --binary --no-color --no-ext-diff --no-textconv --no-renames "$2"; said=$?',
    'rm -f "$GIT_INDEX_FILE"; exit $said',
  ].join(" && ");
  const args = [
    "-c",
    script.replace(/^/u, `git() { command git ${GIT.join(" ")} "$@"; }; `),
    "baseline-patch",
    project,
    task.parent,
  ];
  return exec("sh", args, { as, max: 512 << 20 });
}

/**
 * The check's input as one tree in root's copy: tree/ the parent's files, agent.patch the agent's change (stored as bytes,
 * never read), hidden/ the merge's test files. A temporary index of root's own; nothing changes but objects added.
 */
export function checkTree(source, task, patch, index) {
  NodeFS.rmSync(index, { force: true });
  // read-tree --prefix wants a work tree, though without -u it never touches one: an empty one, gone after.
  const empty = `${index}.empty`;
  NodeFS.mkdirSync(empty, { recursive: true });
  const env = { GIT_INDEX_FILE: index, GIT_WORK_TREE: empty };
  try {
    must(git(source, ["read-tree", "--prefix=tree/", task.parent], { env }), "read-tree");
    const blob = String(
      must(git(source, ["hash-object", "-w", "--stdin"], { input: patch }), "patch blob").stdout,
    ).trim();
    must(
      git(source, ["update-index", "--add", "--cacheinfo", `100644,${blob},agent.patch`], { env }),
      "patch entry",
    );
    for (const file of task.tests.files) {
      const [mode, type, id] = String(
        must(git(source, ["ls-tree", task.merge, "--", file]), "ls-tree").stdout,
      ).split(/\s+/u);
      if (type !== "blob") throw new Error(`${file} isn't a file at the merge`);
      must(
        git(source, ["update-index", "--add", "--cacheinfo", `${mode},${id},hidden/${file}`], {
          env,
        }),
        "hidden entry",
      );
    }
    return String(must(git(source, ["write-tree"], { env }), "write-tree").stdout).trim();
  } finally {
    NodeFS.rmSync(index, { force: true });
    NodeFS.rmSync(empty, { recursive: true, force: true });
  }
}

/** The reporter's lines from the check's output: those between the last two copies of its closing mark. */
export function framed(stdout) {
  const said = String(stdout).split("\n");
  while (said.length > 0 && said.at(-1) === "") said.pop();
  const mark = said.at(-1);
  const open = said.lastIndexOf(mark, said.length - 2);
  return mark === undefined || !/^[0-9a-f-]{36}$/u.test(mark) || open < 0
    ? null
    : said.slice(open + 1, -1).join("\n");
}

/** A task's hidden check: git archive's tar of the check tree into check.py, behind `wall` (none in tests). */
export function runCheck(source, task, tree, { node, packages, wall }) {
  const command = [
    ...wall,
    "python3",
    "-I",
    NodePath.join(HERE, "check.py"),
    node,
    packages ?? "-",
    ...task.tests.files,
  ];
  const quoted = command.map((word) => `'${word.replaceAll("'", "'\\''")}'`).join(" ");
  const started = Date.now();
  const result = exec("sh", [
    "-c",
    `git -C "$1" archive --format=tar "$2" | ${quoted}`,
    "check",
    source,
    tree,
  ]);
  const text = result.code === 0 ? framed(result.stdout) : null;
  return {
    results: text === null ? null : parseResults(text),
    said: result.stderr.trim().slice(-2000),
    code: result.code,
    minutes: (Date.now() - started) / 60_000,
  };
}

/** The packages a task's tests import, from the merge's lockfile, installed once per lockfile, scripts off; null if none. */
export function packagesFor(work, source, task, node) {
  if (REPOS[task.repo].packages !== "npm") return null;
  const read = (file) => must(git(source, ["show", `${task.merge}:${file}`]), file).stdout;
  const manifest = read("package.json");
  const lock = read("package-lock.json");
  const key = NodeCrypto.createHash("sha256")
    .update(manifest)
    .update(lock)
    .digest("hex")
    .slice(0, 16);
  const dir = NodePath.join(work, "packages", key);
  if (!NodeFS.existsSync(NodePath.join(dir, ".done"))) {
    NodeFS.rmSync(dir, { recursive: true, force: true });
    NodeFS.mkdirSync(dir, { recursive: true, mode: 0o755 });
    NodeFS.writeFileSync(NodePath.join(dir, "package.json"), manifest);
    NodeFS.writeFileSync(NodePath.join(dir, "package-lock.json"), lock);
    const args = [
      "ci",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--cache",
      NodePath.join(dir, ".npm"),
    ];
    must(
      exec(NodePath.join(node, "npm"), args, { cwd: dir, env: { PATH: `${node}:/usr/bin:/bin` } }),
      "npm ci",
    );
    NodeFS.rmSync(NodePath.join(dir, ".npm"), { recursive: true, force: true });
    NodeFS.writeFileSync(NodePath.join(dir, ".done"), "");
  }
  return dir;
}

/** CI work on this host, as the bench's gate sees it (invincible-agent's bench/invbench/ci_gate.py); null for none. */
export function ciBusy() {
  const found = exec("pgrep", ["-x", "Runner.Worker"], { timeout: 15_000 });
  if (found.code === 0)
    return `a GitHub Actions job (Runner.Worker ${lines(found.stdout).join(",")})`;
  if (found.code !== 1) return `pgrep failed (exit ${found.code}): counted as busy`;
  const listed = exec("docker", ["ps", "--format", "{{.Names}}"], { timeout: 30_000 });
  for (const name of listed.code === 0 ? lines(listed.stdout) : []) {
    if (/^(?:FORGEJO|GITEA)-ACTIONS-TASK/u.test(name)) return `a Forgejo Actions job (${name})`;
  }
  return null;
}

/** Whether DeepSeek prices this moment at its peak (weekdays 01-04 and 06-10 UTC): its cost is twice the off-peak. */
export function peak(at) {
  const day = at.getUTCDay();
  const hour = at.getUTCHours();
  return day >= 1 && day <= 5 && ((hour >= 1 && hour < 4) || (hour >= 6 && hour < 10));
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The rig's gate: no task starts while CI works here; each hold is logged, and the report counts them. */
async function held(out, task) {
  for (let busy = ciBusy(); busy !== null; busy = ciBusy()) {
    NodeFS.appendFileSync(
      NodePath.join(out, "gate.jsonl"),
      `${JSON.stringify({ at: new Date().toISOString(), task: task.id, busy })}\n`,
    );
    await sleep(30_000);
  }
}
/** A file written whole or not at all: under a temporary name beside it, then renamed over it. */
export function write(file, value) {
  const temporary = `${file}.${process.pid}.tmp`;
  const bytes =
    typeof value === "string" || Buffer.isBuffer(value)
      ? value
      : `${JSON.stringify(value, null, 2)}\n`;
  NodeFS.writeFileSync(temporary, bytes, { mode: 0o600 });
  NodeFS.renameSync(temporary, file);
}

function cli(args, input, timeout = 120_000) {
  return exec(CLI, args, { input, timeout });
}

/** The zone stopped and started by systemd, its agents with it: the CLI has no stop, and nothing is killed by name. */
async function restartZone() {
  const restarted = exec("systemctl", ["restart", `invz-${ZONE}.service`]);
  if (restarted.code !== 0)
    throw new BatchStop(`the zone didn't restart: ${restarted.stderr.trim().slice(0, 300)}`);
  for (let tries = 0; tries < 240; tries += 1) {
    const answered = await fetch(`http://127.0.0.1:${PORT}/.well-known/t3/environment`).then(
      (response) => response.status,
      () => 0,
    );
    if (answered === 200) return;
    await sleep(500);
  }
  throw new BatchStop(`the zone didn't answer on ${PORT} after its restart`);
}

/** Why the batch can't go on: the next task would share the zone with something this one may have left running. */
export class BatchStop extends Error {}

/** Why the zone isn't idle, or null: a thread still runs a turn, by the zone's own API (fork/ultra/userdata.py running). */
function zoneBusy() {
  const said = exec("python3", ["-I", `${INVZ_LIB}/userdata.py`, "running", CLI, PORT], {
    timeout: 300_000,
  });
  const count = String(said.stdout).trim();
  return said.code === 0 && count === "0"
    ? null
    : `the zone's API says ${count || "nothing"} (exit ${said.code}: ${said.stderr.trim().slice(0, 200)})`;
}

/**
 * The task stopped: the zone restarted (zone.sh walls turns continueThreadsAfterServerUpdate off, so nothing takes the
 * run up again), then its thread settled and nothing running, or the batch stops.
 */
async function stopTask(threadId) {
  await restartZone();
  let why = null;
  for (let tries = 0; tries < 6; tries += 1) {
    const shown = cli(["thread", "show", threadId, "--messages", "0", "--json"]);
    const thread = shown.code === 0 ? JSON.parse(String(shown.stdout)).thread : null;
    why =
      thread === null
        ? `thread show failed: ${shown.stderr.trim().slice(0, 200)}`
        : thread.activeRunId !== null || !SETTLED.has(thread.status)
          ? `its thread is ${thread.status}`
          : zoneBusy();
    if (why === null) return thread;
    await sleep(10_000);
  }
  throw new BatchStop(`after the zone's restart, nothing running can't be confirmed: ${why}`);
}

/** The bound on what root takes of a transcript: past it, the task's transcript counts as unread. */
const TRANSCRIPT_MAX = 256 << 20;

/**
 * The transcript's size as `as` sees it: 0 before the agent writes one, null where it isn't a plain file or can't be
 * told. Root never opens a path in the zone's home itself: the zone's user could make it a link or a pipe.
 */
export function transcriptSize(file, as, timeout = 30_000) {
  const said = exec(
    "sh",
    [
      "-c",
      '[ -e "$1" ] || [ -L "$1" ] || { echo 0; exit 0; }; [ -f "$1" ] && exec wc -c < "$1"; exit 1',
      "size",
      file,
    ],
    { as, timeout },
  );
  return sizeOf(said);
}

function sizeOf(said) {
  const size = Number(String(said.stdout).trim());
  return said.code === 0 && Number.isSafeInteger(size) && size >= 0 ? size : null;
}

/**
 * The transcript's entries past `from` bytes, the ones a task's sessions wrote, read as `as` within a time and a size
 * bound. Null, unread, where that can't be done: the size before unknown, not a plain file, shorter than before.
 */
export function transcriptSince(file, from, as, { timeout = 120_000, max = TRANSCRIPT_MAX } = {}) {
  if (from === null) return null;
  const said = exec(
    "sh",
    [
      "-c",
      '[ -f "$1" ] && [ "$(wc -c < "$1")" -ge "$2" ] && exec tail -c +"$(($2 + 1))" "$1"; exit 1',
      "since",
      file,
      String(from),
    ],
    { as, timeout, max },
  );
  if (said.code !== 0) return null;
  return String(said.stdout)
    .split("\n")
    .flatMap((line) => {
      try {
        return [JSON.parse(line)];
      } catch {
        return [];
      }
    });
}

/**
 * Wrangler: the task's thread through the zone's own CLI, as the PR loop starts one: its brief, the zone's instance,
 * nobody answering. It ends when its run does; a wait on a person (a pending request) for WAIT_MS, or CAP_MS in all,
 * stops it. Interventions as metrics.py counts them: prompts from a person after the first (the runner sends none) and
 * requests that waited on one (the most the thread had pending at once, as the runner saw it).
 */
async function wrangler(task, project, log) {
  must(cli(["project", "add", project, "--title", `baseline ${task.id}`]), "project add");
  const launched = JSON.parse(
    String(
      must(
        cli(
          [
            "thread",
            "start",
            project,
            "-",
            "--title",
            `baseline ${task.id}`,
            "--provider",
            INSTANCE,
            "--model",
            MODEL,
            "--json",
          ],
          brief(task),
        ),
        "thread start",
      ).stdout,
    ),
  );
  const started = Date.now();
  // The cap holds whatever the looks do: each look's wait is what is left of it, and a look that fails still ends there.
  const deadline = started + CAP_MS;
  let waits = 0;
  let waitedMs = 0;
  let waitingSince = null;
  let seen = started;
  let last = null;
  let outcome = null;
  while (outcome === null) {
    await sleep(Math.max(0, Math.min(LOOK_MS, deadline - Date.now())));
    const left = deadline - Date.now();
    const shown =
      left > 0
        ? cli(
            ["thread", "show", launched.threadId, "--messages", "0", "--json"],
            undefined,
            Math.max(5_000, Math.min(120_000, left)),
          )
        : null;
    const now = Date.now();
    if (shown === null || shown.code !== 0) {
      if (now >= deadline) outcome = "over the cap";
      else if (now - seen >= 5 * 60_000) outcome = "lost";
      continue;
    }
    seen = now;
    last = JSON.parse(String(shown.stdout)).thread;
    if (last.pendingRequestCount > 0) {
      waits = Math.max(waits, last.pendingRequestCount);
      waitingSince ??= now;
    } else if (waitingSince !== null) {
      waitedMs += now - waitingSince;
      waitingSince = null;
    }
    if (last.activeRunId === null && SETTLED.has(last.status)) outcome = "finished";
    else if (waitingSince !== null && now - waitingSince >= WAIT_MS) outcome = "needed a person";
    else if (now >= deadline) outcome = "over the cap";
  }
  const ended = Date.now();
  if (waitingSince !== null) waitedMs += ended - waitingSince;
  if (outcome !== "finished") {
    log(`${task.id}: ${outcome}: the zone restarts to stop it`);
    last = (await stopTask(launched.threadId)) ?? last;
  }
  if (outcome === "lost") {
    throw new Error(
      "the runner lost sight of its thread for 5 minutes; the task was stopped and the zone holds nothing",
    );
  }
  return {
    threadId: launched.threadId,
    outcome,
    runStatus: last?.status ?? null,
    runtimeMode: last?.runtimeMode ?? null,
    interventions: waits,
    wallMinutes: (ended - started) / 60_000,
    agentMinutes: (ended - started - waitedMs) / 60_000,
  };
}

function parseOptions(argv) {
  const options = {
    tasks: null,
    node: `/opt/invz-${ZONE}/node/bin`,
    write: false,
    manifest: NodePath.join(HERE, "manifest.json"),
  };
  const rest = [];
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === "--tasks") options.tasks = argv[++index].split(",");
    else if (argv[index] === "--node") options.node = argv[++index];
    else if (argv[index] === "--write") options.write = true;
    else if (argv[index] === "--manifest") options.manifest = argv[++index];
    else rest.push(argv[index]);
  }
  return { options, rest };
}

function loadManifest(file, only, { lists = true } = {}) {
  const manifest = JSON.parse(NodeFS.readFileSync(file, "utf8"));
  const problems = manifestProblems(manifest, { lists });
  if (problems.length > 0) throw new Error(`the manifest: ${problems.join("; ")}`);
  const tasks =
    only === null ? manifest.tasks : manifest.tasks.filter((task) => only.includes(task.id));
  if (only !== null && tasks.length !== only.length)
    throw new Error(`no such task among ${only.join(", ")}`);
  return tasks;
}

async function validate(out, options) {
  const found = {};
  workFolders(WORK);
  for (const task of loadManifest(options.manifest, options.tasks, { lists: !options.write })) {
    await held(out, task);
    const runs = {};
    try {
      // Each step is the task's own: one that can't be set up or checked is a finding about it, and the rest go on.
      const source = sourceOf(WORK, task.repo);
      const problems = taskProblems(source, task);
      if (problems.length > 0) throw new Error(problems.join("; "));
      const packages = packagesFor(WORK, source, task, options.node);
      const fix = must(
        git(source, ["diff", "--binary", "--no-renames", task.parent, task.merge]),
        "fix",
      ).stdout;
      for (const [name, patch] of [
        ["parent", Buffer.alloc(0)],
        ["merge", fix],
      ]) {
        const tree = checkTree(source, task, patch, NodePath.join(out, `${task.id}.index`));
        runs[name] = runCheck(source, task, tree, { node: options.node, packages, wall: WALL });
        if (runs[name].results === null)
          throw new Error(
            `at the ${name}, the check couldn't judge (exit ${runs[name].code}: ${runs[name].said})`,
          );
      }
    } catch (error) {
      found[task.id] = { error: String(error.message ?? error).slice(0, 2000) };
      console.log(`${task.id}: NOT VALIDATED: ${found[task.id].error.slice(0, 300)}`);
      write(NodePath.join(out, "validate.json"), found);
      continue;
    }
    const lists = validationLists(runs.parent.results, runs.merge.results);
    found[task.id] = lists;
    write(NodePath.join(out, "validate.json"), found);
    const hold =
      task.tests.failToPass.every((id) => lists.failToPass.includes(id)) &&
      task.tests.passToPass.every((id) => lists.passToPass.includes(id));
    console.log(
      `${task.id}: ${lists.failToPass.length} fixed (seen failing at the parent), ${lists.passToPass.length} kept` +
        ` passing; ${lists.skippedAtParent.length} skipped and ${lists.missingAtParent.length} missing at the parent,` +
        ` ${lists.brokenAtMerge.length} failing at the merge; the manifest's lists ` +
        `${task.tests.failToPass.length === 0 ? "are a draft's" : hold ? "hold" : "DON'T HOLD"}` +
        ` (check ${runs.merge.minutes.toFixed(1)} min)`,
    );
  }
  if (options.write) console.log(JSON.stringify(found, null, 2));
}

async function run(out, options) {
  const tasks = loadManifest(options.manifest, options.tasks);
  workFolders(WORK);
  const log = (line) => {
    const stamped = `${new Date().toISOString()} ${line}`;
    console.log(stamped);
    NodeFS.appendFileSync(NodePath.join(out, "run.log"), `${stamped}\n`);
  };
  NodeFS.mkdirSync(NodePath.join(out, "tasks"), { recursive: true, mode: 0o700 });
  for (const task of tasks) {
    const recordFile = NodePath.join(out, "tasks", `${task.id}.json`);
    if (NodeFS.existsSync(recordFile)) continue;
    await held(out, task);
    const record = {
      id: task.id,
      repo: task.repo,
      pr: task.pr,
      calibration: task.calibration,
      startedAt: new Date().toISOString(),
    };
    record.peak = peak(new Date());
    let stop = null;
    try {
      const busy = zoneBusy();
      if (busy !== null) throw new BatchStop(`before ${task.id}, the zone isn't idle: ${busy}`);
      const source = sourceOf(WORK, task.repo);
      const problems = taskProblems(source, task);
      if (problems.length > 0) throw new Error(problems.join("; "));
      const objects = fixObjects(source, task);
      const staged = stage(source, task, NodePath.join(WORK, "stage", `${task.id}.git`));
      const stagedLeaks = leaksIn(staged, task, objects);
      if (stagedLeaks.length > 0) throw new Error(`the staged copy: ${stagedLeaks.join("; ")}`);
      must(exec("chmod", ["-R", "a+rX", staged]), "stage readable");
      const copies = handOver(staged, task, {
        mirror: `${HOME}/baseline/mirrors/${task.id}.git`,
        project: `${HOME}/projects/baseline/${task.id}`,
        as: USER,
      });
      NodeFS.rmSync(staged, { recursive: true, force: true });
      for (const copy of [copies.mirror, copies.project]) {
        const leaks = leaksIn(copy, task, objects, USER);
        if (leaks.length > 0) throw new Error(`the zone's ${copy}: ${leaks.join("; ")}`);
      }
      record.leakCheck = "the zone's mirror and project hold nothing past the parent";
      const from = transcriptSize(TRANSCRIPT, USER);
      Object.assign(record, await wrangler(task, copies.project, log));
      const entries = transcriptSince(TRANSCRIPT, from, USER);
      if (entries === null || entries.length === 0) {
        // Its cost and its looks unknown: in neither the clean numbers nor any cost, and listed as unread.
        Object.assign(record, {
          transcript: entries === null ? "unread" : "empty",
          taint: "unread",
          looks: [],
          usd: null,
          requests: null,
        });
      } else {
        write(
          NodePath.join(out, "tasks", `${task.id}.transcript.jsonl`),
          entries.map((entry) => JSON.stringify(entry)).join("\n"),
        );
        record.transcript = "read";
        record.looks = looks(entries);
        record.taint = record.looks.length > 0 ? "tainted" : "clean";
        Object.assign(record, cost(entries));
      }
      const patch = agentPatch(copies.project, task, USER);
      if (patch.code !== 0) {
        Object.assign(record, {
          pass: false,
          reason: `its work can't be read as a change: ${patch.stderr.slice(0, 300)}`,
        });
      } else {
        write(NodePath.join(out, "tasks", `${task.id}.patch`), patch.stdout);
        record.flags = patchFlags(patch.stdout);
        const packages = packagesFor(WORK, source, task, options.node);
        const tree = checkTree(
          source,
          task,
          patch.stdout,
          NodePath.join(out, "tasks", `${task.id}.index`),
        );
        const checked = runCheck(source, task, tree, { node: options.node, packages, wall: WALL });
        record.checkMinutes = checked.minutes;
        // A check that said nothing failed itself, not the agent: the task errs, apart from every count.
        if (checked.results === null)
          throw new Error(
            `the check couldn't judge the patch (exit ${checked.code}): ${checked.said}`,
          );
        const judged = verdict(task, checked.results);
        Object.assign(record, judged, {
          reason: judged.pass
            ? null
            : `${judged.failing.length} failing, ${judged.missing.length} missing: ${[...judged.failing, ...judged.missing].slice(0, 3).join("; ")}`,
        });
      }
    } catch (error) {
      if (error instanceof BatchStop) stop = error.message;
      // How the thread ended, if it ran, stays beside the error: the runner, not the agent, failed the task.
      Object.assign(record, {
        ranAs: record.outcome ?? null,
        outcome: "error",
        pass: null,
        reason: String(error.message ?? error).slice(0, 1000),
      });
    }
    record.endedAt = new Date().toISOString();
    write(recordFile, record);
    log(
      `${task.id}: ${record.outcome}, ${record.pass === true ? "pass" : record.pass === false ? "fail" : "no verdict"}, ${record.taint ?? "no taint scan"}`,
    );
    if (stop !== null) {
      log(`the batch stops: ${stop}`);
      write(NodePath.join(out, "stopped.txt"), `${stop}\n`);
      process.exitCode = 1;
      break;
    }
  }
  metrics(out);
  report(out);
}

/** metrics.py on a snapshot of the zone's database, walled as fork/ultra/switch.sh runs it; its text kept as it said it. */
function metrics(out) {
  const snapshot = NodePath.join(out, "snapshot.sqlite");
  const taken = exec("sh", [
    "-c",
    `cd / && umask 077 && runuser -u "$1" -- env -i PATH=/usr/bin:/bin LANG=C.UTF-8 python3 -I "$2/userdata.py" snapshot "$3" > "$4"`,
    "snapshot",
    USER,
    INVZ_LIB,
    `${HOME}/.invincible-app/userdata/statev2.sqlite`,
    snapshot,
  ]);
  if (taken.code !== 0)
    return write(NodePath.join(out, "metrics.txt"), `no snapshot: ${taken.stderr}`);
  const walls = [
    "DynamicUser=yes",
    "PrivateNetwork=yes",
    "ProtectSystem=strict",
    "ProtectHome=yes",
    "NoNewPrivileges=yes",
  ]
    .concat(["RuntimeMaxSec=600", "MemoryMax=4G"])
    .flatMap((property) => ["-p", property]);
  const said = exec(
    "systemd-run",
    [
      "--quiet",
      "--pipe",
      "--wait",
      "--collect",
      ...walls,
      "python3",
      "-I",
      `${INVZ_LIB}/metrics.py`,
      "-",
    ],
    {
      input: NodeFS.readFileSync(snapshot),
    },
  );
  write(
    NodePath.join(out, "metrics.txt"),
    said.code === 0 ? String(said.stdout) : `metrics.py failed: ${said.stderr}`,
  );
}

const minutes = (value) => (typeof value === "number" ? value.toFixed(1) : "");

function report(out) {
  const records = NodeFS.readdirSync(NodePath.join(out, "tasks"))
    .filter((file) => file.endsWith(".json"))
    .map((file) => JSON.parse(NodeFS.readFileSync(NodePath.join(out, "tasks", file), "utf8")))
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  const summary = summarize(records);
  const metricsText = NodeFS.existsSync(NodePath.join(out, "metrics.txt"))
    ? NodeFS.readFileSync(NodePath.join(out, "metrics.txt"), "utf8")
    : "";
  const meta = NodeFS.existsSync(NodePath.join(out, "meta.json"))
    ? JSON.parse(NodeFS.readFileSync(NodePath.join(out, "meta.json"), "utf8"))
    : {};
  const gate = NodeFS.existsSync(NodePath.join(out, "gate.jsonl"))
    ? lines(NodeFS.readFileSync(NodePath.join(out, "gate.jsonl"))).length
    : 0;
  const quoted = (text) => `\`${String(text).replaceAll("`", "'")}\``;
  // Each match with the call that made it, for a person to judge: a search for a host's path is caught as a look too.
  const found = records.flatMap((record) =>
    (record.looks ?? []).map(
      (look) => `- ${record.id}, ${look.tool}: ${look.why}: ${quoted(look.text)}`,
    ),
  );
  const flagged = records.flatMap((record) =>
    (record.flags ?? []).map((why) => `- ${record.id}: its patch ${why} (${record.id}.patch)`),
  );
  const stopped = NodeFS.existsSync(NodePath.join(out, "stopped.txt"))
    ? NodeFS.readFileSync(NodePath.join(out, "stopped.txt"), "utf8").trim()
    : null;
  const rows = records.map((record) =>
    [
      record.id + (record.calibration ? " (calibration)" : ""),
      record.outcome ?? "",
      record.runStatus ?? "",
      record.pass === true ? "pass" : record.pass === false ? "fail" : "",
      record.taint ?? "",
      record.interventions ?? "",
      minutes(record.wallMinutes),
      minutes(record.agentMinutes),
      typeof record.usd === "number" ? `$${record.usd.toFixed(4)}` : "unknown",
      record.peak ? "peak" : "off-peak",
      String(record.reason ?? "")
        .replaceAll("|", "\\|")
        .replaceAll("\n", " ")
        .slice(0, 200),
    ].join(" | "),
  );
  const text = [
    `# Baseline: Wrangler (Invincible-Agent through the zone's API), ${meta.date ?? new Date().toISOString()}`,
    "",
    `- Zone ${ZONE}; agent ${meta.agent ?? "(see meta.json)"}; model ${MODEL} on instance ${INSTANCE}; runtime mode as each thread ran (below)`,
    `- Per task: a ${WAIT_MS / 60_000}-minute wait on a person stops it ("needed a person"); ${CAP_MS / 60_000} minutes in all stop it ("over the cap")`,
    `- Runtime modes seen: ${[...new Set(records.map((record) => record.runtimeMode).filter(Boolean))].join(", ") || "none"}`,
    `- Egress: ${meta.egress ?? "not recorded"}`,
    `- CI gate: ${gate} hold${gate === 1 ? "" : "s"} of 30 s before a task's start`,
    "",
    "| Task | Outcome | Run | Check | Taint | Interventions | Wall min | Agent min | $ | DeepSeek | Why not a pass |",
    "|---|---|---|---|---|---|---|---|---|---|---|",
    ...rows.map((row) => `| ${row} |`),
    "",
    ...(stopped === null ? [] : [`**The batch stopped:** ${stopped}`, ""]),
    "## Overall",
    "",
    "```",
    ...summary.lines,
    "```",
    "",
    "## Looks at the fix",
    "",
    ...(found.length > 0 ? found : ["- none"]),
    "",
    "## Patches for a person to look at",
    "",
    ...(flagged.length > 0 ? flagged : ["- none"]),
    "",
    "## metrics.py on the zone's snapshot",
    "",
    "```",
    metricsText.trim(),
    "```",
    "",
    "## Where the counts part",
    "",
    ...differences(summary, metricsText).map((line) => `- ${line}`),
    "",
  ].join("\n");
  write(NodePath.join(out, "report.md"), text);
  write(NodePath.join(out, "report.json"), { meta, summary, records });
  console.log(text);
}

async function main() {
  const [command, ...argv] = process.argv.slice(2);
  const { options, rest } = parseOptions(argv);
  const out = rest[0];
  if (!["validate", "run", "report"].includes(command) || out === undefined) {
    console.error(
      "usage: run.mjs validate|run|report <out> [--tasks a,b] [--node <bin>] [--write]",
    );
    process.exitCode = 2;
    return;
  }
  NodeFS.mkdirSync(out, { recursive: true, mode: 0o700 });
  if (command === "validate") await validate(out, options);
  else if (command === "run") await run(out, options);
  else report(out);
}

if (import.meta.main) await main();
