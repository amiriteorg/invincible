// electron-builder's afterPack in a copy that is built (fork/reword.mjs points the packaging here): upstream's own, then, for
// the Mac, the name macOS shows the app by (display-name.sh) and the release's bundled workflows in Contents/Resources/fork/workflows
// so the Desk server installs Bots on startup too. Runs before the app is signed, zipped or put in an image.
const NodeChildProcess = require("node:child_process");
const NodeFS = require("node:fs");
const NodePath = require("node:path");

function bundleWorkflows(app) {
  const source = NodePath.join(__dirname, "../workflows");
  const destination = NodePath.join(app, "Contents/Resources/fork/workflows");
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
}

module.exports = async (context) => {
  const upstream = await import("../../scripts/macos-after-pack.ts");
  await upstream.default(context);
  if (context.electronPlatformName !== "darwin") return;
  const app = NodePath.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  NodeChildProcess.execFileSync(NodePath.join(__dirname, "display-name.sh"), [app], {
    stdio: "inherit",
  });
  bundleWorkflows(app);
};
