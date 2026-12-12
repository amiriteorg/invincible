// Run: node --test fork/no-phone-home.test.ts
// The server, started as a person would start it (its defaults, a new home), reaches nothing outside this machine on its
// own (FORK.md, "Off"). fork/outbound.mjs refuses and writes down every attempt, so nothing leaves while it runs.
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

const ROOT = NodePath.resolve(import.meta.dirname, "..");
/** A program asked for a newest version, which goes to its registry from a process the preload can't see. */
const LOOKUP =
  /\bbrew (?:info|outdated|update)\b|\b(?:npm|pnpm|bun|yarn) (?:view|info|show|outdated|pack)\b|\bmise latest\b/;
/** How long it runs after it listens: its startup work (agents' probes, catalogs, version lookups) starts in the first seconds. */
const WATCH_MS = 20_000;

/** A port no one listens on now (the server's `--port` takes no 0). */
async function freePort(): Promise<number> {
  const probe = NodeNet.createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address() as NodeNet.AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

NodeTest.test("a new server contacts no host outside this machine", async () => {
  const port = String(await freePort());
  const scratch = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "no-phone-home-"));
  const outbound = NodePath.join(scratch, "outbound.jsonl");
  NodeFS.mkdirSync(NodePath.join(scratch, "home"));
  const environment = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !/^(?:T3CODE|INVAPP)_|^NODE_OPTIONS$/.test(name),
    ),
  );
  const server = NodeChildProcess.spawn(
    process.execPath,
    [
      `--import=${NodePath.join(import.meta.dirname, "outbound.mjs")}`,
      "src/bin.ts",
      "--base-dir",
      NodePath.join(scratch, "base"),
      "--host",
      "127.0.0.1",
      "--port",
      port,
      "--no-browser",
    ],
    {
      cwd: NodePath.join(ROOT, "apps/server"),
      env: {
        ...environment,
        HOME: NodePath.join(scratch, "home"),
        TMPDIR: scratch,
        OUTBOUND_FILE: outbound,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let said = "";
  try {
    await new Promise<void>((resolve, reject) => {
      const listen = (chunk: Buffer) => {
        said += chunk;
        if (/Listening on http:\/\/127\.0\.0\.1:/.test(said)) resolve();
      };
      server.stdout.on("data", listen);
      server.stderr.on("data", listen);
      server.once("exit", (code) =>
        reject(new Error(`the server exited (${code}) before it listened:\n${said}`)),
      );
    });
    // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- "nothing reached out" has no event to await: a window of the real server's own startup is the claim.
    await new Promise((resolve) => setTimeout(resolve, WATCH_MS));
    const attempts = NodeFS.existsSync(outbound)
      ? NodeFS.readFileSync(outbound, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line))
      : [];
    const reached = attempts.filter(
      (attempt) => attempt.kind !== "spawn" || LOOKUP.test(attempt.what),
    );
    NodeAssert.deepEqual(
      reached,
      [],
      `it reached out:\n${reached.map((one) => `${one.kind} ${one.what}`).join("\n")}`,
    );
  } finally {
    if (server.exitCode === null && server.signalCode === null) {
      const exited = new Promise((resolve) => server.once("exit", resolve));
      server.kill("SIGTERM");
      await exited;
    }
    NodeFS.rmSync(scratch, { recursive: true, force: true });
  }
});
