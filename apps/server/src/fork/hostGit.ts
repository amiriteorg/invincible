// @effect-diagnostics nodeBuiltinImport:off
/**
 * The host's git in a repository whose agents run in its microVM (sandbox step 2b; fork/adr/0005). The VM writes the
 * project as the zone's user: all of .git but the config, hooks and info the broker pins read-only. So the host's git
 * there finds its repository by what was checked here, never by a .git file or commondir; refuses what the VM could have
 * pointed elsewhere or made config of; and runs nothing a config file or an attribute there names.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { VcsProcessExitError } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";

import { inside, loadRoutes, real, type Routed } from "./vmScope.ts";

const REFUSED = 78;

/** Over every config file (as `-c`), for each git the host runs in a routed repository. */
export const HARDENED_GIT_CONFIG: ReadonlyArray<readonly [string, string]> = [
  ["core.hooksPath", "/dev/null"],
  ["core.fsmonitor", "false"],
  ["diff.external", ""],
  ["core.sshCommand", ""],
  ["credential.helper", ""],
  ["gpg.program", "false"],
  ["protocol.ext.allow", "never"],
];

// Attributes from the empty tree, not the worktree: no merge driver, filter or textconv the VM's .gitattributes name.
const EMPTY_TREE = {
  sha1: "4b825dc642cb6eb9a060e54bf8d69288fbee4904",
  sha256: "6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321",
};
// GIT_ATTR_SOURCE's first release; an older git ignores it and reads the worktree's.
const ATTR_SOURCE_SINCE = [2, 40] as const;

/** Git's own options before its command that name where it works or which repository: `-C`, `--git-dir` and the rest. */
const TAKES_VALUE = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--attr-source",
]);
const SELECTORS = ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR"] as const;

export interface GitInput {
  readonly operation: string;
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd: string;
  readonly env?: NodeJS.ProcessEnv | undefined;
}

type ConfigEnv = (
  env: NodeJS.ProcessEnv,
  key: string,
  value: string,
  platform: NodeJS.Platform,
) => NodeJS.ProcessEnv;

export type HostGitPlace =
  | { readonly kind: "unrouted" }
  | { readonly kind: "refused"; readonly reason: string }
  | {
      readonly kind: "routed";
      readonly gitDir: string;
      readonly commonDir: string;
      readonly workTree: string;
    };

const small = (path: string) => {
  try {
    return NodeFS.statSync(path).size > 4096 ? null : NodeFS.readFileSync(path, "utf8");
  } catch {
    return null;
  }
};

const exists = (path: string) => {
  try {
    NodeFS.lstatSync(path);
    return true;
  } catch {
    return false;
  }
};

/** The folder at or above `at` that holds a `.git`, and what that `.git` is, or null where there's none. */
function repositoryOf(at: string) {
  for (let folder = at; ; folder = NodePath.dirname(folder)) {
    try {
      const stat = NodeFS.lstatSync(NodePath.join(folder, ".git"));
      const kind = stat.isSymbolicLink() ? "link" : stat.isDirectory() ? "folder" : "file";
      return { root: folder, kind } as const;
    } catch {
      // None here: git looks in the folder above.
    }
    if (folder === "/") return null;
  }
}

/**
 * The gitdir a `.git` file names, read as text: its `..` normalised, no link in or under any `.git` followed (the VM
 * writes a routed project's), only the folder holding that `.git` resolved. Null where it names none.
 */
function gitdirOf(root: string) {
  const named = /^gitdir: (.+)$/m.exec(small(NodePath.join(root, ".git")) ?? "")?.[1]?.trim();
  if (named === undefined) return null;
  const parts = NodePath.resolve(root, named).split("/");
  const index = parts.indexOf(".git");
  if (index < 0) return parts.join("/");
  const holder = real(parts.slice(0, index).join("/") || "/");
  return holder === null ? parts.join("/") : NodePath.join(holder, ...parts.slice(index));
}

/** Why `path`, in the project's .git, isn't a folder of its own there, or null. */
const notAFolder = (path: string) => {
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

/** Each submodule's own git under `modules`, as git names its folder there, to a depth no repository needs. */
function submodulesIn(modules: string, prefix = "", depth = 0): ReadonlyArray<string> {
  if (depth > 8) return [`${prefix}…`];
  let entries: NodeFS.Dirent[];
  try {
    entries = NodeFS.readdirSync(modules, { withFileTypes: true });
  } catch {
    return [];
  }
  const found: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const folder = NodePath.join(modules, entry.name);
    const name = `${prefix}${entry.name}`;
    if (["config", "hooks", "HEAD"].some((part) => exists(NodePath.join(folder, part)))) {
      found.push(name);
      found.push(...submodulesIn(NodePath.join(folder, "modules"), `${name}/modules/`, depth + 1));
    } else {
      found.push(...submodulesIn(folder, `${name}/`, depth + 1));
    }
  }
  return found;
}

/** Where `at`, a real path, is for the host's git: in no routed repository, refused, or the repository it checked. */
export function placeOf(at: string, routes: ReadonlyArray<Routed>): HostGitPlace {
  const repository = repositoryOf(at);
  const byFolder = routes.find(
    ({ project, worktrees }) => inside(at, project) || inside(at, worktrees),
  );
  const gitdir = repository?.kind === "file" ? gitdirOf(repository.root) : null;
  const route =
    byFolder ??
    routes.find(
      (one) =>
        (gitdir !== null && inside(gitdir, one.git)) ||
        (repository?.kind === "folder" && NodePath.join(repository.root, ".git") === one.git),
    );
  if (route === undefined) return { kind: "unrouted" };
  const refused = (reason: string): HostGitPlace => ({ kind: "refused", reason });
  if (repository === null)
    return refused(`${at} is in ${route.project}'s folders but in none of its worktrees`);
  const { root } = repository;
  let gitDir: string;
  if (repository.kind === "link") return refused(`${root}/.git is a symlink`);
  if (repository.kind === "folder") {
    if (root !== route.project || NodePath.join(root, ".git") !== route.git) {
      return refused(`${root} is a repository of its own in ${route.project}'s folders`);
    }
    gitDir = route.git;
  } else {
    if (gitdir === null || NodePath.dirname(gitdir) !== NodePath.join(route.git, "worktrees")) {
      return refused(
        `${root}/.git names ${gitdir ?? "nothing"}, not one of ${route.project}'s worktrees`,
      );
    }
    // The admin folder a folder of its own, as git made it: a link there takes git wherever the VM pointed it.
    const linked = notAFolder(NodePath.join(route.git, "worktrees")) ?? notAFolder(gitdir);
    if (linked !== null) return refused(linked);
    // GIT_COMMON_DIR rules config and objects, but git (2.39 to 2.55) still takes refs from the commondir file: one
    // naming another repository, as text, is refused, not just outranked.
    const common = small(NodePath.join(gitdir, "commondir"))?.trim();
    const named = common === undefined ? null : NodePath.resolve(gitdir, common);
    if (named !== route.git) {
      return refused(`${gitdir}/commondir names ${named ?? "nothing"}, not ${route.git}`);
    }
    gitDir = gitdir;
  }
  if (!route.gitAllow.worktreeConfig) {
    const own = [gitDir, route.git]
      .map((folder) => NodePath.join(folder, "config.worktree"))
      .find(exists);
    if (own !== undefined) {
      return refused(
        `${own} is a worktree's own config, which its VM could write: the route allows it with "gitAllow": {"worktreeConfig": true}`,
      );
    }
  }
  for (const folder of new Set([route.git, gitDir])) {
    const modules = NodePath.join(folder, "modules");
    const linkedModules = exists(modules) ? notAFolder(modules) : null;
    if (linkedModules !== null) return refused(linkedModules);
    const unlisted = submodulesIn(modules).find(
      (name) => !route.gitAllow.submodules.includes(name),
    );
    if (unlisted !== undefined) {
      return refused(
        `${modules}/${unlisted} is a submodule's own git, which its VM could write: the route names it in "gitAllow": {"submodules": ["${unlisted}"]}`,
      );
    }
  }
  return { kind: "routed", gitDir, commonDir: route.git, workTree: root };
}

/** Where a git call works, after its own `-C`s, and the repositories its options or environment name for it. */
function wherever(input: GitInput) {
  const named = SELECTORS.flatMap((name) => {
    const value = input.env?.[name];
    return value === undefined || value === "" ? [] : [NodePath.resolve(input.cwd, value)];
  });
  if (input.command !== "git") return { folder: input.cwd, named, explicit: named.length > 0 };
  let folder = input.cwd;
  let explicit = named.length > 0;
  for (let index = 0; index < input.args.length; index++) {
    const arg = input.args[index]!;
    if (!arg.startsWith("-")) break;
    const equals = arg.indexOf("=");
    const option = equals < 0 ? arg : arg.slice(0, equals);
    const attached = equals < 0 ? undefined : arg.slice(equals + 1);
    const value = TAKES_VALUE.has(option) ? (attached ?? input.args[++index] ?? "") : attached;
    if (option === "-C") folder = NodePath.resolve(folder, value ?? "");
    if (option === "--git-dir" || option === "--work-tree") {
      named.push(NodePath.resolve(folder, value ?? ""));
      explicit = true;
    }
    if (option === "--bare") explicit = true;
  }
  return { folder, named, explicit };
}

const versionOf = (text: string) =>
  /git version (\d+)\.(\d+)/.exec(text)?.slice(1, 3).map(Number) ?? null;

/**
 * `run`, VcsProcess's own, with each call in a routed repository checked and run hardened, and refused where it can't
 * be; with no route file named, `run` itself. `version` is git's `--version`, asked once.
 */
export function routedRun<I extends GitInput, A, E>(
  run: (input: I) => Effect.Effect<A, E>,
  options: {
    readonly routeFile: string | null;
    readonly owner?: number;
    readonly platform: NodeJS.Platform;
    readonly configEnv: ConfigEnv;
    readonly version: Effect.Effect<string, E>;
  },
): (input: I) => Effect.Effect<A, E | VcsProcessExitError> {
  const { routeFile, platform, configEnv } = options;
  if (routeFile === null) return run;
  const owner = options.owner ?? 0;
  // Why this host's git can't run hardened, or null; asked once, the first time it's needed.
  let tooOld: string | null | undefined;
  const versionCheck = Effect.gen(function* () {
    if (tooOld !== undefined) return tooOld;
    const text = (yield* options.version).trim();
    const version = versionOf(text);
    const [needMajor, needMinor] = ATTR_SOURCE_SINCE;
    tooOld =
      version === null
        ? `git's version can't be read from "${text}"`
        : version[0]! > needMajor || (version[0] === needMajor && version[1]! >= needMinor)
          ? null
          : `this host's git, ${text}, reads a worktree's attributes whatever it's told: it needs git ${needMajor}.${needMinor} or later`;
    return tooOld;
  });
  const refusal = (input: I, reason: string) =>
    new VcsProcessExitError({
      operation: input.operation,
      command: input.command,
      cwd: input.cwd,
      argumentCount: input.args.length,
      exitCode: REFUSED,
      detail: `invz-vm: ${reason}`,
    });
  return (input) =>
    Effect.gen(function* () {
      const routes = loadRoutes(routeFile, owner);
      if (routes.kind === "off") return yield* run(input);
      if (routes.kind === "refused") return yield* refusal(input, routes.reason);
      const { folder, named, explicit } = wherever(input);
      const places = [folder, ...named].map((path) => placeOf(real(path) ?? path, routes.routes));
      const refused = places.find((place) => place.kind === "refused");
      if (refused?.kind === "refused") return yield* refusal(input, refused.reason);
      const place = places.find((one) => one.kind === "routed");
      if (place?.kind !== "routed") return yield* run(input);
      const old = yield* versionCheck;
      if (old !== null) return yield* refusal(input, old);

      let env: NodeJS.ProcessEnv = { ...input.env };
      // Git itself is told where its repository is, as checked; other commands' gits find it, hardened all the same.
      if (!explicit && input.command === "git") {
        env = {
          ...env,
          GIT_DIR: place.gitDir,
          GIT_COMMON_DIR: place.commonDir,
          GIT_WORK_TREE: place.workTree,
        };
      }
      for (const [key, value] of HARDENED_GIT_CONFIG) {
        const added = configEnv({ ...process.env, ...env }, key, value, platform);
        if (Object.keys(added).length === 0) {
          return yield* refusal(
            input,
            "GIT_CONFIG_COUNT in this server's environment isn't a count",
          );
        }
        env = { ...env, ...added };
      }
      const format = /^\s*objectformat\s*=\s*sha256\s*$/im.test(
        small(NodePath.join(place.commonDir, "config")) ?? "",
      )
        ? "sha256"
        : "sha1";
      env.GIT_ATTR_SOURCE = EMPTY_TREE[format];
      return yield* run({ ...input, env });
    });
}

/** VcsProcess's `run`, routed by the route file the zone's unit names (INVAPP_VM_ROUTE): root's, so owner 0. */
export const routing = Effect.fn("HostGit.routing")(function* <I extends GitInput, A, E>(
  run: (input: I) => Effect.Effect<A, E>,
  options: { readonly configEnv: ConfigEnv; readonly version: Effect.Effect<string, E> },
) {
  const env = yield* HostProcess.Environment;
  const platform = yield* HostProcess.Platform;
  const named = env.INVAPP_VM_ROUTE?.trim();
  return routedRun(run, {
    routeFile: named === undefined || named === "" ? null : named,
    platform,
    configEnv: options.configEnv,
    version: options.version,
  });
});
