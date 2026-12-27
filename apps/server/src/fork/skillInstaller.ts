// Skills installed once for every agent here: fetched from a git URL or a folder, and copied into each agent's user
// skills folder (`installFolders`). Each copy holds a marker naming its source, so the list is what's on disk, and an
// update or removal touches only Invincible's copies, never a same-named skill the user put there themselves.
import { ClaudeSettings, type ServerSettings } from "@t3tools/contracts/settings";
import {
  type InstalledSkill,
  SkillInstallError,
  type SkillInstallFolder,
  type SkillInstallFolderState,
  type SkillInstallsInstallResult,
  type SkillInstallsListResult,
  SkillInstallSource,
  type SkillInstallsRemoveResult,
  type SkillInstallsUpdateResult,
} from "@t3tools/contracts/skillInstalls";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import { parse as parseYaml } from "yaml";

import { resolveClaudeHomePath } from "../provider/Drivers/ClaudeHome.ts";
import { quoteColonPlainScalars } from "../provider/Drivers/skillFrontmatter.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";

const MARKER = ".invincible-skill.json";
/** The Agent Skills spec's rule for a skill's name, which is also its folder's. */
const NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const NAME_MAX = 64;
const MAX_FILES = 1000;
const MAX_BYTES = 20 * 1024 * 1024;
const MAX_SKILL_MD_BYTES = 256 * 1024;
const CLONE_TIMEOUT_MS = 120_000;
const CLONE_ENV = { GIT_TERMINAL_PROMPT: "0", LANGUAGE: "C" } satisfies NodeJS.ProcessEnv;
const GIT_LOCATION = /^(?:https?:\/\/|ssh:\/\/|git@[^:/\s]+:)/i;
const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

const AGENTS_SHARED = "Codex, OpenCode, Pi, Grok Build, fx";

const Marker = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  source: SkillInstallSource,
  installedAt: Schema.String,
});
type Marker = typeof Marker.Type;
const MarkerJson = Schema.fromJsonString(Marker);
const encodeMarker = Schema.encodeSync(MarkerJson);
const decodeMarker = Schema.decodeUnknownOption(MarkerJson);
const decodeClaudeSettings = Schema.decodeUnknownOption(ClaudeSettings);

const fail = (message: string) => new SkillInstallError({ message });

const isGitLocation = (location: string) => GIT_LOCATION.test(location);

const GITHUB_FOLDER =
  /^https:\/\/github\.com\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\/(?:tree|blob)\/([^/\s]+)(?:\/(.*?))?\/?$/;

/** A GitHub link to a folder or a SKILL.md, split into the repository, its branch and the folder. */
export const normalizeSource = (source: SkillInstallSource): SkillInstallSource => {
  const match = GITHUB_FOLDER.exec(source.location);
  if (match === null || source.ref !== undefined || source.subpath !== undefined) return source;
  const [, owner, repository, ref, inner] = match;
  const subpath = (inner ?? "").replace(/(?:^|\/)SKILL\.md$/, "");
  return {
    location: `https://github.com/${owner}/${repository}`,
    ...(ref === undefined ? {} : { ref }),
    ...(subpath === "" ? {} : { subpath }),
  };
};

/** A skill's name and description from its SKILL.md, or why it can't be installed. */
const readSkillMd = (
  text: string,
): { readonly name: string; readonly description: string } | { readonly problem: string } => {
  const match = FRONTMATTER.exec(text);
  if (!match) return { problem: "its SKILL.md has no frontmatter" };
  let parsed: unknown;
  try {
    parsed = parseYaml(match[1] ?? "");
  } catch {
    try {
      parsed = parseYaml(quoteColonPlainScalars(match[1] ?? ""));
    } catch {
      return { problem: "its SKILL.md frontmatter isn't valid YAML" };
    }
  }
  if (typeof parsed !== "object" || parsed === null)
    return { problem: "its SKILL.md frontmatter isn't valid YAML" };
  const name = "name" in parsed && typeof parsed.name === "string" ? parsed.name.trim() : "";
  const description =
    "description" in parsed && typeof parsed.description === "string"
      ? parsed.description.trim()
      : "";
  if (name === "") return { problem: "its SKILL.md has no name" };
  if (name.length > NAME_MAX || !NAME_PATTERN.test(name))
    return { problem: `its name "${name}" isn't lowercase letters, digits and single hyphens` };
  if (description === "") return { problem: `"${name}" has no description` };
  return { name, description };
};

type Instances = ServerSettings["providerInstances"];

/** The folders an install writes to, each with the agents that read it. */
const installFolders = Effect.fn("skillInstaller.folders")(function* (instances: Instances) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const exists = (directory: string) =>
    fileSystem.exists(directory).pipe(Effect.orElseSucceed(() => false));
  const folders = new Map<string, string>();
  const add = (directory: string, agents: string) => {
    const known = folders.get(directory);
    if (known === undefined) folders.set(directory, agents);
    else if (!known.split(", ").includes(agents)) folders.set(directory, `${known}, ${agents}`);
  };
  add(path.join(home, ".agents", "skills"), AGENTS_SHARED);

  // Claude's default home, then each Claude instance's own; only homes that exist, so nothing is made for an agent
  // that isn't set up here.
  const environment = yield* HostProcess.Environment;
  const claudeHomes = [yield* resolveClaudeHomePath({ homePath: "" }, environment)];
  for (const instance of Object.values(instances)) {
    if (instance.driver !== "claudeAgent" || instance.enabled === false) continue;
    const config = decodeClaudeSettings(instance.config ?? {});
    if (Option.isNone(config) || config.value.homePath.trim() === "") continue;
    claudeHomes.push(yield* resolveClaudeHomePath(config.value, environment));
  }
  for (const claudeHome of claudeHomes) {
    if (yield* exists(claudeHome)) add(path.join(claudeHome, "skills"), "Claude");
  }
  const gemini = path.join(home, ".gemini");
  if (yield* exists(gemini)) add(path.join(gemini, "config", "skills"), "Antigravity");
  return [...folders].map(([directory, agents]): SkillInstallFolder => ({ directory, agents }));
});

const readMarker = Effect.fn("skillInstaller.readMarker")(function* (skillDirectory: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const text = yield* fileSystem
    .readFileString(path.join(skillDirectory, MARKER))
    .pipe(Effect.option);
  return Option.flatMap(text, decodeMarker);
});

/** The skill folders a source holds: itself, or the folders in it or in its `skills/` that hold a SKILL.md. */
const findSkillDirectories = Effect.fn("skillInstaller.find")(function* (root: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const isFile = (file: string) =>
    fileSystem.stat(file).pipe(
      Effect.map((info) => info.type === "File"),
      Effect.orElseSucceed(() => false),
    );
  if (yield* isFile(path.join(root, "SKILL.md"))) return [root];
  const found: Array<string> = [];
  for (const base of [path.join(root, "skills"), root]) {
    const entries = yield* fileSystem
      .readDirectoryEntries(base)
      .pipe(Effect.orElseSucceed((): ReadonlyArray<FileSystem.DirectoryEntry> => []));
    for (const entry of entries.toSorted((a, b) => (a.name < b.name ? -1 : 1))) {
      if (entry.type !== "Directory" || entry.name.startsWith(".")) continue;
      const directory = path.join(base, entry.name);
      if (!found.includes(directory) && (yield* isFile(path.join(directory, "SKILL.md"))))
        found.push(directory);
    }
  }
  return found;
});

/** Every file under `directory` to copy, links and `.git` left out, within the size limits. */
const filesToCopy = Effect.fn("skillInstaller.files")(function* (directory: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const files: Array<string> = [];
  let bytes = 0;
  const walk: (relative: string) => Effect.Effect<void, SkillInstallError> = Effect.fn(
    "skillInstaller.walk",
  )(function* (relative: string) {
    const entries = yield* fileSystem
      .readDirectoryEntries(path.join(directory, relative))
      .pipe(Effect.mapError(() => fail("A skill's files can't be read.")));
    for (const entry of entries) {
      if (entry.name === ".git" || entry.name === MARKER) continue;
      const child = relative === "" ? entry.name : path.join(relative, entry.name);
      if (entry.type === "Directory") yield* walk(child);
      if (entry.type !== "File") continue;
      const info = yield* fileSystem
        .stat(path.join(directory, child))
        .pipe(Effect.mapError(() => fail("A skill's files can't be read.")));
      bytes += Number(info.size);
      files.push(child);
      if (files.length > MAX_FILES || bytes > MAX_BYTES)
        return yield* fail(
          `A skill can hold up to ${MAX_FILES} files and ${MAX_BYTES / 1024 / 1024} MB.`,
        );
    }
  });
  yield* walk("");
  return files;
});

interface FoundSkill {
  readonly name: string;
  readonly description: string;
  readonly directory: string;
  readonly files: ReadonlyArray<string>;
}

/** The skills a source holds, each checked; one that can't be installed fails the whole install. */
const readSkills = Effect.fn("skillInstaller.read")(function* (root: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directories = yield* findSkillDirectories(root);
  if (directories.length === 0)
    return yield* fail(
      "No skill there. A skill is a folder holding a SKILL.md; a source can also hold several, in it or in its skills folder.",
    );
  const skills: Array<FoundSkill> = [];
  for (const directory of directories) {
    const skillMd = path.join(directory, "SKILL.md");
    const size = yield* fileSystem.stat(skillMd).pipe(
      Effect.map((info) => Number(info.size)),
      Effect.orElseSucceed(() => 0),
    );
    if (size > MAX_SKILL_MD_BYTES)
      return yield* fail(`${path.basename(directory)}: its SKILL.md is larger than 256 KB.`);
    const text = yield* fileSystem
      .readFileString(skillMd)
      .pipe(
        Effect.mapError(() => fail(`${path.basename(directory)}: its SKILL.md can't be read.`)),
      );
    const read = readSkillMd(text);
    if ("problem" in read) return yield* fail(`${path.basename(directory)}: ${read.problem}.`);
    if (skills.some((skill) => skill.name === read.name))
      return yield* fail(`The source holds two skills named "${read.name}".`);
    skills.push({ ...read, directory, files: yield* filesToCopy(directory) });
  }
  return skills;
});

/** The source's folder, cloned into a scoped temporary folder for a git URL. */
const sourceRoot = Effect.fn("skillInstaller.source")(function* (source: SkillInstallSource) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  let root: string;
  if (isGitLocation(source.location)) {
    const git = yield* Effect.serviceOption(GitVcsDriver.GitVcsDriver);
    if (Option.isNone(git)) return yield* fail("This server can't fetch from git.");
    const temporary = yield* fileSystem
      .makeTempDirectoryScoped({ prefix: "invincible-skill-" })
      .pipe(Effect.mapError(() => fail("A temporary folder for the download can't be made.")));
    yield* git.value
      .execute({
        operation: "SkillInstaller.clone",
        cwd: temporary,
        args: [
          // No helper protocols, no submodules, no template hooks: only the repository's files.
          "-c",
          "protocol.ext.allow=never",
          "-c",
          "protocol.file.allow=never",
          "clone",
          "--quiet",
          "--depth",
          "1",
          "--no-recurse-submodules",
          "--template=",
          ...(source.ref === undefined ? [] : ["--branch", source.ref]),
          "--",
          source.location,
          "source",
        ],
        env: CLONE_ENV,
        timeoutMs: CLONE_TIMEOUT_MS,
        maxOutputBytes: 64 * 1024,
      })
      .pipe(
        Effect.mapError(() =>
          fail(
            source.ref === undefined
              ? "The repository can't be cloned. Check the URL and that this server can reach it."
              : `The repository can't be cloned at "${source.ref}". Check the URL, the branch or tag, and that this server can reach it.`,
          ),
        ),
      );
    root = path.join(temporary, "source");
  } else {
    const home = yield* HostProcess.HomeDirectory;
    root = path.resolve(expandHomePath(source.location, home));
    if (!path.isAbsolute(expandHomePath(source.location, home)))
      return yield* fail("Give a git URL, or a full path to a folder on this server.");
    if (source.ref !== undefined) return yield* fail("A branch or tag applies only to a git URL.");
    const info = yield* fileSystem
      .stat(root)
      .pipe(Effect.mapError(() => fail("That folder doesn't exist on this server.")));
    if (info.type !== "Directory") return yield* fail("That path isn't a folder.");
  }
  if (source.subpath === undefined) return root;
  const inner = path.resolve(root, source.subpath);
  const relative = path.relative(root, inner);
  if (relative.startsWith("..") || path.isAbsolute(relative))
    return yield* fail("The subfolder must be inside the source.");
  return inner;
});

/** Copies a skill into `folder`, unless a skill of that name that Invincible didn't install is there. */
const place = Effect.fn("skillInstaller.place")(function* (
  skill: FoundSkill,
  marker: Marker,
  folder: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const target = path.join(folder, skill.name);
  if (yield* fileSystem.exists(target)) {
    const existing = yield* readMarker(target);
    if (Option.isNone(existing) || existing.value.name !== skill.name)
      return "conflict" satisfies SkillInstallFolderState;
  }
  // Copied beside the target, then swapped in, so an agent never reads a half-written skill.
  const staging = `${target}.invincible-installing`;
  yield* fileSystem.remove(staging, { recursive: true, force: true });
  for (const file of skill.files) {
    const to = path.join(staging, file);
    yield* fileSystem.makeDirectory(path.dirname(to), { recursive: true });
    yield* fileSystem.copyFile(path.join(skill.directory, file), to);
  }
  yield* fileSystem.writeFileString(path.join(staging, MARKER), encodeMarker(marker));
  yield* fileSystem.remove(target, { recursive: true, force: true });
  yield* fileSystem.rename(staging, target);
  return "installed" satisfies SkillInstallFolderState;
});

const list = Effect.fn("skillInstaller.list")(function* (instances: Instances) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const folders = yield* installFolders(instances);
  const markers = new Map<string, Marker>();
  const placed = new Map<string, Set<string>>();
  const present = new Map<string, Set<string>>();
  for (const { directory } of folders) {
    const entries = yield* fileSystem
      .readDirectoryEntries(directory)
      .pipe(Effect.orElseSucceed((): ReadonlyArray<FileSystem.DirectoryEntry> => []));
    for (const entry of entries) {
      if (entry.type !== "Directory" && entry.type !== "SymbolicLink") continue;
      present.set(entry.name, (present.get(entry.name) ?? new Set()).add(directory));
      const marker = yield* readMarker(path.join(directory, entry.name));
      if (Option.isNone(marker) || marker.value.name !== entry.name) continue;
      const known = markers.get(entry.name);
      if (known === undefined || known.installedAt < marker.value.installedAt)
        markers.set(entry.name, marker.value);
      placed.set(entry.name, (placed.get(entry.name) ?? new Set()).add(directory));
    }
  }
  const skills = [...markers.values()]
    .toSorted((a, b) => (a.name < b.name ? -1 : 1))
    .map((marker): InstalledSkill => ({
      ...marker,
      folders: folders.map((folder) => ({
        ...folder,
        state: placed.get(marker.name)?.has(folder.directory)
          ? "installed"
          : present.get(marker.name)?.has(folder.directory)
            ? "conflict"
            : "missing",
      })),
    }));
  return { skills, folders } satisfies SkillInstallsListResult;
});

const install = Effect.fn("skillInstaller.install")(function* (
  instances: Instances,
  source: SkillInstallSource,
  only?: string,
) {
  const folders = yield* installFolders(instances);
  const root = yield* sourceRoot(source);
  const found = yield* readSkills(root);
  const skills = only === undefined ? found : found.filter((skill) => skill.name === only);
  if (skills.length === 0) return yield* fail(`The source no longer holds "${only}".`);
  const installedAt = DateTime.formatIso(yield* DateTime.now);
  const states = new Map<string, Map<string, SkillInstallFolderState>>();
  for (const skill of skills) {
    const marker: Marker = {
      name: skill.name,
      description: skill.description,
      source,
      installedAt,
    };
    const byFolder = new Map<string, SkillInstallFolderState>();
    for (const { directory } of folders) {
      byFolder.set(
        directory,
        yield* place(skill, marker, directory).pipe(
          Effect.mapError(() => fail(`"${skill.name}" can't be copied into ${directory}.`)),
        ),
      );
    }
    states.set(skill.name, byFolder);
  }
  return skills.map((skill): InstalledSkill => ({
    name: skill.name,
    description: skill.description,
    source,
    installedAt,
    folders: folders.map((folder) => ({
      ...folder,
      state: states.get(skill.name)?.get(folder.directory) ?? "missing",
    })),
  }));
});

const remove = Effect.fn("skillInstaller.remove")(function* (instances: Instances, name: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (!NAME_PATTERN.test(name)) return false;
  let removed = false;
  for (const { directory } of yield* installFolders(instances)) {
    const target = path.join(directory, name);
    const marker = yield* readMarker(target);
    if (Option.isNone(marker) || marker.value.name !== name) continue;
    yield* fileSystem
      .remove(target, { recursive: true })
      .pipe(Effect.mapError(() => fail(`"${name}" can't be removed from ${directory}.`)));
    removed = true;
  }
  return removed;
});

export class SkillInstaller extends Context.Service<
  SkillInstaller,
  {
    readonly list: Effect.Effect<SkillInstallsListResult, SkillInstallError>;
    readonly install: (
      source: SkillInstallSource,
    ) => Effect.Effect<SkillInstallsInstallResult, SkillInstallError>;
    readonly update: (name: string) => Effect.Effect<SkillInstallsUpdateResult, SkillInstallError>;
    readonly remove: (name: string) => Effect.Effect<SkillInstallsRemoveResult, SkillInstallError>;
  }
>()("t3/fork/skillInstaller") {}

const isSkillInstallError = Schema.is(SkillInstallError);

const make = Effect.gen(function* () {
  // The whole context, so a git driver the server has is found by the clone (`sourceRoot`).
  const context = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
  const registry = yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry);
  const settings = yield* Effect.serviceOption(ServerSettingsService);
  const instances: Effect.Effect<Instances> = Option.match(settings, {
    onNone: () => Effect.succeed({}),
    onSome: (service) =>
      service.getSettings.pipe(
        Effect.map(({ providerInstances }) => providerInstances),
        Effect.orElseSucceed(() => ({})),
      ),
  });
  // One change at a time, so two installs never swap the same folder.
  const lock = Semaphore.makeUnsafe(1);
  const run = <A, E>(
    use: (
      instances: Instances,
    ) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | Scope.Scope>,
  ) =>
    instances.pipe(
      Effect.flatMap(use),
      Effect.scoped,
      Effect.provideContext(context),
      Effect.tapError((error) => Effect.logWarning("fork.skill-installer.failed", error)),
      Effect.mapError((error) =>
        isSkillInstallError(error)
          ? error
          : fail("Skills can't be changed on this server right now."),
      ),
    );
  // Agents list skills from what they scanned: rescan every folder that was, and the agents themselves.
  const rescan = Effect.gen(function* () {
    if (Option.isNone(registry)) return;
    const providers = yield* registry.value.getProviders;
    const cwds = new Set(
      providers.flatMap((provider) => (provider.workspaceSnapshots ?? []).map(({ cwd }) => cwd)),
    );
    for (const cwd of cwds) yield* registry.value.rescanWorkspace(cwd);
    yield* registry.value.refresh().pipe(Effect.ignoreCause({ log: true }), Effect.forkDetach);
  });
  return SkillInstaller.of({
    list: run(list),
    install: Effect.fn("SkillInstaller.install")(function* (source) {
      const skills = yield* lock.withPermits(1)(
        run((known) => install(known, normalizeSource(source))),
      );
      yield* rescan;
      return { skills };
    }),
    update: Effect.fn("SkillInstaller.update")(function* (name) {
      const known = (yield* run(list)).skills.find((skill) => skill.name === name);
      if (known === undefined) return yield* fail(`"${name}" isn't installed by Invincible.`);
      const [skill] = yield* lock.withPermits(1)(
        run((instances) => install(instances, known.source, name)),
      );
      yield* rescan;
      if (skill === undefined) return yield* fail(`The source no longer holds "${name}".`);
      return { skill };
    }),
    remove: Effect.fn("SkillInstaller.remove")(function* (name) {
      const removed = yield* lock.withPermits(1)(run((instances) => remove(instances, name)));
      if (removed) yield* rescan;
      return { removed };
    }),
  });
});

export const layer = Layer.effect(SkillInstaller, make);
