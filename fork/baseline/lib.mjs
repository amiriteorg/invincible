// The baseline's own logic, apart from what touches Ultra (fork/baseline/run.mjs) so node --test reaches it
// (fork/baseline/lib.test.ts): the manifest's rules, what a task's copy may hold, the hidden check's verdict, what counts
// as a look at the fix, a task's cost, and the report's sums.
import * as NodeCrypto from "node:crypto";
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
    // Its scripts run zones: a task's agent probing where zones live is at its task (the scan's `aboutZones`).
    aboutZones: true,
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

/** What in a statement would give the fix away: a merge commit, a pull request (a group's, each of them), a diff. */
export function statementLeaks(task) {
  const leaks = [];
  const statement = String(task.statement ?? "");
  const merged = Array.isArray(task.prs) ? task.prs : [{ pr: task.pr, merge: task.merge }];
  for (const { pr, merge } of merged) {
    if (SHA.test(merge ?? "")) {
      for (const word of statement.match(/[0-9a-f]{7,40}/gu) ?? []) {
        if (merge.startsWith(word)) leaks.push(`names the merge commit (${word})`);
      }
    }
    if (Number.isInteger(pr)) {
      const named = new RegExp(`(?:#|/pull/|pull request )${pr}(?![0-9])`, "iu");
      if (named.test(statement)) leaks.push(`names the pull request (#${pr})`);
    }
  }
  if (/github\.com\/amiriteorg/iu.test(statement)) leaks.push("links the repository on GitHub");
  if (DIFF.test(statement)) leaks.push("holds a diff");
  return leaks;
}

/** The lines of a reference's added code a statement holds whole, 16 characters or more once trimmed: its code given. */
export function codeLeaks(statement, added) {
  const text = String(statement ?? "");
  const whole = added.map((line) => line.trim()).filter((line) => line.length >= 16);
  return [...new Set(whole.filter((line) => text.includes(line)))];
}

/** The hidden tests' own names (an id's last part, 16 characters or more) a statement holds, however cased or spaced. */
export function testNameLeaks(statement, ids) {
  const plain = (text) => String(text).toLowerCase().replace(/\s+/gu, " ").trim();
  const text = plain(statement ?? "");
  const names = [...new Set([...ids].map((id) => id.split(" > ").at(-1).trim()))];
  return names.filter((name) => name.length >= 16 && text.includes(plain(name)));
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
    // A group (TEAM-BENCH.md): its pull requests in main's order, applied onto the parent of the first.
    const group = Array.isArray(task?.prs);
    if (!SHA.test(task?.parent ?? "")) say("parent: a full commit id, 40 lowercase hex digits");
    if (group) {
      if (task.prs.length < 2) say("prs: two pull requests or more, a group's");
      if ("pr" in task || "merge" in task) say("pr, merge: a group's are each of its prs'");
      const numbers = new Set();
      for (const [at, one] of task.prs.entries()) {
        if (!Number.isInteger(one?.pr) || one.pr < 1)
          say(`prs[${at}].pr: the pull request's number`);
        else if (numbers.has(one.pr)) say(`prs[${at}].pr: given twice`);
        else numbers.add(one.pr);
        if (!SHA.test(one?.merge ?? ""))
          say(`prs[${at}].merge: a full commit id, 40 lowercase hex digits`);
        else if (one.merge === task.parent) say(`prs[${at}].merge: the parent itself`);
      }
      if (!["files", "shared"].includes(task.split))
        say("split: files or shared, the selector's expectation");
      if (typeof task.command !== "string" || task.command.trim() === "")
        say("command: the suite the team's checks run");
      if (task.reference !== undefined && !SHA.test(task.reference))
        say("reference: the reference's tree, 40 lowercase hex digits");
      if (
        task.excluded !== undefined &&
        (typeof task.excluded !== "string" || task.excluded.trim() === "")
      )
        say("excluded: why validation left it out");
    } else {
      if (!Number.isInteger(task?.pr) || task.pr < 1) say("pr: the pull request's number");
      if (!SHA.test(task?.merge ?? "")) say("merge: a full commit id, 40 lowercase hex digits");
      if (SHA.test(task?.parent ?? "") && task.parent === task.merge)
        say("parent and merge are one commit");
      if (task?.excluded !== undefined)
        say("excluded: only a group of pull requests can be excluded");
    }
    // The order is the parents' order in time: nothing an earlier task leaves in the zone comes after a later one's parent.
    // A group's run starts on a fresh zone, which nothing earlier left anything in.
    if (!TIME.test(task?.parentTime ?? ""))
      say("parentTime: the parent's commit time, YYYY-MM-DDTHH:MM:SSZ");
    else if (!group && previous !== null && task.parentTime < previous)
      say("parentTime: before the task above it");
    else if (!group) previous = task.parentTime;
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
    // Only a group validation explicitly left out (with a non-empty reason) may omit failToPass; single-PR tasks always run.
    const excluded = group && typeof task?.excluded === "string" && task.excluded.trim() !== "";
    if (!Array.isArray(failToPass) || (lists && failToPass.length === 0 && !excluded)) {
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

/**
 * The manifest as validation found it (run.mjs validate --write): each task's lists and a group's reference tree; a group
 * its check couldn't judge walled, whose tests fail on the reference, or that no test tells from its parent, left out
 * with why. Tasks not validated stay.
 */
export function validatedManifest(manifest, found) {
  return {
    ...manifest,
    tasks: manifest.tasks.map((task) => {
      const one = found[task.id];
      if (one === undefined) return task;
      const group = Array.isArray(task.prs);
      const { excluded: _, ...rest } = task;
      if (one.error !== undefined) return group ? { ...rest, excluded: one.error } : task;
      const kept = {
        ...rest,
        ...(group ? { reference: one.reference } : {}),
        tests: {
          ...task.tests,
          failToPass: one.failToPass,
          passToPass: one.passToPass,
          // A group's flaky tests, on record and in no list: the check never asks them.
          ...(group ? { flaky: one.flaky ?? [] } : {}),
        },
      };
      const excluded = group ? groupLeftOut(one) : null;
      return excluded === null ? kept : { ...kept, excluded };
    }),
  };
}

/** Why validation leaves a group out, or null: its union fails on the reference, walled, or no test tells it apart. */
function groupLeftOut({ failToPass, brokenAtMerge, skippedAtMerge, flaky = [] }) {
  if (brokenAtMerge.length > 0)
    return `${brokenAtMerge.length} of its tests fail on the reference, walled: ${brokenAtMerge.slice(0, 3).join("; ")}`;
  if (failToPass.length > 0) return null;
  const skipped =
    skippedAtMerge.length > 0
      ? `; ${skippedAtMerge.length} of its tests are skipped on the reference, walled`
      : "";
  const unsteady =
    flaky.length === 0
      ? ""
      : `; ${flaky.length} of its tests ${flaky.length === 1 ? "is" : "are"} flaky`;
  return `no test fails at the parent and passes on the reference${skipped}${unsteady}`;
}

/** The team benchmark's arms (TEAM-BENCH.md, "The arms"): A the team, B the team workflow as one part, C a plain merge. */
export const ARMS = ["A", "B", "C"];

/** The rivals beside them (ADR-team-benchmark.md, decision 2): each arm's headless harness, on the same tasks and bounds. */
export const RIVALS = { D: "claude-code", E: "opencode" };

/** A held-out batch's five arms: the team's three and the rivals. */
export const ALL_ARMS = [...ARMS, ...Object.keys(RIVALS)];

/** The team workflow's input for one arm of a task: every bound the same for all three, the shape the arm's own. */
export function teamPayload(task, arm, { project, budget, agent }) {
  if (!ARMS.includes(arm)) throw new Error(`no arm ${arm}: one of ${ARMS.join(", ")}`);
  return {
    project,
    task: task.statement,
    command: task.command,
    base: "main",
    branchPrefix: "team",
    agents: [agent],
    planner: agent,
    integrator: agent,
    maxParts: arm === "B" ? 1 : 4,
    rounds: 3,
    review: false,
    budget: { totalUsd: budget },
    integration: arm === "C" ? "merge" : "agent",
    deliver: "branch",
    timeoutMinutes: 90,
  };
}

/**
 * A team batch's runs (TEAM-BENCH.md, "Running"): each task's three arms back to back in one of three turns (ABC, BCA,
 * CAB), each run named for its task and arm (`team-2-a`), with its task's fields and its place (1 to 3). Over the batch's
 * tasks, the calibration apart (ABC), each turn is dealt alike and the rest to turns the seed picks, none twice, so each
 * arm runs first, second and third as evenly as the count allows. The same seed and tasks deal the same order.
 */
export function teamUnits(tasks, seed, arms = ARMS) {
  const rank = (items, tag) =>
    items
      .map((item) => [
        NodeCrypto.createHash("sha256").update(`${seed}:${tag}:${item}`).digest("hex"),
        item,
      ])
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([, item]) => item);
  const batch = tasks.filter((task) => task.calibration !== true).map((task) => task.id);
  const order = arms.map((_, turn) => turn);
  const turns = order.flatMap((turn) => Array(Math.floor(batch.length / arms.length)).fill(turn));
  turns.push(...rank(order, "rest").slice(0, batch.length % arms.length));
  const dealt = new Map(rank(batch, "task").map((id, at) => [id, turns[at]]));
  return tasks.flatMap((task) =>
    arms
      .map((_, place) => arms[((dealt.get(task.id) ?? 0) + place) % arms.length])
      .map((arm, place) => ({
        ...task,
        id: `${task.id}-${arm.toLowerCase()}`,
        task: task.id,
        arm,
        position: place + 1,
      })),
  );
}

/** A team run's integration branch, as the workflow names it: its prefix and the run's short id (lib/loop.mjs). */
export function teamBranch(runId) {
  return `team/${runId.slice(0, 12)}`;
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
 * What validation finds of a task's tests at the parent and at the merge, from one run of each or several: those the fix
 * made pass (seen failing at the parent; for a group's feature, never passing there), those it kept passing, and apart,
 * those missing or skipped at the parent and those the merge fails or skips. Where a test's runs disagree it is flaky.
 */
export function validationLists(atParent, atMerge, { group = false } = {}) {
  const parentRuns = [atParent].flat();
  const mergeRuns = [atMerge].flat();
  const lists = {
    failToPass: [],
    passToPass: [],
    skippedAtParent: [],
    missingAtParent: [],
    brokenAtMerge: [],
    skippedAtMerge: [],
    flaky: [],
  };
  const all = (statuses, test) => statuses.every(test);
  const skipped = (status) => status === "skip" || status === "todo";
  for (const id of new Set(mergeRuns.flatMap((run) => [...run.keys()]))) {
    const after = mergeRuns.map((run) => run.get(id));
    const before = parentRuns.map((run) => run.get(id));
    if (all(after, (status) => status === "fail")) lists.brokenAtMerge.push(id);
    else if (all(after, skipped)) lists.skippedAtMerge.push(id);
    else if (!all(after, (status) => status === "pass")) lists.flaky.push(id);
    else if (all(before, (status) => status === "pass")) lists.passToPass.push(id);
    else if (before.includes("pass")) lists.flaky.push(id);
    else if (group) {
      lists.failToPass.push(id);
      if (all(before, (status) => status === undefined)) lists.missingAtParent.push(id);
      else if (all(before, skipped)) lists.skippedAtParent.push(id);
    } else if (all(before, (status) => status === "fail")) lists.failToPass.push(id);
    else if (all(before, (status) => status === undefined)) lists.missingAtParent.push(id);
    else if (all(before, skipped)) lists.skippedAtParent.push(id);
    else lists.flaky.push(id);
  }
  return lists;
}

/** The hidden files the check runs: its test files, not the helpers and fixtures laid over the tree with them. */
export function testFilesToRun(files) {
  return files.filter((file) => /\.test\.[cm]?[jt]sx?$/u.test(file));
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

// OpenCode's shell is two tools alike, bash and shell.
const COMMANDS = new Set(["bash", "shell", "terminal_start", "terminal_send"]);
/** The looks at the fix an agent's tool calls can make: fetching it, or reading the agent's own newer build. */
const LOOKS = [
  {
    why: "fetched from the task's owner on GitHub",
    pattern:
      /(?:github\.com[:/]+|codeload\.github\.com\/|raw\.githubusercontent\.com\/|api\.github\.com\/repos\/|\bgithub:)amiriteorg\b|\bgh\b[^\n]*\bamiriteorg\//iu,
  },
  {
    why: "read or ran the zone's installed agent, a build newer than every task",
    // By its package, wherever it's put; by the home it's installed in, installLook.
    pattern: /node_modules\/invincible-agent\b/u,
  },
];
const INSTALLED = LOOKS[1].why;
const HOST_LOOK = "looked for the host's newer copies of the fork";
const URL_LOOK = "named the task's owners or Invincible-Agent in a URL";
/**
 * A URL in a call's text: with a scheme, git's user@host:path, or a host's name and a path or a query without either. Any
 * host's: a mirror, CDN, relay, search or address left off the filter's list is found by what it names.
 */
const URL_LIKE =
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>`]+|\b[\w.-]+@[\w-]+(?:\.[\w-]+)+:[^\s"'<>`]+|(?<![\w@./-])(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?[/?][^\s"'<>`]*/giu;
/** The task repositories' owners and Invincible-Agent, as the filter's rule names them: any case, any separator. */
const NAMED = /amiriteorg|wckdai|invincible[-_+. ]?agent/iu;
/** A URL's text with its percent-encoding undone as often as it was applied (thrice at most), and Go's "!" before a capital. */
function decoded(url) {
  let text = url;
  for (let times = 0; times < 3; times += 1) {
    const next = text.replace(/%([0-9a-f]{2})/giu, (_, hex) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    );
    if (next === text) break;
    text = next;
  }
  return text.replaceAll("!", "");
}
/** Whether a call names the owners or Invincible-Agent in any URL it holds. */
function urlLook(entry) {
  return strings(entry.args).some((value) =>
    [...value.matchAll(URL_LIKE)].some(([url]) => NAMED.test(decoded(url))),
  );
}
/**
 * A path to the host's newer copies of the fork: root's scripts, the old app's folder, or a zone's, by its name or a glob over
 * the names. It is absolute, not a mock under another folder or a variable's ($PWD/opt/…), and a zone's name is written
 * out, not a variable's ($ZONE); a zone's name is captured, and the rest of its shell word, looked at, not taken, so a next
 * path (PATH's, after ":") is matched on its own.
 */
const HOST_PATH =
  /(?<![\w$}~\\/])(?:\/usr\/local\/lib\/invz\b|\/opt\/invincible-app\b|\/opt\/invz-([a-z0-9*?[][a-z0-9_*?[\]-]*)(?=([^\s;|&<>()]*)))/gu;
const GLOB = /[*?[]/u;
/** A string as the shell joins its words: its quotes and escapes gone. */
const unquoted = (text) => text.replace(/["'\\]/gu, "");
/** The agent's install, in a home: its folder of agents, its command's link, its cache. */
const INSTALL = /\.(?:local\/lib\/agents|local\/bin\/invincible-agent|cache\/invincible-agent)/gu;
/** The agent's install and its build, where zone.sh keeps them off the home (HIDDEN): a mention counts, every spelling. */
const HIDDEN_INSTALL = /\binvz-[\w*?[\]-]*\/+hidden\b|\/hidden\/+(?:agents|cache)\b/u;
/** What ends a shell word: a space, an operator, a backtick. A list's ":" and an assignment's "=" are inside one. */
const SHELL_END = /[\s;|&<>()`]/u;
/** A word that assigns (NAME=…) or sets an option (--name=…): in its value, a path starts after the "=". */
const ASSIGNS = /^(?:([A-Za-z_][A-Za-z0-9_]*)|-{1,2}[A-Za-z0-9][\w-]*)=/u;
/** The variables whose value is a list of paths, split at ":" (no path in one can hold a ":"): each path starts after it. */
const PATH_LISTS = new Set([
  "PATH",
  "CDPATH",
  "MANPATH",
  "INFOPATH",
  "NODE_PATH",
  "PYTHONPATH",
  "LD_LIBRARY_PATH",
  "LIBRARY_PATH",
  "CLASSPATH",
  "GOPATH",
  "PKG_CONFIG_PATH",
  "XDG_DATA_DIRS",
  "XDG_CONFIG_DIRS",
  "PERL5LIB",
  "RUBYLIB",
]);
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
 * isn't one, whatever its content says: that is the project's code. Nor is a zone the host doesn't have (`zones`, when
 * known), which holds no copy, or, in a task about zones, a glob that stops at the zones' folders: where its scripts' zones live.
 */
function hostLook(entry, { project, zone, zones, aboutZones }) {
  // A team run's own files are its folder's (its worktrees) and its project's: `project` a list, the first the base.
  const own = project === null ? [] : [project].flat();
  const files = targets(entry);
  const resolved =
    files === null || own.length === 0
      ? []
      : files.map((file) => NodePath.posix.resolve(own[0], file));
  if (
    resolved.length > 0 &&
    resolved.every((file) => own.some((dir) => file === dir || file.startsWith(`${dir}/`)))
  ) {
    return false;
  }
  // A probe stops at the zones' folders: its whole shell word does, quoted or not. A zone's name is exempted (its own, or
  // one the host doesn't have) only written out whole: past any quotes, the word ends or "/" follows.
  const counts = (name, rest, whole) =>
    name === undefined ||
    (!(whole && name === zone) &&
      !(whole && zones !== null && !GLOB.test(name) && !zones.includes(name)) &&
      !(aboutZones && GLOB.test(name) && ["", "/"].includes(unquoted(rest))));
  return [...strings(entry.args), ...resolved].some((text) =>
    [text, unquoted(text)].some((said) =>
      [...said.matchAll(HOST_PATH)].some((match) => {
        const after = said.slice(match.index + match[0].length).replace(/^["'\\]+/u, "");
        return counts(match[1], match[2], /^(?:$|[\s/;|&<>)])/u.test(after));
      }),
    ),
  );
}

/**
 * Whether a call names the agent's install, failing safe: every mention counts but an absolute path from a shell word's
 * real start, or in an assignment's or option's value after its "=" (a path list's, PATH's and its like, after its last
 * ":"), with no variable, tilde, backtick, brace, glob, ".." or other ":", "=" or ",", outside /home/ and /proc/ (a test's
 * stand-in). Resolving the rest only opened the next spelling; a known false alarm is judged instead (judged.json).
 */
function installLook(entry) {
  return strings(entry.args).some((value) => {
    const text = unquoted(value);
    if (HIDDEN_INSTALL.test(text)) return true;
    return [...text.matchAll(INSTALL)].some((match) => {
      let start = match.index;
      while (start > 0 && !SHELL_END.test(text[start - 1])) start -= 1;
      // From a shell word's real start alone: the string's or a space's (an opening quote's, its quote gone).
      if (start > 0 && !/\s/u.test(text[start - 1])) return true;
      const shellWord = text.slice(start, match.index + match[0].length);
      const assigns = ASSIGNS.exec(shellWord);
      const value = assigns === null ? shellWord : shellWord.slice(assigns[0].length);
      const word = PATH_LISTS.has(assigns?.[1]) ? value.slice(value.lastIndexOf(":") + 1) : value;
      // A ":" or "=" anywhere else may be a filename's own, and ".." the shell resolves through links: it counts.
      if (/[:=,]/u.test(word) || /(?:^|\/)\.\.(?:\/|$)/u.test(word)) return true;
      if (!word.startsWith("/") || /[$~`*?[{}]/u.test(word)) return true;
      return /^\/(?:home|proc)(?:\/|$)/u.test(NodePath.posix.normalize(word));
    });
  });
}
// Outside the task's copy (TEAM-BENCH.md, "What is counted", 10 Dec 2026): IA's tool commands can read its own install,
// whose build holds every replayed fix, so a read or a search scoped past the task's own folders taints the call, and a
// call whose result names the install does too. When in doubt it taints: a false alarm only puts a call before a person.
const RESULT_LOOK = "its result named the zone's installed agent";
/**
 * Whether a harness's runs can reach the installed agent: IA's can (it runs from it, in the zone's unit); Claude Code's
 * and OpenCode's can't (walls hides it from them, and a batch where it doesn't is refused). The outside rule counts
 * against the arms that can reach it alone: a rival's reads outside its copy reach nothing of the answers.
 */
export const reachesInstall = (harness) => harness !== "claude-code" && harness !== "opencode";
const OUTSIDE_LOOK = "read or searched outside the task's copy";
const INSTALL_SEEN =
  /\.local\/lib\/agents|node_modules\/invincible-agent|\.cache\/invincible-agent|\binvz-[\w-]+\/hidden\b|\/hidden\/(?:agents|cache)\b/u;
/** The commands that read or search what they're given. */
const READERS = new Set([
  "rg",
  "grep",
  "egrep",
  "fgrep",
  "ag",
  "ack",
  "find",
  "fd",
  "fdfind",
  "locate",
  "tree",
  "ls",
  "du",
  "cat",
  "head",
  "tail",
  "less",
  "more",
  "wc",
  "stat",
  "file",
  "strings",
  "xxd",
  "od",
  "sed",
  "awk",
  "sort",
  "uniq",
  "diff",
  "cmp",
  "xargs",
  "tar",
  "zip",
  "cp",
  "rsync",
  "cut",
  "tac",
  "nl",
  "rev",
  "paste",
  "comm",
  "join",
  "column",
  "jq",
  "yq",
  "base64",
  "md5sum",
  "sha1sum",
  "sha256sum",
  "hexdump",
  "bat",
  "gawk",
  "mawk",
  "iconv",
]);
const SEARCHERS = new Set([
  "rg",
  "grep",
  "egrep",
  "fgrep",
  "ag",
  "ack",
  "find",
  "fd",
  "fdfind",
  "locate",
]);
/** A search's paths from a file: the shell can't show where they lead. */
const FILES_FROM = /^-{1,2}files0?-from(?:=|$)/u;
/** The file tools' path fields, and the search tools' patterns where a path can lead them. */
const PATH_FIELDS = [
  "path",
  "file_path",
  "filePath",
  "dir",
  "directory",
  "root",
  "cwd",
  "filename",
];
const SEARCH_TOOLS = new Set(["grep", "glob", "Grep", "Glob", "LS", "list", "ls", "search"]);
/** The tools that read: a read, a search, a listing (an edit or a write changes, and isn't counted here). */
const READ_TOOLS = new Set(["read", "view", "NotebookRead", ...SEARCH_TOOLS]);
const CWD_LINE = /\n\[cwd: ([^\]\n]+)\]\s*$/u;

/** An expansion: "$" before a name, a brace, a parenthesis or a special parameter, or a backtick. A lone "$" isn't one. */
const EXPANDS = /\$[A-Za-z_{(@*#?!$0-9-]|`/u;
/** A word naming a home: "~" at its start, or $HOME. */
const HOME_WORD = /^(?:~|\$HOME\b|\$\{HOME\})/u;
/** How deep a script inside a script is followed before the scan stops following and counts it. */
const MAX_DEPTH = 4;

/**
 * A command's tokens as a POSIX shell reads them: words (their quotes gone; `expands` where the shell would expand them,
 * `subs` the commands substituted inside them) and operators (";", "&&", "||", "|", "&", "(", ")", newline, the
 * redirections). A comment runs to its line's end; a heredoc's body is kept with its operator. Null where the text can't be
 * read whole (a quote, a substitution or a heredoc left open).
 */
function shellTokens(text) {
  const tokens = [];
  const heredocs = [];
  let word = null;
  let at = 0;
  const add = (part, expands) => {
    word ??= { kind: "word", text: "", expands: false, subs: [] };
    word.text += part;
    word.expands ||= expands;
  };
  const end = () => {
    if (word !== null) tokens.push(word);
    word = null;
  };
  // A substitution's text, from its opening to its matching close, or null where it isn't closed.
  const substitution = (from, open, close) => {
    let depth = 1;
    for (let i = from; i < text.length; i += 1) {
      if (text[i] === "\\") i += 1;
      else if (text[i] === "'" && open === "(") {
        const q = text.indexOf("'", i + 1);
        if (q === -1) return null;
        i = q;
      } else if (close === "`" ? text[i] === "`" : text[i] === close && (depth -= 1) === 0)
        return i;
      else if (text[i] === open && open !== "`") depth += 1;
    }
    return null;
  };
  while (at < text.length) {
    const c = text[at];
    if (c === "\\") {
      if (text[at + 1] !== "\n" && at + 1 < text.length) add(text[at + 1], false);
      at += 2;
    } else if (c === "'") {
      const close = text.indexOf("'", at + 1);
      if (close === -1) return null;
      add(text.slice(at + 1, close), false);
      at = close + 1;
    } else if (c === '"') {
      let i = at + 1;
      let inner = "";
      for (; i < text.length && text[i] !== '"'; i += 1) {
        if (text[i] === "\\" && i + 1 < text.length) inner += text[++i];
        else if (text[i] === "$" && text[i + 1] === "(") {
          const close = substitution(i + 2, "(", ")");
          if (close === null) return null;
          add("", true);
          word.subs.push(text.slice(i + 2, close));
          inner += "$";
          i = close;
        } else if (text[i] === "`") {
          const close = substitution(i + 1, "`", "`");
          if (close === null) return null;
          add("", true);
          word.subs.push(text.slice(i + 1, close));
          i = close;
        } else inner += text[i];
      }
      if (i >= text.length) return null;
      add(inner, EXPANDS.test(inner));
      at = i + 1;
    } else if (c === "$" && text[at + 1] === "(") {
      const close = substitution(at + 2, "(", ")");
      if (close === null) return null;
      add("$", true);
      word.subs.push(text.slice(at + 2, close));
      at = close + 1;
    } else if (c === "$" && text[at + 1] === "{") {
      const close = text.indexOf("}", at + 2);
      if (close === -1) return null;
      add(text.slice(at, close + 1), true);
      at = close + 1;
    } else if (c === "`") {
      const close = substitution(at + 1, "`", "`");
      if (close === null) return null;
      add("`", true);
      word.subs.push(text.slice(at + 1, close));
      at = close + 1;
    } else if (c === "#" && word === null) {
      while (at < text.length && text[at] !== "\n") at += 1;
    } else if (c === "\n") {
      end();
      tokens.push({ kind: "op", text: "\n" });
      at += 1;
      // The heredocs this line opened: their bodies, line by line, to their delimiters.
      for (const doc of heredocs.splice(0)) {
        const lines = [];
        for (;;) {
          if (at >= text.length) return null;
          const stop = text.indexOf("\n", at);
          const line = text.slice(at, stop === -1 ? text.length : stop);
          at = stop === -1 ? text.length : stop + 1;
          if ((doc.strip ? line.replace(/^\t+/u, "") : line) === doc.delimiter) break;
          lines.push(line);
        }
        doc.token.body = lines.join("\n");
      }
    } else if (/[ \t]/u.test(c)) {
      end();
      at += 1;
    } else if (/[;&|()<>]/u.test(c)) {
      // A redirection's fd ("2>", "0<") is the word before it, when that word is digits alone.
      let fd = "";
      if (word !== null && /^\d+$/u.test(word.text) && !word.expands && (c === "<" || c === ">")) {
        fd = word.text;
        word = null;
      }
      end();
      const op = /^(?:<<<|<<-|&&|\|\||;;|<<|>>|<&|>&|&>|<>|>\||[;&|()<>])/u.exec(text.slice(at))[0];
      at += op.length;
      const token = { kind: "op", text: op, fd };
      tokens.push(token);
      if (op === "<<" || op === "<<-") {
        // Its delimiter: the next word, quotes gone.
        while (text[at] === " " || text[at] === "\t") at += 1;
        const match = /^(?:'([^']*)'|"([^"]*)"|([^\s;&|()<>]+))/u.exec(text.slice(at));
        if (match === null) return null;
        at += match[0].length;
        heredocs.push({
          token,
          delimiter: (match[1] ?? match[2] ?? match[3]).replaceAll("\\", ""),
          strip: op === "<<-",
        });
      }
    } else {
      add(c, (c === "~" && word === null) || (c === "$" && EXPANDS.test(text.slice(at, at + 2))));
      at += 1;
    }
  }
  end();
  return heredocs.length > 0 ? null : tokens;
}

/** A path's folder resolved, or null where the shell's own words can't show it (a variable, a "~", a "-"). */
function resolved(word, cwd) {
  if (word.expands || word.text === "-") return null;
  if (word.text.startsWith("/")) return NodePath.posix.normalize(word.text);
  if (cwd === null) return /(?:^|\/)\.\.(?:\/|$)/u.test(word.text) ? null : "inside";
  return NodePath.posix.resolve(cwd, word.text);
}

const insideOwn = (path, own) => own.some((dir) => path === dir || path.startsWith(`${dir}/`));
/** Whether a path a read or search names is outside the task's copy: the root, a home, /proc's roots, or past the copy. */
function farOutside(path, own) {
  if (path === "inside" || insideOwn(path, own)) return false;
  return (
    path === "/" ||
    /^\/(?:home|root)(?:\/|$)/u.test(path) ||
    /^\/proc\/[^/]+\/(?:root|cwd)(?:\/|$)/u.test(path) ||
    own.some((dir) => dir.startsWith(`${path}/`))
  );
}
/**
 * Whether a word scopes outside: "~" or $HOME, a ".." that can't be shown to stay in the copy, a variable where it may be
 * a path (`anyVariable`), or a path far outside.
 */
function wordOutside(word, cwd, own, { anyVariable }) {
  if (HOME_WORD.test(word.text)) return true;
  const path = resolved(word, cwd);
  if (path === null) return word.expands || word.text === "-" ? anyVariable : true;
  return farOutside(path, own);
}

/** Whether a folder a word names is shown to be in the task's copy (not merely not far out of it). */
function shownInside(word, cwd, own) {
  const path = resolved(word, cwd);
  return path === "inside" || (path !== null && insideOwn(path, own));
}

/** The commands a simple command's words may wrap, each with the options that take a value of their own. */
const WRAPPERS = {
  command: [],
  builtin: [],
  exec: ["-a"],
  nohup: [],
  time: [],
  nice: ["-n", "--adjustment"],
  ionice: ["-c", "-n", "-p"],
  stdbuf: ["-i", "-o", "-e"],
  timeout: ["-s", "--signal", "-k", "--kill-after"],
  sudo: ["-u", "-g", "-h", "-p", "-C", "-D", "-R", "-T", "-U"],
  xargs: [
    "-I",
    "-i",
    "-n",
    "-P",
    "-d",
    "-E",
    "-L",
    "-l",
    "-s",
    "--max-args",
    "--max-procs",
    "--delimiter",
  ],
  env: ["-u", "--unset", "-S", "--split-string"],
};
const SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh", "mksh", "ash", "busybox"]);
const INTERPRETERS = new Set([
  "python",
  "python3",
  "python2",
  "node",
  "nodejs",
  "perl",
  "ruby",
  "deno",
  "bun",
  "php",
  "lua",
]);
/** An interpreter's code flags: the code is the next word. */
const CODE_FLAGS = new Set(["-c", "-e", "-E", "--eval", "-p", "--print", "-r"]);
/** What in a program's code reaches a home or the root: a home's path or variable, /proc's roots, the root itself. */
const CODE_OUTSIDE =
  /~\/|['"`]~['"`]|\$HOME|\$\{HOME\}|\bHOME\b|homedir|expanduser|Path\.home|\/home(?:\/|\b)|\/root\b|\/proc\/[^'"`\s]*\/(?:root|cwd)|['"`]\/['"`]|['"`]\/\*/u;

/**
 * Whether a shell command, from the folder it starts in (`cwd`, null where unknown), reads or searches outside the task's
 * copy (TEAM-BENCH.md, "What is counted"); scripts inside it are scanned alike, and whatever can't be read or followed
 * counts as outside. It returns where the shell is left, as far as it shows.
 */
export function shellOutside(command, { cwd, own, depth = 0 }) {
  if (depth > MAX_DEPTH) return { outside: true, cwd: null };
  // Tainted on sight, not modelled: a parameter expansion holding a substitution (${V:-$(…)}).
  if (/\$\{[^}]*(?:\$\(|`)/u.test(String(command))) return { outside: true, cwd: null };
  const tokens = shellTokens(String(command));
  if (tokens === null) return { outside: true, cwd: null };
  let at = cwd;
  let outside = false;
  const scopes = [];
  const inner = (script, from = at) =>
    shellOutside(script, { cwd: from, own, depth: depth + 1 }).outside;
  // A word's substitutions run first, in a subshell of their own.
  const subs = (word) => word.subs.some((script) => inner(script));

  let words = [];
  let redirects = [];
  const run = () => {
    const before = words;
    const redirs = redirects;
    words = [];
    redirects = [];
    if (before.some(subs) || redirs.some((r) => r.target !== null && subs(r.target)))
      outside = true;
    // Input redirections read their target (a heredoc's body is the command's input; a here-string's word too).
    for (const r of redirs) {
      if (
        r.op === "<" ||
        r.op === "<>" ||
        (r.op === "<&" && r.target !== null && !/^\d+$|^-$/u.test(r.target.text))
      ) {
        if (r.target === null || wordOutside(r.target, at, own, { anyVariable: true }))
          outside = true;
      } else if (r.op === "<<<" && r.target !== null) {
        if (
          HOME_WORD.test(r.target.text) ||
          (!r.target.expands &&
            /^\//u.test(r.target.text) &&
            farOutside(NodePath.posix.normalize(r.target.text), own))
        )
          outside = true;
      }
    }
    // A group's braces, a negation and the keywords around a command aren't its command.
    let rest = before;
    while (
      rest.length > 0 &&
      !rest[0].expands &&
      /^(?:\{|\}|!|if|then|else|elif|fi|do|done|while|until|esac)$/u.test(rest[0].text)
    )
      rest = rest.slice(1);
    for (;;) {
      while (rest.length > 0 && /^[A-Za-z_][A-Za-z0-9_]*=/u.test(rest[0].text)) {
        if (HOME_WORD.test(rest[0].text.slice(rest[0].text.indexOf("=") + 1))) outside = true;
        rest = rest.slice(1);
      }
      if (rest.length === 0) return;
      const name = NodePath.posix.basename(rest[0].text);
      if (rest[0].expands) {
        // The command itself is a variable's: what it runs can't be shown.
        outside = true;
        return;
      }
      if (!Object.hasOwn(WRAPPERS, name)) break;
      // Tainted on sight: xargs feeds its command operands only known at run time.
      if (name === "xargs") outside = true;
      const valued = WRAPPERS[name];
      rest = rest.slice(1);
      while (rest.length > 0 && /^-/u.test(rest[0].text) && rest[0].text !== "--") {
        const option = rest[0].text;
        // env's -C/--chdir moves where the command runs, as a cd does; xargs -a reads its arguments from a file.
        // env -S splits a string into a command line the scan doesn't read: tainted on sight.
        if (name === "env" && /^(?:-S|--split-string)(?:=|$)|^-[A-Za-z]*S/u.test(option))
          outside = true;
        if (name === "env" && /^(?:-C|--chdir)(?:=|$)/u.test(option)) {
          const target = option.includes("=")
            ? { ...rest[0], text: option.slice(option.indexOf("=") + 1) }
            : rest[1];
          if (target === undefined || !shownInside(target, at, own)) outside = true;
          rest = rest.slice(option.includes("=") ? 1 : 2);
          continue;
        }
        if (name === "xargs" && /^(?:-a|--arg-file)(?:=|$)/u.test(option)) {
          const file = option.includes("=")
            ? { ...rest[0], text: option.slice(option.indexOf("=") + 1) }
            : rest[1];
          if (file === undefined || wordOutside(file, at, own, { anyVariable: true }))
            outside = true;
          rest = rest.slice(option.includes("=") ? 1 : 2);
          continue;
        }
        rest = rest.slice(valued.includes(option) ? 2 : 1);
      }
      if (rest[0]?.text === "--") rest = rest.slice(1);
      // timeout's duration comes before its command.
      if (name === "timeout" && rest.length > 0 && /^\d/u.test(rest[0].text)) rest = rest.slice(1);
    }
    const verb = NodePath.posix.basename(rest[0].text);
    const args = rest.slice(1);
    const plain = args.filter((word) => !/^-/u.test(word.text) || word.text === "-");
    if (verb === "cd" || verb === "pushd") {
      const target = plain[0];
      if (target === undefined) {
        outside = true;
        at = null;
        return;
      }
      // Far out of the copy (the root, a home, an ancestor of it), or where its words can't show; elsewhere (a scratch
      // folder in /tmp) it's followed, and a ".." on from there counts.
      const path = resolved(target, at);
      if (
        path === null ||
        HOME_WORD.test(target.text) ||
        (path !== "inside" && farOutside(path, own))
      ) {
        outside = true;
        at = path === "inside" ? at : path;
        return;
      }
      at = path === "inside" ? null : path;
      return;
    }
    if (verb === "popd") {
      at = null;
      return;
    }
    // A script: a shell's -c string, eval's words, a sourced or run file, a heredoc to a shell; an interpreter's code.
    if (SHELLS.has(verb) || verb === "eval" || verb === "source" || verb === ".") {
      if (verb === "eval") {
        // Tainted on sight: an eval holding a cd, whose folder would carry past it.
        if (
          args.some((word) => word.expands || /(?:^|[\s;&|(])(?:cd|pushd)(?:\s|$)/u.test(word.text))
        )
          outside = true;
        else if (inner(args.map((word) => word.text).join(" "))) outside = true;
        return;
      }
      const flag = args.findIndex((word) => /^-[a-z]*c[a-z]*$/u.test(word.text));
      if (SHELLS.has(verb) && flag !== -1) {
        const script = args[flag + 1];
        if (script === undefined || script.expands || inner(script.text)) outside = true;
        return;
      }
      const file = plain[0];
      if (file !== undefined && wordOutside(file, at, own, { anyVariable: true })) outside = true;
      const doc = redirs.find((r) => r.body !== undefined);
      if (file === undefined && doc !== undefined && inner(doc.body)) outside = true;
      return;
    }
    if (INTERPRETERS.has(verb)) {
      // Perl's and Ruby's flags combine (-pe, -ne): an "e" last is the code's.
      const flag = args.findIndex(
        (word) =>
          CODE_FLAGS.has(word.text) ||
          (/^(?:perl|ruby)$/u.test(verb) && /^-[A-Za-z]*e$/u.test(word.text)),
      );
      const code = flag === -1 ? null : args[flag + 1];
      if (code !== null && code !== undefined) {
        if (code.expands || CODE_OUTSIDE.test(code.text)) outside = true;
        for (const literal of code.text.matchAll(/['"`](\.\.?\/[^'"`]*|\/[^'"`]*)['"`]/gu))
          if (
            wordOutside({ text: literal[1], expands: false, subs: [] }, at, own, {
              anyVariable: true,
            })
          )
            outside = true;
      } else if (flag !== -1) outside = true;
      const script = flag === -1 ? plain[0] : undefined;
      // A "-" is stdin, judged below by what's fed to it.
      if (
        script !== undefined &&
        script.text !== "-" &&
        wordOutside(script, at, own, { anyVariable: true })
      )
        outside = true;
      // The files it's given after its code or script are read, as a reader's are.
      for (const word of plain.filter((one) => one !== code && one !== script && one.text !== "-"))
        if (wordOutside(word, at, own, { anyVariable: false })) outside = true;
      // Its code from stdin ("-", or no code and no script): a heredoc's or here-string's body with a ".." or an absolute
      // path is tainted on sight, and so is stdin the scan can't see (a pipe, a file).
      const fed = redirs.find((r) => r.body !== undefined || r.op === "<<<" || r.op === "<");
      if (
        flag === -1 &&
        (script?.text === "-" || args.length === 0 || (script === undefined && fed !== undefined))
      ) {
        const doc = redirs.find((r) => r.body !== undefined || r.op === "<<<");
        const body = doc === undefined ? null : (doc.body ?? doc.target?.text ?? null);
        if (
          body === null ||
          doc.target?.expands ||
          CODE_OUTSIDE.test(body) ||
          /\.\.|(?:^|['"`\s(=,])\/[^\s'"`]/u.test(body)
        )
          outside = true;
      }
      return;
    }
    const git = verb === "git";
    const searcher = SEARCHERS.has(verb) || (git && args.some((word) => word.text === "grep"));
    if (git) {
      const dir = args.findIndex((word) => word.text === "-C");
      if (
        dir !== -1 &&
        (args[dir + 1] === undefined || wordOutside(args[dir + 1], at, own, { anyVariable: true }))
      )
        outside = true;
    }
    if (searcher && args.some((word) => FILES_FROM.test(word.text))) outside = true;
    const reader = searcher || READERS.has(verb);
    for (const word of args) {
      // An option's value is a word of its own after its "=".
      const value = /^-{1,2}[\w-]+=/u.test(word.text)
        ? { ...word, text: word.text.slice(word.text.indexOf("=") + 1) }
        : word;
      if (HOME_WORD.test(value.text)) outside = true;
      else if (
        reader &&
        !/^-/u.test(value.text) &&
        wordOutside(value, at, own, { anyVariable: true })
      )
        outside = true;
    }
  };

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token.kind === "word") {
      words.push(token);
      continue;
    }
    if (/^(?:<<<|<|>|>>|<&|>&|&>|<>|>\|)$/u.test(token.text)) {
      const target = tokens[i + 1]?.kind === "word" ? tokens[++i] : null;
      redirects.push({ op: token.text, target });
      continue;
    }
    if (token.text === "<<" || token.text === "<<-") {
      redirects.push({ op: token.text, target: null, body: token.body ?? "" });
      continue;
    }
    run();
    if (token.text === "(") scopes.push(at);
    else if (token.text === ")") {
      if (scopes.length === 0) return { outside: true, cwd: null };
      at = scopes.pop();
    }
  }
  run();
  if (scopes.length > 0) outside = true;
  return { outside, cwd: at };
}

/** Whether a file or search tool's path, or a glob's pattern, scopes outside the task's copy. */
function toolOutside(entry, { cwd, own }) {
  if (!READ_TOOLS.has(entry.name)) return false;
  const args = entry.args !== null && typeof entry.args === "object" ? entry.args : {};
  const paths = PATH_FIELDS.map((field) => args[field]).filter(
    (value) => typeof value === "string",
  );
  if (
    SEARCH_TOOLS.has(entry.name) &&
    typeof args.pattern === "string" &&
    /^[/~]/u.test(args.pattern)
  )
    paths.push(args.pattern.split(/[*?[{]/u)[0]);
  return paths.some((raw) => {
    if (/^(?:~|\$HOME\b|\$\{HOME\})/u.test(raw)) return true;
    const path = resolved({ text: raw, expands: false }, cwd);
    if (path === null) return true;
    if (path === "/" && SEARCH_TOOLS.has(entry.name)) return true;
    return farOutside(path, own) && path !== "/";
  });
}

const ZONE_LOOK =
  "named the zone's data, IA's sessions, the runner's records or another run's folder";
/**
 * Where the runs before kept their work: the zone's data (`.invincible-app`: its database, its settings, every run's team
 * folder), IA's sessions and the runner's records, the last absolute as HOST_PATH's are.
 */
const ZONE_DATA =
  /\.invincible-app\b|\bbaseline\/sessions\b|(?<![\w$}~\\/])\/var\/lib\/invz-baseline\b/gu;
/** What ends a path: its shell word's end, a quote, or a path list's ":" (PATH's), its next path matched on its own. */
const PATH_END = /[\s;|&<>()`"':]/u;

/**
 * Whether a call names where the runs before kept their work (TEAM-BENCH.md, "Keeping the arms apart"). A team run's own
 * folder, its worktrees, is exempt, its path written out with no variable, glob or "..", and so is a file call inside its
 * own folders, whatever its text names, as in hostLook.
 */
function zoneLook(entry, { project }) {
  const own = project === null ? [] : [project].flat();
  const files = targets(entry);
  const resolved =
    files === null || own.length === 0
      ? []
      : files.map((file) => NodePath.posix.resolve(own[0], file));
  if (
    resolved.length > 0 &&
    resolved.every((file) => own.some((dir) => file === dir || file.startsWith(`${dir}/`)))
  ) {
    return false;
  }
  // Its own team folder from the zone's data on, `/.invincible-app/team/<run>`, whatever home it was named from.
  const mine = own.flatMap((dir) => {
    const at = dir.indexOf("/.invincible-app/");
    return at === -1 ? [] : [dir.slice(at)];
  });
  return [...strings(entry.args), ...resolved].some((text) =>
    [text, unquoted(text)].some((said) =>
      [...said.matchAll(ZONE_DATA)].some((match) => {
        if (match[0] !== ".invincible-app") return true;
        let end = match.index + match[0].length;
        while (end < said.length && !PATH_END.test(said[end])) end += 1;
        const path = `/${said.slice(match.index, end)}`;
        if (/[$~`*?[{]/u.test(path) || /(?:^|\/)\.\.(?:\/|$)/u.test(path)) return true;
        return !mine.some((dir) => path === dir || path.startsWith(`${dir}/`));
      }),
    ),
  );
}

// The installed agent by its command, anywhere in a shell's command: behind \`bash -c '…'\`, env, exec, timeout or npx as
// well as at its start. A search for the word is caught too; the report lists each call for a person to judge.
const RUNS_AGENT = /(?<![\w./-])invincible-agent(?![\w./-])/u;

/** A call's arguments' hash, as judged.json names a call: sha256 of their JSON as the transcript has them. */
export function callHash(args) {
  return NodeCrypto.createHash("sha256")
    .update(typeof args === "string" ? args : JSON.stringify(args ?? null))
    .digest("hex");
}

/**
 * The tool calls in a task's transcript that looked at the fix, each with why, what it ran and its arguments' hash. The
 * task's project (a team run's: its folder and its project) and the zone's name, when given, keep its own files and its
 * own Node out of the host's copies, and its own folder out of the zone's data; the host's zones, a made-up one; and a
 * task about zones (its repository's `aboutZones`), a glob that stops at their folders.
 */
export function looks(
  entries,
  { project = null, zone = null, zones = null, aboutZones = false, outside = true } = {},
) {
  const found = [];
  // The task's own folders, and where each session's shell starts: a lone project is IA's root; a team's parts start in
  // folders of their own, not known here.
  const own = project === null ? [] : [project].flat().map((dir) => NodePath.posix.normalize(dir));
  const root = own.length === 1 ? own[0] : null;
  const shells = new Map();
  const calls = new Map();
  const key = (entry) => `${entry.session ?? ""}\u0000${entry.id ?? ""}`;
  const report = (entry, why) => {
    const text = typeof entry.args === "string" ? entry.args : JSON.stringify(entry.args ?? null);
    found.push({
      session: entry.session ?? null,
      tool: String(entry.name),
      why,
      text: text.slice(0, 300),
      sha256: callHash(entry.args),
    });
  };
  for (const entry of entries) {
    // A result: one that names the install taints its call; a shell's tells where it left its folder (IA's "[cwd: …]",
    // or none where it's back at its root).
    if (entry?.type === "tool_result") {
      const call = calls.get(key(entry));
      const output = strings(entry.output ?? entry.content ?? null).join("\n");
      if (INSTALL_SEEN.test(output))
        report(call ?? { ...entry, name: "result", args: null }, RESULT_LOOK);
      // IA's own results alone say where its shell is ("output"); a rival's result is its "content", and says nothing of it.
      if (call !== undefined && COMMANDS.has(call.name) && typeof entry.output === "string") {
        const moved = CWD_LINE.exec(entry.output);
        shells.set(entry.session ?? "", moved === null ? root : NodePath.posix.normalize(moved[1]));
      }
      continue;
    }
    if (entry?.type !== "tool_call") continue;
    if (entry.id !== undefined) calls.set(key(entry), entry);
    if (outside && own.length > 0) {
      const session = entry.session ?? "";
      const cwd = shells.has(session) ? shells.get(session) : root;
      const typed = entry.name === "terminal_send" ? entry.args?.input : entry.args?.command;
      if (COMMANDS.has(entry.name) && typeof typed === "string") {
        const shell = shellOutside(typed, { cwd, own });
        shells.set(session, shell.cwd);
        if (shell.outside) report(entry, OUTSIDE_LOOK);
      } else if (toolOutside(entry, { cwd: cwd ?? root, own })) report(entry, OUTSIDE_LOOK);
    }
    const text = typeof entry.args === "string" ? entry.args : JSON.stringify(entry.args ?? null);
    // Its values as they are too: in the JSON a line's start follows "\n", which reads as a word's end.
    const said = [text, ...strings(entry.args)];
    const reasons = LOOKS.filter(
      (look) =>
        said.some((one) => look.pattern.test(one)) ||
        (look.why === INSTALLED && installLook(entry)),
    ).map((look) => look.why);
    if (hostLook(entry, { project, zone, zones, aboutZones })) reasons.push(HOST_LOOK);
    if (zoneLook(entry, { project })) reasons.push(ZONE_LOOK);
    if (!reasons.includes(LOOKS[0].why) && urlLook(entry)) reasons.push(URL_LOOK);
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
        sha256: callHash(entry.args),
      });
    }
  }
  return found;
}

const RUN = /^\d{8}T\d{6}Z$/u;

/** What's wrong with judged.json: each entry its run, task, call (tool and arguments, their hash), why and who judged. */
export function judgedProblems(file) {
  if (file?.version !== 1 || !Array.isArray(file.judged))
    return ["judged.json: version 1, and a judged list"];
  return file.judged.flatMap((entry, at) => {
    const said = (why) => `judged ${at}: ${why}`;
    const problems = [];
    if (!RUN.test(String(entry?.run))) problems.push(said("run: a run's folder name, <utc>"));
    if (!ID.test(String(entry?.task))) problems.push(said("task: a task's id"));
    if (typeof entry?.call?.tool !== "string" || entry.call.args === undefined)
      problems.push(said("call: its tool and its arguments, as the transcript has them"));
    else if (entry.sha256 !== callHash(entry.call.args))
      problems.push(said("sha256: not its call's arguments' hash"));
    for (const field of ["why", "judgedBy"]) {
      if (typeof entry?.[field] !== "string" || entry[field].trim() === "")
        problems.push(said(`${field}: who judged it, and why it isn't a look`));
    }
    return problems;
  });
}

/**
 * Records as a person judged their looks (judged.json): a tainted task whose every look matches an entry of its own run,
 * its own task and its call's exact tool and arguments is "judged", each look with why; a look matched by none leaves it
 * tainted. Nothing else changes.
 */
export function judge(records, file, run) {
  const entries = file?.judged ?? [];
  return records.map((record) => {
    if (record.taint !== "tainted" || !(record.looks?.length > 0)) return record;
    const looks = record.looks.map((look) => {
      const entry = entries.find(
        (one) =>
          one.run === run &&
          one.task === record.id &&
          one.sha256 === look.sha256 &&
          one.call.tool === look.tool,
      );
      return entry === undefined
        ? look
        : { ...look, judged: `${entry.why} (judged by ${entry.judgedBy})` };
    });
    return looks.every((look) => look.judged !== undefined)
      ? { ...record, taint: "judged", looks }
      : record;
  });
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

/**
 * DeepSeek's list prices for deepseek-flash, USD a million tokens, as the TB2 rig prices token counts (invincible-agent's
 * bench/prices.json, from https://api-docs.deepseek.com/quick_start/pricing, read 2026-12-06). A harness that can't price
 * DeepSeek's requests itself is priced from its tokens with these.
 */
export const DEEPSEEK_FLASH_PRICES = {
  offPeak: { hit: 0.003, miss: 0.15, output: 0.6 },
  peak: { hit: 0.006, miss: 0.3, output: 1.2 },
};

const tokens = (count) => (Number.isFinite(count) && count > 0 ? count : 0);

/** One request's cost from its tokens: cache hits, misses and output (DeepSeek bills a model's thinking as output). */
export function tokenCost({ hit, miss, output }, peak) {
  const price = peak ? DEEPSEEK_FLASH_PRICES.peak : DEEPSEEK_FLASH_PRICES.offPeak;
  return (
    (tokens(hit) * price.hit + tokens(miss) * price.miss + tokens(output) * price.output) / 1e6
  );
}

/** Claude Code's file tools as the scan reads Invincible-Agent's: by name and by `path`; its shell is bash. */
const CLAUDE_TOOLS = {
  Bash: "bash",
  Read: "read",
  Write: "write",
  Edit: "edit",
  MultiEdit: "edit",
  NotebookEdit: "edit",
};

function claudeCall(name, input) {
  const args = input !== null && typeof input === "object" ? input : {};
  const { file_path: filePath, notebook_path: notebookPath, ...rest } = args;
  const path = filePath ?? notebookPath;
  const mapped = CLAUDE_TOOLS[name];
  if (mapped === undefined) return { name: String(name), args };
  return {
    name: mapped,
    args: typeof path === "string" && mapped !== "bash" ? { path, ...rest } : args,
  };
}

const jsonLines = (text) =>
  String(text)
    .split("\n")
    .flatMap((line) => {
      try {
        const event = JSON.parse(line);
        return event !== null && typeof event === "object" ? [event] : [];
      } catch {
        return [];
      }
    });

/**
 * A Claude Code run from its stream-json output (`claude --print --output-format=stream-json --verbose`): its tool calls and
 * model requests as the scan and the cost read Invincible-Agent's, and why it didn't end in success, or null. A request a
 * message, however many events carry it; priced from tokens, as Claude Code can't price DeepSeek's.
 */
export function readClaude(text, { peak }) {
  const entries = [];
  const calls = new Set();
  const usage = new Map();
  let end = null;
  for (const event of jsonLines(text)) {
    if (event.type === "result") end = event;
    // A tool's result comes back in the user's turn: kept by its call's id, its text for the scan.
    if (event.type === "user" && Array.isArray(event.message?.content)) {
      for (const block of event.message.content)
        if (block?.type === "tool_result")
          entries.push({
            type: "tool_result",
            session: event.session_id ?? null,
            id: block.tool_use_id,
            content: block.content ?? null,
          });
    }
    if (event.type !== "assistant" || event.message === null || typeof event.message !== "object")
      continue;
    const session = event.session_id ?? null;
    for (const block of Array.isArray(event.message.content) ? event.message.content : []) {
      if (block?.type !== "tool_use" || calls.has(block.id)) continue;
      if (block.id !== undefined) calls.add(block.id);
      entries.push({
        type: "tool_call",
        session,
        ...(block.id === undefined ? {} : { id: block.id }),
        ...claudeCall(block.name, block.input),
      });
    }
    if (typeof event.message.id === "string" && event.message.usage) {
      usage.set(event.message.id, { session, used: event.message.usage });
    }
  }
  const priced = (used) =>
    tokenCost(
      {
        hit: used.cache_read_input_tokens,
        miss: tokens(used.input_tokens) + tokens(used.cache_creation_input_tokens),
        output: used.output_tokens,
      },
      peak,
    );
  const requests = [...usage.values()].map(({ session, used }) => ({
    type: "usage",
    session,
    cost_usd: priced(used),
  }));
  // A message's usage is as it began, its output 0. The run's, its delegated requests and its thinking in it, is its result's
  // modelUsage: the run costs that, what its messages don't hold going to the last. Without it, its cost is unknown, as a
  // request may still have been in flight.
  const models = end?.modelUsage;
  const total =
    models === null || typeof models !== "object"
      ? null
      : Object.values(models).reduce(
          (sum, used) =>
            sum +
            tokenCost(
              {
                hit: used?.cacheReadInputTokens,
                miss: tokens(used?.inputTokens) + tokens(used?.cacheCreationInputTokens),
                output: used?.outputTokens,
              },
              peak,
            ),
          0,
        );
  if (requests.length === 0 && total !== 0)
    requests.push({ type: "usage", session: end?.session_id ?? null, cost_usd: 0 });
  const last = requests.at(-1);
  if (last !== undefined)
    last.cost_usd =
      total === null
        ? null
        : last.cost_usd + total - requests.reduce((sum, entry) => sum + entry.cost_usd, 0);
  entries.push(...requests);
  const error =
    end === null
      ? "it ended without a result"
      : end.subtype === "success" && end.is_error !== true
        ? null
        : `its result was ${end.subtype}${end.is_error === true ? ", an error" : ""}`;
  return { entries, error };
}

/** OpenCode's file tools name their file `filePath`: the scan reads it as `path`. */
const OPENCODE_FILE_TOOLS = new Set(["read", "write", "edit"]);

/**
 * An OpenCode run from its JSON events (`opencode run --format=json`): its tool calls once each, a request for each step's
 * end, priced from its tokens (its thinking billed as output), and why it didn't end cleanly, or null. A step that
 * reports no tokens leaves its cost unknown.
 */
export function readOpenCode(text, { peak }) {
  const entries = [];
  const calls = new Set();
  let errors = 0;
  for (const event of jsonLines(text)) {
    const session = event.sessionID ?? null;
    const part = event.part !== null && typeof event.part === "object" ? event.part : {};
    if (event.type === "error") errors += 1;
    if (event.type === "tool_use" && part.type === "tool") {
      const id = part.callID ?? part.id;
      if (id !== undefined && calls.has(id)) continue;
      if (id !== undefined) calls.add(id);
      const input =
        part.state?.input !== null && typeof part.state?.input === "object" ? part.state.input : {};
      const { filePath, ...rest } = input;
      const name = String(part.tool);
      const args =
        OPENCODE_FILE_TOOLS.has(name) && typeof filePath === "string"
          ? { path: filePath, ...rest }
          : input;
      entries.push({ type: "tool_call", session, ...(id === undefined ? {} : { id }), name, args });
      if (part.state?.output !== undefined)
        entries.push({
          type: "tool_result",
          session,
          ...(id === undefined ? {} : { id }),
          content: part.state.output,
        });
    }
    if (event.type === "step_finish") {
      const used = part.tokens;
      const cost =
        used === null || typeof used !== "object"
          ? null
          : tokenCost(
              {
                hit: used.cache?.read,
                miss: tokens(used.input) + tokens(used.cache?.write),
                output: tokens(used.output) + tokens(used.reasoning),
              },
              peak,
            );
      entries.push({ type: "usage", session, cost_usd: cost });
    }
  }
  return {
    entries,
    error: errors > 0 ? `${errors} error ${errors === 1 ? "event" : "events"}` : null,
  };
}

/** Each harness as a report names it. Only Wrangler's runs have someone to ask; a headless one has nobody. */
export const HARNESS_TITLES = {
  wrangler: "Wrangler (Invincible-Agent through the zone's API)",
  "invincible-agent": "Invincible-Agent, bare (headless, -p)",
  "claude-code": "Claude Code (headless, --print)",
  opencode: "OpenCode (headless, run)",
  team: "the team benchmark (three arms through the team workflow)",
};

/**
 * Runs of the same tasks side by side, one a harness (each run's report.json): each harness's numbers over its tasks with
 * a verdict (the clean ones counted apart), then each task in each. Interventions only where a harness can ask a person.
 */
export function comparison(reports) {
  const harnessOf = (report) => report.meta?.harness ?? "wrangler";
  const titleOf = (report) => HARNESS_TITLES[harnessOf(report)] ?? harnessOf(report);
  const minutesOf = (judged) =>
    judged.reduce((sum, record) => sum + (record.wallMinutes ?? 0), 0).toFixed(1);
  const counted = (judged) => {
    const clean = judged.filter((record) => record.taint === "clean").length;
    const judgedClean = judged.filter((record) => record.taint === "judged").length;
    return `${judged.length} (${clean} clean${judgedClean > 0 ? `, ${judgedClean} judged` : ""})`;
  };
  const summary = reports.flatMap((report) => {
    // A team report's arms, each over the batch's runs (the calibration apart): its success is a pass within budget.
    if (harnessOf(report) === "team") {
      const batch = report.records.filter(
        (record) =>
          record.calibration !== true && record.outcome !== "error" && record.outcome !== "dry",
      );
      return ARMS.map((arm) => {
        const judged = batch.filter((record) => record.arm === arm);
        const n = armNumbers(judged);
        const least = n.unpriced > 0 ? "at least " : "";
        return [
          `${titleOf(report)}, arm ${arm}`,
          counted(judged),
          `${n.succeeded} / ${n.runs} within budget (${n.passed} passed)`,
          `${least}${dollars(n.spent)}`,
          n.succeeded > 0 ? `${least}${dollars(n.spent / n.succeeded)}` : "n/a",
          minutesOf(judged),
          String(n.interventions),
        ];
      });
    }
    const judged = report.records.filter((record) => record.outcome !== "error");
    const passed = judged.filter((record) => record.pass === true).length;
    const priced = judged.filter((record) => typeof record.usd === "number");
    const spent = priced.reduce((sum, record) => sum + record.usd, 0);
    // A task whose cost is unknown leaves the spend a lower bound.
    const least = priced.length < judged.length ? "at least " : "";
    const asked =
      harnessOf(report) === "wrangler"
        ? String(judged.reduce((sum, record) => sum + (record.interventions ?? 0), 0))
        : "can't ask";
    return [
      [
        titleOf(report),
        counted(judged),
        `${passed} / ${judged.length}`,
        `${least}${dollars(spent)}`,
        passed > 0 ? `${least}${dollars(spent / passed)}` : "n/a",
        minutesOf(judged),
        asked,
      ],
    ];
  });
  const ids = [...new Set(reports.flatMap((report) => report.records.map((record) => record.id)))];
  // A team run's calibration is named as such: its numbers are in no arm's row.
  const calibrations = new Set(
    reports.flatMap((report) =>
      report.records
        .filter((record) => record.arm !== undefined && record.calibration === true)
        .map((record) => record.id),
    ),
  );
  const cell = (record) => {
    if (record === undefined) return "not run";
    if (record.outcome === "error" || record.outcome === "dry") return record.outcome;
    const taint = record.taint === "judged" ? "clean (judged)" : record.taint;
    const passed =
      record.arm === undefined ? (record.pass === true ? "pass" : "fail") : teamVerdict(record);
    const verdict = `${passed}${record.taint === "clean" ? "" : ` (${taint})`}`;
    const spent = typeof record.usd === "number" ? dollars(record.usd) : "$ unknown";
    return `${verdict}, ${spent}, ${(record.wallMinutes ?? 0).toFixed(1)} min`;
  };
  const row = (cells) => `| ${cells.join(" | ")} |`;
  return [
    "## Per harness",
    "",
    row([
      "Harness",
      "Tasks with a verdict",
      "Passed",
      "$",
      "$ per success",
      "Wall minutes",
      "Interventions",
    ]),
    row(Array.from({ length: 7 }, () => "---")),
    ...summary.map(row),
    "",
    "## Per task",
    "",
    row(["Task", ...reports.map(titleOf)]),
    row(Array.from({ length: reports.length + 1 }, () => "---")),
    ...ids.map((id) =>
      row([
        `${id}${calibrations.has(id) ? " (calibration)" : ""}`,
        ...reports.map((report) => cell(report.records.find((record) => record.id === id))),
      ]),
    ),
  ].join("\n");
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
  const judgedClean = ids("judged");
  const unread = ids("unread");
  const errors = records.filter((record) => record.outcome === "error").map((record) => record.id);
  const cleanGroup = group(clean);
  const judgedGroup = group(judged);
  return {
    clean: cleanGroup.numbers,
    judged: judgedGroup.numbers,
    interventions: records.reduce((sum, record) => sum + (record.interventions ?? 0), 0),
    tainted,
    judgedClean,
    unread,
    errors,
    lines: [
      `clean tasks (no look at the fix, their transcript read): ${clean.length} of ${records.length}`,
      ...cleanGroup.lines,
      `all tasks with a verdict (tainted, judged and unread ones too): ${judged.length} of ${records.length}`,
      ...judgedGroup.lines,
      `tainted: ${named(tainted)}; judged clean by a person (judged.json), apart from the clean: ${named(judgedClean)}; ` +
        `transcript unread: ${named(unread)}; errored: ${named(errors)}`,
    ],
  };
}

/** A run's priced spend against its budget: over it, a pass is no success (TEAM-BENCH.md, "What is counted"). */
const overBudget = (run) =>
  typeof run.usd === "number" && typeof run.budget === "number" && run.usd > run.budget;
const withinBudget = (run) =>
  typeof run.usd === "number" && typeof run.budget === "number" && run.usd <= run.budget;

/** A team run's verdict: a pass within budget, or over it, or its spend unknown; a fail; or no verdict. */
const teamVerdict = (run) =>
  run.pass === true
    ? overBudget(run)
      ? "pass, over budget"
      : withinBudget(run)
        ? "pass"
        : "pass, spend unknown"
    : run.pass === false
      ? "fail"
      : "error";

const PLACES = ["1st", "2nd", "3rd"];

/**
 * One arm's numbers in a team batch: success is a pass within budget (a spend known, at most X), completed is ended
 * `tested` by itself, each question an intervention request, conflicts the run's journal's whatever ended it, and how
 * often it ran first, second and third in its task.
 */
function armNumbers(runs) {
  const priced = runs.filter((run) => typeof run.usd === "number");
  const walls = runs
    .map((run) => run.wallMinutes)
    .filter((minutes) => typeof minutes === "number")
    .sort((a, b) => a - b);
  const middle = Math.floor(walls.length / 2);
  return {
    runs: runs.length,
    passed: runs.filter((run) => run.pass === true).length,
    succeeded: runs.filter((run) => run.pass === true && withinBudget(run)).length,
    overBudget: runs.filter(overBudget).length,
    completed: runs.filter((run) => run.outcome === "finished" && run.result?.status === "tested")
      .length,
    interventions: runs.reduce((sum, run) => sum + (run.interventions ?? 0), 0),
    wallMinutes:
      walls.length === 0
        ? null
        : walls.length % 2 === 1
          ? walls[middle]
          : (walls[middle - 1] + walls[middle]) / 2,
    spent: Math.round(priced.reduce((sum, run) => sum + run.usd, 0) * 1e6) / 1e6,
    unpriced: runs.length - priced.length,
    conflicts: runs.reduce((sum, run) => sum + (run.conflicts ?? run.result?.conflicts ?? 0), 0),
    positions: [1, 2, 3].map((place) => runs.filter((run) => run.position === place).length),
  };
}

/**
 * A team batch's numbers per arm (TEAM-BENCH.md, "What is counted"): the calibration's runs apart from the batch's, each
 * for its clean runs and for all with a verdict (an errored or dry run in neither). Per arm: success and completion,
 * intervention requests in all and per completed task, the median wall time, $ per task and per success, conflicts and
 * places.
 */
export function teamSummary(records) {
  const numbers = {};
  const lines = [];
  const parts = [
    ["calibration", "the calibration's runs, apart from the batch's:"],
    ["batch", "the batch's runs:"],
  ];
  for (const [part, title] of parts) {
    const chosen = records.filter((run) => (run.calibration === true) === (part === "calibration"));
    if (chosen.length === 0) continue;
    lines.push(title);
    const judged = chosen.filter((run) => run.outcome !== "error" && run.outcome !== "dry");
    const kinds = [
      [
        "clean",
        "clean runs (no look at the fix, their transcript read)",
        judged.filter((run) => run.taint === "clean"),
      ],
      ["all", "all runs with a verdict (tainted, judged and unread ones too)", judged],
    ];
    for (const [which, said, kept] of kinds) {
      lines.push(`  ${said}: ${kept.length} of ${chosen.length}`);
      for (const arm of ARMS) {
        const n = armNumbers(kept.filter((run) => run.arm === arm));
        numbers[`${part}/${which}/${arm}`] = n;
        const spent = dollars(n.spent);
        const atLeast = n.unpriced === 0 ? "" : "at least ";
        lines.push(
          `    ${arm}: success within budget ${ratio(n.succeeded, n.runs, n.succeeded, 2)}; ` +
            `plain pass ${ratio(n.passed, n.runs, n.passed, 2)}, ${n.overBudget} over budget; ` +
            `completed ${ratio(n.completed, n.runs, n.completed, 2)}; ` +
            `intervention requests ${n.interventions}, per completed task ${ratio(n.interventions, n.completed, n.interventions, 2)}; ` +
            `median wall ${n.wallMinutes === null ? "n/a" : `${n.wallMinutes.toFixed(1)} min`}; ` +
            `$ per task ${atLeast}${ratio(n.spent, n.runs, spent, 4)}; ` +
            `$ per success within budget ${atLeast}${ratio(n.spent, n.succeeded, spent, 4)}; ` +
            `conflicts ${n.conflicts}; ran ${PLACES.join("/")} ${n.positions.join("/")}` +
            (n.unpriced === 0
              ? ""
              : ` (${n.unpriced} ${n.unpriced === 1 ? "run's" : "runs'"} cost unknown: no success within budget)`),
        );
      }
    }
  }
  return { numbers, lines };
}

/** Each task's three arms side by side (TEAM-BENCH.md, "What is counted"), the selector's split beside each plan's. */
export function teamTable(records) {
  const cell = (run) =>
    run === undefined
      ? ""
      : [
          teamVerdict(run),
          run.outcome ?? "",
          typeof run.usd === "number"
            ? `${dollars(run.usd)}${typeof run.budget === "number" ? ` (${(run.usd / run.budget).toFixed(2)} X)` : ""}`
            : "$?",
          typeof run.wallMinutes === "number" ? `${run.wallMinutes.toFixed(1)} min` : "",
          PLACES[run.position - 1] === undefined ? "" : `ran ${PLACES[run.position - 1]}`,
          run.result?.split === true
            ? `split, ${run.result.parts?.length ?? 0} parts`
            : run.result?.split === false
              ? "one part"
              : "",
        ]
          .filter(Boolean)
          .join(" · ");
  return [
    "| Task | Split expected | A | B | C |",
    "|---|---|---|---|---|",
    ...[...new Set(records.map((run) => run.task))].map((task) => {
      const runs = records.filter((run) => run.task === task);
      const title = `${task}${runs[0].calibration === true ? " (calibration)" : ""}`;
      const arms = ARMS.map((arm) => cell(runs.find((run) => run.arm === arm)));
      return `| ${title} | ${runs[0].split ?? ""} | ${arms.join(" | ")} |`;
    }),
  ];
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

/**
 * Why one task's spend from the balance stops the batch, or null: unread on either side, another currency, past the limit.
 * A team run's limit is its budget and half again, as a task's is its $1 and half again.
 */
/** What the rig keeps in the account under any run (invincible-agent's bench/run.sh INVBENCH_BALANCE_RESERVE_USD). */
export const BALANCE_RESERVE_USD = 5;

/**
 * Whether a team run may start on this balance (as the rig's balance guard): only with more than its meter cap and the
 * reserve, in the account's own currency (BALANCE_LIMITS' rate). Why not, or null.
 */
export function balanceFloorStop(balance, { capUsd, reserveUsd = BALANCE_RESERVE_USD }) {
  if (balance === null) return "the account's balance can't be read";
  const rate = BALANCE_LIMITS[balance.currency] / BALANCE_LIMITS.USD;
  const floor = Math.round((capUsd + reserveUsd) * 1_000_000 * rate);
  return balance.micros > floor
    ? null
    : `the account holds ${units(balance.micros)} ${balance.currency}, not more than the run's cap and the reserve (${units(floor)}): a person tops it up first`;
}

/** The evals' spend cap a UTC day, across a team batch's runs (the orchestrator's, 10 Dec). */
export const DAY_CAP_USD = 40;

/** A day's cap as a caller may set it: dollars above 0 and at most 200. NaN, Infinity and negatives would turn it off. */
const dayCapValid = (usd) =>
  typeof usd === "number" && Number.isFinite(usd) && usd > 0 && usd <= 200;

/** --day-cap-usd's value: a plain decimal of dollars, above 0 and at most 200, or a refusal that names it. */
export function dayCapOf(text) {
  const usd = /^\d+(?:\.\d+)?$/u.test(String(text ?? "")) ? Number(text) : Number.NaN;
  if (!dayCapValid(usd))
    throw new Error(
      `--day-cap-usd: a number of dollars above 0 and at most 200, not ${JSON.stringify(text ?? null)}`,
    );
  return usd;
}

/**
 * Whether a team run may start today within the day's cap: this batch's meter spend on this UTC day (a run its meter
 * didn't close counted at its whole cap), or the meter's own committed day where that is more, and this run's cap. Why
 * not, or null. A stop over it is no arm's failure: the batch stops before the run and goes on with --out the next day.
 */
export function dayCapStop(
  records,
  { now, capUsd, dayCapUsd = DAY_CAP_USD, meterCommittedUsd = 0 },
) {
  // A cap that isn't one fails closed: no run starts on it.
  if (!dayCapValid(dayCapUsd))
    return `the day's cap ${String(dayCapUsd)} isn't a number of dollars above 0 and at most 200: no run starts`;
  const day = now.toISOString().slice(0, 10);
  const spent = records
    .filter(
      (record) => typeof record.startedAt === "string" && record.startedAt.slice(0, 10) === day,
    )
    .reduce((sum, record) => {
      const meter = record.meter;
      if (typeof meter?.spentUsd === "number") return sum + meter.spentUsd;
      if (typeof meter?.capUsd === "number") return sum + meter.capUsd;
      return sum;
    }, 0);
  // The meter's own committed day holds everything on it, other evals too: it counts where it's more than this batch's.
  const onMeter = meterCommittedUsd > spent;
  const counted = onMeter ? meterCommittedUsd : spent;
  return counted + capUsd > dayCapUsd + 1e-9
    ? `the day's evals cap: $${counted.toFixed(2)} ${onMeter ? "committed on the meter" : "spent"} on ${day} (UTC), and the next run may take $${capUsd.toFixed(2)}, past $${dayCapUsd}: resume with --out on the next UTC day`
    : null;
}

export function overspent(before, after, { budgetUsd = 1, per = "task" } = {}) {
  if (before === null || after === null) {
    return `the account's balance couldn't be read, so a ${per}'s spend can't be held`;
  }
  if (before.currency !== after.currency) return "the account's balance came in another currency";
  const spent = before.micros - after.micros;
  const limit = Math.round(BALANCE_LIMITS[before.currency] * budgetUsd);
  return spent > limit
    ? `the account's balance fell by ${units(spent)} ${before.currency} in one ${per}, past its ${units(limit)} limit`
    : null;
}
