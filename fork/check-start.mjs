// Fails a built server that doesn't start and stay up, run as a zone runs it (`bin.mjs serve` on loopback, no browser),
// in a scratch home. A build can break where tests run from source can't see it: its wording renames upstream's
// `t3_*` tools to `inv_*` but never touches a file under fork/ (fork/rebrand.ts), so a fork module that reaches an
// upstream tool by its source name finds nothing, and the server exits as it loads. usage: node fork/check-start.mjs <dist>
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

const freePort = () =>
  new Promise((resolve, reject) => {
    const server = NodeNet.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Ultra's deploy job runs check-dist with a zone's own variables set (INVAPP_HOME, INVAPP_ZONE, …): the server started
// here must never take one, or it would run in, or as, that zone. PATH and the rest pass through.
const outsideAnyZone = (env) =>
  Object.fromEntries(Object.entries(env).filter(([name]) => !/^(?:INVAPP|T3CODE)_/.test(name)));

/**
 * Whether the server in `dist` answers and is still running `settleMs` after it first did: `{ ok, said }`, where
 * `said` is why not and the end of what it printed.
 */
export async function startsAndStaysUp(dist, { timeoutMs = 90_000, settleMs = 5_000 } = {}) {
  const scratch = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "check-start-"));
  const port = await freePort();
  let printed = "";
  let exited = null;
  const server = NodeChildProcess.spawn(
    process.execPath,
    [
      NodePath.join(dist, "bin.mjs"),
      "serve",
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--no-browser",
      "--base-dir",
      NodePath.join(scratch, "base"),
    ],
    {
      env: {
        ...outsideAnyZone(process.env),
        HOME: NodePath.join(scratch, "home"),
        DO_NOT_TRACK: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
      // Its own process group, so stopping it stops what it started.
      detached: true,
    },
  );
  const keep = (chunk) => (printed = (printed + chunk).slice(-4_000));
  server.stdout.on("data", keep);
  server.stderr.on("data", keep);
  server.once("exit", (code, signal) => (exited = signal ?? code));
  const answers = async () => {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/.well-known/t3/environment`, {
        signal: AbortSignal.timeout(2_000),
      });
      return response.ok;
    } catch {
      return false;
    }
  };
  const verdict = async () => {
    const until = Date.now() + timeoutMs;
    while (!(await answers())) {
      if (exited !== null) return `it exited (${exited}) before it answered`;
      if (Date.now() > until) return `it didn't answer in ${timeoutMs / 1000} s`;
      await pause(250);
    }
    await pause(settleMs);
    if (exited !== null) return `it answered, then exited (${exited})`;
    if (!(await answers())) return "it answered, then stopped answering";
    return null;
  };
  try {
    const why = await verdict();
    return { ok: why === null, said: why === null ? "" : `${why}:\n${printed}` };
  } finally {
    if (exited === null) {
      try {
        process.kill(-server.pid, "SIGTERM");
      } catch {}
      for (let waited = 0; exited === null && waited < 10_000; waited += 100) await pause(100);
      if (exited === null)
        try {
          process.kill(-server.pid, "SIGKILL");
        } catch {}
    }
    NodeFS.rmSync(scratch, { recursive: true, force: true });
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { ok, said } = await startsAndStaysUp(process.argv[2]);
  console.log(ok ? "starts" : `doesn't stay up: ${said}`);
  process.exit(ok ? 0 : 1);
}
