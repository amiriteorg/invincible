// Keeps the agents installed in a zone's home (npm -g --prefix ~/.local) on the newest builds its server can drive, as the
// zone's user (invz-agents.service). A new version's signatures are checked on a throwaway install, then its --version must
// name it or the old one goes back. Skipped while a CI job runs: a gate's browser tests time out beside a download (5 Dec).
// usage: node agents-update.mjs   (exit 1 when an agent failed to update)
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

/** The agents kept current: the command, its npm package, the tags followed, and the lowest major the server drives. */
export const AGENTS = [
  // npm's "next" is Claude Code's newest build, "latest" its release; "stable" trails them.
  { command: "claude", pkg: "@anthropic-ai/claude-code", tags: ["next", "latest"], minMajor: 2 },
  // OpenCode 2 is its own package. Its "dev", "beta" and "next" builds are versioned 0.0.0-<tag>-<n>, which the server
  // reads as OpenCode 1 (packages/provider-opencode/src/server/versionProbe.ts): they count only once one is a 2.x release.
  {
    command: "opencode",
    pkg: "@opencode/cli",
    tags: ["latest", "next", "beta", "dev"],
    minMajor: 2,
  },
];

const RELEASE = /^(\d+)\.(\d+)\.(\d+)$/;

/** A version the server can drive: a release, no prerelease or build part, at the agent's lowest major or above. */
export function drivable(agent, version) {
  const match = RELEASE.exec(typeof version === "string" ? version : "");
  return match !== null && Number(match[1]) >= agent.minMajor;
}

/** Whether release a is newer than release b (both x.y.z). */
export function newer(a, b) {
  const [x, y] = [a, b].map((v) => RELEASE.exec(v)?.slice(1).map(Number) ?? [-1, -1, -1]);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

/** The newest drivable version the agent's followed tags name, or null. */
export function pick(agent, distTags) {
  let best = null;
  for (const tag of agent.tags) {
    const version = distTags?.[tag];
    if (drivable(agent, version) && (best === null || newer(version, best))) best = version;
  }
  return best;
}

/** Whether a process named Runner.Worker (a CI runner's job) runs on this machine. */
export function ciJobRunning(proc = "/proc") {
  for (const pid of NodeFS.readdirSync(proc)) {
    if (!/^\d+$/.test(pid)) continue;
    try {
      if (NodeFS.readFileSync(NodePath.join(proc, pid, "comm"), "utf8").trim() === "Runner.Worker")
        return true;
    } catch {
      // gone, or not ours to read
    }
  }
  return false;
}

function run(command, args, options = {}) {
  const result = NodeChildProcess.spawnSync(command, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 15 * 60 * 1000,
    ...options,
  });
  return { code: result.status ?? 1, out: `${result.stdout ?? ""}${result.stderr ?? ""}` };
}

function main() {
  const home = NodeOS.homedir();
  const prefix = NodePath.join(home, ".local");
  const npm = NodePath.join(NodePath.dirname(process.execPath), "npm");
  if (ciJobRunning()) {
    console.log("a CI job runs on this machine: nothing updated, the next run will");
    return 0;
  }
  let failed = 0;
  for (const agent of AGENTS) {
    const said = (what) => console.log(`${agent.command}: ${what}`);
    let installed;
    try {
      const manifest = NodePath.join(prefix, "lib/node_modules", agent.pkg, "package.json");
      installed = JSON.parse(NodeFS.readFileSync(manifest, "utf8")).version;
    } catch {
      said("not installed here, left alone");
      continue;
    }
    const view = run(npm, ["view", agent.pkg, "dist-tags", "--json"]);
    let target = null;
    try {
      target = view.code === 0 ? pick(agent, JSON.parse(view.out)) : null;
    } catch {
      target = null;
    }
    if (target === null) {
      said(
        `no version its tags (${agent.tags.join(", ")}) name that the server can drive; ${installed} stays`,
      );
      if (view.code !== 0) failed++;
      continue;
    }
    if (!newer(target, installed)) {
      said(`${installed}, current (newest: ${target})`);
      continue;
    }
    // Its signatures, on a throwaway install in the zone's home (not a dot folder: npm refuses that name).
    const scratch = NodeFS.mkdtempSync(NodePath.join(home, "agents-update-"));
    try {
      const steps = [
        ["init", "-y"],
        ["install", "--ignore-scripts", "--no-audit", "--no-fund", `${agent.pkg}@${target}`],
        ["audit", "signatures"],
      ];
      const bad = steps
        .map((step) => ({ step, ...run(npm, step, { cwd: scratch }) }))
        .find((r) => r.code !== 0);
      if (bad !== undefined) {
        said(
          `${target} not installed: npm ${bad.step[0]} failed: ${bad.out.trim().split("\n").slice(-3).join(" / ")}`,
        );
        failed++;
        continue;
      }
    } finally {
      NodeFS.rmSync(scratch, { recursive: true, force: true });
    }
    const global = (version) =>
      run(npm, [
        "install",
        "-g",
        "--prefix",
        prefix,
        "--no-audit",
        "--no-fund",
        `${agent.pkg}@${version}`,
      ]);
    const installing = global(target);
    const answer = run(NodePath.join(prefix, "bin", agent.command), ["--version"]);
    if (installing.code === 0 && answer.code === 0 && answer.out.includes(target)) {
      said(`${installed} -> ${target}`);
      continue;
    }
    failed++;
    const back = global(installed);
    said(
      `${target} did not answer as itself (${answer.out.trim().slice(0, 120)}); ${installed} ${back.code === 0 ? "back" : "NOT back"}`,
    );
  }
  return failed === 0 ? 0 : 1;
}

if (
  process.argv[1] &&
  NodeURL.pathToFileURL(NodePath.resolve(process.argv[1])).href === import.meta.url
) {
  process.exitCode = main();
}
