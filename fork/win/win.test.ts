// Run: node --test fork/win/win.test.ts
// The Windows app's name and workflows, which fork/reword.mjs edits into upstream's packaging script. Only a Windows machine
// can build the app (fork/win/build.mjs); that the edits still meet the script, any can tell.
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import { DISPLAY_NAME } from "../ids.ts";
import { reworded } from "../reword.mjs";

const ROOT = NodePath.resolve(import.meta.dirname, "../..");
const SCRIPT = "scripts/build-desktop-artifact.ts";

NodeTest.test(
  "Windows shows the app by the fork's name, and its server's archive takes the workflows",
  () => {
    const built = reworded(NodeFS.readFileSync(NodePath.join(ROOT, SCRIPT), "utf8"), SCRIPT);
    NodeAssert.ok(built.includes(`shortcutName: "${DISPLAY_NAME}"`));
    NodeAssert.ok(built.includes(`uninstallDisplayName: "${DISPLAY_NAME} \${version}"`));
    // Before the archive is packed, or the app has none.
    const put = built.indexOf('import("../fork/bundled-workflows.cjs")');
    const packed = built.indexOf("yield* packWindowsServerAsar({");
    NodeAssert.ok(put > 0 && put < packed);
    // Only Windows takes the config's own afterPack: the Mac's and Linux's are set over it.
    NodeAssert.ok(!built.includes("prepare-server-compile-cache"));
  },
);

NodeTest.test("the server finds the workflows where its archive holds them", async () => {
  const stage = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "invincible-win-"));
  try {
    const { default: bundleWorkflows } = await import("../bundled-workflows.cjs");
    bundleWorkflows(NodePath.join(stage, "fork/workflows"));
    const { bundledWorkflowsNear } = await import("../../apps/server/src/fork/bundledWorkflows.ts");
    const near = bundledWorkflowsNear(NodePath.join(stage, "apps/server/dist/bin.mjs"));
    NodeAssert.equal("value" in near && near.value, NodePath.join(stage, "fork/workflows"));
  } finally {
    NodeFS.rmSync(stage, { recursive: true });
  }
});
