// The wording (fork/rebrand.ts) on files that are run as they are, not bundled, in a copy that is built: the desktop
// app's packaging script (scripts/build-desktop-artifact.ts) names its id, product, schemes, homepage and the texts macOS
// asks with; its afterPack for the Mac becomes the fork's (fork/mac/after-pack.cjs), and its Windows app gets the fork's
// name and workflows. Upstream's files stay upstream's in the repository, so they merge. A git checkout is refused: this
// rewrites files. usage: node fork/reword.mjs <file>...
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { rebrand } from "./rebrand.ts";

const ROOT = NodePath.resolve(import.meta.dirname, "..");

/** Besides the words, each must be in its file once, or nothing is written; a copy that has it already keeps it. */
export const EDITS = [
  {
    file: "scripts/build-desktop-artifact.ts",
    from: '"scripts/macos-after-pack.ts"',
    to: '"fork/mac/after-pack.cjs"',
  },
  // Windows shows the app by its shortcut's name (fork/ids.ts DISPLAY_NAME); the program and its folder stay as they are.
  {
    file: "scripts/build-desktop-artifact.ts",
    from: "buildConfig.nsis = {\n",
    to: 'buildConfig.nsis = { shortcutName: "Invincible Wrangler", uninstallDisplayName: "Invincible Wrangler ${version}",\n',
  },
  // In the server's archive, as the installer may hold 80 loose files and the workflows alone are over 40.
  {
    file: "scripts/build-desktop-artifact.ts",
    from: `    path.join(serverStageDir, "apps/server/dist"),
    input.asarPath,
  );\n`,
    to: `    path.join(serverStageDir, "apps/server", "dist"),
    input.asarPath,
  );
  yield* Effect.promise(async () =>
    (await import("../fork/bundled-workflows.cjs")).default(path.join(serverStageDir, "fork/workflows")),
  );\n`,
  },
  // Upstream builds its Windows app on Linux, which can't make the compile cache. Made on Windows it is 240 more loose files.
  {
    file: "scripts/build-desktop-artifact.ts",
    from: 'afterPack: (yield* Path.Path).join(yield* RepoRoot, "scripts/prepare-server-compile-cache.cjs"),\n',
    to: "afterPack: undefined,\n",
  },
  // T3's own artwork, compiled: macOS 26 would draw it over the .icns, which is the fork's (fork/icons.mjs).
  {
    file: "scripts/build-desktop-artifact.ts",
    from: `      extraResources: [
        {
          from: path.join(
            repoRoot,
            "assets",
            updateChannel === "nightly" ? "nightly" : "prod",
            "Assets.car",
          ),
          to: "Assets.car",
        },
      ],
      category: "public.app-category.developer-tools",
      extendInfo: {
        CFBundleIconName: "app-icon",\n`,
    to: `      extraResources: [],
      category: "public.app-category.developer-tools",
      extendInfo: {\n`,
  },
];

/** A file (its path from the repository's root) as the copy's build runs it: the wording, then its edits. */
export function reworded(text, file) {
  let out = rebrand(text, NodePath.join(ROOT, file));
  for (const edit of EDITS.filter((one) => one.file === file)) {
    const from = out.split(edit.from).length - 1;
    const to = out.split(edit.to).length - 1;
    // A build retried in the copy it reworded finds the edit made, exactly: nothing else is let through.
    if (from === 0 && to === 1) continue;
    if (from !== 1 || to !== 0)
      throw new Error(
        `${file}: ${JSON.stringify(edit.from)} is there ${from} times and ${JSON.stringify(edit.to)} ${to}, not one of them once`,
      );
    out = out.replace(edit.from, () => edit.to);
  }
  return out;
}

if (import.meta.main) {
  if (NodeFS.existsSync(NodePath.join(ROOT, ".git"))) {
    console.error(
      "reword.mjs rewrites upstream's files: run it in a copy that is built, not in a checkout",
    );
    process.exit(1);
  }
  const files = process.argv.slice(2);
  if (files.length === 0) throw new Error("usage: reword.mjs <file>...");
  // Each file as it will be, before one is written: an edit that doesn't meet its file stops with the copy as it was.
  const made = files.map((file) => {
    const at = NodePath.resolve(ROOT, file);
    const before = NodeFS.readFileSync(at, "utf8");
    const name = NodePath.relative(ROOT, at).split(NodePath.sep).join("/");
    return { file, at, before, after: reworded(before, name) };
  });
  for (const { file, at, before, after } of made) {
    NodeFS.writeFileSync(at, after);
    console.log(`${file}: ${before === after ? "unchanged" : "reworded"}`);
  }
}
