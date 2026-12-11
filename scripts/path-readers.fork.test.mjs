// check:changed runs the tests beside a changed file. A test elsewhere that reads one by path (readFileSync, new URL)
// wasn't run, and CI found what it would have: a change to dev-electron.mjs failed electron-launcher.test.mjs, which
// runs that file in a VM, in CI first.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, it } from "vite-plus/test";

import { pathReaderTests } from "./path-readers.fork.mjs";

const ROOT = NodePath.join(import.meta.dirname, "..");

it("a changed file selects the tests that read it by path", () => {
  const selected = pathReaderTests(ROOT, ["apps/desktop/scripts/dev-electron.mjs"]);
  assert.include(selected, "apps/desktop/scripts/electron-launcher.test.mjs");
  assert.notInclude(selected, "apps/desktop/scripts/dev-electron.mjs");
});

it("a path that only shares the file's name selects nothing", () => {
  // Joined here, so this file doesn't name the path itself.
  assert.deepEqual(
    pathReaderTests(ROOT, [["fork", "no-such-dir", "dev-electron.mjs"].join("/")]),
    [],
  );
});

it("a path from the root into a dot folder is the root's, not the test's own folder's", () => {
  assert.include(
    pathReaderTests(ROOT, [".github/scripts/ci-changes.cjs"]),
    "scripts/check-changed.test.ts",
  );
});

it("a search git couldn't run is an error, not an empty selection", () => {
  const notRepository = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "path-readers-"));
  try {
    assert.throws(() => pathReaderTests(notRepository, ["apps/x/y.mjs"]), /git grep/);
  } finally {
    NodeFS.rmSync(notRepository, { recursive: true, force: true });
  }
});
