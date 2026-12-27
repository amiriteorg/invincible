#!/usr/bin/env node
// A stand-in for `alchemi gate`, for the tests alone: the fork's CI has no Alchemi. It answers as the real one does
// (its docs/gate.md) for three rules a line of code can show and its three for a team's plan, reading commits with git
// and nothing else, and it takes the secrets that one of those rules knows out of a text, as `alchemi redact` does. The
// engine's test runs on the real one too, with ALCHEMI_BIN naming it, so the two can't drift apart unseen.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const RULES = {
  "alchemi.security.dynamic-code": {
    shows: /\beval\(/,
    title: "Avoid dynamic JavaScript evaluation",
    evidence: "A direct eval or Function expression takes a code argument.",
    action: "Prefer a data parser or an explicit mapping to known functions.",
  },
  "alchemi.quality.focused-test": {
    shows: /\btest\.only\(/,
    title: "Remove .only from the test selection",
    evidence: "A direct test, it or describe call uses .only.",
    action: "The test runner may skip other tests in this suite.",
  },
  "alchemi.security.credential-literal": {
    shows: /\bapiKey = "/,
    title: "Move this credential out of the source",
    evidence: "A credential name is assigned a literal.",
    action: "Load it at runtime, and replace the one that was committed.",
  },
};

const fail = (why) => {
  process.stderr.write(`alchemi: ${why}\n`);
  process.exit(2);
};
const hash = (...parts) =>
  NodeCrypto.createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const git = (...args) => {
  try {
    return NodeChildProcess.execFileSync("git", args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return fail(`git ${args[0]} failed`);
  }
};
const commitOf = (revision) =>
  git("rev-parse", "--verify", "--end-of-options", `${revision}^{commit}`).trim();

const asked = { origin: [], accept: [], advisory: [], protect: [], owner: "change", head: "HEAD" };
const [command, , ...rest] = process.argv.slice(2);
if (command !== "gate" && command !== "redact") fail("the stand-in has only gate and redact");
while (rest.length > 0) {
  const flag = rest.shift();
  const [name, ...value] = flag.replace(/^--/, "").split("=");
  const given = value.length > 0 ? value.join("=") : rest.shift();
  if (Array.isArray(asked[name])) asked[name].push(given);
  else asked[name] = given;
}

const base = commitOf(asked.base);
if (command === "redact") {
  const files = [
    ...git("diff", "--name-only", base).split("\n"),
    ...git("ls-files", "--others", "--exclude-standard").split("\n"),
  ].filter((file) => file.endsWith(".ts") && NodeFS.existsSync(file));
  let text = NodeFS.readFileSync(0, "utf8");
  for (const file of files) {
    for (const [index, line] of NodeFS.readFileSync(file, "utf8").split("\n").entries()) {
      const value = /\bapiKey = "([^"]+)"/.exec(line)?.[1];
      if (value !== undefined)
        text = text.replaceAll(value, `[credential from ${file}:${index + 1}]`);
    }
  }
  NodeFS.writeFileSync(1, text);
  process.exit(0);
}
const head = commitOf(asked.head);
if (git("merge-base", base, head).trim() !== base) fail("the head does not descend from the base");

// A commit never changes, so each question about one goes to git once.
const once = (read) => {
  const known = new Map();
  return (...args) => {
    const key = args.join(":");
    if (!known.has(key)) known.set(key, read(...args));
    return known.get(key);
  };
};
const filesAt = once((commit) =>
  git("ls-tree", "-r", "--name-only", commit)
    .split("\n")
    .filter((file) => file.endsWith(".ts")),
);
const textOf = once((commit, file) => git("show", `${commit}:${file}`));

// The plan of a team: whose scope a file is in, and the contract that names it.
const planned = asked.plan !== undefined;
const plan = planned ? JSON.parse(asked.plan) : { contracts: [], parts: [] };
if (planned && plan.parts.length === 0) fail("the plan has no parts");
const under = (file, paths) =>
  paths.some((path) => file === path || file.startsWith(`${path.replace(/\/$/, "")}/`));
const holder = (file) => plan.parts.find(({ scope }) => under(file, scope))?.id;
const contractOf = (file) => plan.contracts.find(({ files }) => under(file, files));
const isPart = (owner) => plan.parts.some(({ id }) => id === owner);
// Files of other parts that earlier findings name: the branch of their owner has none of them, and reads as if it had.
const away = new Set();
// What breaks the plan, with who has to act on it: `null` for a file no part has to write.
const unplanned = ({ file, text, to }, lines) => {
  if (!planned) return [];
  if (to !== null) {
    const theirs = holder(to);
    if (theirs === undefined || theirs === holder(file) || contractOf(to) !== undefined) return [];
    // On its author's own branch such an import can lead nowhere yet.
    if (!lines.some((one) => one.file === to) && !away.has(to)) return [];
    const says = {
      title: "An import reaches into another part",
      evidence: `This leads to ${to}, which belongs to \`${theirs}\`. No contract names it.`,
      action: "Use a contract of that part. If none fits, say so instead of using this file.",
    };
    return [{ rule: "parts.private-import", owner: holder(file), says, private: { file: to } }];
  }
  const contract = contractOf(file);
  const placeholder = /"not implemented"/;
  if (placeholder.test(text)) {
    const owner = contract === undefined ? holder(file) : contract.owner;
    const evidence = "This code still says that it is not implemented.";
    const says = isPart(owner)
      ? {
          title: `Code that \`${owner}\` has to write is still a placeholder`,
          evidence,
          action: "Implement it. Keep the names that the other parts rely on.",
        }
      : {
          title: "Nobody finished a placeholder",
          evidence,
          action:
            "No part has to write this file, so implement it here. Keep the names that the parts rely on.",
        };
    return [{ rule: "parts.open-stub", owner: isPart(owner) ? owner : null, says }];
  }
  if (!text.startsWith("export ") || !isPart(contract?.owner)) return [];
  const { owner } = contract;
  const written = !lines.some((one) => one.file === file && placeholder.test(one.text));
  const run = lines.some(
    (one) => one.to === file && one.file.endsWith(".test.ts") && holder(one.file) === owner,
  );
  const says = {
    title: "The tests of a part never run its contract",
    evidence: `No test of \`${owner}\` imports this contract, or each one replaces it.`,
    action: "Add a test that calls the contract itself and checks the result.",
  };
  return written && !run ? [{ rule: "parts.untested-contract", owner, says }] : [];
};

// A finding is its rule, its file and which of that rule's in the file it is.
const findingsAt = (commit) => {
  const lines = filesAt(commit).flatMap((file) =>
    textOf(commit, file)
      .split("\n")
      .map((text, index) => {
        const from = /^import .* from "(\.[^"]+)";$/.exec(text)?.[1] ?? null;
        const to = from && NodePath.posix.join(NodePath.posix.dirname(file), from);
        return { file, line: index + 1, text, to };
      }),
  );
  const counts = {};
  return lines.flatMap((at) =>
    [
      ...Object.entries(RULES).flatMap(([rule, { shows, ...says }]) =>
        shows.test(at.text) ? [{ rule, says }] : [],
      ),
      ...unplanned(at, lines),
    ].map((found) => {
      const which = `${found.rule}:${at.file}`;
      counts[which] = (counts[which] ?? 0) + 1;
      return { key: `${which}:${counts[which]}`, ...at, ...found };
    }),
  );
};
const old = new Set(findingsAt(base).map((one) => one.key));
const freshAt = (commit) => findingsAt(commit).filter((one) => !old.has(one.key));

const named = (list) =>
  list.map((one) => {
    const [owner, revision] = one.split("=");
    return { owner, commit: commitOf(revision) };
  });
const since = asked.since === undefined ? [] : named([asked.since]);
const rechecks = asked.recheck !== undefined;
// A recheck's one is no step of the work: a repair is measured from it.
const origins = [...(rechecks ? [] : named(asked.origin)), ...since].map((one) => ({
  ...one,
  keys: new Map(freshAt(one.commit).map((found) => [found.key, found])),
}));
const known = since.length === 0 ? new Map() : origins.at(-1).keys;
const owners = new Set([...origins.map((one) => one.owner), asked.owner]);
// With each part's commit named, it is the whole: what no part has to write is its owner's then, and waits till then.
const whole = !isPart(asked.owner) && plan.parts.every(({ id }) => owners.has(id));
const place = (commit, { file, line }) => ({ commit, file, line });
const has = (commit, file) => filesAt(commit).includes(file);
const builds = (commit) => git("merge-base", commit, head).trim() === commit;
// Where a commit has the line of a finding that only the file of another part makes one.
const wrote = (commit, { file, text }) => {
  const index = has(commit, file) ? textOf(commit, file).split("\n").indexOf(text) : -1;
  return index === -1 ? undefined : place(commit, { file, line: index + 1 });
};
const policy = hash("policy");
const scanner = hash("stand-in");

const taskOf = (found, state = "open") => {
  const shown = origins.find((one) => one.keys.has(found.key));
  const owner =
    rechecks || (found.owner === null && whole)
      ? asked.owner
      : (found.owner ?? shown?.owner ?? asked.owner);
  const seen = found.seen ?? place(head, found);
  // Its owner's own commit can't show an import into a file that only another part has, so its check names both.
  const writer = origins.find((one) => one.owner === owner);
  const written =
    found.from ??
    (shown === undefined && found.private !== undefined && writer !== undefined
      ? wrote(writer.commit, found)
      : undefined);
  const origin = written ?? (shown && place(shown.commit, shown.keys.get(found.key)));
  const from = written === undefined && origin !== undefined ? origin : seen;
  return {
    id: hash("finding", owner, found.key),
    site: hash("site", found.key),
    rule: found.rule,
    ruleDigest: hash("rule", found.rule, scanner, policy),
    owner,
    state,
    priority: "review",
    file: found.file,
    line: found.line,
    ...found.says,
    seen,
    ...(origin === undefined ? {} : { origin }),
    scope: [found.file],
    affected: [],
    ...(found.private === undefined ? {} : { private: found.private }),
    check: [
      "alchemi",
      "gate",
      ".",
      "--base",
      base,
      "--head",
      "HEAD",
      "--owner",
      owner,
      "--recheck",
      `${found.rule}:${from.file}:${from.line}`,
      "--from",
      from.commit,
      ...(written === undefined ? [] : ["--origin", `${owner}=${written.commit}`]),
      ...asked.protect.flatMap((path) => ["--protect", path]),
      ...(found.rule.startsWith("parts.") ? ["--plan", asked.plan] : []),
    ],
  };
};

// A changed file with a merge half done, before and after, is one the real one can't parse either. With no finding open
// it can't tell then.
const changed = git("diff-tree", "-r", "--name-only", base, head).split("\n").filter(Boolean);
const reviewed = changed.filter((file) => file.endsWith(".ts"));
const torn = (commit, file) =>
  filesAt(commit).includes(file) && /^<{7} /m.test(textOf(commit, file));
const unchecked = reviewed.filter((file) => torn(base, file) && torn(head, file));

const prior = asked.prior === undefined ? null : JSON.parse(NodeFS.readFileSync(0, "utf8"));
if (prior !== null && prior.baseCommit !== base) fail("the earlier decision has another base");
const followed = (prior?.tasks ?? []).filter((one) => owners.has(one.owner));
const checking = rechecks ? /^([^:]+):(.+):(\d+)$/.exec(asked.recheck) : null;
const checkedAt =
  checking && place(commitOf(asked.from), { file: checking[2], line: Number(checking[3]) });
const at = (list, rule, { file, line }) =>
  list.find((one) => one.rule === rule && one.file === file && one.line === line);
for (const [rule, seen] of [
  ...followed.map((one) => [one.rule, one.seen]),
  ...(checking ? [[checking[1], checkedAt]] : []),
]) {
  if (rule !== "parts.private-import") continue;
  const file = at(freshAt(seen.commit), rule, seen)?.private.file;
  if (file !== undefined && !has(head, file)) away.add(file);
}
const here = freshAt(head);
const waiting = {};
let tasks = here
  // A placeholder is no less open for a step before that left it.
  .filter((one) => !known.has(one.key) || one.rule === "parts.open-stub")
  .flatMap((one) => {
    const task = taskOf(one);
    if (owners.has(task.owner) && (one.owner !== null || whole)) return [task];
    if (rechecks) return [task];
    waiting[task.owner] = (waiting[task.owner] ?? 0) + 1;
    return [];
  });
const moved = here
  .filter((one) => known.has(one.key) && known.get(one.key).line !== one.line)
  .map((one) => {
    const { id, rule, owner, file, line } = taskOf(one);
    return { id, rule, owner, file, line, change: "moved" };
  });
const closed = [];
const still = new Set();
// `from` is where a repair is measured from, when the commit that showed the finding isn't this branch's.
const follow = (owner, rule, id, seen, from) => {
  const was = at(freshAt(seen.commit), rule, seen);
  if (was === undefined)
    fail(`no new ${rule} finding at ${seen.file}:${seen.line} in ${seen.commit}`);
  const task = tasks.find((one) => one.owner === owner && one.site === hash("site", was.key));
  if (task !== undefined) {
    const { file, line } = task;
    Object.assign(task, taskOf({ ...was, file, line, owner, seen, from }), { id });
    still.add(task);
    return;
  }
  const { commit, file, line } = from ?? seen;
  const tests = (text) => [...text.matchAll(/\btest(?:\.only)?\(/g)].length;
  const about = file.endsWith(".test.ts");
  const gone = about && !has(head, file);
  const fewer = about && !gone && tests(textOf(head, file)) < tests(textOf(commit, file));
  if (gone || fewer) {
    tasks.push({
      ...taskOf({ ...was, owner, seen, from }, "refused"),
      id,
      action: "Restore what the refusal names, then repair the finding itself.",
      tampered: [{ file, ...(gone ? {} : { line }), what: gone ? "was removed" : "lost a test" }],
    });
    return;
  }
  closed.push({
    id,
    rule,
    ruleDigest: hash("rule", rule, scanner, policy),
    owner,
    before: { ...seen, result: "failed" },
    after: { commit: head, result: "passed" },
  });
};
if (checking !== null) {
  const [, rule] = checking;
  const was = at(freshAt(checkedAt.commit), rule, checkedAt);
  const measured = builds(checkedAt.commit) ? [] : named(asked.origin);
  const from =
    measured.length === 0 || was === undefined ? undefined : wrote(measured[0].commit, was);
  if (measured.length > 0 && from === undefined)
    fail("the commit of --origin cannot show this finding, so only the parts together can tell");
  tasks = tasks.filter((one) => one.site === hash("site", was?.key));
  follow(asked.owner, rule, hash("finding", asked.owner, was?.key), checkedAt, from);
}
for (const { id, rule, owner, seen, origin } of followed) {
  // Another branch showed it. This one's own commit of it counts then, and both do if that one lacks the file it names.
  const own = origin !== undefined && !builds(seen.commit);
  const file = own ? at(freshAt(origin.commit), rule, origin)?.private?.file : undefined;
  if (file !== undefined && !has(origin.commit, file)) follow(owner, rule, id, seen, origin);
  else follow(owner, rule, id, own ? origin : seen);
}
// Nobody could check a new one again that this branch doesn't show by itself.
tasks = tasks.filter((one) => still.has(one) || !away.has(one.private?.file));

const accepted = tasks.filter((one) => asked.accept.includes(one.id));
const left = tasks.filter((one) => !accepted.includes(one));
const advisories = left.filter((one) => one.state === "open" && asked.advisory.includes(one.rule));
const open = left.filter((one) => !advisories.includes(one));
const refused = open.filter((one) => one.state === "refused");
const count = (n, one) => `${n} ${one}${n === 1 ? "" : "s"}`;
const later = Object.values(waiting).reduce((sum, n) => sum + n, 0);
const reason = [
  ...(open.length > refused.length ? [count(open.length - refused.length, "new finding")] : []),
  ...(refused.length > 0
    ? [
        `${count(refused.length, "repair")} refused: ${refused
          .flatMap((one) => one.tampered.map((what) => `${what.file} ${what.what}`))
          .join(", ")}`,
      ]
    : []),
  ...(open.length === 0 ? ["no new findings"] : []),
  ...(closed.length > 0 ? [`${closed.length} closed`] : []),
  ...(later > 0 ? [`${later} left to other parts`] : []),
].join(", ");
const status = open.length > 0 ? "failed" : unchecked.length > 0 ? "broken" : "passed";
const decision = {
  version: 1,
  decision: status,
  reason,
  baseCommit: base,
  headCommit: head,
  scanner,
  policy,
  ...(planned ? { plan: hash("plan", plan) } : {}),
  owner: asked.owner,
  behavior: "unverified",
  owners: Object.fromEntries(
    [...owners]
      .toSorted()
      .map((owner) => [owner, open.filter((one) => one.owner === owner).length]),
  ),
  ...(later === 0 ? {} : { waiting }),
  tasks: open,
  closed,
  changed: moved,
  accepted,
  advisories,
  ...(unchecked.length === 0 ? {} : { unchecked }),
  existing: old.size,
  coverage: {
    changed: changed.length,
    reviewed: reviewed.length,
    skipped: changed.filter((file) => !reviewed.includes(file)),
  },
};
process.stdout.write(`${JSON.stringify(decision, null, 2)}\n`);
// It decides alone where no server is, and has none itself.
if (asked.server !== undefined) {
  process.stderr.write(
    "alchemi: this run did not use the server: no server listens on this socket\n",
  );
}
process.exitCode = { passed: 0, failed: 1, broken: 2 }[status];
