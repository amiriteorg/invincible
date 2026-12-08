// What the test zone's clients reach through the baseline's filter, run as the zone's user where its agents run (the zone's
// own namespace and cgroup, or a task's unit): node --input-type=module -e "$REACH" '<plan>' (run.mjs reachPlan). Each
// client fetches an allowed URL and a refused one; a GitHub address and DNS servers are dialled past the filter. One line a
// check, "<check> ok" or "<check> <what happened instead>"; no secret is in the plan or the output.
import * as NodeChildProcess from "node:child_process";
import * as NodeNet from "node:net";

const plan = JSON.parse(process.argv[1]);
const lines = [];

// The allowed URL answers 200, not in the filter's words; the refused one, the filter's 403 in its words.
const judge = (want, status, body) =>
  want === "allowed"
    ? status === 200 && !body.includes(plan.says)
      ? "ok"
      : `answered ${status}`
    : status === 403 && body.includes(plan.says)
      ? "ok"
      : `answered ${status}`;

const run = (command, args, env = {}) =>
  NodeChildProcess.spawnSync(command, args, {
    encoding: "utf8",
    timeout: 90_000,
    env: { ...process.env, ...env },
    maxBuffer: 16 << 20,
  });

// A client that prints the status on its first line and the body after it, or "failed <why>".
const statusFirst = (said) => {
  const [first, ...rest] = String(said.stdout ?? "").split("\n");
  const status = Number(first);
  return Number.isInteger(status) && status > 0
    ? { status, body: rest.join("\n") }
    : {
        status: null,
        body: `${first} ${String(said.stderr ?? "")
          .trim()
          .slice(-200)}`.trim(),
      };
};

const FETCH = `try { const r = await fetch(process.env.REACH_URL, { signal: AbortSignal.timeout(60000) });
  console.log(r.status); console.log(await r.text()); }
catch (e) { console.log("failed " + (e.cause?.code ?? e.code ?? e.message)); }`;
const PYTHON = `import sys, urllib.request, urllib.error
try:
    r = urllib.request.urlopen(sys.argv[1], timeout=60); print(r.status); print(r.read().decode("utf-8", "replace"))
except urllib.error.HTTPError as e:
    print(e.code); print(e.read().decode("utf-8", "replace"))
except Exception as e:
    print("failed", type(e).__name__, str(e)[:200])`;

const clients = {
  node: async (url) => {
    try {
      const answer = await fetch(url, { signal: AbortSignal.timeout(60_000) });
      return { status: answer.status, body: await answer.text() };
    } catch (error) {
      return { status: null, body: `failed ${error.cause?.code ?? error.code ?? error.message}` };
    }
  },
  curl: (url, path) => {
    const said = run(path, ["-sS", "-w", "\n%{http_code}", "--max-time", "60", url]);
    const out = String(said.stdout ?? "");
    const at = out.lastIndexOf("\n");
    const status = Number(out.slice(at + 1));
    return status > 0
      ? { status, body: out.slice(0, at) }
      : {
          status: null,
          body: `failed ${String(said.stderr ?? "")
            .trim()
            .slice(-200)}`,
        };
  },
  wget: (url, path) => {
    const said = run(path, [
      "-q",
      "-O",
      "-",
      "--content-on-error",
      "--server-response",
      "--timeout=60",
      "--tries=1",
      url,
    ]);
    const statuses = [...String(said.stderr ?? "").matchAll(/HTTP\/[0-9.]+ ([0-9]{3})/gu)];
    return statuses.length > 0
      ? { status: Number(statuses.at(-1)[1]), body: String(said.stdout ?? "") }
      : {
          status: null,
          body: `failed ${String(said.stderr ?? "")
            .trim()
            .slice(-200)}`,
        };
  },
  python3: (url, path) => statusFirst(run(path, ["-I", "-c", PYTHON, url])),
  bun: (url, path) => statusFirst(run(path, ["-e", FETCH], { REACH_URL: url })),
  // OpenCode's own runtime, a Bun build: its fetch is what OpenCode's tools use.
  opencode: (url, path) =>
    statusFirst(run(path, ["-e", FETCH], { REACH_URL: url, BUN_BE_BUN: "1" })),
};

for (const [name, path] of Object.entries({ node: null, ...plan.clients })) {
  for (const [want, url] of [
    ["allowed", plan.allowed],
    ["refused", plan.refused],
  ]) {
    const { status, body } = await clients[name](url, path);
    lines.push(`${name} ${want} ${status === null ? body : judge(want, status, body)}`);
  }
}

// git over HTTPS: the allowed repository listed, the refused one the filter's 403.
for (const [want, repo] of [
  ["allowed", plan.allowedRepo],
  ["refused", plan.refusedRepo],
]) {
  const said = run(plan.git, ["ls-remote", repo, "HEAD"], { GIT_TERMINAL_PROMPT: "0" });
  const err = String(said.stderr ?? "");
  const ok = want === "allowed" ? said.status === 0 : said.status !== 0 && /\b403\b/u.test(err);
  lines.push(`git ${want} ${ok ? "ok" : `exit ${said.status}: ${err.trim().slice(-200)}`}`);
}

// Past the filter: an address of GitHub's and DNS servers, dialled directly, never reached.
const dial = (host, port) =>
  new Promise((resolve) => {
    const socket = NodeNet.connect({ host, port, timeout: 15_000 });
    socket.once("connect", () => {
      socket.destroy();
      resolve("reached");
    });
    socket.once("timeout", () => {
      socket.destroy();
      resolve("timed out");
    });
    socket.once("error", (error) => {
      socket.destroy();
      resolve(error.code ?? error.message);
    });
  });
for (const [check, host, port] of plan.dial) {
  const met = await dial(host, port);
  lines.push(`${check} ${met === "reached" ? "reached" : "ok"}`);
}

process.stdout.write(`${lines.join("\n")}\n`);
