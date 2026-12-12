// The workflows' own git in a routed project (sandbox step 2b; T3's own is apps/server/src/fork/hostGit.ts). The VM
// writes all of .git but the config, hooks and info the broker pins read-only, so git here is told its repository from
// the project's own records, never a worktree's .git file or commondir; runs nothing a config file or a worktree's
// attributes name but a config's hooks (git 2.54+; ADR 6); and is refused what the VM could have made config of.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

/** Over every config file, as `-c`, for each git the workflows run in a routed project. */
export const HARDENED_GIT_CONFIG = [
  ["core.hooksPath", "/dev/null"],
  ["core.fsmonitor", "false"],
  ["diff.external", ""],
  ["gpg.program", "false"],
  ["protocol.ext.allow", "never"],
];

// A worktree an agent wrote may hold hooks or name an fsmonitor of its own, which the host's git would run: it runs
// neither, but a hook a config names (git 2.54 and later run those whatever core.hooksPath says).
const HOST_GIT = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false"];

// Attributes from the empty tree, not the worktree's: no merge driver, filter or textconv the VM's .gitattributes name.
const EMPTY_TREE = {
  sha1: "4b825dc642cb6eb9a060e54bf8d69288fbee4904",
  sha256: "6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321",
};

const real = (path) => {
  try {
    return NodeFS.realpathSync(path);
  } catch {
    return null;
  }
};

const inside = (path, folder) =>
  path === folder || path.startsWith(folder === "/" ? "/" : `${folder}/`);

// A small file's text, or null: read without ever waiting (a FIFO the VM made is no file), nor following a link, nor
// reading more than 4 KiB, whatever the file does after it's opened.
const small = (path) => {
  let fd;
  try {
    fd = NodeFS.openSync(
      path,
      NodeFS.constants.O_RDONLY | NodeFS.constants.O_NONBLOCK | NodeFS.constants.O_NOFOLLOW,
    );
  } catch {
    return null;
  }
  try {
    if (!NodeFS.fstatSync(fd).isFile()) return null;
    const buffer = Buffer.alloc(4097);
    const read = NodeFS.readSync(fd, buffer, 0, buffer.length, 0);
    return read > 4096 ? null : buffer.toString("utf8", 0, read);
  } catch {
    return null;
  } finally {
    NodeFS.closeSync(fd);
  }
};

const exists = (path) => {
  try {
    NodeFS.lstatSync(path);
    return true;
  } catch {
    return false;
  }
};

// Who stands in for root as the route file's owner, and where the walk of the folders above it stops: root and /, but
// in tests, whose folders above their own tree may be anyone's (as RouteOwner and RouteTop do on the server).
let routeOwner = 0;
let routeTop = "/";

/** For tests alone, which hostGit.test.ts checks: who stands in for root as the route file's owner, and the walk's top. */
export const routeOwnerForTests = (owner, top = "/") => {
  routeOwner = owner;
  routeTop = top;
};

/** Why `folder` and each folder above it, to the walk's top, isn't root's alone (or the owner's, in tests), or null. */
function trustedFolders(folder) {
  for (let at = folder; ; at = NodePath.dirname(at)) {
    const stat = NodeFS.lstatSync(at);
    if (!stat.isDirectory()) return `${at}, above the route file, isn't a folder`;
    if (stat.uid !== 0 && stat.uid !== routeOwner) {
      return `the folder ${at} above the route file isn't root's`;
    }
    // A sticky folder of root's (/tmp) lets no one else rename or remove what isn't theirs.
    const sticky = (stat.mode & 0o1000) !== 0 && stat.uid === 0;
    if ((stat.mode & 0o022) !== 0 && !sticky) {
      return `the folder ${at} above the route file is root's, but others can write it`;
    }
    if (at === routeTop || at === "/") return null;
  }
}

/**
 * The route file's text, as the server takes it (apps/server/src/fork/vmScope.ts): named by its real path, root's
 * alone as is every folder above it, opened once with no link followed, and checked and read through that descriptor.
 */
function routeText(file) {
  const fail = (why, cause) => {
    throw new Error(`the route file ${file} ${why}`, { cause });
  };
  let folder;
  try {
    folder = NodeFS.realpathSync(NodePath.dirname(file));
  } catch (error) {
    fail(`can't be read: ${error.message}`, error);
  }
  // A link on the way would be checked only where it leads, and whoever can write its folder could swap it.
  if (folder !== NodePath.dirname(file)) {
    fail(`isn't named by its real path, ${NodePath.join(folder, NodePath.basename(file))}`);
  }
  const problem = trustedFolders(folder);
  if (problem !== null) throw new Error(problem);
  let fd;
  try {
    fd = NodeFS.openSync(
      NodePath.join(folder, NodePath.basename(file)),
      NodeFS.constants.O_RDONLY | NodeFS.constants.O_NOFOLLOW,
    );
  } catch (error) {
    fail(`can't be read: ${error.message}`, error);
  }
  try {
    const stat = NodeFS.fstatSync(fd);
    if (!stat.isFile()) fail("isn't a regular file");
    if (stat.uid !== routeOwner) fail("isn't root's");
    if ((stat.mode & 0o022) !== 0) fail("is root's, but others can write it");
    if (stat.size > 1 << 20) fail("is larger than it may be");
    return NodeFS.readFileSync(fd, "utf8");
  } finally {
    NodeFS.closeSync(fd);
  }
}

/** The projects INVAPP_VM_ROUTE's file routes, as real paths, with what each allows; none where no file is named. */
function routedProjects() {
  const file = process.env.INVAPP_VM_ROUTE?.trim();
  if (!file) return [];
  const text = routeText(file);
  let routes;
  try {
    routes = JSON.parse(text).routes;
  } catch (error) {
    throw new Error(`the route file ${file} can't be read: ${error.message}`, { cause: error });
  }
  if (!Array.isArray(routes)) throw new Error(`the route file ${file} has no routes`);
  return routes.map((route) => {
    const project = real(route.project) ?? route.project;
    return {
      project,
      // Its repository is its own .git, as text: the VM writes what's in it, links too.
      git: NodePath.join(project, ".git"),
      worktrees: NodePath.join(NodePath.dirname(project), ".worktrees", NodePath.basename(project)),
      worktreeConfig: route.gitAllow?.worktreeConfig === true,
      submodules: Array.isArray(route.gitAllow?.submodules) ? route.gitAllow.submodules : [],
    };
  });
}

/** Why `path`, in the project's .git, isn't a folder of its own there, or null. */
const notAFolder = (path) => {
  try {
    const stat = NodeFS.lstatSync(path);
    return stat.isSymbolicLink()
      ? `${path} is a symlink`
      : stat.isDirectory()
        ? null
        : `${path} isn't a folder`;
  } catch {
    return `${path} isn't there`;
  }
};

/**
 * The gitdir a `.git` file in `folder` names, as the server reads it: its `..` normalised, no link in or under any
 * `.git` followed, only the folder holding that `.git` resolved. Null where it names none.
 */
const gitdirIn = (folder) => {
  const named = /^gitdir: (.+)$/m.exec(small(NodePath.join(folder, ".git")) ?? "")?.[1]?.trim();
  if (named === undefined) return null;
  const parts = NodePath.resolve(folder, named).split("/");
  const index = parts.indexOf(".git");
  if (index < 0) return parts.join("/");
  const holder = real(parts.slice(0, index).join("/") || "/");
  return holder === null ? parts.join("/") : NodePath.join(holder, ...parts.slice(index));
};

/**
 * The project's own record of the worktree at `worktree`: its folder under .git/worktrees whose gitdir names
 * `worktree`'s .git, as text, and which that .git file names back, or null. Throws where a record is a link, or the
 * worktree's own .git file names the project's .git with no record to match.
 */
function recordOf(git, worktree) {
  const own = NodePath.join(worktree, ".git");
  // A record outlives a checkout removed without a prune: another repository at its path isn't that worktree.
  const pointed = gitdirIn(worktree);
  let ids = [];
  try {
    ids = NodeFS.readdirSync(NodePath.join(git, "worktrees"));
  } catch {
    // No worktrees recorded.
  }
  for (const id of ids) {
    const admin = NodePath.join(git, "worktrees", id);
    const named = small(NodePath.join(admin, "gitdir"))?.trim();
    if (named && NodePath.resolve(admin, named) === own && pointed === admin) {
      const linked = notAFolder(NodePath.join(git, "worktrees")) ?? notAFolder(admin);
      if (linked !== null) throw new Error(linked);
      return admin;
    }
  }
  if (pointed !== null && inside(pointed, git)) {
    throw new Error(`${own} names ${pointed}, which ${git} records as no worktree of its own`);
  }
  return null;
}

/** Each submodule's own git under `modules`, as git names its folder there. */
function submodulesIn(modules, prefix = "", depth = 0) {
  if (depth > 8) return [`${prefix}…`];
  let entries;
  try {
    entries = NodeFS.readdirSync(modules, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries.flatMap((entry) => {
    if (!entry.isDirectory()) return [];
    const folder = NodePath.join(modules, entry.name);
    const name = `${prefix}${entry.name}`;
    return ["config", "hooks", "HEAD"].some((part) => exists(NodePath.join(folder, part)))
      ? [name, ...submodulesIn(NodePath.join(folder, "modules"), `${name}/modules/`, depth + 1)]
      : submodulesIn(folder, `${name}/`, depth + 1);
  });
}

// More than a repository's .git holds, loose objects aside, and few enough to walk before each git call.
const GIT_ENTRIES_MAX = 20000;

/**
 * Why `git`, a .git folder, holds what host git would follow out of the project or wait on, a link or a FIFO, or null.
 * Checked before git starts, which a VM writing .git meanwhile can race (fork/adr/0005). Loose objects' files aren't
 * listed, there being many.
 */
function oddIn(git) {
  let seen = 0;
  const folders = [git];
  for (let folder = folders.pop(); folder !== undefined; folder = folders.pop()) {
    let entries;
    try {
      entries = NodeFS.readdirSync(folder, { withFileTypes: true });
    } catch {
      return `${folder} can't be read`;
    }
    for (const entry of entries) {
      seen += 1;
      if (seen > GIT_ENTRIES_MAX) {
        return `${git} holds more than ${GIT_ENTRIES_MAX} entries, too many to check`;
      }
      const path = NodePath.join(folder, entry.name);
      if (entry.isSymbolicLink()) {
        return `${path} is a symlink, which host git would follow out of the project`;
      }
      if (!entry.isDirectory()) {
        if (!entry.isFile()) return `${path} is neither a file nor a folder`;
      } else if (!(NodePath.basename(folder) === "objects" && /^[0-9a-f]{2}$/.test(entry.name))) {
        folders.push(path);
      }
    }
  }
  return null;
}

/**
 * `git args` with `env`, as execFileSync runs it, from an empty folder of its own, no further than which git looks for a
 * repository: one at / or any folder above isn't read. Its exit code (-1 where it couldn't start) and output.
 */
function gitNowhere(args, env) {
  let empty;
  try {
    empty = NodeFS.realpathSync(
      NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "invz-git-probe-")),
    );
  } catch {
    return { code: -1, stdout: "" };
  }
  try {
    const stdout = NodeChildProcess.execFileSync("git", args, {
      cwd: empty,
      env: { ...env, GIT_CEILING_DIRECTORIES: NodePath.dirname(empty) },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { code: 0, stdout };
  } catch (error) {
    return { code: error.status ?? -1, stdout: error.stdout ?? "" };
  } finally {
    NodeFS.rmSync(empty, { recursive: true, force: true });
  }
}

// The repository's hash, as git's own parser reads its config file alone: sha1 where it names none, null where git
// can't read it or it names one git doesn't know. A comment after the value is git's to drop, not a regex's.
function objectFormatOf(git) {
  const { code, stdout } = gitNowhere(
    ["config", "--file", NodePath.join(git, "config"), "--get", "extensions.objectformat"],
    {
      ...process.env,
      GIT_DIR: undefined,
      GIT_WORK_TREE: undefined,
      GIT_COMMON_DIR: undefined,
      GIT_CONFIG: undefined,
    },
  );
  if (code === 1 && stdout.trim() === "") return "sha1";
  const named = code === 0 ? stdout.trim().toLowerCase() : null;
  return named === "sha1" || named === "sha256" ? named : null;
}

/**
 * A git's `git --version` where that git can't be told to ignore a worktree's attributes, else null: GIT_ATTR_SOURCE
 * came with git 2.41, and an older one reads them whatever it's told (2.40 too).
 */
export const tooOldForAttributes = (text) => {
  const [major, minor] = (/git version (\d+)\.(\d+)/.exec(text)?.slice(1, 3) ?? []).map(Number);
  return major > 2 || (major === 2 && minor >= 41) ? null : text;
};

let attrSource;
const attributesIgnored = () => {
  if (attrSource === undefined) {
    const text = NodeChildProcess.execFileSync("git", ["--version"], { encoding: "utf8" }).trim();
    attrSource = tooOldForAttributes(text);
  }
  return attrSource;
};

/**
 * Where `at`, a real path, is for the host: in a routed project's folders, or in a worktree its .git records (`at` or
 * the folder above it that holds a `.git`, as git finds one); null where in neither. Throws where it can't be told.
 */
// The config of the host's own a routed repository's git keeps: its credential helpers and its ssh command, from the
// system's, the user's and the server's environment's config, never the repository's. Read once for an environment and
// the user's config files as they are; the system's, a restart reads again.
const OWN_SCOPES = new Set(["system", "global", "command"]);
const ownConfig = new Map();
function hostOwnConfig() {
  const home = process.env.HOME ?? "";
  const files =
    process.env.GIT_CONFIG_GLOBAL !== undefined
      ? [process.env.GIT_CONFIG_GLOBAL]
      : [`${home}/.gitconfig`, `${process.env.XDG_CONFIG_HOME || `${home}/.config`}/git/config`];
  const key = JSON.stringify([
    Object.entries(process.env)
      .filter(([name]) => /^(HOME|XDG_CONFIG_HOME|GIT_CONFIG.*|GIT_SSH)$/.test(name))
      .sort(),
    files.map((file) => {
      try {
        const stat = NodeFS.statSync(file);
        return [file, stat.mtimeMs, stat.size];
      } catch {
        return [file, null];
      }
    }),
  ]);
  if (ownConfig.has(key)) return ownConfig.get(key);
  const named = process.env.GIT_SSH;
  const sshDefault = named ? `'${named.replaceAll("'", "'\\''")}'` : "ssh";
  const { code, stdout } = gitNowhere(
    [
      "config",
      "--show-scope",
      "--null",
      "--get-regexp",
      "^(credential\\..*helper|core\\.sshcommand)$",
    ],
    { ...process.env, GIT_DIR: undefined, GIT_WORK_TREE: undefined, GIT_COMMON_DIR: undefined },
  );
  if (code === 1 && stdout === "") {
    ownConfig.set(key, [
      ["credential.helper", ""],
      ["core.sshCommand", sshDefault],
    ]);
    return ownConfig.get(key);
  }
  if (code !== 0) throw new Error(`the host's own git config can't be read (exit ${code})`);
  // The helpers cleared first, then the host's own put back in their order; the ssh command the last one named.
  const config = [["credential.helper", ""]];
  let ssh;
  const tokens = stdout.split("\0");
  for (let index = 0; index + 1 < tokens.length; index += 2) {
    if (!OWN_SCOPES.has(tokens[index])) continue;
    const record = tokens[index + 1];
    const end = record.indexOf("\n");
    const name = end < 0 ? record : record.slice(0, end);
    const value = end < 0 ? "" : record.slice(end + 1);
    if (name === "core.sshcommand") ssh = value;
    else config.push([name, value]);
  }
  ownConfig.set(key, [...config, ["core.sshCommand", ssh ?? sshDefault]]);
  return ownConfig.get(key);
}

function placeIn(at, routes) {
  let root = at;
  while (root !== "/" && !exists(NodePath.join(root, ".git"))) root = NodePath.dirname(root);
  for (const route of routes) {
    if (inside(at, route.project) && root === route.project) {
      return { route, gitDir: route.git, workTree: route.project };
    }
    const record = recordOf(route.git, root);
    if (record !== null) {
      // GIT_COMMON_DIR rules config and objects, but git (2.39 to 2.55) still takes refs from the commondir file: one
      // naming another repository is refused, not just outranked.
      const common = small(NodePath.join(record, "commondir"))?.trim();
      const named = common === undefined ? null : NodePath.resolve(record, common);
      if (named !== route.git) {
        throw new Error(`${record}/commondir names ${named ?? "nothing"}, not ${route.git}`);
      }
      return { route, gitDir: record, workTree: root };
    }
    // git there would find that one, not the project's: placing it as the project's would act on another repository.
    if (inside(at, route.project)) {
      throw new Error(`${root} is a repository of its own in ${route.project}'s folders`);
    }
    if (inside(at, route.worktrees)) {
      throw new Error(
        `${at} is in ${route.project}'s worktrees folder, but not a worktree its .git records`,
      );
    }
  }
  return null;
}

/**
 * The routed project `cwd` is in (its folders, or a worktree of its repository wherever it is), or null: what the host
 * runs there runs what its VM wrote. Throws, saying why, where that can't be told.
 */
export function routedProject(cwd) {
  const routes = routedProjects();
  return routes.length === 0 ? null : (placeIn(real(cwd) ?? cwd, routes)?.route.project ?? null);
}

/**
 * git's environment in `cwd`: `env` as it is where no route names the project, else told its repository as the project
 * records it, hardened. Throws, saying why, for what host git there would read that the VM could have written.
 */
export function hostGitEnv(cwd, env) {
  const routes = routedProjects();
  if (routes.length === 0) return env;
  const place = placeIn(real(cwd) ?? cwd, routes);
  if (place === null) return env;
  // A main repository has none; git takes refs from one there whatever GIT_COMMON_DIR says.
  if (exists(NodePath.join(place.route.git, "commondir"))) {
    throw new Error(
      `${place.route.git}/commondir is there: a project's own repository has none, and git would take its refs from where it names`,
    );
  }
  // Another repository's objects, which git reads as this one's: what a push of a ref naming them would send.
  const alternates = ["alternates", "http-alternates"]
    .map((name) => NodePath.join(place.route.git, "objects", "info", name))
    .find(exists);
  if (alternates !== undefined) {
    throw new Error(
      `${alternates} is there: git would read objects from where it names as ${place.route.project}'s own`,
    );
  }
  const { route, gitDir, workTree } = place;
  const repository = notAFolder(route.git);
  if (repository !== null) throw new Error(repository);
  // Where git keeps its worktrees' admin folders, made by it: a link there has it make or read them where the VM chose.
  const admins = NodePath.join(route.git, "worktrees");
  const linkedAdmins = exists(admins) ? notAFolder(admins) : null;
  if (linkedAdmins !== null) throw new Error(linkedAdmins);
  if (!route.worktreeConfig) {
    const own = [gitDir, route.git]
      .map((folder) => NodePath.join(folder, "config.worktree"))
      .find(exists);
    if (own !== undefined) {
      throw new Error(
        `${own} is a worktree's own config, which its VM could write: the route allows it with "gitAllow": {"worktreeConfig": true}`,
      );
    }
  }
  for (const folder of new Set([route.git, gitDir])) {
    const modules = NodePath.join(folder, "modules");
    const linkedModules = exists(modules) ? notAFolder(modules) : null;
    if (linkedModules !== null) throw new Error(linkedModules);
    const unlisted = submodulesIn(modules).find((name) => !route.submodules.includes(name));
    if (unlisted !== undefined) {
      throw new Error(
        `${modules}/${unlisted} is a submodule's own git, which its VM could write: the route names it in "gitAllow": {"submodules": ["${unlisted}"]}`,
      );
    }
  }
  const odd = oddIn(route.git);
  if (odd !== null) throw new Error(odd);
  const old = attributesIgnored();
  if (old !== null)
    throw new Error(
      `this host's git, ${old}, can't be told to ignore a worktree's attributes: it needs 2.41`,
    );
  const inherited = Number(env.GIT_CONFIG_COUNT ?? 0);
  if (!Number.isInteger(inherited) || inherited < 0)
    throw new Error("GIT_CONFIG_COUNT isn't a count");
  const entries = [...HARDENED_GIT_CONFIG, ...hostOwnConfig()];
  const config = Object.fromEntries(
    entries.flatMap(([key, value], index) => [
      [`GIT_CONFIG_KEY_${inherited + index}`, key],
      [`GIT_CONFIG_VALUE_${inherited + index}`, value],
    ]),
  );
  const format = objectFormatOf(route.git);
  if (format === null) {
    throw new Error(
      `${route.git}/config names an object format git can't read here, so no empty tree can be its attributes`,
    );
  }
  return {
    ...env,
    ...config,
    GIT_CONFIG_COUNT: String(inherited + entries.length),
    GIT_DIR: gitDir,
    GIT_COMMON_DIR: route.git,
    GIT_WORK_TREE: workTree,
    GIT_ATTR_SOURCE: EMPTY_TREE[format],
  };
}

// What one of the workflows' git calls may take, a fetch of a large repository too: a FIFO a VM planted as a loose
// object, which no walk of .git reads, holds git with no end of its own (ADR 6).
export const GIT_DEADLINE_MS = 10 * 60 * 1000;

// What git may say on each of stdout and stderr, execFile's own bound: past it, git is stopped and its call fails.
const GIT_SAID_MAX = 1024 * 1024;

/**
 * `git args` in `cwd`, with `env` as hostGitEnv places it there, as `execFile` runs it and calls `done`, but in a process
 * group of its own that goes whole past `deadlineMs`: what git started (a local fetch's upload-pack, a transport) goes
 * with it (execFile can't start one so). The workflows run git here and in spawnGit alone
 * (apps/server/src/fork/hostGit.test.ts fails on any other). Throws where git there is refused.
 */
export const execGit = (cwd, args, env, done, deadlineMs = GIT_DEADLINE_MS) => {
  const child = NodeChildProcess.spawn("git", [...HOST_GIT, ...args], {
    cwd,
    env: hostGitEnv(cwd, env),
    detached: true,
  });
  const said = { stdout: [], stderr: [] };
  const sizes = { stdout: 0, stderr: 0 };
  const text = (stream) => Buffer.concat(said[stream]).toString("utf8");
  let stopped = null;
  let killed = false;
  let exited = false;
  let settled = false;
  // What git said is read no more, should one outside the group hold it open, and the group goes, once: its number
  // may be another's after.
  const stop = (why) => {
    if (killed) return;
    killed = true;
    stopped = why;
    child.stdout.destroy();
    child.stderr.destroy();
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      // None of the group is left.
    }
  };
  const settle = (error) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    done(error, text("stdout"), text("stderr"));
  };
  for (const stream of ["stdout", "stderr"]) {
    child[stream].on("data", (chunk) => {
      sizes[stream] += chunk.length;
      if (sizes[stream] <= GIT_SAID_MAX) said[stream].push(chunk);
      else stop(`git ${args[0]}: more than ${GIT_SAID_MAX} bytes on ${stream}, so it was stopped`);
    });
  }
  const timer = setTimeout(() => {
    // A git that ended, its output held open by what it left, ends as it did.
    stop(
      exited
        ? null
        : `git ${args[0]}: no end in ${Math.round(deadlineMs / 1000)} s, so it was stopped`,
    );
  }, deadlineMs);
  child.on("exit", () => {
    exited = true;
  });
  child.on("error", settle);
  child.on("close", (code, signal) => {
    if (stopped !== null) settle(Object.assign(new Error(stopped), { code, signal }));
    else if (code === 0) settle(null);
    else {
      const command = ["git", ...HOST_GIT, ...args].join(" ");
      settle(
        Object.assign(new Error(`Command failed: ${command}\n${text("stderr")}`), { code, signal }),
      );
    }
  });
  return child;
};

/** `git args` in `cwd`, as `spawn` starts it with `options`, with `env` as hostGitEnv places it there. Throws likewise. */
export const spawnGit = (cwd, args, env, options) =>
  NodeChildProcess.spawn("git", [...HOST_GIT, ...args], {
    ...options,
    cwd,
    env: hostGitEnv(cwd, env),
  });
