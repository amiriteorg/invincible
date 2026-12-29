// electron-builder's afterPack in a copy that is built (fork/reword.mjs points the packaging here): upstream's own, then, for
// the Mac, the name macOS shows the app by (display-name.sh) and the release's bundled workflows in Contents/Resources/fork/workflows
// so the Desk server installs Bots on startup too. Runs before the app is signed, zipped or put in an image.
const NodeChildProcess = require("node:child_process");
const NodePath = require("node:path");

const bundleWorkflows = require("../bundled-workflows.cjs");

module.exports = async (context) => {
  const upstream = await import("../../scripts/macos-after-pack.ts");
  await upstream.default(context);
  if (context.electronPlatformName !== "darwin") return;
  const app = NodePath.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  NodeChildProcess.execFileSync(NodePath.join(__dirname, "display-name.sh"), [app], {
    stdio: "inherit",
  });
  bundleWorkflows(NodePath.join(app, "Contents/Resources/fork/workflows"));
};
