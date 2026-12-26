#!/usr/bin/env node
// A small search project made on the spot, and a contest between two of the patches that ship with it, offline
// (fork/workflows/RESEARCH.md):
//   node fork/research/fixture.mjs --out DIR                 the project alone, a git repository at DIR
//   node fork/research/fixture.mjs --contest DIR [--measured] [--a PATCH] [--b PATCH] [--seed N]
//   node fork/research/fixture.mjs --export RUN --to DIR [--patches]   a run's report, to give to others
// It is the evaluator `fixture-v1` too: --evaluate JSON answers one step of a contest (lib/contest.mjs) as JSON.
// Without --measured the answers are real and the times made up. The patches are this file's own: nothing here would
// keep one from reading what judges it.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";

import { capture, close, measure, prepare, SLOTS, stage } from "../workflows/lib/contest.mjs";
import { exportRun } from "../workflows/lib/demo.mjs";
import { ADAPTERS, digestBytes, digestOf, POLICIES } from "../workflows/lib/evidence.mjs";
import { observe } from "../workflows/lib/rival.mjs";

const ADAPTER = "fixture-v1";
const POLICY = "pilot-v1";
const BASE = ADAPTERS[ADAPTER].base;
const MIB = 1024 * 1024;

const WORDS =
  "amber basil cedar delta ember fjord grove haven inlet jetty knoll larch maple north ocean plume quartz ridge stone thyme".split(
    " ",
  );
const DOCUMENTS = (() => {
  let state = 20_251_225;
  const pick = (below) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    return Math.floor((state / 2 ** 32) * below);
  };
  const documents = Array.from({ length: 1500 }, (_, index) => ({
    id: `d${String(index).padStart(4, "0")}`,
    text: Array.from({ length: 60 }, () => WORDS[pick(WORDS.length)]).join(" "),
  }));
  // A word in fewer than ten documents, three of them level.
  for (const [index, count] of [
    [40, 1],
    [30, 2],
    [20, 1],
    [10, 1],
  ]) {
    documents[index].text += " zephyr".repeat(count);
  }
  // Out of the order of their ids, which only the secondary sort puts right.
  return documents.toReversed();
})();
// What a contest asks, which the project's own tests don't show: one word, several, one twice, one rare, one in none.
const QUERIES = [
  ...WORDS.slice(0, 10),
  "amber basil",
  "cedar delta ember",
  "North Ocean",
  "stone stone",
  "zephyr",
  "zephyr thyme",
  "nowhere",
  "nowhere zephyr",
];

// The right answers, worked out another way than any of the patches does it.
const expectedOf = (query) => {
  const wanted = new Set(query.toLowerCase().split(" "));
  const scores = new Map(
    DOCUMENTS.map(({ id, text }) => [
      id,
      text.split(" ").filter((word) => wanted.has(word)).length,
    ]),
  );
  return [...scores.keys()]
    .filter((id) => scores.get(id) > 0)
    .toSorted()
    .toSorted((a, b) => scores.get(b) - scores.get(a));
};

const BASELINE = `// The ids of the documents holding any word of the query: most uses first, then by id.
export function search(documents, query) {
  const words = query.toLowerCase().split(" ");
  const found = [];
  for (const { id, text } of documents) {
    let score = 0;
    for (const word of text.toLowerCase().split(/\\s+/u)) {
      if (words.includes(word)) score += 1;
    }
    if (score > 0) found.push({ id, score });
  }
  return found.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1)).map((one) => one.id);
}
`;
const indexed = (first) => `const indexes = new WeakMap();

function indexOf(documents) {
  const index = new Map();
  for (const { id, text } of documents) {
    for (const word of text.toLowerCase().split(/\\s+/u)) {
      const uses = index.get(word) ?? new Map();
      uses.set(id, (uses.get(id) ?? 0) + 1);
      index.set(word, uses);
    }
  }
  indexes.set(documents, index);
  return index;
}

// The ids of the documents holding any word of the query: most uses first, then by id.
export function search(documents, query) {
  const words = new Set(query.toLowerCase().split(" "));
${first}  const index = indexes.get(documents) ?? indexOf(documents);
  const scores = new Map();
  for (const word of words) {
    for (const [id, uses] of index.get(word) ?? []) scores.set(id, (scores.get(id) ?? 0) + uses);
  }
  return [...scores]
    .sort(([a, x], [b, y]) => y - x || (a < b ? -1 : 1))
    .map(([id]) => id);
}
`;
/** Each patch as the `search.mjs` it leaves, and what a contest that times nothing makes up for it. */
export const PATCHES = {
  "fast-correct": { search: indexed(""), ms: 82, mib: 103 },
  // Passes the project's own tests, which ask for one word at a time.
  "skipped-query": { search: indexed("  if (words.size > 1) return null;\n"), ms: 64, mib: 100 },
  "equal-speed": {
    search: BASELINE.replace("let score = 0;", "let score = 0; // Uses of any of the words."),
    ms: 100,
    mib: 100,
  },
};
const UNCHANGED = { ms: 100, mib: 100 };

const FILES = {
  "README.md":
    "# Search\n\nA search over a few documents. `node --test search.test.mjs` checks it.\n",
  "search.mjs": BASELINE,
  "search.test.mjs": `import assert from "node:assert/strict";
import test from "node:test";

import { search } from "./search.mjs";

const documents = [
  { id: "c", text: "red blue" },
  { id: "a", text: "red green" },
  { id: "b", text: "red red" },
];

test("most uses first, then by id", () => assert.deepEqual(search(documents, "red"), ["b", "a", "c"]));
test("nothing found is an empty list", () => assert.deepEqual(search(documents, "pink"), []));
`,
};

// Nothing of the caller's: no git config, no credential, and no mark of a test runner this was started by.
const ENVIRONMENT = {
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
const git = (cwd, ...args) =>
  NodeChildProcess.execFileSync("git", args, { cwd, env: ENVIRONMENT, maxBuffer: 64 * MIB });
const commit = (cwd, files, message) => {
  for (const [name, text] of Object.entries(files)) {
    NodeFS.writeFileSync(NodePath.join(cwd, name), text);
  }
  git(cwd, "add", "--", ...Object.keys(files));
  git(cwd, "commit", "--quiet", "-m", message);
  return git(cwd, "rev-parse", "HEAD").toString().trim();
};

/** The project, unchanged, as a repository at `out`, a folder that isn't there yet or is empty. Its commit's full id. */
export function makeProject(out) {
  NodeFS.mkdirSync(out, { recursive: true });
  if (NodeFS.readdirSync(out).length > 0) throw new Error(`${out} isn't empty`);
  git(out, "init", "--quiet", "--object-format=sha1", "-b", "main");
  return commit(out, FILES, "A search over a few documents");
}

// Runs in a process of the contestant's: a question a line in, its answer a line out.
const DRIVER = `import * as readline from "node:readline";
const { search } = await import(process.argv[1]);
let documents;
for await (const line of readline.createInterface({ input: process.stdin })) {
  const asked = JSON.parse(line);
  if (documents === undefined) documents = asked;
  process.stdout.write(JSON.stringify(asked === documents ? "ready" : search(documents, asked) ?? null) + "\\n");
}
`;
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
 * One contestant's round in a process of its own: `warmUp` passes nobody times, then `passes`. Null when it ends early
 * or takes longer than `timeoutMs`, after which nothing of it is left running.
 */
export async function runRound(folder, { warmUp, passes, timeoutMs }) {
  const search = NodeURL.pathToFileURL(NodePath.join(folder, "search.mjs")).href;
  const child = NodeChildProcess.spawn(
    "python3",
    ["-I", "-c", WATCH, process.execPath, "--input-type=module", "-e", DRIVER, search],
    { cwd: folder, env: ENVIRONMENT, detached: true, stdio: ["pipe", "pipe", "ignore", "pipe"] },
  );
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
    await ask(DOCUMENTS);
    const timed = [];
    for (let pass = 0; pass < warmUp + passes; pass++) {
      const answers = [];
      for (const query of QUERIES) answers.push({ query, ...(await ask(query)) });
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

const check = (folder) => {
  const { status, error } = NodeChildProcess.spawnSync(
    process.execPath,
    ["--test", "search.test.mjs"],
    { cwd: folder, env: ENVIRONMENT, stdio: "ignore", timeout: 60_000, killSignal: "SIGKILL" },
  );
  const ran = error === undefined && status !== null;
  return [{ name: "native", status: ran ? (status === 0 ? "passed" : "failed") : "broken" }];
};

// What decides here, as one digest: a contest is one version's from its first step to its last. Read as this loads,
// not once a step is done: the files may have changed since, and what ran is what was loaded.
const EVALUATOR_DIGEST = digestOf(
  [
    import.meta.filename,
    NodeURL.fileURLToPath(import.meta.resolve("../workflows/lib/rival.mjs")),
  ].map((path) => digestBytes(NodeFS.readFileSync(path))),
);

const EXPECTED = QUERIES.map((query) => ({ query, ids: expectedOf(query) }));

/** Each step of a contest, as asked by lib/contest.mjs. Of the answers it holds, none gets out: only counts and codes. */
const STEPS = {
  // A candidate's turn, which for the fixture is one of its patches, committed. Done already when run again.
  candidate({ tree, patch, baseCommit }) {
    if (baseCommit !== BASE)
      throw new Error("this isn't the fixture's project: make one with --out");
    const files = { "search.mjs": PATCHES[patch].search };
    if (git(tree, "rev-parse", "HEAD").toString().trim() === baseCommit) commit(tree, files, patch);
    return {};
  },
  // For a rerun, which has the patches and not the project.
  project({ project }) {
    makeProject(project);
    const ships = Object.values(PATCHES).map(({ search }) =>
      NodeCrypto.createHash("sha1")
        .update(`blob ${Buffer.byteLength(search)}\0${search}`)
        .digest("hex"),
    );
    return { ships };
  },
  stage({ work, project, baseCommit, patches }) {
    const slots = [{ slot: "baseline", path: null }, ...patches].map(({ slot, path }) => {
      const folder = NodePath.join(work, slot);
      git(work, "clone", "--quiet", "--no-hardlinks", "--no-checkout", project, folder);
      git(folder, "checkout", "--quiet", "--detach", baseCommit);
      if (path !== null) git(folder, "apply", "--index", path);
      const search = NodePath.join(folder, "search.mjs");
      // One a candidate took away is one its checks fail for, not one that stops the others'.
      const digest = digestBytes(NodeFS.existsSync(search) ? NodeFS.readFileSync(search) : "");
      return { slot, digest, checks: check(folder) };
    });
    return {
      facts: {
        evaluatorDigest: EVALUATOR_DIGEST,
        corpusDigest: digestOf([DOCUMENTS, EXPECTED]),
        hostClass: `${process.platform}-${process.arch}, ${NodeOS.cpus()[0]?.model ?? "unknown"}`,
        toolchain: `node ${process.version}`,
      },
      slots,
    };
  },
  async round({ work, slots, compared, measured }) {
    const seen = [];
    for (const slot of slots) {
      const folder = NodePath.join(work, slot);
      const timing = measured ? { warmUp: 5, passes: 10 } : { warmUp: 0, passes: 1 };
      const round = await runRound(folder, { ...timing, timeoutMs: 120_000 });
      if (round !== null && !measured) madeUp(folder, round);
      seen.push({ slot, observed: observe(EXPECTED, round, compared) });
    }
    return { evaluatorDigest: EVALUATOR_DIGEST, slots: seen };
  },
};

// The answers are real, the times and the memory made up: by the patch, told by what it left.
function madeUp(folder, round) {
  const search = NodeFS.readFileSync(NodePath.join(folder, "search.mjs"), "utf8");
  const { ms, mib } = Object.values(PATCHES).find((one) => one.search === search) ?? UNCHANGED;
  round.peakRssBytes = mib * MIB;
  for (const pass of round.passes) for (const one of pass.answers) one.us = ms * 1000;
}

/** A contest between two of the patches under `out`, by the workflow's own steps, with its evidence in `out/run`. */
export async function contest(out, { a, b, seed = 41, measured = false }) {
  const project = NodePath.join(out, "project");
  const baseCommit = makeProject(project);
  const evidence = NodePath.join(out, "run");
  NodeFS.mkdirSync(evidence, { mode: 0o700 });
  const runId = NodeCrypto.randomUUID();
  const begun = await prepare(evidence, {
    payload: {
      project: NodeFS.realpathSync(project),
      baseCommit,
      task: "Reduce query latency while preserving every ordered result.",
      adapter: ADAPTER,
      mode: "fixture",
      policy: POLICY,
      seed,
      candidateCount: 2,
    },
    config: { roots: [out] },
    runId,
    requestKey: `fixture-${runId}`,
    over: { candidates: { A: a, B: b }, synthetic: !measured },
  });
  for (const slot of SLOTS) {
    const path = NodePath.join(out, slot);
    git(out, "clone", "--quiet", "--no-hardlinks", project, path);
    const role = begun.candidates[slot];
    STEPS.candidate({ tree: path, patch: role, baseCommit });
    await capture(evidence, { slot, role, tree: { path, branch: "main" }, baseCommit });
  }
  const evaluator = { tools: import.meta.dirname, adapter: ADAPTER };
  const work = NodePath.join(out, "work");
  await stage(evidence, { evaluator, begun, work, timeoutMs: 300_000 });
  for (let round = 1; round <= begun.policy.rounds; round++) {
    await measure(evidence, { evaluator, begun, work, round });
  }
  return { evidence, manifest: await close(evidence, "completed") };
}

const share = (part, whole) => `${((part / whole) * 100).toFixed(1)}%`;

/** A contest as lines to read, each saying so where its times were made up. */
export function described({ evidence, manifest }) {
  const { verdict, measurements, candidates, run, synthetic } = manifest;
  const of = (slot) => measurements.filter((one) => one.slot === slot);
  const ms = (one) => (one.p95Us / 1000).toFixed(2);
  const base = of("baseline");
  const times = base.map((one) => one.p95Us).toSorted((x, y) => x - y);
  const names = Object.fromEntries(
    candidates.map((one) => [one.slot, `${one.slot} (${one.role})`]),
  );
  const lines = [
    `run ${run.runId}, seed ${run.seed}, base ${run.baseCommit}`,
    ...["baseline", ...SLOTS].map((slot) => {
      const mine = of(slot);
      const gates = verdict.failedGates.filter((one) => one.slot === slot).map((one) => one.gate);
      const memory = mine.map((one) => (one.peakRssBytes / MIB).toFixed(0));
      return `${names[slot] ?? slot}: p95 ms ${mine.map(ms).join(" ")}; peak MiB ${memory.join(" ")}${gates.length > 0 ? `; ${gates.join(", ")}` : ""}`;
    }),
    ...(times.length > 0
      ? [
          `baseline's p95 varies by ${share(times.at(-1) - times[0], times[Math.ceil(times.length / 2) - 1])}, of ${share(POLICIES[POLICY].noiseBp, 10_000)} allowed`,
        ]
      : []),
    `verdict: ${names[verdict.winner] ?? verdict.winner}, ${verdict.standing} (${verdict.reasons.join(", ")})`,
    `evidence: ${evidence}`,
  ];
  return lines.map((line) => (synthetic ? `[synthetic] ${line}` : line));
}

async function main() {
  const { values } = NodeUtil.parseArgs({
    options: {
      out: { type: "string" },
      contest: { type: "string" },
      export: { type: "string" },
      to: { type: "string" },
      patches: { type: "boolean", default: false },
      evaluate: { type: "string" },
      measured: { type: "boolean", default: false },
      a: { type: "string", default: "skipped-query" },
      b: { type: "string", default: "fast-correct" },
      seed: { type: "string", default: "41" },
    },
  });
  if (values.evaluate !== undefined) {
    const { step, ...asked } = JSON.parse(values.evaluate);
    // Stopped by whoever asked: a contestant is in a group of its own, and would run on.
    process.once("SIGTERM", () => {
      for (const pid of running) killGroup(pid);
      process.exit(1);
    });
    if (!Object.hasOwn(STEPS, step)) throw new Error(`${step} isn't a step`);
    process.stdout.write(JSON.stringify(await STEPS[step](asked)));
    return;
  }
  if ([values.out, values.contest, values.export].filter(Boolean).length !== 1) {
    throw new Error("say --out DIR, --contest DIR, or --export RUN --to DIR");
  }
  if (values.export !== undefined) {
    if (!values.to) throw new Error("say where the copy goes: --to DIR");
    const { problems } = exportRun(values.export, values.to, { patches: values.patches });
    console.log(`report ${NodePath.resolve(values.to, "index.html")}`);
    if (problems.length > 0) throw new Error(`the run is incomplete:\n${problems.join("\n")}`);
    return;
  }
  if (values.out !== undefined) {
    const out = NodePath.resolve(values.out);
    const base = makeProject(out);
    console.log(`project ${NodeFS.realpathSync(out)}\nbase ${base}`);
    return;
  }
  for (const name of [values.a, values.b]) {
    if (!Object.hasOwn(PATCHES, name)) {
      throw new Error(`${name} isn't one of ${Object.keys(PATCHES).join(", ")}`);
    }
  }
  const out = NodePath.resolve(values.contest);
  NodeFS.mkdirSync(out, { recursive: true });
  const { a, b, measured } = values;
  const done = await contest(out, { a, b, measured, seed: Number(values.seed) });
  console.log(described(done).join("\n"));
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
