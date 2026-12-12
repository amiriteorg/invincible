// check:changed runs the tests beside a changed file. A test elsewhere that reads one by path (readFileSync, new URL)
// wasn't run, and CI found what it would have: a change to dev-electron.mjs failed electron-launcher.test.mjs, which
// runs that file in a VM, in CI first.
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
