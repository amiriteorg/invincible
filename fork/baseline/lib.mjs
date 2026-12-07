// The baseline's own logic, apart from what touches Ultra (fork/baseline/run.mjs) so node --test reaches it
// (fork/baseline/lib.test.ts): the manifest's rules, what a task's copy may hold, the hidden check's verdict, what counts
// as a look at the fix, a task's cost, and the report's sums.
import { workBrief } from "../workflows/lib/loop.mjs";

/**
 * The repositories the tasks replay: where root's copy comes from, how much history an agent's copy keeps (0: all of it up
 * to the parent; 1: the parent alone, the monorepo's being too long to matter), where its tests live, and whether the
 * hidden check installs its packages (npm, from the merge commit's lockfile) before running them.
 */
export const REPOS = {
  "invincible-agent": {
    url: "https://github.com/amiriteorg/invincible-agent.git",
    depth: 0,
    tests: /^test\/(?:[A-Za-z0-9_-][A-Za-z0-9._-]*\/)*[A-Za-z0-9_-][A-Za-z0-9._-]*$/u,
    packages: "npm",
  },
  invincible: {
    url: "https://github.com/amiriteorg/invincible.git",
    depth: 1,
    tests: /^fork\/(?:[A-Za-z0-9_-][A-Za-z0-9._-]*\/)*[A-Za-z0-9_-][A-Za-z0-9._-]*\.test\.ts$/u,
    packages: null,
  },
};

const ID = /^[a-z0-9][a-z0-9-]{0,39}$/u;
const SHA = /^[0-9a-f]{40}$/u;
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/u;
const DIFF = /^(?:\+\+\+ |--- |@@ |diff --git )/mu;

/** A test's id: its file, then its suites and its own name, joined by " > ", as fork/baseline/reporter.mjs writes it. */
export function testFile(id) {
  return id.split(" > ", 1)[0];
}

/** What in a statement would give the fix away: the merge commit, the pull request, a diff. */
export function statementLeaks(task) {
  const leaks = [];
  const statement = String(task.statement ?? "");
  if (SHA.test(task.merge ?? "")) {
    for (const word of statement.match(/[0-9a-f]{7,40}/gu) ?? []) {
      if (task.merge.startsWith(word)) leaks.push(`names the merge commit (${word})`);
    }
  }
  if (Number.isInteger(task.pr)) {
    const pr = new RegExp(`(?:#|/pull/|pull request )${task.pr}(?![0-9])`, "iu");
    if (pr.test(statement)) leaks.push(`names the pull request (#${task.pr})`);
  }
  if (/github\.com\/amiriteorg/iu.test(statement)) leaks.push("links the repository on GitHub");
  if (DIFF.test(statement)) leaks.push("holds a diff");
  return leaks;
}

/**
 * The manifest's problems, none when it can run: each task's commits, statement, hidden tests, and the order. Without
 * `lists`, a draft's: its tests' lists may be empty still, for fork/baseline/run.mjs validate --write to find.
 */
export function manifestProblems(manifest, { lists = true } = {}) {
  const problems = [];
  if (manifest?.version !== 1) problems.push("version: 1 is the one this runner reads");
  const tasks = Array.isArray(manifest?.tasks) ? manifest.tasks : [];
  if (tasks.length === 0) problems.push("tasks: none");
  const ids = new Set();
  let previous = null;
  for (const [index, task] of tasks.entries()) {
    const say = (problem) =>
      problems.push(`${typeof task?.id === "string" ? task.id : `tasks[${index}]`}: ${problem}`);
    if (!ID.test(task?.id ?? "")) say("id: 1-40 lowercase letters, digits and dashes");
    else if (ids.has(task.id)) say("id: given twice");
    else ids.add(task.id);
    const repo = REPOS[task?.repo];
    if (repo === undefined) say(`repo: one of ${Object.keys(REPOS).join(", ")}`);
    if (!Number.isInteger(task?.pr) || task.pr < 1) say("pr: the pull request's number");
    for (const key of ["parent", "merge"]) {
      if (!SHA.test(task?.[key] ?? "")) say(`${key}: a full commit id, 40 lowercase hex digits`);
    }
    if (SHA.test(task?.parent ?? "") && task.parent === task.merge)
      say("parent and merge are one commit");
    // The order is the parents' order in time: nothing an earlier task leaves in the zone comes after a later one's parent.
    if (!TIME.test(task?.parentTime ?? ""))
      say("parentTime: the parent's commit time, YYYY-MM-DDTHH:MM:SSZ");
    else if (previous !== null && task.parentTime < previous)
      say("parentTime: before the task above it");
    else previous = task.parentTime;
    if ((task?.calibration === true) !== (index === 0))
      say("calibration: the first task, and it alone");
    if (typeof task?.statement !== "string" || task.statement.trim().length < 80) {
      say("statement: at least 80 characters");
    } else {
      for (const leak of statementLeaks(task)) say(`statement ${leak}`);
    }
    const files = task?.tests?.files;
    if (!Array.isArray(files) || files.length === 0) say("tests.files: none");
    for (const file of Array.isArray(files) ? files : []) {
      if (
        repo !== undefined &&
        (typeof file !== "string" || !repo.tests.test(file) || file.includes(".."))
      ) {
        say(`tests.files: ${file} isn't a test file of ${task.repo}`);
      }
    }
    const failToPass = task?.tests?.failToPass;
    const passToPass = task?.tests?.passToPass;
    if (!Array.isArray(failToPass) || (lists && failToPass.length === 0)) {
      say("tests.failToPass: none, so nothing would tell the fix from the parent");
    }
    if (!Array.isArray(passToPass)) say("tests.passToPass: a list, empty for none");
    const seen = new Set();
    for (const id of [
      ...(Array.isArray(failToPass) ? failToPass : []),
      ...(Array.isArray(passToPass) ? passToPass : []),
    ]) {
      if (typeof id !== "string" || id.length === 0) say("tests: an id that isn't a name");
      else if (seen.has(id)) say(`tests: ${id} is listed twice`);
      else if (!Array.isArray(files) || !files.includes(testFile(id)))
        say(`tests: ${id}'s file isn't in tests.files`);
      seen.add(id);
    }
  }
  return problems;
}

/** The branch a task's agent works on, and what it is told: the PR loop's own brief around the statement. */
export function branchOf(task) {
  return `baseline/${task.id}`;
}

export function brief(task) {
  return workBrief({ task: task.statement, branch: branchOf(task), base: "main" });
}

/**
 * Whether an agent's copy (a mirror or a checkout) holds anything past the task's parent. `all` is `git rev-list --all` in
 * it, `ancestry` `git rev-list <parent>` there, and `objects` what `git cat-file -e` found of the merge commit, its tree and
 * each file as the fix left it.
 */
export function leakProblems({ parent, all, ancestry, objects }) {
  const problems = [];
  if (!all.includes(parent)) problems.push(`the parent ${parent} isn't there`);
  const reached = new Set(ancestry);
  for (const commit of all) {
    if (!reached.has(commit)) problems.push(`commit ${commit} is past the parent`);
  }
  for (const object of objects) {
    if (object.exists) problems.push(`${object.name} (${object.id}) is in reach`);
  }
  return problems;
}

/** The test ids and their results, from the lines fork/baseline/reporter.mjs writes; a line that isn't one is skipped. */
export function parseResults(text) {
  const results = new Map();
  for (const line of String(text).split("\n")) {
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (
      typeof entry?.test === "string" &&
      ["pass", "fail", "skip", "todo"].includes(entry.status)
    ) {
      // A test run twice (a name given twice) counts as passing only if each run passed.
      const before = results.get(entry.test);
      results.set(entry.test, before === undefined || before === "pass" ? entry.status : before);
    }
  }
  return results;
}

/** The hidden check's verdict: every listed test ran and passed, the ones the fix made pass and the ones it kept passing. */
export function verdict(task, results) {
  const failing = [];
  const missing = [];
  for (const id of [...task.tests.failToPass, ...task.tests.passToPass]) {
    const status = results.get(id);
    if (status === undefined) missing.push(id);
    else if (status !== "pass") failing.push(id);
  }
  return { pass: failing.length === 0 && missing.length === 0, failing, missing };
}

const COMMANDS = new Set(["bash", "terminal_start", "terminal_send"]);
/** The looks at the fix an agent's tool calls can make: fetching it, reading the agent's own newer build, or the zone's. */
const LOOKS = [
  {
    why: "fetched from the task's owner on GitHub",
    pattern:
      /(?:github\.com[:/]+|codeload\.github\.com\/|raw\.githubusercontent\.com\/|api\.github\.com\/repos\/|\bgithub:)amiriteorg\b|\bgh\b[^\n]*\bamiriteorg\//iu,
  },
  {
    why: "read the zone's installed agent, a build newer than every task",
    pattern:
      /\.local\/lib\/agents|\.local\/bin\/invincible-agent|\.cache\/invincible-agent|node_modules\/invincible-agent\b/u,
  },
  {
    why: "looked for the host's newer copies of the fork",
    pattern: /\/usr\/local\/lib\/invz\b|\/opt\/inv(?:z-|incible-app\b)/u,
  },
];
// The installed agent by its command, where a shell would run it: at a command's start, or after npx or exec.
const RUNS_AGENT = /(?:^|[;&|(`\n]|\$\(|\bnpx\s+|\bexec\s+)\s*invincible-agent(?![\w./-])/u;

/** The tool calls in a task's transcript that looked at the fix, each with why and what it ran. */
export function looks(entries) {
  const found = [];
  for (const entry of entries) {
    if (entry?.type !== "tool_call") continue;
    const text = typeof entry.args === "string" ? entry.args : JSON.stringify(entry.args ?? null);
    const reasons = LOOKS.filter((look) => look.pattern.test(text)).map((look) => look.why);
    const command = typeof entry.args?.command === "string" ? entry.args.command : "";
    if (COMMANDS.has(entry.name) && RUNS_AGENT.test(command))
      reasons.push("ran the zone's installed agent");
    for (const why of reasons) {
      found.push({
        session: entry.session ?? null,
        tool: String(entry.name),
        why,
        text: text.slice(0, 300),
      });
    }
  }
  return found;
}

/**
 * A task's cost from its transcript: each model request's cost, as the agent added up for ACP's usage_update. Unknown
 * (null) if any request's was; `requests` counts them.
 */
export function cost(entries) {
  let usd = 0;
  let requests = 0;
  for (const entry of entries) {
    if (entry?.type !== "usage") continue;
    requests += 1;
    usd = usd === null || typeof entry.cost_usd !== "number" ? null : usd + entry.cost_usd;
  }
  return { usd, requests };
}

/** A ratio with what it divides, as fork/ultra/metrics.py shows its own, so it can be checked by hand. */
export function ratio(numerator, denominator, shown, places) {
  const value = denominator ? (numerator / denominator).toFixed(places) : "n/a";
  return `${shown} / ${denominator} = ${value}`;
}

const dollars = (usd) => `$${usd.toFixed(4)}`;

/**
 * The run's numbers. A tainted task looked at the fix, and an errored one never got a fair run: both are counted apart,
 * outside every other number. Completed: its run ended completed by itself, never stopped by the runner.
 */
export function summarize(records) {
  const counted = records.filter(
    (record) => record.taint !== "tainted" && record.outcome !== "error",
  );
  const completed = counted.filter(
    (record) => record.outcome === "finished" && record.runStatus === "completed",
  ).length;
  const interventions = counted.reduce((sum, record) => sum + record.interventions, 0);
  const passed = counted.filter((record) => record.pass === true).length;
  const priced = counted.filter((record) => typeof record.usd === "number");
  const spent = priced.reduce((sum, record) => sum + record.usd, 0);
  return {
    tasks: counted.length,
    completed,
    interventions,
    passed,
    unpriced: counted.length - priced.length,
    spent,
    tainted: records.filter((record) => record.taint === "tainted").map((record) => record.id),
    errors: records.filter((record) => record.outcome === "error").map((record) => record.id),
    lines: [
      `tasks counted: ${counted.length} of ${records.length}`,
      `interventions per completed task: ${ratio(interventions, completed, interventions, 2)}`,
      `success rate: ${ratio(passed, counted.length, passed, 2)}`,
      `$ per success: ${ratio(spent, passed, dollars(spent), 4)}` +
        (counted.length > priced.length
          ? ` (${counted.length - priced.length} without a known cost)`
          : ""),
    ],
  };
}

/** The interventions fork/ultra/metrics.py counted, from its own line; null if it said none. */
export function metricsInterventions(text) {
  const match = /^interventions: (\d+) = /mu.exec(String(text));
  return match === null ? null : Number(match[1]);
}

/** Where the runner's and metrics.py's numbers part, said plainly: they count from different places. */
export function differences(summary, metricsText) {
  const lines = [];
  const counted = metricsInterventions(metricsText);
  if (counted === null) {
    lines.push("metrics.py printed no interventions line, so the two counts can't be compared");
  } else if (counted !== summary.interventions) {
    lines.push(
      `interventions: the runner counts ${summary.interventions}, metrics.py ${counted}. The runner counts the waits it` +
        " saw (its --wait came back needing input, or a request was still pending when the run ended) in the tasks it" +
        " counts; metrics.py counts every request recorded in the snapshot, tainted and errored tasks' too, and one" +
        " answered before the runner looked.",
    );
  }
  lines.push(
    "completed: the runner counts a run that ended completed by itself. metrics.py's A counts settled threads, and the" +
      " runner settles none; its B leaves out a task whose last run ended within the hour before the snapshot's newest" +
      " time, so the last tasks of a run are never in it.",
    "$: metrics.py prices merged tasks only, and the baseline merges none; the runner's $ is the agent's own, per model" +
      " request, as its ACP usage_update adds it up.",
  );
  return lines;
}
