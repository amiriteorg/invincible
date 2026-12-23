#!/usr/bin/env node
// A stand-in for `alchemi gate`, for the tests alone: the fork's CI has no Alchemi. It answers as the real one does
// (its docs/gate.md) for three rules a line of code can show, reading commits with git and nothing else. The engine's
// test runs on the real one too, with ALCHEMI_BIN naming it, so the two can't drift apart unseen.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";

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
if (command !== "gate") fail("the stand-in has only gate");
while (rest.length > 0) {
  const flag = rest.shift();
  const [name, ...value] = flag.replace(/^--/, "").split("=");
  const given = value.length > 0 ? value.join("=") : rest.shift();
  if (Array.isArray(asked[name])) asked[name].push(given);
  else asked[name] = given;
}

const base = commitOf(asked.base);
const head = commitOf(asked.head);
if (git("merge-base", base, head).trim() !== base) fail("the head does not descend from the base");

const filesAt = (commit) =>
  git("ls-tree", "-r", "--name-only", commit)
    .split("\n")
    .filter((file) => file.endsWith(".ts"));
const textOf = (commit, file) => git("show", `${commit}:${file}`);
// A finding is its rule, its file and which of that rule's in the file it is.
const findingsAt = (commit) =>
  filesAt(commit).flatMap((file) => {
    const counts = {};
    return textOf(commit, file)
      .split("\n")
      .flatMap((text, index) =>
        Object.entries(RULES).flatMap(([rule, { shows }]) => {
          if (!shows.test(text)) return [];
          counts[rule] = (counts[rule] ?? 0) + 1;
          return [{ key: `${rule}:${file}:${counts[rule]}`, rule, file, line: index + 1 }];
        }),
      );
  });
const old = new Set(findingsAt(base).map((one) => one.key));
const freshAt = (commit) => findingsAt(commit).filter((one) => !old.has(one.key));

const named = (list) =>
  list.map((one) => {
    const [owner, revision] = one.split("=");
    return { owner, commit: commitOf(revision) };
  });
const since = asked.since === undefined ? [] : named([asked.since]);
const origins = [...named(asked.origin), ...since].map((one) => ({
  ...one,
  keys: new Map(freshAt(one.commit).map((found) => [found.key, found])),
}));
const known = since.length === 0 ? new Map() : origins.at(-1).keys;
const place = (commit, { file, line }) => ({ commit, file, line });
const policy = hash("policy");
const scanner = hash("stand-in");

const taskOf = (found, state = "open") => {
  const origin = origins.find((one) => one.keys.has(found.key));
  const owner = found.owner ?? origin?.owner ?? asked.owner;
  const seen = found.seen ?? place(head, found);
  const from = origin === undefined ? seen : place(origin.commit, origin.keys.get(found.key));
  const { title, evidence, action } = RULES[found.rule];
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
    title,
    evidence,
    action,
    seen,
    ...(origin === undefined ? {} : { origin: from }),
    scope: [found.file],
    affected: [],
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
      ...asked.protect.flatMap((path) => ["--protect", path]),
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

const here = freshAt(head);
const prior = asked.prior === undefined ? null : JSON.parse(NodeFS.readFileSync(0, "utf8"));
if (prior !== null && prior.baseCommit !== base) fail("the earlier decision has another base");
let tasks = here.filter((one) => !known.has(one.key)).map((one) => taskOf(one));
const moved = here
  .filter((one) => known.has(one.key) && known.get(one.key).line !== one.line)
  .map((one) => {
    const { id, rule, owner, file, line } = taskOf(one);
    return { id, rule, owner, file, line, change: "moved" };
  });
const closed = [];
const follow = (owner, rule, file, line, id, seen, last) => {
  const was = freshAt(seen.commit).find(
    (one) => one.rule === rule && one.file === file && one.line === line,
  );
  if (was === undefined) fail(`no new ${rule} finding at ${file}:${line} in ${seen.commit}`);
  const still = tasks.find((one) => one.owner === owner && one.site === hash("site", was.key));
  if (still !== undefined) {
    still.id = id;
    still.seen = seen;
    return;
  }
  const tests = (text) => [...text.matchAll(/\btest(?:\.only)?\(/g)].length;
  const about = file.endsWith(".test.ts");
  const gone = about && !filesAt(head).includes(file);
  const fewer = about && !gone && tests(textOf(head, file)) < tests(textOf(seen.commit, file));
  if (gone || fewer) {
    tasks.push({
      ...taskOf({ ...was, owner, seen }, "refused"),
      id,
      action: "Restore the named checks, then repair the finding itself.",
      tampered: [{ file, ...(gone ? {} : { line }), what: gone ? "was removed" : "lost a test" }],
    });
    return;
  }
  closed.push({
    id,
    rule,
    ruleDigest: hash("rule", rule, scanner, policy),
    owner,
    before: { ...(last ?? seen), result: "failed" },
    after: { commit: head, result: "passed" },
  });
};
const owners = new Set([...origins.map((one) => one.owner), asked.owner]);
if (asked.recheck !== undefined) {
  const [, rule, file, line] = /^([^:]+):(.+):(\d+)$/.exec(asked.recheck);
  const seen = { commit: commitOf(asked.from), file, line: Number(line) };
  const was = freshAt(seen.commit).find((one) => one.rule === rule && one.file === file);
  tasks = tasks.filter((one) => one.site === hash("site", was?.key));
  follow(asked.owner, rule, file, seen.line, hash("finding", asked.owner, was?.key), seen, null);
}
for (const one of prior?.tasks ?? []) {
  if (!owners.has(one.owner)) continue;
  // Another branch showed it: this one's own commit of it is where its owner brought it in.
  const reachable =
    git("merge-base", one.seen.commit, head).trim() === one.seen.commit || !one.origin;
  const seen = reachable ? one.seen : one.origin;
  const last =
    one.state === "open" && reachable
      ? { commit: prior.headCommit, file: one.file, line: one.line }
      : null;
  follow(one.owner, one.rule, seen.file, seen.line, one.id, seen, last);
}

const accepted = tasks.filter((one) => asked.accept.includes(one.id));
const left = tasks.filter((one) => !accepted.includes(one));
const advisories = left.filter((one) => one.state === "open" && asked.advisory.includes(one.rule));
const open = left.filter((one) => !advisories.includes(one));
const refused = open.filter((one) => one.state === "refused");
const count = (n, one) => `${n} ${one}${n === 1 ? "" : "s"}`;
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
  owner: asked.owner,
  behavior: "unverified",
  owners: Object.fromEntries(
    [...owners]
      .toSorted()
      .map((owner) => [owner, open.filter((one) => one.owner === owner).length]),
  ),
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
