import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const CODE = /\.(?:[cm]?[jt]sx?)$/;
const TESTS = ["*.test.ts", "*.test.tsx", "*.test.mts", "*.test.js", "*.test.mjs", "*.test.cjs"];
// A quoted path, unless it's what an import takes: those are the import graph, which check:changed leaves to CI.
// check:changed runs these filtered to the changed files' cases; selected whole, they'd compile every client file.
const FILTERED = new Set([
  "apps/web/src/reactCompilerCoverage.test.ts",
  "apps/mobile/src/reactCompilerCoverage.test.ts",
]);
const QUOTED = /(\bfrom\s+|\bimport\s*\(\s*|\bimport\s+)?["'`]([^"'`\s$]+)["'`]/g;

/**
 * The test files that name a changed file by a path that resolves to it, not as an import: `readFileSync(new URL(
 * "./x.mjs", …))`, a script a test spawns, a path from the repository's root. check:changed runs the tests beside a
 * changed file; these read it from elsewhere, and CI would otherwise be the first to run them. Repository-relative.
 */
/** @param {string} root @param {ReadonlyArray<string>} files @returns {ReadonlyArray<string>} */
export function pathReaderTests(root, files) {
  const changed = new Set(files.filter((file) => CODE.test(file)));
  const names = [...new Set([...changed].map((file) => NodePath.posix.basename(file)))];
  if (names.length === 0) return [];
  // The Ultra gate runs from an export of the tree, with no .git: there git greps the folder, minding its .gitignore files.
  const top = (
    NodeChildProcess.spawnSync("git", ["rev-parse", "--show-toplevel"], {
      cwd: root,
      encoding: "utf8",
    }).stdout ?? ""
  ).trim();
  const indexed = top !== "" && NodeFS.realpathSync(top) === NodeFS.realpathSync(root);
  const grep = NodeChildProcess.spawnSync(
    "git",
    [
      "grep",
      ...(indexed ? [] : ["--no-index", "--exclude-standard"]),
      "-l",
      "-F",
      ...names.flatMap((name) => ["-e", name]),
      "--",
      ...TESTS.map((glob) => `:(glob)**/${glob}`),
      ":!.repos",
    ],
    { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  // Exit 1 is no match; anything else is a search that didn't run, and a check that passed on it would prove nothing.
  if (grep.error !== undefined || (grep.status !== 0 && grep.status !== 1)) {
    throw new Error(
      `git grep for the tests reading the changed files failed: ${(grep.stderr ?? "").trim()}`,
    );
  }
  const found = new Set();
  for (const test of grep.stdout.split("\n").filter(Boolean)) {
    if (changed.has(test) || FILTERED.has(test) || !NodeFS.existsSync(NodePath.join(root, test)))
      continue;
    const source = NodeFS.readFileSync(NodePath.join(root, test), "utf8");
    for (const [, imported, quoted] of source.matchAll(QUOTED)) {
      if (imported !== undefined) continue;
      const named = /^\.\.?\//.test(quoted)
        ? NodePath.posix.normalize(NodePath.posix.join(NodePath.posix.dirname(test), quoted))
        : NodePath.posix.normalize(quoted);
      if (changed.has(named)) {
        found.add(test);
        break;
      }
    }
  }
  return [...found].sort();
}
