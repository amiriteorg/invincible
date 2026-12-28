// The release's bundled workflows, put in a desktop app as it is packed (fork/mac/after-pack.cjs, fork/reword.mjs), so that its
// server installs Bots on startup too (apps/server/src/fork/bundledWorkflows.ts).
const NodeFS = require("node:fs");
const NodePath = require("node:path");

module.exports = function bundleWorkflows(destination) {
  const source = NodePath.join(__dirname, "workflows");
  NodeFS.rmSync(destination, { recursive: true, force: true });
  NodeFS.mkdirSync(NodePath.join(destination, "lib"), { recursive: true });
  // Every one of them, as the server picks which to install: a list here would leave a new one out of the app.
  for (const folder of ["", "lib"]) {
    for (const entry of NodeFS.readdirSync(NodePath.join(source, folder), {
      withFileTypes: true,
    })) {
      if (!entry.isFile() || !/(?<!\.test)\.[cm]?[jt]s$/u.test(entry.name)) continue;
      NodeFS.copyFileSync(
        NodePath.join(source, folder, entry.name),
        NodePath.join(destination, folder, entry.name),
      );
    }
  }
};
