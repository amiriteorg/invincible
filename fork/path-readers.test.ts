// Run: node --test fork/path-readers.test.ts
// check:changed runs the tests beside a changed file. A test elsewhere that reads one by path (readFileSync, new URL)
// wasn't run, and CI found what it would have: a change to dev-electron.mjs failed electron-launcher.test.mjs, which
// runs that file in a VM, in CI first.
import * as NodeAssert from "node:assert/strict";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import { pathReaderTests } from "./path-readers.ts";

const ROOT = NodePath.join(import.meta.dirname, "..");

NodeTest.test("a changed file selects the tests that read it by path", () => {
  const selected = pathReaderTests(ROOT, ["apps/desktop/scripts/dev-electron.mjs"]);
  NodeAssert.ok(
    selected.includes("apps/desktop/scripts/electron-launcher.test.mjs"),
    selected.join(", "),
  );
  NodeAssert.ok(!selected.includes("apps/desktop/scripts/dev-electron.mjs"));
});

NodeTest.test("a path that only shares the file's name selects nothing", () => {
  // Joined here, so this file doesn't name the path itself.
  NodeAssert.deepEqual(
    pathReaderTests(ROOT, [["fork", "no-such-dir", "dev-electron.mjs"].join("/")]),
    [],
  );
});
