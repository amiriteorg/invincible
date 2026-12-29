// Builds the Windows app (x64, an NSIS installer, unsigned) on a Windows machine with Rust's MSVC toolchain, as
// fork/mac/build.sh does the Mac's: in a tree that is no git checkout (the icons and the packaging's words are rewritten in
// it), with no update feed. Nobody signs it, so Windows warns before a downloaded installer runs.
// usage: node fork/win/build.mjs <version> <out>
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const ROOT = NodePath.resolve(import.meta.dirname, "../..");
const TARGET = "x86_64-pc-windows-msvc";
const [version, out] = process.argv.slice(2);
const refuse = (why) => {
  console.error(why);
  process.exit(1);
};
if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/.test(version ?? "") || !out)
  refuse("usage: node fork/win/build.mjs <version> <out>");
if (process.platform !== "win32" || process.arch !== "x64") refuse("on Windows x64");
if (NodeFS.existsSync(NodePath.join(ROOT, ".git")))
  refuse("not in a git checkout: its files are rewritten");

const TOOLS = NodePath.join(ROOT, ".win-tools");
const env = Object.fromEntries(
  Object.entries(process.env).filter(
    // No update feed: upstream's packaging takes GITHUB_REPOSITORY as where updates come from.
    ([name]) => !/^(?:GITHUB_REPOSITORY|(?:INVAPP|T3CODE)_.*|PATH)$/i.test(name),
  ),
);
Object.assign(env, {
  PATH: [
    NodePath.join(TOOLS, "node_modules/.bin"),
    NodePath.join(ROOT, "node_modules/.bin"),
    process.env.PATH,
  ].join(NodePath.delimiter),
  CI: "1",
  DO_NOT_TRACK: "1",
  VP_REMOTE_CACHE: "off",
  CSC_IDENTITY_AUTO_DISCOVERY: "false",
  // The Desk's server says which build it is in Your machines: the commit, where git archive made the copy (buildStamp.ts).
  INVAPP_BUILD_KIND: "desk",
  // Built below. Asked to build it, upstream's script also wants Visual Studio's Spectre libraries, which this doesn't use.
  INVAPP_DESKTOP_REUSE_RESOURCE_MONITOR: "true",
});
const run = (command, args, options = {}) => {
  console.log(`> ${NodePath.basename(command)} ${args.join(" ")}`);
  const { status, error } = NodeChildProcess.spawnSync(command, args, {
    cwd: ROOT,
    env,
    stdio: "inherit",
    ...options,
  });
  if (status !== 0) refuse(`${command} ${args[0]}: ${error?.message ?? `exit ${status}`}`);
};
const node = (...args) => run(process.execPath, args);

const { packageManager } = JSON.parse(
  NodeFS.readFileSync(NodePath.join(ROOT, "package.json"), "utf8"),
);
const pnpm = packageManager.split("+")[0];
// npm is a .cmd here, which only a shell starts. Nothing in these words is a person's.
run("npm", ["install", "--prefix", ".win-tools", "--ignore-scripts", "--no-audit", pnpm], {
  shell: true,
});
// The one install script it needs: pnpm's own, which puts its Windows program where its command looks.
node(".win-tools/node_modules/pnpm/install.js");
const filters = [
  "t3...",
  "@t3tools/web...",
  "@t3tools/desktop...",
  "@t3tools/monorepo",
  "@t3tools/scripts",
];
run("pnpm", ["install", "--frozen-lockfile", ...filters.map((name) => `--filter=${name}`)], {
  shell: true,
});
node("fork/icons.mjs");
node(
  "fork/reword.mjs",
  "scripts/build-desktop-artifact.ts",
  "scripts/prepare-server-compile-cache.cjs",
  "apps/desktop/resources/installer.nsh",
);
run("cargo", [
  "build",
  "--locked",
  "--release",
  "--manifest-path=native/resource-monitor/Cargo.toml",
  `--target=${TARGET}`,
]);
node(
  "scripts/build-desktop-artifact.ts",
  "--platform=win",
  "--target=nsis",
  "--arch=x64",
  `--build-version=${version}`,
  "--verbose",
);
node("fork/check-dist.mjs", "apps/server/dist", "apps/desktop/dist-electron");

const release = NodePath.join(ROOT, "release");
const installers = NodeFS.readdirSync(release).filter((name) => name.endsWith(".exe"));
if (installers.length !== 1) refuse(`not one installer in release/: ${installers.join(", ")}`);
NodeFS.mkdirSync(out, { recursive: true });
const installer = NodePath.join(out, installers[0]);
NodeFS.copyFileSync(NodePath.join(release, installers[0]), installer);
const sum = NodeCrypto.createHash("sha256").update(NodeFS.readFileSync(installer)).digest("hex");
console.log(`built, unsigned: ${installer} (${NodeFS.statSync(installer).size} bytes)\n${sum}`);
