// acp-outside.mjs <command> [<argument>…] | --self-test: runs an ACP agent (the team's IA, agent-team.sh) behind a relay that
// answers the agent's own "outside the working directory" permission requests with reject_once, so they never reach the
// zone's server, which grants every read unasked (provider-acp clientPolicy.ts acpReadDisposition); IA then refuses the
// path itself (its src/tools/paths.ts checkAccess). Everything else passes through, whole lines at a time.
import * as NodeChildProcess from "node:child_process";

/**
 * IA's request (src/tools/paths.ts at 6a2a2a5): its title holds the phrase, or its "always" option is named so. Held
 * anywhere, not only at the end: the path before it is the model's, and a command quoting it is only refused (safe).
 */
export function isOutsideRequest(message) {
  if (
    message === null ||
    typeof message !== "object" ||
    message.method !== "session/request_permission"
  )
    return false;
  const title = String(message.params?.toolCall?.title ?? "");
  const options = Array.isArray(message.params?.options) ? message.params.options : [];
  return (
    title.includes(", outside the working directory") ||
    options.some((option) => option?.name === "Always allow outside the folder")
  );
}

/** The answer the relay gives in the server's place. */
export const refusal = (message) => ({
  jsonrpc: "2.0",
  id: message.id,
  result: { outcome: { outcome: "selected", optionId: "reject_once" } },
});

/** Whole lines of a stream, each handed on once its newline arrives; what's left at the end, as a last line. */
function lines(stream, onLine, onEnd) {
  let pending = "";
  stream.setEncoding("utf8");
  stream.on("data", (chunk) => {
    pending += chunk;
    let at;
    while ((at = pending.indexOf("\n")) !== -1) {
      onLine(pending.slice(0, at + 1));
      pending = pending.slice(at + 1);
    }
  });
  stream.on("end", () => {
    if (pending !== "") onLine(pending);
    onEnd();
  });
}

/** The relay over a child's stdio: the server's lines to it whole, its lines out but for the requests answered here. */
export function relay(child, { input, output, log }) {
  // Once the server's side has ended, so has the agent's input: nothing more is written to it, a refusal neither.
  const toAgent = (text) => {
    if (!child.stdin.writableEnded && !child.stdin.destroyed) child.stdin.write(text);
  };
  child.stdin.on("error", () => {});
  lines(input, toAgent, () => child.stdin.end());
  lines(
    child.stdout,
    (line) => {
      let message = null;
      try {
        message = JSON.parse(line);
      } catch {}
      if (isOutsideRequest(message)) {
        log(
          `acp-outside: refused ${JSON.stringify(message.params?.toolCall?.rawInput?.path ?? null)}\n`,
        );
        toAgent(`${JSON.stringify(refusal(message))}\n`);
      } else output.write(line);
    },
    () => {},
  );
}

async function selfTest() {
  // A stand-in agent: it asks once outside and once inside, and prints what it was answered.
  const agent = `
    const rl = require("node:readline").createInterface({ input: process.stdin });
    const ask = (id, title, options) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, method: "session/request_permission",
      params: { sessionId: "s", toolCall: { toolCallId: "t" + id, title, rawInput: { path: "/x" } }, options } }) + "\\n");
    rl.on("line", (line) => { const m = JSON.parse(line); process.stdout.write(JSON.stringify({ answered: m.id, with: m.result?.outcome?.optionId ?? null }) + "\\n"); if (m.id === 2) process.exit(0); });
    ask(1, "Read /x, outside the working directory", [{ optionId: "allow_always", name: "Always allow outside the folder", kind: "allow_always" }]);
    ask(2, "Run ls", [{ optionId: "allow_once", name: "Allow", kind: "allow_once" }]);
  `;
  const child = NodeChildProcess.spawn(process.execPath, ["-e", agent], {
    stdio: ["pipe", "pipe", "inherit"],
  });
  const seen = [];
  const { PassThrough } = await import("node:stream");
  const input = new PassThrough();
  const output = new PassThrough();
  output.setEncoding("utf8");
  output.on("data", (chunk) => seen.push(...chunk.split("\n").filter(Boolean)));
  relay(child, { input, output, log: () => {} });
  // The server answers what reaches it: the inside request alone.
  output.once("data", () =>
    input.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: 2, result: { outcome: { outcome: "selected", optionId: "allow_once" } } })}\n`,
    ),
  );
  const code = await new Promise((resolve) => child.on("exit", resolve));
  const parsed = seen.map((line) => JSON.parse(line));
  const ok =
    code === 0 &&
    !parsed.some((message) => message.id === 1) &&
    parsed.some((message) => message.answered === 1 && message.with === "reject_once") &&
    parsed.some((message) => message.id === 2) &&
    parsed.some((message) => message.answered === 2 && message.with === "allow_once");
  process.stdout.write(
    ok ? "acp-outside: refuses\n" : `acp-outside: SELF-TEST FAILED ${JSON.stringify(parsed)}\n`,
  );
  return ok ? 0 : 1;
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  if (argv[0] === "--self-test") process.exitCode = await selfTest();
  else if (argv.length === 0) {
    process.stderr.write("acp-outside.mjs <command> [<argument>…] | --self-test\n");
    process.exitCode = 2;
  } else {
    const child = NodeChildProcess.spawn(argv[0], argv.slice(1), {
      stdio: ["pipe", "pipe", "inherit"],
    });
    for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"])
      process.on(signal, () => child.kill(signal));
    relay(child, {
      input: process.stdin,
      output: process.stdout,
      log: (text) => process.stderr.write(text),
    });
    // The agent's end is the relay's: its last lines out first, then its code.
    child.on("close", (code, signal) => {
      process.stdout.write("", () => process.exit(code ?? (signal ? 128 : 1)));
    });
  }
}
