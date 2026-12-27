// A research run's records and files (RESEARCH.md, fork/adr/0008): what a request may ask, the states a run goes through,
// and the bytes it leaves, each checked as it's written and as it's read. Plain Node, with none of a workflow's globals, as
// the tool that verifies a run without a server reads the same records.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { execGit } from "./host-git.mjs";
import { environment } from "./run-checks.mjs";

const NAME = "invincible-research/run";
const MAJOR = 1;
export const SCHEMA = `${NAME}@${MAJOR}`;

const frozen = (value) => {
  if (value !== null && typeof value === "object") {
    Object.values(value).forEach(frozen);
    Object.freeze(value);
  }
  return value;
};

/**
 * The evaluators a request may name: the script in the server's research tools that is one, the files of the project a
 * candidate may change, its project's one commit, the patch each slot is, and whether what it times is real.
 */
export const ADAPTERS = frozen({
  "fixture-v1": {
    tool: "fixture.mjs",
    modes: ["fixture"],
    edits: ["search.mjs"],
    base: "c1887453c24549fb94dfc8a9d5fd2614c375b471",
    candidates: { A: "skipped-query", B: "fast-correct" },
    timed: false,
  },
  "omnid-v1": {
    tool: "omnid.mjs",
    modes: ["fixture"],
    edits: ["crates/omnid-index/src/lib.rs"],
    base: "189bc9bb2c1389b01ac41d135d83eebeefecbf4a",
    candidates: { A: "skipped-query", B: "fewer-stems" },
    timed: true,
  },
});

/** What a contest is judged by, in whole units: shares in basis points (1500 is 15%), times in minutes. */
export const POLICIES = frozen({
  "pilot-v1": {
    rounds: 5,
    // How many rounds a candidate must beat its baseline in, and by how much.
    winningRounds: 4,
    improvementBp: 1500,
    memoryBp: 10_500,
    tieBp: 500,
    noiseBp: 500,
    resultsCompared: 10,
    candidateMinutes: 45,
    contestMinutes: 120,
  },
});

// Fields, each checked: a check gives what is wrong with a value, naming it `at`, or nothing.
const when = (fits, why) => (value, at) => (fits(value) ? [] : [`${at} ${why}`]);
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const text = (max) =>
  when(
    (value) => typeof value === "string" && value.trim() !== "" && value.length <= max,
    `isn't text of 1 to ${max} characters`,
  );
const whole = (low = 0, high = Number.MAX_SAFE_INTEGER) =>
  when(
    (value) => Number.isSafeInteger(value) && value >= low && value <= high,
    `isn't a whole number from ${low} to ${high}`,
  );
const oneOf = (values) =>
  when((value) => values.includes(value), `isn't one of ${values.join(", ")}`);
const matching = (pattern, what) =>
  when((value) => typeof value === "string" && pattern.test(value), `isn't ${what}`);
const orNull = (check) => (value, at) => (value === null ? [] : check(value, at));
const listOf = (check) => (value, at) =>
  Array.isArray(value)
    ? value.flatMap((one, index) => check(one, `${at}[${index}]`))
    : [`${at} isn't a list`];
const record = (fields) => (value, at) => {
  if (!isObject(value)) return [`${at} isn't an object`];
  const named = (name) => (at === "" ? name : `${at}.${name}`);
  return [
    ...Object.keys(value)
      .filter((name) => !Object.hasOwn(fields, name))
      .map((name) => `${named(name)} isn't a field`),
    ...Object.entries(fields).flatMap(([name, check]) =>
      Object.hasOwn(value, name) ? check(value[name], named(name)) : [`${named(name)} is missing`],
    ),
  ];
};

const flag = when((value) => typeof value === "boolean", "isn't true or false");
const COMMIT = matching(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u, "a full commit id");
const DIGEST = matching(/^sha256:[0-9a-f]{64}$/u, "a sha256 digest");
const ID = matching(/^[A-Za-z0-9][\w-]{0,127}$/u, "an id of letters, digits, - and _");
const STEP = matching(/^[A-Za-z0-9][\w-]*(?:\/[A-Za-z0-9][\w-]*)*$/u, "a step's name");
const ABSOLUTE = when(
  (value) =>
    typeof value === "string" &&
    NodePath.isAbsolute(value) &&
    NodePath.normalize(value) === value &&
    !value.includes("\0"),
  "isn't an absolute path as it is normally written",
);
const IN_REPOSITORY = when(
  (value) =>
    typeof value === "string" &&
    value !== "" &&
    !value.includes("\0") &&
    value.split("/").every((part) => part !== "" && part !== "." && part !== ".."),
  "isn't a path in the repository",
);
const SLOTS = ["A", "B"];
export const CONTESTANTS = ["baseline", ...SLOTS];

/** The checks a record is made of, for another request to be checked as these are. */
export const FIELDS = { ID, listOf, matching, oneOf, record, text, whole };

export const PAYLOAD_FIELDS = {
  project: ABSOLUTE,
  baseCommit: COMMIT,
  task: text(8000),
  adapter: oneOf(Object.keys(ADAPTERS)),
  // A live mode needs a worker that can't reach the evaluator (RESEARCH.md, "What works today").
  mode: oneOf(["fixture"]),
  policy: oneOf(Object.keys(POLICIES)),
  seed: whole(0, 2 ** 31 - 1),
  candidateCount: whole(2, 2),
};
const PAYLOAD = record(PAYLOAD_FIELDS);

/** What is wrong with a request for a contest, a line each; none for one that can be admitted. */
export const payloadProblems = (payload) =>
  isObject(payload) ? PAYLOAD(payload, "") : ["the request isn't an object"];

/** `value` as JSON with its keys in order, so the same value has the same bytes. It throws for what JSON would drop. */
export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (isObject(value)) {
    const fields = Object.keys(value)
      .toSorted()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`);
    return `{${fields.join(",")}}`;
  }
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (Number.isFinite(value)) return JSON.stringify(value);
  throw new Error(`${String(value)} has no JSON to digest`);
}

export const digestBytes = (bytes) =>
  `sha256:${NodeCrypto.createHash("sha256").update(bytes).digest("hex")}`;
export const digestOf = (value) => digestBytes(canonical(value));

const real = (path) => {
  try {
    return NodeFS.realpathSync(path);
  } catch {
    return null;
  }
};

// git that fetches nothing for an object the repository lacks. git before 2.45 knows only the first way of saying so.
export const readGit = (cwd, args) =>
  new Promise((resolve) =>
    execGit(
      cwd,
      ["-c", "protocol.allow=never", ...args],
      { ...environment(), GIT_NO_LAZY_FETCH: "1" },
      (error, stdout) => resolve(error ? null : stdout.trim()),
    ),
  );

/**
 * A request taken: the project by its real path under one of `roots`, at a commit its own object database holds, with
 * the policy it will be judged by as it stands now. It throws, saying why, for any other. `inputDigest` is the
 * request's, so a run can tell whether a request made again under its key is the same one.
 */
export async function admit(payload, { roots }) {
  const problems = payloadProblems(payload);
  if (problems.length > 0) throw new Error(`the request can't be taken: ${problems.join("; ")}`);
  const project = real(payload.project);
  const under = roots.map(real).some((root) => {
    if (root === null || project === null) return false;
    const from = NodePath.relative(root, project);
    return from !== ".." && !from.startsWith(`..${NodePath.sep}`) && !NodePath.isAbsolute(from);
  });
  if (!under) throw new Error(`${payload.project} isn't under a configured root`);
  const top = await readGit(project, ["rev-parse", "--show-toplevel"]);
  if (top === null || real(top) !== project) {
    throw new Error(`${project} isn't a repository's own folder`);
  }
  const { baseCommit } = payload;
  const held = await readGit(project, [
    "rev-parse",
    "--verify",
    "--quiet",
    "--end-of-options",
    `${baseCommit}^{commit}`,
  ]);
  // A tag's id names another object than the commit it peels to.
  if (held !== baseCommit) throw new Error(`${project} holds no commit ${baseCommit}`);
  const policy = POLICIES[payload.policy];
  return {
    project,
    baseCommit,
    seed: payload.seed,
    adapterVersion: payload.adapter,
    inputDigest: digestOf({ ...payload, project }),
    policy,
    policyDigest: digestOf(policy),
  };
}

const NEXT = {
  accepted: "prepared",
  prepared: "running",
  running: "verifying",
  verifying: "reporting",
  reporting: "completed",
};
/** The states a run ends in, for good. A contest nobody won is `completed`: how it ended isn't who won. */
export const ENDED = ["completed", "cancelled", "timed_out", "failed"];
const STATES = [...Object.keys(NEXT), ...ENDED];
const ended = (run) => ENDED.includes(run.state);

export function newRun({ runId, parentId = null, requestKey, projectAlias, admitted, at }) {
  const run = {
    schemaVersion: SCHEMA,
    runId,
    parentId,
    requestKey,
    inputDigest: admitted.inputDigest,
    projectAlias,
    baseCommit: admitted.baseCommit,
    adapterVersion: admitted.adapterVersion,
    policyDigest: admitted.policyDigest,
    seed: admitted.seed,
    timestamps: { accepted: at },
    state: "accepted",
  };
  const problems = RUN(run, "run");
  if (problems.length > 0) throw new Error(`the run's record doesn't fit: ${problems.join("; ")}`);
  return frozen(run);
}

/**
 * `run` moved on to the state `to`, at `at`: the next one, or any end but `completed`, which only a report leads to. The
 * state it's in already is no move, as when a step runs again after a restart.
 */
export function advance(run, to, at) {
  if (run.state === to) return run;
  if (ended(run) || (NEXT[run.state] !== to && (to === "completed" || !ENDED.includes(to)))) {
    throw new Error(`a run that is ${run.state} can't become ${to}`);
  }
  const last = Math.max(...Object.values(run.timestamps));
  return frozen({
    ...run,
    state: to,
    timestamps: { ...run.timestamps, [to]: Math.max(at, last) },
  });
}

/** A new run of what `run`, which has ended, was asked. `run` stays as it is. */
export function rerunOf(run, { runId, requestKey, at }) {
  if (!ended(run)) throw new Error(`${run.runId} hasn't ended`);
  if (runId === run.runId) throw new Error("a rerun has an id of its own");
  return newRun({
    runId,
    parentId: run.runId,
    requestKey,
    projectAlias: run.projectAlias,
    admitted: run,
    at,
  });
}

const RUN = record({
  schemaVersion: oneOf([SCHEMA]),
  runId: ID,
  parentId: orNull(ID),
  requestKey: text(256),
  inputDigest: DIGEST,
  projectAlias: text(128),
  baseCommit: COMMIT,
  adapterVersion: oneOf(Object.keys(ADAPTERS)),
  policyDigest: DIGEST,
  seed: whole(0, 2 ** 31 - 1),
  timestamps: (value, at) =>
    isObject(value)
      ? Object.entries(value).flatMap(([state, when_]) =>
          STATES.includes(state)
            ? whole()(when_, `${at}.${state}`)
            : [`${at}.${state} isn't a state`],
        )
      : [`${at} isn't an object`],
  state: oneOf(STATES),
});
const CANDIDATE = record({
  slot: oneOf(SLOTS),
  attempt: whole(1),
  threadId: orNull(text(256)),
  environmentId: orNull(text(256)),
  role: text(128),
  headCommit: orNull(COMMIT),
  patchDigest: orNull(DIGEST),
  changedPaths: listOf(IN_REPOSITORY),
  checks: (value, at) => CHECKS(value, at),
  terminalReason: orNull(text(2000)),
});
const MEASUREMENT = record({
  slot: oneOf(CONTESTANTS),
  candidateDigest: DIGEST,
  evaluatorDigest: DIGEST,
  corpusDigest: DIGEST,
  hostClass: text(256),
  toolchain: text(256),
  queryCount: whole(1),
  round: whole(1),
  order: whole(1, CONTESTANTS.length),
  p95Us: whole(1),
  peakRssBytes: whole(1),
  mismatchCount: whole(),
});
/** What is wrong with one measurement read apart from its manifest, a line each. */
export const measurementProblems = (value) => MEASUREMENT(value, "it");
const MONEY = record({
  currency: matching(/^[A-Z]{3}$/u, "a currency's three letters"),
  minor: whole(),
});
const USAGE = record({
  dispatchId: STEP,
  reserved: orNull(MONEY),
  priced: orNull(MONEY),
  unpricedTokens: whole(),
  missingThreads: listOf(text(256)),
  elapsedMs: whole(),
  // `priced` only when every token of every thread has a price: a cost that isn't known is never shown as one that is.
  costStatus: oneOf(["priced", "partly_priced", "unpriced"]),
});
const CHECKS = listOf(record({ name: text(128), status: oneOf(["passed", "failed", "broken"]) }));
const OBSERVED_FIELDS = record({
  passes: whole(1),
  queryCount: whole(1),
  mismatchCount: whole(),
  gates: listOf(text(64)),
  p95Us: orNull(whole(1)),
  peakRssBytes: orNull(whole(1)),
});
const OBSERVED = (value, at) => {
  const problems = OBSERVED_FIELDS(value, at);
  if (problems.length > 0) return problems;
  return [
    ...((value.p95Us === null) === (value.peakRssBytes === null)
      ? []
      : [`${at} has a time or a size, one without the other`]),
    ...((value.mismatchCount === 0) === (value.gates.length === 0)
      ? []
      : [`${at} says both right and wrong`]),
  ];
};
const FACTS = record({
  evaluatorDigest: DIGEST,
  corpusDigest: DIGEST,
  hostClass: text(256),
  toolchain: text(256),
});
/** What an evaluator may answer, by what it was asked: a process of its own, so checked like any other's word. */
const ANSWERS = {
  candidate: record({}),
  // The project made again, and the git ids of what its own patches make of the files they change.
  project: record({ ships: listOf(COMMIT) }),
  stage: record({
    facts: FACTS,
    slots: listOf(record({ slot: oneOf(CONTESTANTS), digest: DIGEST, checks: CHECKS })),
  }),
  round: record({
    // Of who measured it, to tell from who staged it.
    evaluatorDigest: DIGEST,
    slots: listOf(record({ slot: oneOf(CONTESTANTS), observed: orNull(OBSERVED) })),
  }),
};
/** Who a request is about, for the steps whose answer is about each. */
const ASKED = {
  stage: ({ patches }) => ["baseline", ...patches.map((one) => one.slot)],
  round: ({ slots }) => slots,
};
/** What is wrong with an evaluator's answer to `request`, a line each. */
export function answerProblems(request, answer) {
  const { step } = request;
  const problems = ANSWERS[step](answer, "it");
  if (problems.length > 0 || !Object.hasOwn(ASKED, step)) return problems;
  const about = (slots) => slots.toSorted().join();
  return about(answer.slots.map((one) => one.slot)) === about(ASKED[step](request))
    ? []
    : ["it isn't what was asked"];
}

const VERDICT = record({
  winner: oneOf(["A", "B", "tie", "baseline", "inconclusive"]),
  // `provisional` until a fresh rerun agrees (lib/rival.mjs).
  standing: oneOf(["provisional", "reproduced", "final"]),
  reasons: listOf(text(128)),
  failedGates: listOf(record({ slot: oneOf(CONTESTANTS), gate: text(128) })),
  evidence: listOf(DIGEST),
  rerunId: orNull(ID),
  reviewStatus: oneOf(["unreviewed", "accepted", "declined"]),
});
const ARTIFACT = record({
  name: when((value) => namedInRun(value), "isn't a name for a file in the run's folder"),
  digest: DIGEST,
  bytes: whole(),
});
const MANIFEST = record({
  schemaVersion: () => [],
  /** Whether any time in it was made up, not measured. */
  synthetic: flag,
  run: RUN,
  candidates: listOf(CANDIDATE),
  measurements: listOf(MEASUREMENT),
  usage: listOf(USAGE),
  verdict: orNull(VERDICT),
  artifacts: listOf(ARTIFACT),
});

const twice = (keys, said) =>
  [...new Set(keys.filter((key, index) => keys.indexOf(key) !== index))].map(said);

/** What is wrong with a manifest, a line each: its version, each record, and what they say of each other. */
export function manifestProblems(manifest) {
  if (!isObject(manifest)) return ["the manifest isn't an object"];
  const version = /^([\w-]+\/[\w-]+)@(\d+)$/u.exec(String(manifest.schemaVersion));
  if (version?.[1] !== NAME) return [`${String(manifest.schemaVersion)} isn't a research run`];
  if (Number(version[2]) !== MAJOR) {
    return [`the manifest is version ${version[2]}, and this reads ${MAJOR}`];
  }
  const problems = MANIFEST(manifest, "");
  if (problems.length > 0) return problems;
  const { run, candidates, measurements, usage, verdict, artifacts } = manifest;
  const kept = new Set(artifacts.map((one) => one.digest));
  return [
    ...(run.timestamps[run.state] === undefined ? [`the run has no time for ${run.state}`] : []),
    ...(run.state === "completed" && verdict === null ? ["the run completed with no verdict"] : []),
    ...twice(
      candidates.map((one) => `${one.slot}'s attempt ${one.attempt}`),
      (one) => `${one} is there twice`,
    ),
    ...twice(
      measurements.map((one) => `${one.slot} is measured twice in round ${one.round}`),
      (one) => one,
    ),
    ...twice(
      usage.map((one) => one.dispatchId),
      (one) => `${one} is counted twice`,
    ),
    ...usage.flatMap((one) => [
      ...(one.costStatus === "priced" && one.priced === null
        ? [`${one.dispatchId} is priced, with no price`]
        : []),
      ...(one.costStatus === "priced" && (one.unpricedTokens > 0 || one.missingThreads.length > 0)
        ? [
            `${one.dispatchId} is priced, with ${one.unpricedTokens} tokens that aren't and ${one.missingThreads.length} threads missing`,
          ]
        : []),
    ]),
    ...twice(
      artifacts.map((one) => one.name),
      (one) => `${one} is listed twice`,
    ),
    ...(verdict?.evidence ?? [])
      .filter((digest) => !kept.has(digest))
      .map((digest) => `the verdict's evidence ${digest} isn't one of its artifacts`),
  ];
}

// The run's folder on disk. It's the server's own, outside every worktree: no candidate can write in it.
const MAX_BYTES = 16 * 1024 * 1024;
const MANIFEST_FILE = "manifest.json";
const NAMED = /^[A-Za-z0-9][\w.-]*(?:\/[A-Za-z0-9][\w.-]*)*$/u;
const namedInRun = (name) => typeof name === "string" && name.length <= 512 && NAMED.test(name);

/** Where `name` is under `root`, each folder on the way one of the run's own and no link; made where `make` is set. */
function placeOf(root, name, make = false) {
  if (!namedInRun(name)) {
    throw new Error(`${JSON.stringify(name)} isn't a name for a file in the run's folder`);
  }
  let at = root;
  const own = () => {
    const stat = NodeFS.lstatSync(at, { throwIfNoEntry: false });
    if (stat === undefined && make && at !== root) {
      NodeFS.mkdirSync(at, { mode: 0o700, recursive: true });
      return;
    }
    if (stat !== undefined && !stat.isDirectory()) {
      throw new Error(`${at} isn't a folder of the run's own`);
    }
  };
  own();
  const parts = name.split("/");
  for (const part of parts.slice(0, -1)) {
    at = NodePath.join(at, part);
    own();
  }
  return NodePath.join(at, parts.at(-1));
}

/** The bytes of the regular file `name`, at most `maxBytes`: no link followed, nothing waited on. Null where none is. */
export function readOwn(root, name, maxBytes = MAX_BYTES) {
  const path = placeOf(root, name);
  const failed = (why) => new Error(`${name} can't be read: ${why}`);
  let fd;
  try {
    fd = NodeFS.openSync(
      path,
      NodeFS.constants.O_RDONLY | NodeFS.constants.O_NOFOLLOW | NodeFS.constants.O_NONBLOCK,
    );
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw failed(error.message);
  }
  try {
    const stat = NodeFS.fstatSync(fd);
    if (!stat.isFile()) throw failed("it isn't a file");
    if (stat.size > maxBytes) throw failed(`it is ${stat.size} bytes, more than ${maxBytes}`);
    return NodeFS.readFileSync(fd);
  } finally {
    NodeFS.closeSync(fd);
  }
}

const syncFolder = (path) => {
  const fd = NodeFS.openSync(path, NodeFS.constants.O_RDONLY);
  try {
    NodeFS.fsyncSync(fd);
  } finally {
    NodeFS.closeSync(fd);
  }
};

/**
 * `bytes` as the file `name`, whole or not at all, and never over another: written beside its place, synced, then linked
 * into it. True when this call put it there; false when the same bytes already were, as for a step run again; it throws
 * for other bytes. `reached` is told each point a crash could come at, for the tests.
 */
export function writeOnce(root, name, bytes, reached = () => {}) {
  const path = placeOf(root, name, true);
  const same = () => {
    const before = readOwn(root, name, Math.max(bytes.length, MAX_BYTES));
    if (before === null) return false;
    if (before.equals(bytes)) return true;
    throw new Error(`${name} is there already, with other contents`);
  };
  if (same()) return false;
  const beside = NodePath.join(
    NodePath.dirname(path),
    `.${NodePath.basename(path)}.${NodeCrypto.randomBytes(6).toString("hex")}.tmp`,
  );
  const fd = NodeFS.openSync(beside, "wx", 0o600);
  try {
    try {
      NodeFS.writeFileSync(fd, bytes);
      NodeFS.fsyncSync(fd);
    } finally {
      NodeFS.closeSync(fd);
    }
    reached("written");
    try {
      NodeFS.linkSync(beside, path);
    } catch (error) {
      // Another write of it came first.
      if (error.code === "EEXIST" && same()) return false;
      throw error;
    }
    syncFolder(NodePath.dirname(path));
    reached("placed");
    return true;
  } finally {
    NodeFS.rmSync(beside, { force: true });
  }
}

/** Saves `bytes` as the run's file `name`. What a manifest lists it as. */
export function saveArtifact(root, name, bytes, { maxBytes = MAX_BYTES } = {}) {
  if (bytes.length > maxBytes) {
    throw new Error(`${name} is ${bytes.length} bytes, more than the ${maxBytes} it may be`);
  }
  writeOnce(root, name, bytes);
  return { name, digest: digestBytes(bytes), bytes: bytes.length };
}

/** The bytes of a file a manifest lists, as they were saved. It throws where the file is gone or altered. */
export function loadArtifact(root, { name, digest, bytes }) {
  const read = readOwn(root, name, bytes);
  if (read === null) throw new Error(`${name} can't be read: it isn't there`);
  if (read.length !== bytes || digestBytes(read) !== digest) {
    throw new Error(`${name} isn't as it was saved`);
  }
  return read;
}

/** Ends a run's folder: its manifest, written last and once, when every file it lists is there as listed. */
export function sealRun(root, manifest) {
  const problems = manifestProblems(manifest);
  if (problems.length > 0) throw new Error(`the manifest doesn't fit: ${problems.join("; ")}`);
  if (!ended(manifest.run)) throw new Error(`${manifest.run.runId} hasn't ended`);
  for (const one of manifest.artifacts) loadArtifact(root, one);
  writeOnce(root, MANIFEST_FILE, Buffer.from(`${canonical(manifest)}\n`));
}

/** A finished run's manifest, with every file it lists checked. It throws, saying why, for any other folder. */
export function openRun(root) {
  const bytes = readOwn(root, MANIFEST_FILE, MAX_BYTES);
  if (bytes === null) throw new Error(`${root} has no ${MANIFEST_FILE}: it didn't finish`);
  let manifest;
  try {
    manifest = JSON.parse(bytes.toString("utf8"));
  } catch (error) {
    throw new Error(`${MANIFEST_FILE} isn't JSON: ${error.message}`, { cause: error });
  }
  const problems = manifestProblems(manifest);
  if (problems.length > 0) throw new Error(`the manifest doesn't fit: ${problems.join("; ")}`);
  for (const one of manifest.artifacts) loadArtifact(root, one);
  return manifest;
}

/** A manifest with what is private to this server left out: threads, environments and the key it was asked under. */
export function shareable(manifest) {
  const { requestKey: _, ...run } = manifest.run;
  return {
    ...manifest,
    run,
    candidates: manifest.candidates.map(({ threadId: _t, environmentId: _e, ...one }) => one),
    usage: manifest.usage.map((one) => ({ ...one, missingThreads: one.missingThreads.length })),
  };
}

const INTENT = record({ id: STEP, action: text(128), inputDigest: DIGEST });
const OUTCOME = record({ outcome: text(128), ref: orNull(text(256)) });
const intentFile = (id) => `intents/${id}.json`;
const outcomeFile = (id) => `intents/${id}.settled.json`;

/**
 * What to do about an action outside the run (a thread, a job): its intent is on disk before it is launched, so after a
 * crash the action is looked for, never just started again. `lookup` says `{ state: "found", ref }`, `{ state: "absent" }`
 * only where it can be sure it never started, or anything else, a failure too, which leaves it to a person. One caller at
 * a time for an id: a second beside the first could be told `absent` before the first has launched.
 */
export async function claim(root, intent, lookup) {
  const problems = INTENT(intent, "");
  if (problems.length > 0) throw new Error(`the intent doesn't fit: ${problems.join("; ")}`);
  const first = writeOnce(root, intentFile(intent.id), Buffer.from(canonical(intent)));
  if (first) return { next: "launch" };
  const settled = readOwn(root, outcomeFile(intent.id), MAX_BYTES);
  if (settled !== null) return { next: "done", ...JSON.parse(settled.toString("utf8")) };
  let seen;
  try {
    seen = await lookup(intent.id);
  } catch (error) {
    return { next: "review", reason: `it couldn't be looked for: ${error?.message ?? error}` };
  }
  if (seen?.state === "found" && typeof seen.ref === "string")
    return { next: "adopt", ref: seen.ref };
  if (seen?.state === "absent") return { next: "launch" };
  return { next: "review", reason: "whether it started isn't known" };
}

/** How an action that was launched ended, kept once. */
export function settle(root, id, end) {
  const problems = [...STEP(id, "id"), ...OUTCOME(end, "")];
  if (problems.length > 0) throw new Error(`the outcome doesn't fit: ${problems.join("; ")}`);
  if (readOwn(root, intentFile(id), MAX_BYTES) === null) {
    throw new Error(`${id} was never intended`);
  }
  writeOnce(root, outcomeFile(id), Buffer.from(canonical(end)));
}
