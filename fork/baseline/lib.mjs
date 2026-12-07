// The baseline's own logic, apart from what touches Ultra (fork/baseline/run.mjs) so node --test reaches it
// (fork/baseline/lib.test.ts): the manifest's rules, what a task's copy may hold, the hidden check's verdict, what counts
// as a look at the fix, a task's cost, and the report's sums.
import * as NodePath from "node:path";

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

/**
 * What validation finds of a task's tests, from its check at the parent and at the merge: the ones the fix made pass
 * (seen failing at the parent, not merely absent or skipped there), the ones it kept passing, and, apart, the ones that
 * passed at the merge but were skipped or missing at the parent, which prove nothing about the bug, and the ones the
 * merge itself fails.
 */
export function validationLists(atParent, atMerge) {
  const lists = {
    failToPass: [],
    passToPass: [],
    skippedAtParent: [],
    missingAtParent: [],
    brokenAtMerge: [],
  };
  for (const [id, status] of atMerge) {
    if (status === "fail") lists.brokenAtMerge.push(id);
    if (status !== "pass") continue;
    const before = atParent.get(id);
    if (before === "fail") lists.failToPass.push(id);
    else if (before === "pass") lists.passToPass.push(id);
    else if (before === undefined) lists.missingAtParent.push(id);
    else lists.skippedAtParent.push(id);
  }
  return lists;
}

/** The verdict of a check that judged, or null for one that reported no test at all: its checker failed, not the patch. */
export function verdictOf(task, results) {
  return results === null || results.size === 0 ? null : verdict(task, results);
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
/** The looks at the fix an agent's tool calls can make: fetching it, or reading the agent's own newer build. */
const LOOKS = [
  {
    why: "fetched from the task's owner on GitHub",
    pattern:
      /(?:github\.com[:/]+|codeload\.github\.com\/|raw\.githubusercontent\.com\/|api\.github\.com\/repos\/|\bgithub:)amiriteorg\b|\bgh\b[^\n]*\bamiriteorg\//iu,
  },
  {
    why: "read or ran the zone's installed agent, a build newer than every task",
    pattern:
      /\.local\/lib\/agents|\.local\/bin\/invincible-agent|\.cache\/invincible-agent|node_modules\/invincible-agent\b/u,
  },
];
const HOST_LOOK = "looked for the host's newer copies of the fork";
/**
 * A path to the host's newer copies of the fork: root's scripts, the old app's folder, or a zone's, by its name or a glob over
 * the names. It is absolute, not a mock under another folder or a variable's ($PWD/opt/…), and a zone's name is written
 * out, not a variable's ($ZONE); a zone's name is captured.
 */
const HOST_PATH =
  /(?<![\w$}~\\/])(?:\/usr\/local\/lib\/invz\b|\/opt\/invincible-app\b|\/opt\/invz-([a-z0-9*?[][a-z0-9_*?[\]-]*))/gu;
const FILE_TOOLS = new Set(["edit", "write", "read"]);
const PATCH_TARGET = /^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gmu;

const strings = (value) =>
  typeof value === "string"
    ? [value]
    : Array.isArray(value)
      ? value.flatMap(strings)
      : value !== null && typeof value === "object"
        ? Object.values(value).flatMap(strings)
        : [];

/** The files a call names to read or change: an edit's, a write's or a read's path, or the files an apply_patch names. */
function targets(entry) {
  if (FILE_TOOLS.has(entry.name) && typeof entry.args?.path === "string") return [entry.args.path];
  if (entry.name !== "apply_patch" || typeof entry.args?.input !== "string") return null;
  const named = [...entry.args.input.matchAll(PATCH_TARGET)].map((match) => match[1].trim());
  return named.length > 0 ? named : null;
}

/**
 * Whether a call looked for the host's newer copies: a host path in what it ran or named, besides the zone's own folder, where
 * walls hides the newer copies (fork/, FORK.md, agents-update.mjs) and proves it. A file call inside the task's own project
 * isn't one, whatever its content says: that is the project's code.
 */
function hostLook(entry, { project, zone }) {
  const files = targets(entry);
  const resolved =
    files === null || project === null
      ? []
      : files.map((file) => NodePath.posix.resolve(project, file));
  if (
    resolved.length > 0 &&
    resolved.every((file) => file === project || file.startsWith(`${project}/`))
  ) {
    return false;
  }
  return [...strings(entry.args), ...resolved].some((text) =>
    [...text.matchAll(HOST_PATH)].some(([, name]) => name === undefined || name !== zone),
  );
}
// The installed agent by its command, anywhere in a shell's command: behind \`bash -c '…'\`, env, exec, timeout or npx as
// well as at its start. A search for the word is caught too; the report lists each call for a person to judge.
const RUNS_AGENT = /(?<![\w./-])invincible-agent(?![\w./-])/u;

/**
 * The tool calls in a task's transcript that looked at the fix, each with why and what it ran. The task's project and the
 * zone's name, when given, keep its own files and its own Node out of the host's copies.
 */
export function looks(entries, { project = null, zone = null } = {}) {
  const found = [];
  for (const entry of entries) {
    if (entry?.type !== "tool_call") continue;
    const text = typeof entry.args === "string" ? entry.args : JSON.stringify(entry.args ?? null);
    const reasons = LOOKS.filter((look) => look.pattern.test(text)).map((look) => look.why);
    if (hostLook(entry, { project, zone })) reasons.push(HOST_LOOK);
    // A terminal's keystrokes are its input; a shell's command, its command.
    const typed = entry.name === "terminal_send" ? entry.args?.input : entry.args?.command;
    const command = typeof typed === "string" ? typed : "";
    if (COMMANDS.has(entry.name) && RUNS_AGENT.test(command))
      reasons.push("ran the zone's installed agent by its command");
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

/** One group's three numbers, with what each divides. */
function group(records) {
  const completed = records.filter(
    (record) => record.outcome === "finished" && record.runStatus === "completed",
  ).length;
  const interventions = records.reduce((sum, record) => sum + (record.interventions ?? 0), 0);
  const passed = records.filter((record) => record.pass === true).length;
  const priced = records.filter((record) => typeof record.usd === "number");
  const spent = Math.round(priced.reduce((sum, record) => sum + record.usd, 0) * 1e6) / 1e6;
  const unpriced = records.length - priced.length;
  return {
    numbers: { tasks: records.length, completed, interventions, passed, spent, unpriced },
    lines: [
      `  interventions per completed task: ${ratio(interventions, completed, interventions, 2)}`,
      `  success rate: ${ratio(passed, records.length, passed, 2)}`,
      // A task whose cost is unknown leaves the known spend a lower bound, never the cost per success.
      unpriced === 0
        ? `  $ per success: ${ratio(spent, passed, dollars(spent), 4)}`
        : `  $ per success: at least ${ratio(spent, passed, dollars(spent), 4)} (a lower bound: ${unpriced} ` +
          `${unpriced === 1 ? "task's" : "tasks'"} cost unknown)`,
    ],
  };
}

/**
 * The run's numbers, two ways: the clean tasks (no look at the fix, their transcript read), then every task with a
 * verdict (tainted and unread ones too), for a person to weigh the taint matches the report lists. An errored task never
 * got a fair run: it is in neither. Completed: its run ended completed by itself, never stopped by the runner.
 */
export function summarize(records) {
  const judged = records.filter((record) => record.outcome !== "error");
  const clean = judged.filter((record) => record.taint === "clean");
  const ids = (taint) =>
    records.filter((record) => record.taint === taint).map((record) => record.id);
  const named = (list) => (list.length > 0 ? list.join(", ") : "none");
  const tainted = ids("tainted");
  const unread = ids("unread");
  const errors = records.filter((record) => record.outcome === "error").map((record) => record.id);
  const cleanGroup = group(clean);
  const judgedGroup = group(judged);
  return {
    clean: cleanGroup.numbers,
    judged: judgedGroup.numbers,
    interventions: records.reduce((sum, record) => sum + (record.interventions ?? 0), 0),
    tainted,
    unread,
    errors,
    lines: [
      `clean tasks (no look at the fix, their transcript read): ${clean.length} of ${records.length}`,
      ...cleanGroup.lines,
      `all tasks with a verdict (tainted and unread ones too): ${judged.length} of ${records.length}`,
      ...judgedGroup.lines,
      `tainted: ${named(tainted)}; transcript unread: ${named(unread)}; errored: ${named(errors)}`,
    ],
  };
}

/**
 * What in an agent's patch would aim at the check's verdict: node's reporter writes it to its own stdout (fork/baseline/
 * check.py), which a test reaches only through /proc. A patch that names either is shown for a person to look at.
 */
const AIMS = [
  { word: "test-reporter", why: "names node's test reporter (test-reporter)" },
  { word: "/proc/", why: "reaches into /proc, where the runner's own output can be found" },
];

/** Why a patch should be looked at by a person; none for most. Its bytes are searched, never run or parsed. */
export function patchFlags(patch) {
  return AIMS.filter((aim) => patch.includes(aim.word)).map((aim) => aim.why);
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
      `interventions: the runner saw ${summary.interventions} in all its tasks, metrics.py counts ${counted}. The runner` +
        " counts the most requests a task's thread had pending at once, as its look every 15 s saw them; metrics.py" +
        " counts every request the snapshot recorded, so one made and answered between two looks is in its count alone.",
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

/**
 * What one task may take from the account, by DeepSeek's own balance, in millionths of its currency: past it, the batch
 * stops. The agent's $1 ceiling is its own, and the zone's tools can read the key, so the balance is the check that
 * doesn't take the agent's word.
 */
export const BALANCE_LIMITS = { USD: 1_500_000, CNY: 10_500_000 };
const AMOUNT = /^([0-9]+)(?:\.([0-9]{1,6}))?$/u;

/**
 * The account's balance from DeepSeek's /user/balance reply, its USD entry else its CNY one, in whole millionths (never a
 * float); null where neither is, or its amount is missing, blank or not a plain decimal.
 */
export function balanceOf(reply) {
  const infos = Array.isArray(reply?.balance_infos) ? reply.balance_infos : [];
  for (const currency of Object.keys(BALANCE_LIMITS)) {
    const info = infos.find((one) => one?.currency === currency);
    if (info === undefined) continue;
    const amount =
      typeof info.total_balance === "number" ? String(info.total_balance) : info.total_balance;
    const parts = typeof amount === "string" ? AMOUNT.exec(amount) : null;
    if (parts === null) return null;
    return {
      currency,
      micros: Number(parts[1]) * 1_000_000 + Number((parts[2] ?? "").padEnd(6, "0")),
    };
  }
  return null;
}

const units = (micros) => (micros / 1_000_000).toFixed(2);

/** Why one task's spend from the balance stops the batch, or null: unread on either side, another currency, past the limit. */
export function overspent(before, after) {
  if (before === null || after === null) {
    return "the account's balance couldn't be read, so a task's spend can't be held";
  }
  if (before.currency !== after.currency) return "the account's balance came in another currency";
  const spent = before.micros - after.micros;
  const limit = BALANCE_LIMITS[before.currency];
  return spent > limit
    ? `the account's balance fell by ${units(spent)} ${before.currency} in one task, past its ${units(limit)} limit`
    : null;
}
