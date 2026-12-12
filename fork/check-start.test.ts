// Run: node --test fork/check-start.test.ts
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import { startsAndStaysUp } from "./check-start.mjs";

/** A build whose bin.mjs is `source`: it reads `--port` as the server's would. */
async function check(source: string) {
  const dist = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "check-start-dist-"));
  try {
    NodeFS.writeFileSync(
      NodePath.join(dist, "bin.mjs"),
      `import * as NodeHttp from "node:http";\nconst port = Number(process.argv[process.argv.indexOf("--port") + 1]);\n${source}`,
    );
    return await startsAndStaysUp(dist, { timeoutMs: 10_000, settleMs: 1_500 });
  } finally {
    NodeFS.rmSync(dist, { recursive: true, force: true });
  }
}

const serve = `NodeHttp.createServer((request, response) => response.end("{}")).listen(port, "127.0.0.1");`;

NodeTest.test("a server that dies as it loads doesn't pass, and says why", async () => {
  const { ok, said } = await check(
    `throw new TypeError("Cannot read properties of undefined (reading 'parametersSchema')");`,
  );
  NodeAssert.equal(ok, false);
  NodeAssert.match(said, /exited .* before it answered/);
  NodeAssert.match(said, /parametersSchema/);
});

NodeTest.test("a server that answers and stays up passes", async () => {
  NodeAssert.deepEqual(await check(serve), { ok: true, said: "" });
});

NodeTest.test("a server that answers, then exits, doesn't pass", async () => {
  const { ok, said } = await check(`${serve}\nsetTimeout(() => process.exit(3), 500);`);
  NodeAssert.equal(ok, false);
  NodeAssert.match(said, /exited|stopped answering/);
});

// Ultra's deploy job runs check-dist with a zone's variables in its environment; the check's server must not see them.
NodeTest.test(
  "the server it starts sees no INVAPP_* or T3CODE_* variable it was run with",
  async () => {
    const sentinel = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "check-start-zone-"));
    const saved = { invapp: process.env.INVAPP_HOME, t3code: process.env.T3CODE_HOME };
    process.env.INVAPP_HOME = sentinel;
    process.env.T3CODE_HOME = sentinel;
    try {
      const { ok } = await check(
        `import * as NodeFS from "node:fs";\nfor (const home of [process.env.INVAPP_HOME, process.env.T3CODE_HOME]) if (home) NodeFS.writeFileSync(home + "/written", "");\n${serve}`,
      );
      NodeAssert.equal(ok, true);
      NodeAssert.deepEqual(NodeFS.readdirSync(sentinel), []);
    } finally {
      for (const [name, value] of [
        ["INVAPP_HOME", saved.invapp],
        ["T3CODE_HOME", saved.t3code],
      ] as const)
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      NodeFS.rmSync(sentinel, { recursive: true, force: true });
    }
  },
);
