// Run: node --test fork/baseline/meter.test.ts
// The team benchmark's runs through invincible-agent's metering proxy (ADR-team-benchmark.md, decision 4): each arm's
// client and upstream, a cap of 1.5 X, and a run opened and closed on the proxy's control socket, against a stand-in.
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import { METER_URL, meterClose, meterOpen, meterRunFor } from "./meter.mjs";

NodeTest.test(
  "each arm's meter run: its harness's client, bound to its own upstream, at 1.5 X",
  () => {
    NodeAssert.equal(METER_URL, "http://127.0.0.1:38787");
    for (const [arm, client, upstream] of [
      ["A", "invincible-agent", "deepseek"],
      ["B", "invincible-agent", "deepseek"],
      ["C", "invincible-agent", "deepseek"],
      ["D", "claude-code", "deepseek-anthropic"],
      ["E", "opencode", "deepseek"],
    ])
      NodeAssert.deepEqual(meterRunFor({ id: `held-1-${arm.toLowerCase()}`, arm }, 2), {
        run: `team-benchmark/held-1-${arm.toLowerCase()}`,
        capUsd: 3,
        upstreams: [upstream],
        client,
        base: `http://127.0.0.1:38787/${upstream}`,
      });
    NodeAssert.throws(() => meterRunFor({ id: "x", arm: "F" }, 2), /no arm F/u);
  },
);

NodeTest.test(
  "a run is opened and closed on the control socket, its spend, requests and refusals read back",
  async (t) => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "inv-meter-"));
    const socket = NodePath.join(dir, "control.sock");
    const seen: { method: string; url: string; body: unknown }[] = [];
    const server = NodeHttp.createServer((req, res) => {
      let text = "";
      req.on("data", (chunk) => (text += chunk));
      req.on("end", () => {
        seen.push({ method: req.method!, url: req.url!, body: text ? JSON.parse(text) : null });
        res.setHeader("content-type", "application/json");
        if (req.method === "POST" && req.url === "/runs") {
          const { capUsd } = JSON.parse(text);
          if (capUsd > 10)
            return res
              .writeHead(402)
              .end(JSON.stringify({ error: "the day's cap can't hold that run" }));
          return res.end(JSON.stringify({ token: "meter-abc" }));
        }
        if (req.method === "DELETE" && req.url === "/runs/meter-abc")
          return res.end(
            JSON.stringify({
              run: "team-benchmark/held-1-d",
              spentUsd: 1.25,
              requests: 40,
              refused: { runCap: 0, dayCap: 0, busy: 2, runBusy: 0 },
            }),
          );
        res.writeHead(404).end(JSON.stringify({ error: "no open run with that token" }));
      });
    });
    await new Promise<void>((resolve) => server.listen(socket, resolve));
    t.after(() => {
      server.close();
      NodeFS.rmSync(dir, { recursive: true, force: true });
    });
    const run = meterRunFor({ id: "held-1-d", arm: "D" }, 2);
    NodeAssert.equal(await meterOpen(run, { socket }), "meter-abc");
    NodeAssert.deepEqual(seen[0], {
      method: "POST",
      url: "/runs",
      body: {
        run: "team-benchmark/held-1-d",
        capUsd: 3,
        upstreams: ["deepseek-anthropic"],
        client: "claude-code",
      },
    });
    NodeAssert.deepEqual(await meterClose("meter-abc", { socket }), {
      spentUsd: 1.25,
      requests: 40,
      refused: { runCap: 0, dayCap: 0, busy: 2, runBusy: 0 },
    });
    // A run the meter won't open, or a close of a token it doesn't know: the runner's error, said as the meter says it.
    await NodeAssert.rejects(
      meterOpen({ ...run, capUsd: 20 }, { socket }),
      /the meter refused the run \(402\): the day's cap can't hold that run/u,
    );
    await NodeAssert.rejects(
      meterClose("meter-zzz", { socket }),
      /the meter couldn't close the run \(404\): no open run with that token/u,
    );
    await NodeAssert.rejects(
      meterOpen(run, { socket: NodePath.join(dir, "none.sock") }),
      /the meter's control socket/u,
    );
  },
);
