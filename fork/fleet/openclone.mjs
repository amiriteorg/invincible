// One job of OpenClone's catalogue as a package an agent can be given, with every reason it can't be started. It reads a
// checkout of the catalogue, asks no model and uses no network. All it runs of the catalogue is brief.py, as the pinned
// commit has it. What a brief says is text here, never a command.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import { digestBytes, digestOf, FIELDS, readGit } from "../workflows/lib/evidence.mjs";
import { COMMIT, DIGEST, onOneLine, REPOSITORY } from "./receipt.mjs";

const { listOf, matching, oneOf, record, text, whole } = FIELDS;

export const WORK_FORMAT = "invincible-fleet/work@1";
/** The commit of the catalogue that was read before its code was run. */
export const CATALOGUE_PIN = "d06f8c4f8753c083ae757ef0c037743563143b6b";

const FOLDERS = ["scripts", "data", "builds", "tried"];
const BRIEF_MS = 20_000;
const BRIEF_BYTES = 64 * 1024;
const MOST_REASONS = 20;
/** Who made an agent's model, whatever app runs it: a company typed freely in two ways would pass for two. */
const COMPANIES = ["anthropic", "google", "meta", "openai", "xai"];

const BUILD = matching(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u, "a build's id in the catalogue");
const JOB = whole(1);
const AGENT = record({ agent: text(100), company: oneOf(COMPANIES) });
const TARGET = record({ repository: REPOSITORY, revision: COMMIT });
const JOBS = listOf(
  record({
    build: BUILD,
    job: JOB,
    // Of all that both agents are told. The job's own line is a small part of that.
    briefsDigest: DIGEST,
    state: oneOf(["approved", "offered", "asked"]),
    link: matching(/^https:\/\/\S+$/u, "an https address"),
    seenOn: matching(/^\d{4}-\d{2}-\d{2}$/u, "a day as YYYY-MM-DD"),
  }),
);

const only = (found) => (found.length === 1 ? found[0] : null);

const blobId = (bytes, algorithm) =>
  NodeCrypto.createHash(algorithm).update(`blob ${bytes.length}\0`).update(bytes).digest("hex");

const readFile = (path) => {
  try {
    return NodeFS.lstatSync(path).isFile() ? NodeFS.readFileSync(path) : null;
  } catch {
    return null;
  }
};

// Python's bytecode is left out: it is there once anyone has run a script, and nothing here reads it.
const filesIn = (catalogue, folder) => {
  let entries;
  try {
    entries = NodeFS.readdirSync(NodePath.join(catalogue, folder), { withFileTypes: true });
  } catch {
    return [];
  }
  return entries.flatMap((entry) => {
    const name = `${folder}/${entry.name}`;
    if (!entry.isDirectory()) return [name];
    return entry.name === "__pycache__" ? [] : filesIn(catalogue, name);
  });
};

/**
 * The catalogue's files as `revision` has them, read from its checkout, or what is wrong with the checkout. Each is held
 * against its id in the commit: `git status` can be told not to mention a file, and runs what the repository's config
 * names as a filter.
 */
async function readPinned(catalogue, revision) {
  const git = (...args) => readGit(catalogue, ["--no-replace-objects", ...args]).catch(() => null);
  const head = await git("rev-parse", "HEAD");
  if (head === null) return { problems: ["git can't read a commit from the catalogue"] };
  if (head !== revision) return { problems: [`the catalogue is at ${head}, not ${revision}`] };
  // Reading a commit, git doesn't check that the folders under it are what their ids say.
  if ((await git("fsck", "--no-dangling", "--no-reflogs", revision)) === null) {
    return { problems: ["git fsck finds something wrong with the catalogue's objects"] };
  }
  const tree = await git("ls-tree", "-r", "-z", "--full-tree", revision, "--", ...FOLDERS);
  if (tree === null) return { problems: [`the files of ${revision} can't be listed`] };
  const origin = await git("config", "--get", "remote.origin.url");
  const [, repository] =
    /^(?:https:\/\/github\.com\/|git@github\.com:)([\w.-]+\/[\w.-]+?)(?:\.git)?$/u.exec(
      origin ?? "",
    ) ?? [];

  const ids = new Map(
    tree
      .split("\0")
      .filter((line) => line !== "")
      .map((line) => [line.slice(line.indexOf("\t") + 1), line.split(/[ \t]/u)[2]]),
  );
  const algorithm = revision.length === 40 ? "sha1" : "sha256";
  const files = new Map();
  const problems = [];
  if (repository === undefined) {
    problems.push(
      "the catalogue's origin isn't https://github.com/OWNER/NAME or git@github.com:OWNER/NAME",
    );
  }
  const there = FOLDERS.flatMap((folder) => filesIn(catalogue, folder));
  for (const path of there.filter((one) => !ids.has(one))) {
    problems.push(`${path} isn't in the pinned commit`);
  }
  for (const [path, id] of ids) {
    const bytes = readFile(NodePath.join(catalogue, path));
    if (bytes !== null && blobId(bytes, algorithm) === id) files.set(path, bytes);
    else problems.push(`${path} isn't a plain file with what the pinned commit has`);
  }
  return { repository, files, problems };
}

/**
 * What the catalogue's own brief.py prints for a job, for its builder and its checker, or why it doesn't. It runs from a
 * copy of the files that were checked: beside the checkout's own, Python would run bytecode someone left there instead.
 */
async function briefsOf(files, build, job) {
  let copy = null;
  const why = (error, stderr) => {
    if (error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
      return `it printed more than ${BRIEF_BYTES} bytes`;
    }
    if (error.killed) return `it had no end in ${BRIEF_MS / 1000} s`;
    return (stderr.trimEnd().split("\n").at(-1) || error.message).slice(0, 300);
  };
  const brief = (...check) =>
    new Promise((resolve, reject) =>
      NodeChildProcess.execFile(
        "python3",
        ["-B", "-E", "-s", "scripts/brief.py", build, String(job), ...check],
        {
          cwd: copy,
          env: { PATH: process.env.PATH },
          timeout: BRIEF_MS,
          killSignal: "SIGKILL",
          maxBuffer: BRIEF_BYTES,
        },
        (error, stdout, stderr) =>
          error === null ? resolve(stdout.trimEnd()) : reject(new Error(why(error, stderr))),
      ),
    );
  try {
    copy = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "invz-openclone-"));
    for (const [path, bytes] of files) {
      NodeFS.mkdirSync(NodePath.join(copy, NodePath.dirname(path)), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(copy, path), bytes);
    }
    return { builder: await brief(), checker: await brief("check"), problems: [] };
  } catch (error) {
    return { problems: [`brief.py gave no brief: ${error.message}`] };
  } finally {
    if (copy !== null) NodeFS.rmSync(copy, { recursive: true, force: true });
  }
}

/** What stands under a heading of a brief, or null when that heading isn't there exactly once. */
const under = (brief, heading) => {
  const parts = brief.split(`\n## ${heading}\n\n`);
  return parts.length === 2 ? parts[1].split("\n\n")[0] : null;
};

/** All the catalogue says of a job, or why it can't be read as asked. */
async function readJob({ catalogue, revision, build, job }) {
  const asked = [
    ...text(4096)(catalogue, "catalogue"),
    ...COMMIT(revision, "revision"),
    ...BUILD(build, "build"),
    ...JOB(job, "job"),
  ];
  if (asked.length > 0) return { problems: asked };
  const pinned = await readPinned(catalogue, revision);
  if (pinned.problems.length > 0) return pinned;
  const spec = pinned.files.get(`builds/${build}.toml`)?.toString("utf8");
  if (spec === undefined) return { problems: [`the catalogue has no build ${build}`] };
  const briefs = await briefsOf(pinned.files, build, job);
  if (briefs.problems.length > 0) return briefs;

  const engine = only(spec.match(/^.*\bengine["']?\s*=.*$/gmu) ?? [])?.match(
    /^engine = "([a-z-]+)"$/u,
  );
  if (!engine) {
    return { problems: [`the build ${build} doesn't name its engine on one plain line`] };
  }
  const start = under(briefs.builder, "Start from")?.match(
    /^This folder is (.+) \(https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\), under (.+)\. Change it in place\./u,
  );
  if (!start) return { problems: ["the brief doesn't start from one project on GitHub"] };
  const [, name, repository, licence] = start;
  const lines = under(briefs.checker, "What it has to do")?.split("\n") ?? [];
  const said = only(lines.filter((line) => line.startsWith(`${job}. `)));
  if (said === null) return { problems: [`the checker's brief has no one line for job ${job}`] };
  return {
    repository: pinned.repository,
    engine: engine[1],
    project: { name, repository, licence },
    text: said.slice(`${job}. `.length),
    briefs,
    problems: [],
  };
}

/** Where the reviewed list says a job with these briefs stands, or null, and why it can't be started. */
function standingOf(jobs, { build, job, briefsDigest }) {
  const blocked = (why) => ({ standing: null, problems: [`${build} job ${job} ${why}`] });
  const problems = JOBS(jobs, "jobs");
  if (problems.length > 0) return { standing: null, problems };
  const listed = jobs.filter((one) => one.build === build && one.job === job);
  if (listed.length === 0) return blocked("isn't on the reviewed list");
  if (listed.length > 1) return blocked(`is on the reviewed list ${listed.length} times`);
  const [{ state, link, seenOn, briefsDigest: reviewed }] = listed;
  if (reviewed !== briefsDigest) return blocked(`has other briefs than were reviewed on ${seenOn}`);
  const standing = { state, link, seenOn };
  if (state === "approved") return { standing, problems };
  return { ...blocked(`stands as ${state}, not approved: ${link}, seen on ${seenOn}`), standing };
}

const missing = (value) => value === undefined || value === null;

function peopleProblems(builder, checker) {
  const problems = [
    ...(missing(builder) ? ["no builder is named"] : AGENT(builder, "builder")),
    ...(missing(checker)
      ? ["no checker is named: an agent of another company has to check the work"]
      : AGENT(checker, "checker")),
  ];
  if (problems.length > 0) return problems;
  return builder.company === checker.company
    ? [`the checker is of the builder's company, ${builder.company}`]
    : [];
}

const targetProblems = (target) =>
  missing(target)
    ? ["no target is named: a person gives its repository and full commit"]
    : TARGET(target, "target");

const partOf = (who, brief) => {
  const { agent, company } = AGENT(who, "").length === 0 ? who : { agent: null, company: null };
  return { agent, company, brief, briefDigest: digestBytes(brief) };
};

async function packageOf(asked) {
  const { revision, build, job, target, builder, checker, jobs } = asked;
  const found = await readJob(asked);
  const given = [...targetProblems(target), ...peopleProblems(builder, checker)];
  if (found.problems.length > 0) return { package: null, blocked: [...found.problems, ...given] };

  const { repository, engine, project, briefs } = found;
  const briefsDigest = digestOf({ builder: briefs.builder, checker: briefs.checker });
  const { standing, problems } = standingOf(jobs, { build, job, briefsDigest });
  const aimed = targetProblems(target).length === 0;
  const elsewhere =
    aimed && target.repository !== project.repository
      ? [`the target is ${target.repository}, but the brief starts from ${project.repository}`]
      : [];
  const work = {
    format: WORK_FORMAT,
    catalogue: { repository, revision },
    build,
    job,
    text: found.text,
    textDigest: digestBytes(found.text),
    briefsDigest,
    engine,
    project,
    target: aimed ? target : null,
    standing,
    builder: partOf(builder, briefs.builder),
    checker: partOf(checker, briefs.checker),
  };
  return {
    package: { ...work, digest: digestOf(work) },
    blocked: [...problems, ...elsewhere, ...given],
  };
}

/**
 * One job of the catalogue checked out at `catalogue` as a package, and every reason not to start it. The package is
 * there for a blocked job too, saying where it stands, and null where the catalogue can't be read as asked. Its
 * `checker` is all the checker may be given: it holds nothing of the builder.
 */
export async function workPackage(asked) {
  const { package: work, blocked } = await packageOf(asked);
  const more = blocked.length - MOST_REASONS;
  const said = blocked.slice(0, MOST_REASONS).map(onOneLine);
  return { package: work, blocked: more > 0 ? [...said, `and ${more} more`] : said };
}

const USAGE =
  "say CHECKOUT BUILD JOB --target OWNER/NAME@SHA --builder AGENT@COMPANY --checker AGENT@COMPANY";

/** `a@b` as the two fields named, or null for none. */
const pair = (value, [first, second]) => {
  if (value === undefined) return null;
  const [before, ...after] = value.split("@");
  return { [first]: before, [second]: after.join("@") };
};

const reviewedJobs = () =>
  JSON.parse(NodeFS.readFileSync(new URL("openclone-jobs.json", import.meta.url), "utf8"));

/**
 * The command: it prints the package and what blocks it, and gives its exit code, 0 only when nothing does. No option
 * names another commit or list, as it runs what the one holds and starts what the other approves.
 */
export async function main(args, { revision = CATALOGUE_PIN, jobs = reviewedJobs() } = {}) {
  const one = { type: "string" };
  let values = {};
  let positionals = [];
  try {
    ({ values, positionals } = NodeUtil.parseArgs({
      args,
      allowPositionals: true,
      options: { target: one, builder: one, checker: one },
    }));
  } catch {
    // Said below, as for any other line it can't take.
  }
  if (positionals.length !== 3) {
    console.error(USAGE);
    return 1;
  }
  const [checkout, build, job] = positionals;
  const { package: work, blocked } = await workPackage({
    catalogue: NodePath.resolve(checkout),
    revision,
    build,
    job: Number(job),
    target: pair(values.target, ["repository", "revision"]),
    builder: pair(values.builder, ["agent", "company"]),
    checker: pair(values.checker, ["agent", "company"]),
    jobs,
  });
  process.stdout.write(`${JSON.stringify(work, null, 2)}\n`);
  for (const why of blocked) console.error(why);
  return blocked.length === 0 ? 0 : 1;
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
