// Shared: launch the installed app on a scratch HOME with a debugging port, and process-tree helpers.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
// playwright-core resolves from the checkout's scripts package.
const require = NodeModule.createRequire(new URL("../../../scripts/package.json", import.meta.url));
export const { chromium } = require("playwright-core");
export const APP =
  process.env.BENCH_APP ?? "/Applications/Invincible Desk.app/Contents/MacOS/Invincible";
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function launch(homeArg, port, extraArgs = []) {
  const home = NodePath.resolve(homeArg);
  // A debugging port already answering could be another app's: the harness would drive that one.
  try {
    NodeChildProcess.execFileSync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN"], {
      stdio: "ignore",
    });
    throw new Error(`port ${port} is already listening; stop that process or pick another port`);
  } catch (error) {
    if (error.status !== 1) throw error;
  }
  // Own temp dir: the backend's compile cache lives under TMPDIR, shared with the owner's app otherwise.
  NodeFS.mkdirSync(`${home}/tmp`, { recursive: true });
  const env = {
    HOME: home,
    USER: process.env.USER,
    LOGNAME: process.env.LOGNAME,
    TMPDIR: `${home}/tmp/`,
    PATH: `${home}/bin:/usr/bin:/bin:/usr/sbin:/sbin`,
    SHELL: "/bin/zsh",
    LANG: "en_US.UTF-8",
    INVAPP_HOME: `${home}/.invincible-app`,
    INVAPP_DISABLE_AUTO_UPDATE: "1",
    INVAPP_AUTO_BOOTSTRAP_PROJECT_FROM_CWD: "0",
    OTEL_SDK_DISABLED: "true",
  };
  const t0 = performance.now();
  const wall0 = Date.now();
  const child = NodeChildProcess.spawn(
    APP,
    [`--remote-debugging-port=${port}`, "--use-mock-keychain", ...extraArgs],
    {
      env,
      cwd: home,
      stdio: ["ignore", "ignore", "ignore"],
      detached: false,
    },
  );
  return { child, t0, wall0 };
}

export function descendants(root) {
  const out = NodeChildProcess.execFileSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8" });
  const kids = new Map();
  for (const line of out.trim().split("\n")) {
    const [pid, ppid] = line.trim().split(/\s+/).map(Number);
    if (!kids.has(ppid)) kids.set(ppid, []);
    kids.get(ppid).push(pid);
  }
  const all = [root];
  for (let i = 0; i < all.length; i++) all.push(...(kids.get(all[i]) ?? []));
  return all;
}

export function procInfo(pids) {
  const out = NodeChildProcess.execFileSync(
    "ps",
    ["-o", "pid=,rss=,time=,command=", "-p", pids.join(",")],
    {
      encoding: "utf8",
    },
  );
  return out
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(l);
      const parts = m[3].split(":").map(Number);
      let cpu = 0;
      for (const p of parts) cpu = cpu * 60 + p;
      return { pid: +m[1], rssKiB: +m[2], cpuSec: cpu, command: m[4] };
    });
}

export function kindOf(command) {
  if (/--type=renderer/.test(command)) return "renderer";
  if (/--type=gpu-process/.test(command)) return "gpu";
  if (/--type=utility/.test(command)) return "utility";
  if (/compileCache\.cjs|server.*bin\.mjs|dist\/bin/.test(command)) return "backend";
  if (/resource-monitor/.test(command)) return "resource-monitor";
  if (/SnapShot/.test(command)) return "snapshot-worker";
  if (/crashpad/.test(command)) return "crashpad";
  if (/MacOS\/Invincible$|MacOS\/Invincible --remote/.test(command)) return "main";
  return "other";
}

// phys_footprint per pid in bytes, via footprint -j, its file in `dir` (the scratch home's tmp, not the owner's).
export function footprints(pids, dir) {
  const file = `${dir}/fp-${process.pid}.json`;
  try {
    NodeChildProcess.execFileSync(
      "footprint",
      [...pids.flatMap((p) => ["-p", String(p)]), "-j", file, "--noCategories"],
      { stdio: "ignore" },
    );
  } catch {}
  const j = JSON.parse(NodeFS.readFileSync(file, "utf8"));
  NodeFS.rmSync(file, { force: true });
  const res = {};
  for (const p of j.processes ?? []) res[p.pid] = p.footprint;
  return { res, raw: j };
}

export async function connect(port, timeoutMs = 60000) {
  const start = performance.now();
  for (;;) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (r.ok) break;
    } catch {}
    if (performance.now() - start > timeoutMs) throw new Error("no CDP");
    await sleep(25);
  }
  const cdpAt = performance.now();
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  return { browser, cdpAt };
}

export async function appPage(browser, timeoutMs = 60000) {
  const start = performance.now();
  for (;;) {
    for (const ctx of browser.contexts())
      for (const p of ctx.pages()) {
        const u = p.url();
        if (u && !u.startsWith("devtools:") && u !== "about:blank") return p;
      }
    if (performance.now() - start > timeoutMs) throw new Error("no app page");
    await sleep(25);
  }
}

export async function stop(child) {
  const pids = descendants(child.pid);
  child.kill("SIGTERM");
  const until = performance.now() + 15000;
  while (performance.now() < until) {
    const alive = pids.filter((p) => {
      try {
        process.kill(p, 0);
        return true;
      } catch {
        return false;
      }
    });
    if (alive.length === 0) return;
    await sleep(200);
  }
  for (const p of pids) {
    try {
      process.kill(p, "SIGKILL");
    } catch {}
  }
}
