// Run: node --test fork/baseline/meter.test.ts
// The team benchmark's runs through invincible-agent's metering proxy (ADR-team-benchmark.md, decision 4): each arm's
// client and upstream, a cap of 1.5 X, and a run opened and closed on the proxy's control socket, against a stand-in.
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import { METER_URL, meterClose, meterOpen, meterRunFor, meterStatus } from "./meter.mjs";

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
        // The proxy says a run is stopped (a reply at another speed or tier) only while it's open.
        if (req.method === "GET" && req.url === "/runs")
          return res.end(
            JSON.stringify({ runs: [{ run: "team-benchmark/held-1-d", stopped: true }] }),
          );
        if (req.method === "GET" && req.url === "/status")
          return res.end(
            JSON.stringify({
              day: "2026-12-13",
              dayCapUsd: 50,
              spentTodayUsd: 9.5,
              committedUsd: 12.75,
            }),
          );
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
    NodeAssert.deepEqual(await meterClose("meter-abc", { socket, run: run.run }), {
      spentUsd: 1.25,
      requests: 40,
      refused: { runCap: 0, dayCap: 0, busy: 2, runBusy: 0 },
      stopped: true,
    });
    // The meter's own day, everything on it: what the evals' day cap counts.
    NodeAssert.deepEqual(await meterStatus({ socket }), {
      day: "2026-12-13",
      spentTodayUsd: 9.5,
      committedUsd: 12.75,
    });
    // A run the meter won't open, or a close of a token it doesn't know: the runner's error, said as the meter says it.
    await NodeAssert.rejects(
      meterOpen({ ...run, capUsd: 20 }, { socket }),
      /the meter refused the run \(402\): the day's cap can't hold that run/u,
    );
    await NodeAssert.rejects(
      meterClose("meter-zzz", { socket, run: "team-benchmark/none" }),
      /the meter couldn't close the run \(404\): no open run with that token/u,
    );
    await NodeAssert.rejects(
      meterOpen(run, { socket: NodePath.join(dir, "none.sock") }),
      /the meter's control socket/u,
    );
  },
);

/** meter-route.sh in a folder standing for /, with stand-ins: the proxy's runs, the drivers running, systemctl's calls. */
function route(
  t: NodeTest.TestContext,
  args: string[],
  { runs = "[]", driver = "", baseline = false, at = "", readyAfter = 0 } = {},
) {
  const root = at || NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "inv-meter-route-"));
  const bin = NodePath.join(root, "bin");
  if (!at) {
    t.after(() => NodeFS.rmSync(root, { recursive: true, force: true }));
    NodeFS.mkdirSync(bin);
    NodeFS.mkdirSync(NodePath.join(root, "etc/invmeter"), { recursive: true });
    NodeFS.writeFileSync(
      NodePath.join(root, "etc/invmeter/meter.json"),
      `${JSON.stringify({ listen: ["127.0.0.1:38787"], maxInFlight: 8 }, null, 2)}\n`,
    );
  }
  const calls = NodePath.join(root, "calls");
  const stub = (name: string, body: string) =>
    NodeFS.writeFileSync(
      NodePath.join(bin, name),
      `#!/bin/sh\nprintf '%s\\n' "${name} $*" >> '${calls}'\n${body}\n`,
      {
        mode: 0o755,
      },
    );
  // The proxy as it restarts: its control socket answers a status call only after readyAfter refused ones.
  const tries = NodePath.join(root, "status-tries");
  NodeFS.writeFileSync(tries, "0");
  stub(
    "curl",
    `case "$*" in *runs*) echo '{"runs": ${runs}}' ;; *status*) n=$(($(cat '${tries}') + 1)); echo $n > '${tries}'; [ $n -gt ${readyAfter} ] || { echo "curl: (7) Failed to connect" >&2; exit 7; }; echo '{}' ;; *) echo '{}' ;; esac`,
  );
  stub("sleep", "exit 0");
  stub("pgrep", driver ? `case "$*" in *'${driver}'*) exit 0 ;; esac; exit 1` : "exit 1");
  stub(
    "systemctl",
    `case "$*" in *is-active*invz-baseline*) exit ${baseline ? 0 : 3} ;; *show*ControlGroup*) echo /${sliceCgroup("invz-meter-proxy.slice")}/invmeter.service ;; esac`,
  );
  const ran = NodeChildProcess.spawnSync(
    "bash",
    [NodePath.join(import.meta.dirname, "meter-route.sh"), ...args],
    {
      encoding: "utf8",
      env: { PATH: `${bin}:/usr/bin:/bin`, METER_ROUTE_ROOT: root },
    },
  );
  const read = (path: string) =>
    NodeFS.existsSync(NodePath.join(root, path))
      ? NodeFS.readFileSync(NodePath.join(root, path), "utf8")
      : null;
  return { ...ran, root, read, calls: () => read("calls") ?? "" };
}

// systemd nests a slice under one per dash of its name: a-b-c.slice is a.slice/a-b.slice/a-b-c.slice.
const sliceCgroup = (slice: string) => {
  const parts = slice.replace(/\.slice$/u, "").split("-");
  return parts.map((_, index) => `${parts.slice(0, index + 1).join("-")}.slice`).join("/");
};

NodeTest.test("a slice's cgroup path follows systemd's dash rule", () => {
  NodeAssert.equal(
    sliceCgroup("invz-meter-proxy.slice"),
    "invz.slice/invz-meter.slice/invz-meter-proxy.slice",
  );
  NodeAssert.equal(sliceCgroup("system.slice"), "system.slice");
});

NodeTest.test("the meter's route: a dry run changes nothing and says what --yes would", (t) => {
  const dry = route(t, []);
  NodeAssert.equal(dry.status, 0, dry.stderr);
  NodeAssert.match(dry.stdout, /^a dry run: nothing changed\. With --yes:$/mu);
  NodeAssert.match(dry.stdout, /maxInFlight 8 -> 16, maxInFlightPerRun 4 \(the default\) -> 8/u);
  NodeAssert.match(dry.stdout, /Slice=invz-meter-proxy\.slice/u);
  NodeAssert.match(dry.stdout, /restart invmeter\.service/u);
  NodeAssert.equal(dry.read("etc/systemd/system/invmeter.service.d/invz-meter-slice.conf"), null);
  NodeAssert.equal(dry.read("etc/invmeter/meter.json.before-meter-route"), null);
  NodeAssert.deepEqual(JSON.parse(dry.read("etc/invmeter/meter.json")!), {
    listen: ["127.0.0.1:38787"],
    maxInFlight: 8,
  });
  NodeAssert.doesNotMatch(dry.calls(), /^systemctl (restart|daemon-reload)/mu);
  // Refused while in use even as a dry run, and an unknown argument refused.
  NodeAssert.equal(route(t, [], { runs: '[{"run": "tb2"}]' }).status, 1);
  NodeAssert.equal(route(t, ["--bogus"]).status, 1);
});

NodeTest.test(
  "the meter's route: invmeter into its slice with 16 slots, 8 a run; refused while it's in use",
  (t) => {
    const moved = route(t, ["--yes"]);
    NodeAssert.equal(moved.status, 0, moved.stderr);
    NodeAssert.match(
      moved.stdout,
      /maxInFlight 8 -> 16, maxInFlightPerRun 4 \(the default\) -> 8/u,
    );
    NodeAssert.match(
      moved.read("etc/systemd/system/invmeter.service.d/invz-meter-slice.conf")!,
      /^Slice=invz-meter-proxy\.slice$/mu,
    );
    NodeAssert.ok(moved.read("etc/systemd/system/invz-meter.slice") !== null);
    NodeAssert.ok(moved.read("etc/systemd/system/invz-meter-proxy.slice") !== null);
    const config = JSON.parse(moved.read("etc/invmeter/meter.json")!);
    NodeAssert.deepEqual(
      [config.maxInFlight, config.maxInFlightPerRun, config.listen],
      [16, 8, ["127.0.0.1:38787"]],
    );
    NodeAssert.deepEqual(
      JSON.parse(moved.read("etc/invmeter/meter.json.before-meter-route")!).maxInFlight,
      8,
    );
    NodeAssert.match(moved.calls(), /^systemctl restart invmeter\.service$/mu);
    // In use: an open run, a driver of a benchmark that uses the proxy, or a baseline batch; nothing changed, no restart.
    for (const [why, options] of [
      [/open runs/u, { runs: '[{"run": "tb2"}]' }],
      [/a benchmark that uses the proxy runs \(swebv-heldout/u, { driver: "swebv-heldout" }],
      [/a benchmark that uses the proxy runs \(harbor/u, { driver: "harbor" }],
      [/a baseline batch runs/u, { baseline: true }],
    ] as const) {
      const refused = route(t, ["--yes"], options);
      NodeAssert.equal(refused.status, 1, String(why));
      NodeAssert.match(refused.stderr, why);
      NodeAssert.equal(
        refused.read("etc/systemd/system/invmeter.service.d/invz-meter-slice.conf"),
        null,
      );
      NodeAssert.doesNotMatch(refused.calls(), /systemctl restart/u);
    }
  },
);

// systemd counts the proxy started before it listens: a check straight after the restart met a socket not there yet.
NodeTest.test(
  "the meter's route waits for the proxy to answer after each restart, and fails if it never does",
  (t) => {
    const moved = route(t, ["--yes"], { readyAfter: 3 });
    NodeAssert.equal(moved.status, 0, moved.stderr);
    NodeAssert.equal(moved.calls().match(/^curl .*status$/gmu)?.length, 4);
    const back = route(t, ["--rollback", "--yes"], { at: moved.root, readyAfter: 3 });
    NodeAssert.equal(back.status, 0, back.stderr);
    NodeAssert.equal(back.calls().match(/^curl .*status$/gmu)?.length, 8, "the rollback waits too");
    const never = route(t, ["--yes"], { readyAfter: 1000 });
    NodeAssert.equal(never.status, 1);
    NodeAssert.match(never.stderr, /doesn't answer on its control socket/u);
  },
);

NodeTest.test(
  "the meter's route undone: a dry run first, then its slice and drop-in gone, its slots as before, restarted",
  (t) => {
    const moved = route(t, ["--yes"]);
    NodeAssert.equal(moved.status, 0, moved.stderr);
    const dryBack = route(t, ["--rollback"], { at: moved.root });
    NodeAssert.equal(dryBack.status, 0, dryBack.stderr);
    NodeAssert.match(
      dryBack.stdout,
      /maxInFlight 16 -> 8, maxInFlightPerRun 8 -> 4 \(the default\)/u,
    );
    NodeAssert.ok(
      dryBack.read("etc/systemd/system/invmeter.service.d/invz-meter-slice.conf") !== null,
      "the dry run took nothing away",
    );
    const back = route(t, ["--rollback", "--yes"], { at: moved.root });
    NodeAssert.equal(back.status, 0, back.stderr);
    for (const path of [
      "etc/systemd/system/invmeter.service.d/invz-meter-slice.conf",
      "etc/systemd/system/invz-meter.slice",
      "etc/systemd/system/invz-meter-proxy.slice",
      "etc/invmeter/meter.json.before-meter-route",
    ])
      NodeAssert.equal(back.read(path), null, path);
    NodeAssert.deepEqual(JSON.parse(back.read("etc/invmeter/meter.json")!), {
      listen: ["127.0.0.1:38787"],
      maxInFlight: 8,
    });
    NodeAssert.equal(back.calls().match(/^systemctl restart invmeter\.service$/gmu)?.length, 2);
    NodeAssert.equal(
      route(t, ["--rollback", "--yes"], { at: moved.root, runs: '[{"run": "x"}]' }).status,
      1,
    );
  },
);

NodeTest.test(
  "the meter's route after a reinstall: a rewritten meter.json is backed up anew, and a rollback puts back the slots alone",
  (t) => {
    const moved = route(t, ["--yes"]);
    NodeAssert.equal(moved.status, 0, moved.stderr);
    const config = NodePath.join(moved.root, "etc/invmeter/meter.json");
    // A reinstall (invincible-agent's install-ultra.sh) rewrites meter.json: a new upstream, the slots back to 8 and none.
    const reinstalled = {
      listen: ["127.0.0.1:38787"],
      maxInFlight: 8,
      upstreams: { "deepseek-anthropic": {} },
    };
    NodeFS.writeFileSync(config, `${JSON.stringify(reinstalled, null, 2)}\n`);
    const again = route(t, ["--yes"], { at: moved.root });
    NodeAssert.equal(again.status, 0, again.stderr);
    NodeAssert.match(
      again.stdout,
      /meter\.json changed since the backup beyond its slots \(a reinstall\?\): backed up anew/u,
    );
    NodeAssert.deepEqual(JSON.parse(NodeFS.readFileSync(config, "utf8")), {
      ...reinstalled,
      maxInFlight: 16,
      maxInFlightPerRun: 8,
    });
    NodeAssert.deepEqual(
      JSON.parse(NodeFS.readFileSync(`${config}.before-meter-route`, "utf8")),
      reinstalled,
      "the backup is the reinstall's",
    );
    // Another reinstall after the route, then a rollback: the slots go back, the reinstall's upstreams stay.
    const later = {
      ...reinstalled,
      maxInFlight: 16,
      maxInFlightPerRun: 8,
      upstreams: { "deepseek-anthropic": {}, x: {} },
    };
    NodeFS.writeFileSync(config, `${JSON.stringify(later, null, 2)}\n`);
    const back = route(t, ["--rollback", "--yes"], { at: moved.root });
    NodeAssert.equal(back.status, 0, back.stderr);
    NodeAssert.match(
      back.stdout,
      /meter\.json changed since the backup beyond its slots \(a reinstall\?\): only the slots go back/u,
    );
    NodeAssert.deepEqual(JSON.parse(NodeFS.readFileSync(config, "utf8")), {
      listen: ["127.0.0.1:38787"],
      maxInFlight: 8,
      upstreams: { "deepseek-anthropic": {}, x: {} },
    });
  },
);
