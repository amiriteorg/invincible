// A contest's steps outside the workflow engine (rival.ts, RESEARCH.md): what each candidate left, the evaluator asked in
// a process of its own, and the run's evidence. Each step keeps what it found as a file of the run, once, so a step run
// again after a crash reads it instead of finding something else, and a run that is stopped still leaves a report.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { bundle } from "./demo.mjs";
import {
  ADAPTERS,
  admit,
  advance,
  answerProblems,
  CONTESTANTS,
  digestBytes,
  digestOf,
  FIELDS,
  newRun,
  openRun,
  readGit,
  loadArtifact,
  POLICIES,
  readOwn,
  rerunOf,
  saveArtifact,
  writeOnce,
} from "./evidence.mjs";
import { judge, roundOrder } from "./rival.mjs";
import { environment, readTree } from "./run-checks.mjs";
import { branchHead, changedFiles, currentBranch, missingFrom } from "./worktree.mjs";

export const SLOTS = CONTESTANTS.filter((slot) => slot !== "baseline");
const CONFIG = "research.json";

// What paid work may cost, in the currency's smallest unit.
const BUDGET = FIELDS.record({
  currency: FIELDS.matching(/^[A-Z]{3}$/u, "a currency's three letters"),
  nightMinor: FIELDS.whole(),
  monthMinor: FIELDS.whole(),
  // What a dollar is in that currency, in 1/10,000: usage is priced in dollars.
  perUsdBp: FIELDS.whole(1),
});

const ANSWER_BYTES = 1024 * 1024;

/**
 * What the server's owner allows: `<home>/research.json`, `{ "roots": ["/…"], "tools": "/…/fork/research" }`, and a
 * `budget` for paid work if there may be any. Never from a request: it says which folders may be read, which scripts run
 * and what may be spent. It throws where there is none, or it isn't sound.
 */
export function readConfig(home) {
  const path = NodePath.join(home, CONFIG);
  let stat;
  try {
    stat = NodeFS.statSync(path);
  } catch {
    throw new Error(`research isn't set up here: there is no ${path}`);
  }
  if ((stat.mode & 0o022) !== 0) throw new Error(`${path} can be written by others than its owner`);
  let config;
  try {
    config = JSON.parse(NodeFS.readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`${path} can't be read: ${error.message}`, { cause: error });
  }
  const { roots, tools, budget, ...rest } = config ?? {};
  const absolute = (one) => typeof one === "string" && NodePath.isAbsolute(one);
  if (!Array.isArray(roots) || roots.length === 0 || !roots.every(absolute) || !absolute(tools)) {
    throw new Error(`${path} needs "roots", a list of absolute paths, and "tools", one`);
  }
  if (Object.keys(rest).length > 0)
    throw new Error(`${path}: ${Object.keys(rest)[0]} isn't a field`);
  if (budget === undefined) return { roots, tools };
  const [problem] = BUDGET(budget, "budget");
  if (problem !== undefined) throw new Error(`${path}: ${problem}`);
  return { roots, tools, budget };
}

const read = (root, name) => {
  const bytes = readOwn(root, name);
  return bytes === null ? null : JSON.parse(bytes.toString("utf8"));
};
/** The run's file `name`, made by `make` the first time. */
async function keep(root, name, make) {
  const before = read(root, name);
  if (before !== null) return before;
  const made = await make();
  writeOnce(root, name, Buffer.from(`${JSON.stringify(made)}\n`));
  return made;
}

/** The request taken and the run's record begun: the policy, the files and the strategies are fixed here, for all of it. */
export const prepare = (root, { payload, config, runId, requestKey, over = {} }) =>
  keep(root, "run.json", async () => {
    const at = Date.now();
    const admitted = await admit(payload, { roots: config.roots });
    const { edits, candidates, base, timed } = ADAPTERS[payload.adapter];
    // Its checks run the project's code: only the project it was made for, whose code we know.
    if (admitted.baseCommit !== base) {
      throw new Error(`${admitted.baseCommit} isn't ${payload.adapter}'s project`);
    }
    return {
      run: newRun({
        runId,
        requestKey,
        projectAlias: NodePath.basename(admitted.project),
        admitted,
        at,
      }),
      project: admitted.project,
      policy: admitted.policy,
      edits,
      candidates,
      synthetic: !timed,
      // Kept, so a contest goes on by what it began with when research.json changes or goes.
      tools: config.tools ?? null,
      preparedAt: Date.now(),
      // The fixture's own command line may choose other patches, and time them.
      ...over,
    };
  });

/** The tools the contest whose evidence is in `root` began with. */
export const toolsOf = (root) => read(root, "run.json").tools;
/** The project it was let in with, by its real path: what the request called it may lead elsewhere by now. */
export const projectOf = (root) => read(root, "run.json").project;

/** When the contest itself must be over: a time set as it was accepted, which a restart doesn't move. */
const endOf = ({ run, policy }) => run.timestamps.accepted + policy.contestMinutes * 60_000;

/**
 * The ms the run's part `name` still has: `minutes` from when it first began, and no more than the contest has. The time
 * it ends is on disk before it begins, so one run again after a restart gets only what is left.
 */
export async function timeLeft(root, name, minutes) {
  const { until } = await keep(root, `deadlines/${name}.json`, () => ({
    until: Math.min(Date.now() + minutes * 60_000, endOf(read(root, "run.json"))),
  }));
  return until - Date.now();
}

const TOO_LONG = "it took too long";
const LEASH = NodeURL.pathToFileURL(NodePath.join(import.meta.dirname, "leash.mjs")).href;

/**
 * Runs one of the research tools as a process of its own: what it `said`, and `why` it didn't end well, or null. It
 * throws only once `signal` stopped it, when it and its group are gone.
 */
export function runScript(script, args, { timeoutMs, signal, graceMs = 2000 } = {}) {
  if (timeoutMs <= 0) return Promise.resolve({ said: "", why: TOO_LONG });
  return new Promise((resolve, reject) => {
    let said = "";
    let why = null;
    const child = NodeChildProcess.spawn(process.execPath, ["--import", LEASH, script, ...args], {
      // The desktop app's own binary runs a script only when told to be Node.
      env: { ...environment(), ELECTRON_RUN_AS_NODE: "1" },
      detached: true,
      stdio: ["pipe", "pipe", "ignore"],
    });
    child.stdin.on("error", () => {});
    const kill = (signalled) => {
      try {
        process.kill(-child.pid, signalled);
      } catch {
        // Gone already.
      }
    };
    let last;
    // Asked to end first: what it runs is in groups of their own, which only it can stop.
    const stop = (reason) => {
      why ??= reason;
      kill("SIGTERM");
      last ??= setTimeout(() => {
        kill("SIGKILL");
        // What it left running in another group may hold this open for good.
        child.stdout.destroy();
      }, graceMs);
    };
    const timer = setTimeout(() => stop(TOO_LONG), timeoutMs);
    const abort = () => stop("the step was stopped");
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      said += chunk;
      if (said.length > ANSWER_BYTES) stop("it said too much");
    });
    const end = (failure) => {
      clearTimeout(timer);
      clearTimeout(last);
      signal?.removeEventListener("abort", abort);
      if (signal?.aborted) return reject(new Error("the step was stopped"));
      return resolve({ said, why: failure });
    };
    child.once("error", (error) => end(error.message));
    child.once("close", (code) => {
      kill("SIGKILL");
      end(why ?? (code === 0 ? null : `it ended with ${code}`));
    });
  });
}

/**
 * What the evaluator `adapter` answers to `request`, `{ step, … }`, or why it didn't. It throws only once `signal` stopped
 * it: a server that restarts says nothing about a candidate, so nothing is kept and the step is run again.
 */
export async function evaluate({ tools, adapter }, request, limits) {
  const script = NodePath.join(tools, ADAPTERS[adapter].tool);
  const { said, why } = await runScript(script, ["--evaluate", JSON.stringify(request)], limits);
  if (why !== null) return { failure: why };
  let answer;
  try {
    answer = JSON.parse(said);
  } catch {
    return { failure: "its answer isn't JSON" };
  }
  const [problem] = answerProblems(request, answer);
  return problem === undefined ? { answer } : { failure: `its answer doesn't fit: ${problem}` };
}

/**
 * A candidate's turn, for `minutes` at most: why it failed, or null. `late` is when it ran out of time that a restart or
 * the contest's own end took from it: that says nothing about the candidate, so there is no contest to judge.
 */
export async function takeTurn(root, { evaluator, slot, request, minutes, signal }) {
  const name = `turn-${slot}`;
  const again = read(root, `deadlines/${name}.json`) !== null;
  const short = endOf(read(root, "run.json")) - Date.now() < minutes * 60_000;
  const timeoutMs = await timeLeft(root, name, minutes);
  const { failure = null } = await evaluate(evaluator, request, { timeoutMs, signal });
  return { failure, late: failure === TOO_LONG && (again || short) };
}

// The modes a changed file has at `head`: a link or a submodule there could take the evaluator out of the project.
const isPlain = async (path, base, head) => {
  const raw = await readGit(path, ["diff", "--raw", "--no-renames", "--no-abbrev", base, head]);
  return (
    raw !== null &&
    raw.split("\n").every((line) => line === "" || /^:\d{6} (?:100644|100755|000000) /u.test(line))
  );
};

/**
 * What a candidate left in its worktree, as evidence: its commit, its files and its whole patch, with codes for what
 * keeps it from being taken. `failure` is why its turn ended early, if it did.
 */
export const capture = (root, { slot, role, tree, baseCommit, failure = null }) =>
  keep(root, `candidates/${slot}.json`, async () => {
    const { path, branch } = tree;
    const { head, clean } = await readTree(path);
    const ours = head !== null && (await missingFrom({ path, commits: [baseCommit] })).length === 0;
    const refused = [
      ...(head === null || head === baseCommit ? ["no_change"] : []),
      ...(clean ? [] : ["uncommitted"]),
      ...(ours ? [] : ["not_from_base"]),
      ...((await currentBranch(path)) === branch ? [] : ["off_branch"]),
      ...(failure === null ? [] : ["turn_failed"]),
    ];
    let changedPaths = [];
    let patch = null;
    if (ours && head !== baseCommit) {
      changedPaths = await changedFiles({ path, base: baseCommit, head });
      if (!(await isPlain(path, baseCommit, head))) refused.push("not_a_file");
      // Through a file: what a patch holds needn't be text.
      const draft = NodePath.join(root, `.${slot}.patch.tmp`);
      const args = ["--binary", "--full-index", "--no-renames", "--no-ext-diff", "--no-textconv"];
      const wrote = await readGit(path, ["diff", ...args, `--output=${draft}`, baseCommit, head]);
      if (wrote === null) throw new Error(`${slot}'s patch couldn't be written`);
      patch = saveArtifact(root, `patches/${slot}.patch`, NodeFS.readFileSync(draft));
      NodeFS.rmSync(draft);
    }
    return {
      at: Date.now(),
      refused,
      patch,
      candidate: {
        slot,
        attempt: 1,
        threadId: null,
        environmentId: null,
        role,
        headCommit: head,
        patchDigest: patch?.digest ?? null,
        changedPaths,
        checks: [],
        terminalReason: failure,
      },
    };
  });

// What keeps a candidate from being taken by how it was left, which its patch can't show.
const REFUSALS = [
  "no_change",
  "uncommitted",
  "not_from_base",
  "off_branch",
  "turn_failed",
  "not_a_file",
];

/** The policy a run was judged by, where it's still one of ours as it was then. */
export const policyOf = (run) =>
  Object.values(POLICIES).find((policy) => digestOf(policy) === run.policyDigest) ?? null;

/** A rerun's record begun, of the ended contest `first`, on a new copy of its project. */
export const prepareAgain = (root, { first, runId, project }) =>
  keep(root, "run.json", () => {
    const at = Date.now();
    return {
      run: rerunOf(first.run, { runId, requestKey: `rerun-${runId}`, at }),
      project,
      policy: policyOf(first.run),
      edits: ADAPTERS[first.run.adapterVersion].edits,
      candidates: Object.fromEntries(first.candidates.map((one) => [one.slot, one.role])),
      synthetic: first.synthetic,
      preparedAt: at,
    };
  });

/**
 * A candidate of `first`, whose folder is `from`, taken again from its saved patch. What the patch changes is read from
 * git's index in `project`, not from what the report says, before any of it is a file. It throws for a patch that
 * doesn't fit the base, or would run something that isn't one of `ships`.
 */
export const takeAgain = (root, { first, from, slot, project, ships }) =>
  keep(root, `candidates/${slot}.json`, async () => {
    const { baseCommit } = first.run;
    const before = first.candidates.findLast((one) => one.slot === slot);
    const refused = first.verdict.failedGates
      .filter((one) => one.slot === slot && REFUSALS.includes(one.gate))
      .map((one) => one.gate);
    let patch = null;
    let changedPaths = [];
    if (before.patchDigest !== null) {
      const name = `patches/${slot}.patch`;
      const listed = first.artifacts.find((one) => one.name === name);
      patch = saveArtifact(root, name, loadArtifact(from, listed));
      const inIndex = async (...args) => {
        const said = await readGit(project, args);
        if (said === null) throw new Error(`${slot}'s patch doesn't fit ${baseCommit}`);
        return said;
      };
      await inIndex("read-tree", baseCommit);
      await inIndex("apply", "--cached", NodePath.join(root, name));
      const tree = await inIndex("write-tree");
      changedPaths = await changedFiles({ path: project, base: baseCommit, head: tree });
      const { edits } = ADAPTERS[first.run.adapterVersion];
      if (refused.length === 0 && changedPaths.every((path) => edits.includes(path))) {
        for (const path of changedPaths) {
          if (!ships.includes(await inIndex("rev-parse", `${tree}:${path}`))) {
            throw new Error(
              `${slot}'s patch isn't one that ships with ${first.run.adapterVersion}`,
            );
          }
        }
      }
    }
    return {
      at: Date.now(),
      refused,
      patch,
      candidate: { ...before, threadId: null, environmentId: null, changedPaths, checks: [] },
    };
  });

/** Whether a candidate may be run at all: nobody runs one that changed what it may not. */
const mayRun = ({ edits }, found) =>
  found !== null &&
  found.patch !== null &&
  found.refused.length === 0 &&
  found.candidate.changedPaths.every((path) => edits.includes(path));

/** The evaluator's own copies of the project, made from the base and the saved patches, and the project's checks there. */
export const stage = (root, { evaluator, begun, work, timeoutMs, signal }) =>
  keep(root, "stage.json", async () => {
    const slots = SLOTS.filter((slot) => mayRun(begun, read(root, `candidates/${slot}.json`)));
    const patches = slots.map((slot) => ({
      slot,
      path: NodePath.join(root, "patches", `${slot}.patch`),
    }));
    NodeFS.rmSync(work, { recursive: true, force: true });
    NodeFS.mkdirSync(work, { recursive: true, mode: 0o700 });
    const request = {
      step: "stage",
      work,
      project: begun.project,
      baseCommit: begun.run.baseCommit,
      patches,
    };
    const { answer = null, failure = null } = await evaluate(evaluator, request, {
      timeoutMs,
      signal,
    });
    return { at: Date.now(), answer, failure };
  });

/** Round `round`: each contestant measured in turn, as counts and codes. Past the contest's time, it isn't begun. */
export const measure = (root, { evaluator, begun, work, round, signal }) =>
  keep(root, `rounds/${round}.json`, async () => {
    const { facts, slots = [] } = read(root, "stage.json")?.answer ?? {};
    const staged = slots.map((one) => one.slot);
    const order = roundOrder(begun.run.seed, round);
    const until = endOf(begun);
    const left = until - Date.now();
    if (left <= 0) return { at: Date.now(), order, slots: [], failure: null, late: true };
    if (staged.length === 0)
      return { at: Date.now(), order, slots: [], failure: null, late: false };
    const request = {
      step: "round",
      work,
      slots: order.filter((slot) => staged.includes(slot)),
      compared: begun.policy.resultsCompared,
      measured: !begun.synthetic,
    };
    const { answer, failure = null } = await evaluate(evaluator, request, {
      timeoutMs: left,
      signal,
    });
    const at = Date.now();
    if (failure !== null) return { at, order, slots: [], failure, late: at >= until };
    // The tools can be replaced while a contest goes on.
    if (answer.evaluatorDigest !== facts.evaluatorDigest) {
      const other = "it was measured by another version of the evaluator";
      return { at, order, slots: [], failure: other, late: false };
    }
    return { at, order, slots: answer.slots, failure, late: false };
  });

const LIB = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
// The files here that decide: with the evaluator's own, what a rerun must have the same.
const DECIDES = ["rival.mjs", "evidence.mjs", "contest.mjs"];
/** The digest of all that decides a contest, given what the evaluator says of its own. */
export const evaluatorOf = (facts) =>
  digestOf([
    facts?.evaluatorDigest ?? null,
    ...DECIDES.map((name) => digestBytes(NodeFS.readFileSync(NodePath.join(LIB, name)))),
  ]);

/**
 * Ends the run in `state` with its report, from the files its steps kept: what a stopped run has so far, a completed
 * one's verdict too. Asked again, whatever the state, it gives the run as it ended.
 */
export async function close(root, state) {
  if (readOwn(root, "manifest.json") !== null) return openRun(root);
  const begun = read(root, "run.json");
  // First, so a close that crashed half way goes on with the same end and time.
  const closed = await keep(root, "closed.json", () => ({ state, at: Date.now() }));
  const found = Object.fromEntries(
    SLOTS.map((slot) => [slot, read(root, `candidates/${slot}.json`)]),
  );
  const staged = read(root, "stage.json");
  const rounds = [];
  for (let round = 1; round <= begun.policy.rounds; round++) {
    const one = read(root, `rounds/${round}.json`);
    if (one !== null) rounds.push(one);
  }
  const slotOf = (slot) => staged?.answer?.slots.find((one) => one.slot === slot);
  const seenIn = (round, slot) => round.slots.find((one) => one.slot === slot)?.observed ?? null;

  const times = [
    ["prepared", begun.preparedAt],
    ["running", found.A?.at ?? found.B?.at],
    ["verifying", staged?.at],
    ["reporting", closed.state === "completed" ? closed.at : undefined],
    [closed.state, closed.at],
  ];
  const run = times.reduce(
    (moved, [to, at]) => (at === undefined ? moved : advance(moved, to, at)),
    begun.run,
  );
  const contestant = (slot) => ({
    changedPaths: found[slot]?.candidate.changedPaths ?? [],
    refused: slot === "baseline" ? [] : (found[slot]?.refused ?? ["no_change"]),
    checks: slotOf(slot)?.checks ?? [],
  });
  const verdict =
    closed.state === "completed"
      ? judge({
          policy: begun.policy,
          edits: begun.edits,
          contestants: Object.fromEntries(CONTESTANTS.map((slot) => [slot, contestant(slot)])),
          rounds: rounds.map((round) =>
            Object.fromEntries(CONTESTANTS.map((slot) => [slot, seenIn(round, slot)])),
          ),
        })
      : null;
  const artifacts = SLOTS.flatMap((slot) => found[slot]?.patch ?? []);
  const facts = staged?.answer?.facts;
  const evaluatorDigest = evaluatorOf(facts);
  return bundle(root, {
    schemaVersion: run.schemaVersion,
    synthetic: begun.synthetic,
    run,
    candidates: SLOTS.flatMap((slot) =>
      found[slot] === null ? [] : { ...found[slot].candidate, checks: slotOf(slot)?.checks ?? [] },
    ),
    measurements: rounds.flatMap((round, index) =>
      CONTESTANTS.flatMap((slot) => {
        const seen = seenIn(round, slot);
        if (seen === null || seen.p95Us === null) return [];
        return {
          slot,
          candidateDigest: slotOf(slot).digest,
          ...facts,
          evaluatorDigest,
          queryCount: seen.queryCount,
          round: index + 1,
          order: round.order.indexOf(slot) + 1,
          p95Us: seen.p95Us,
          peakRssBytes: seen.peakRssBytes,
          mismatchCount: seen.mismatchCount,
        };
      }),
    ),
    usage: [],
    verdict:
      verdict === null
        ? null
        : {
            ...verdict,
            evidence: artifacts.map((one) => one.digest),
            rerunId: null,
            reviewStatus: "unreviewed",
          },
    artifacts,
  });
}

/**
 * After a run: the evaluator's copies go, and each worktree that is still the run's own, on its branch and with nothing
 * uncommitted. One with changes stays for a person. A branch stays while it holds a commit past the base. Safe to repeat.
 */
export async function tidy({ project, baseCommit, folder, work, trees }) {
  NodeFS.rmSync(work, { recursive: true, force: true });
  for (const { path, branch } of trees) {
    if (NodeFS.existsSync(path)) {
      if (!(await readTree(path)).clean || (await currentBranch(path)) !== branch) continue;
      // Not by force: git keeps one that was written to since.
      if ((await readGit(project, ["worktree", "remove", path])) === null) continue;
    }
    if ((await branchHead({ path: project, branch })) === baseCommit) {
      await readGit(project, ["branch", "--quiet", "-D", branch]);
    }
  }
  try {
    NodeFS.rmdirSync(folder);
  } catch {
    // Something in it stays, or it's gone.
  }
}
