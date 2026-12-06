// The one place the checks gate runs a command: here, in the checkout, at nice 10, in its own process group, which the
// timeout or an abort kills whole. The verdict is the shell's exit; what it leaves running gets a short grace, then goes.
// The engine doesn't interrupt a step in flight, so a cancelled run's check runs on until it ends or times out. A
// microVM replaces this file alone. It never throws: a command that can't start comes back with its error.
import * as NodeChildProcess from "node:child_process";

const KEEP_BYTES = 64 * 1024;
const GRACE_MS = 3000;
// The server's secrets stay out of the checks, and so out of their output, which goes to the agent.
const SECRET_NAME = /key|token|secret|password|credential|auth/i;

export function runChecks({ command, cwd, timeoutMs, signal }) {
  return new Promise((resolve) => {
    const started = Date.now();
    let output = Buffer.alloc(0);
    let timedOut = false;
    let done = false;
    let exited;
    let grace;
    const child = NodeChildProcess.spawn("nice", ["-n", "10", "sh", "-c", command], {
      cwd,
      env: Object.fromEntries(
        Object.entries(process.env).filter(([name]) => !SECRET_NAME.test(name)),
      ),
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stop = () => {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {}
    };
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, timeoutMs);
    signal?.addEventListener("abort", stop, { once: true });
    const finish = (result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearTimeout(grace);
      signal?.removeEventListener("abort", stop);
      resolve({ ...result, output: output.toString("utf8"), durationMs: Date.now() - started });
    };
    const keep = (chunk) => {
      output = Buffer.concat([output, chunk]);
      if (output.length > KEEP_BYTES) output = output.subarray(output.length - KEEP_BYTES);
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    child.on("error", (error) =>
      finish({ exitCode: null, signal: null, timedOut, error: error.code ?? error.message }),
    );
    child.on("exit", (exitCode, killedBy) => {
      clearTimeout(timer);
      exited = { exitCode, signal: timedOut ? null : killedBy, timedOut, error: null };
      grace = setTimeout(() => {
        stop();
        child.stdout.destroy();
        child.stderr.destroy();
        finish(exited);
      }, GRACE_MS);
    });
    // Every pipe closed. What the shell left behind with its output redirected still goes before the verdict.
    child.on("close", () => {
      if (exited === undefined) return;
      stop();
      finish(exited);
    });
    if (signal?.aborted) stop();
  });
}
