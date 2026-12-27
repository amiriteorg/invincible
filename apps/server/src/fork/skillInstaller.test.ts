// Skills installed once for every agent (fork/skillInstaller.ts): copied into each agent's skills folder, and never over
// a skill of the same name the user put there themselves.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerSettings from "../serverSettings.ts";
import * as SkillInstaller from "./skillInstaller.ts";

const skillMd = (name: string, description = `What ${name} does.`) =>
  `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n`;

/** An installer with a home of its own, where Claude is set up and Antigravity isn't. */
const setUp = Effect.fn("setUp")(function* (claudeInstanceHome?: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* fileSystem.makeTempDirectoryScoped({ prefix: "skill-home-" });
  const source = yield* fileSystem.makeTempDirectoryScoped({ prefix: "skill-source-" });
  yield* fileSystem.makeDirectory(path.join(home, ".claude"));
  const settings = ServerSettings.ServerSettingsService.layerTest(
    claudeInstanceHome === undefined
      ? {}
      : {
          providerInstances: {
            [ProviderInstanceId.make("claude-work")]: {
              driver: ProviderDriverKind.make("claudeAgent"),
              config: { homePath: claudeInstanceHome },
            },
          },
        },
  );
  const installer = yield* SkillInstaller.SkillInstaller.pipe(
    Effect.provide(
      SkillInstaller.layer.pipe(
        Layer.provide(settings),
        Layer.provide(Layer.succeed(HostProcess.HomeDirectory, home)),
        Layer.provide(Layer.succeed(HostProcess.Environment, {})),
      ),
    ),
  );
  const write = (file: string, text: string) =>
    fileSystem
      .makeDirectory(path.dirname(path.join(source, file)), { recursive: true })
      .pipe(Effect.andThen(fileSystem.writeFileString(path.join(source, file), text)));
  const read = (file: string) => fileSystem.readFileString(path.join(home, file));
  const exists = (file: string) => fileSystem.exists(path.join(home, file));
  return { installer, home, source, write, read, exists, fileSystem, path };
});

it.effect("installs each skill a source holds into every agent's folder, links left out", () =>
  Effect.gen(function* () {
    const { installer, source, write, read, exists, fileSystem, path } = yield* setUp();
    yield* write("skills/pdf-tools/SKILL.md", skillMd("pdf-tools"));
    yield* write("skills/pdf-tools/scripts/split.py", "print('split')\n");
    yield* write("skills/release-notes/SKILL.md", skillMd("release-notes"));
    yield* write("skills/release-notes/.git/HEAD", "ref: refs/heads/main\n");
    yield* write("README.md", "Not a skill.\n");
    yield* fileSystem.symlink(
      path.join(source, "README.md"),
      path.join(source, "skills/pdf-tools/link.md"),
    );

    const { skills } = yield* installer.install({ location: source });

    assert.deepStrictEqual(
      skills.map((skill) => [skill.name, skill.folders.map((folder) => folder.state)]),
      [
        ["pdf-tools", ["installed", "installed"]],
        ["release-notes", ["installed", "installed"]],
      ],
    );
    assert.deepStrictEqual(
      skills[0]?.folders.map((folder) => folder.agents),
      ["Codex, OpenCode, Pi, Grok Build, fx", "Claude"],
    );
    for (const folder of [".agents/skills", ".claude/skills"]) {
      assert.strictEqual(yield* read(`${folder}/pdf-tools/SKILL.md`), skillMd("pdf-tools"));
      assert.strictEqual(yield* read(`${folder}/pdf-tools/scripts/split.py`), "print('split')\n");
      assert.isFalse(yield* exists(`${folder}/pdf-tools/link.md`));
      assert.isFalse(yield* exists(`${folder}/release-notes/.git`));
    }
    assert.isFalse(yield* exists(".gemini"));
    const listed = yield* installer.list;
    assert.deepStrictEqual(
      listed.skills.map((skill) => skill.name),
      ["pdf-tools", "release-notes"],
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("leaves a user's own skill of the same name alone, through install and removal", () =>
  Effect.gen(function* () {
    const { installer, home, source, write, read, fileSystem, path } = yield* setUp();
    const mine = skillMd("pdf-tools", "My own.");
    yield* fileSystem.makeDirectory(path.join(home, ".claude/skills/pdf-tools"), {
      recursive: true,
    });
    yield* fileSystem.writeFileString(path.join(home, ".claude/skills/pdf-tools/SKILL.md"), mine);
    yield* write("SKILL.md", skillMd("pdf-tools"));

    const { skills } = yield* installer.install({ location: source });
    assert.deepStrictEqual(
      skills[0]?.folders.map((folder) => folder.state),
      ["installed", "conflict"],
    );
    assert.strictEqual(yield* read(".claude/skills/pdf-tools/SKILL.md"), mine);

    assert.isTrue((yield* installer.remove("pdf-tools")).removed);
    assert.isFalse(yield* fileSystem.exists(path.join(home, ".agents/skills/pdf-tools")));
    assert.strictEqual(yield* read(".claude/skills/pdf-tools/SKILL.md"), mine);
    assert.deepStrictEqual((yield* installer.list).skills, []);
    assert.isFalse((yield* installer.remove("pdf-tools")).removed);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("an update copies the source again; a broken source changes nothing", () =>
  Effect.gen(function* () {
    const { installer, source, write, read, exists, fileSystem, path } = yield* setUp();
    yield* write("SKILL.md", skillMd("pdf-tools"));
    yield* write("old.md", "old\n");
    yield* installer.install({ location: source });

    yield* write("SKILL.md", skillMd("pdf-tools", "Better."));
    yield* fileSystem.remove(path.join(source, "old.md"));
    const { skill } = yield* installer.update("pdf-tools");
    assert.strictEqual(skill.description, "Better.");
    assert.strictEqual(
      yield* read(".agents/skills/pdf-tools/SKILL.md"),
      skillMd("pdf-tools", "Better."),
    );
    assert.isFalse(yield* exists(".agents/skills/pdf-tools/old.md"));

    yield* write("SKILL.md", "---\nname: Not A Name\ndescription: x\n---\n");
    const refused = yield* installer.update("pdf-tools").pipe(Effect.flip);
    assert.include(refused.message, "isn't lowercase letters");
    assert.strictEqual(
      yield* read(".agents/skills/pdf-tools/SKILL.md"),
      skillMd("pdf-tools", "Better."),
    );
    const outside = yield* installer
      .install({ location: source, subpath: "../elsewhere" })
      .pipe(Effect.flip);
    assert.include(outside.message, "inside the source");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("a Claude instance with its own home gets the skill there too", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const work = yield* fileSystem.makeTempDirectoryScoped({ prefix: "claude-work-" });
    const { installer, source, write } = yield* setUp(work);
    yield* write("SKILL.md", skillMd("pdf-tools"));
    const { skills } = yield* installer.install({ location: source });
    assert.deepStrictEqual(
      skills[0]?.folders.map((folder) => [folder.directory.endsWith("skills"), folder.agents]),
      [
        [true, "Codex, OpenCode, Pi, Grok Build, fx"],
        [true, "Claude"],
        [true, "Claude"],
      ],
    );
    assert.isTrue(yield* fileSystem.exists(path.join(work, "skills/pdf-tools/SKILL.md")));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it("a GitHub link to a folder or a SKILL.md names the repository, its branch and the folder", () => {
  assert.deepStrictEqual(
    SkillInstaller.normalizeSource({
      location: "https://github.com/acme/skills/tree/main/skills/pdf-tools",
    }),
    { location: "https://github.com/acme/skills", ref: "main", subpath: "skills/pdf-tools" },
  );
  assert.deepStrictEqual(
    SkillInstaller.normalizeSource({
      location: "https://github.com/acme/skills/blob/v2/pdf-tools/SKILL.md",
    }),
    { location: "https://github.com/acme/skills", ref: "v2", subpath: "pdf-tools" },
  );
  assert.deepStrictEqual(
    SkillInstaller.normalizeSource({ location: "https://github.com/acme/skills/tree/main" }),
    { location: "https://github.com/acme/skills", ref: "main" },
  );
  const plain = { location: "https://github.com/acme/skills.git" };
  assert.strictEqual(SkillInstaller.normalizeSource(plain), plain);
});
