// Run: node --test fork/ultra/review/review.test.ts
// The App Review zone's root steps (fork/ultra/review/): what each puts in, rendered here as the step renders it, since
// the steps themselves run as root on Ultra.
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import { main as openRun, spentUsd } from "./meter-run.mjs";

const HERE = import.meta.dirname;
const ULTRA = NodePath.join(HERE, "..");
const read = (file: string) => NodeFS.readFileSync(NodePath.join(HERE, file), "utf8");

/** vars.sh's values, as a step sources them. */
function vars(...names: string[]): Record<string, string> {
  const run = NodeChildProcess.spawnSync(
    "bash",
    [
      "-c",
      `. "$1"; shift; for name; do printf '%s=%s\\0' "$name" "\${!name}"; done`,
      "vars",
      NodePath.join(HERE, "vars.sh"),
      ...names,
    ],
    { encoding: "utf8", env: { PATH: "/usr/bin:/bin" } },
  );
  NodeAssert.equal(run.status, 0, run.stderr);
  return Object.fromEntries(
    run.stdout
      .split("\0")
      .filter(Boolean)
      .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
  );
}

/** The guard's own check of a rule file (fork/ultra/nft-load.sh --validate), as the steps run it before loading one. */
function guarded(rules: string) {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "review-rule-"));
  try {
    NodeFS.writeFileSync(NodePath.join(dir, "rules.nft"), rules);
    const run = NodeChildProcess.spawnSync(
      "bash",
      [NodePath.join(ULTRA, "nft-load.sh"), "--validate", NodePath.join(dir, "rules.nft")],
      { encoding: "utf8" },
    );
    NodeAssert.equal(run.status, 0, run.stderr);
  } finally {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
}

/** A heredoc's body in a step, from its opening line's marker to the line that closes it (indented or not). */
function heredoc(file: string, opening: string, marker: string): string {
  const text = read(file);
  const start = text.indexOf(opening);
  NodeAssert.ok(start >= 0, `${file} has ${opening}`);
  const lines = text.slice(text.indexOf("\n", start) + 1).split("\n");
  const end = lines.findIndex((line) => line.trim() === marker);
  NodeAssert.ok(end > 0, `${file} closes ${opening} with ${marker}`);
  return `${lines.slice(0, end).join("\n")}\n`;
}

NodeTest.test(
  "the review's names and numbers: a commit and a sum pinned whole, the proxy's port one setup.sh takes, apart from the zone's",
  () => {
    const v = vars(
      "REVIEW_PORT",
      "METER_PORT",
      "IA_COMMIT",
      "METER_COMMIT",
      "METER_SUMS",
      "CLOUDFLARED_SHA256",
      "METER_TOKEN",
      "TUNNEL_USER",
      "REVIEW_HOME",
      "REVIEW_HOME_MOUNT",
      "REVIEW_HOME_SIZE",
    );
    NodeAssert.match(v.IA_COMMIT!, /^[0-9a-f]{40}$/);
    // The first Invincible-Agent that reads its key from INVINCIBLE_AGENT_API_KEY_FILE at each request, as the launcher
    // (extras.sh) gives it the run's token file.
    NodeAssert.equal(v.IA_COMMIT, "94dc0f758c1faccc9517214da15e45bd6f95411c");
    NodeAssert.match(v.METER_COMMIT!, /^[0-9a-f]{40}$/);
    NodeAssert.match(v.CLOUDFLARED_SHA256!, /^[0-9a-f]{64}$/);
    // The proxy's three files, each with a whole sum, in sha256sum --check's form.
    NodeAssert.deepEqual(
      v.METER_SUMS!.split("\n").map((line) => line.replace(/^[0-9a-f]{64} {2}/, "")),
      ["bench/meter/proxy.ts", "src/providers/models.ts", "src/providers/credentials.ts"],
    );
    for (const port of [v.REVIEW_PORT!, v.METER_PORT!]) {
      NodeAssert.ok(Number(port) >= 1024 && Number(port) <= 32767, port);
    }
    NodeAssert.notEqual(v.METER_PORT, v.REVIEW_PORT);
    NodeAssert.equal(v.METER_TOKEN, "/etc/invz-inv2r/meter-token");
    NodeAssert.equal(v.TUNNEL_USER, "invz-review-tunnel");
    // The home's mount unit, named as systemd escapes its path (home.sh checks so on Ultra too), and its size.
    NodeAssert.equal(
      v.REVIEW_HOME_MOUNT,
      `${v.REVIEW_HOME!.slice(1).replaceAll("-", "\\x2d").replaceAll("/", "-")}.mount`,
    );
    NodeAssert.match(v.REVIEW_HOME_SIZE!, /^[1-9][0-9]*G$/);
  },
);

NodeTest.test(
  "the tunnel reaches Cloudflare's tunnel edge, DNS and the zone's own server alone, takes no connection, and its token by credential",
  () => {
    const fill = (file: string) =>
      read(file)
        .replaceAll("@ZONE@", "inv2r")
        .replaceAll("@USER@", "invz-review-tunnel")
        .replaceAll("@PORT@", "7492")
        .replaceAll("@VERSION@", "2026.12.0")
        .replaceAll("@TOKEN@", "/root/invz-review/tunnel-token")
        .replaceAll("@TUNNELMARK@", "0x7a0003f4");
    const rules = fill("invz-review-tunnel.nft");
    const lo = fill("invz-review-tunnel-lo.nft");
    const unit = fill("invz-review-tunnel.service");
    for (const text of [rules, lo, unit]) NodeAssert.doesNotMatch(text, /@[A-Z]+@/);
    // Out, matched by its user: what it may reach, in order, and then a refusal of everything else.
    NodeAssert.match(rules, /meta skuid "invz-review-tunnel" goto confined/);
    const confined = rules
      .slice(rules.indexOf("chain confined {"), rules.indexOf("chain in {"))
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "" && line !== "}" && !line.startsWith("chain"));
    NodeAssert.deepEqual(confined, [
      "ct state established,related accept",
      'ip daddr 127.0.0.53 oifname "lo" meta l4proto { tcp, udp } th dport 53 accept',
      'oifname "lo" ip daddr 127.0.0.1 tcp dport 7492 ct mark set 0x7a0003f4 accept',
      "ip daddr { 198.41.192.0/24, 198.41.200.0/24 } meta l4proto { tcp, udp } th dport 7844 accept",
      "ip6 daddr { 2606:4700:a0::/48, 2606:4700:a8::/48 } meta l4proto { tcp, udp } th dport 7844 accept",
      "reject",
    ]);
    // In: no new connection lands on any socket of the tunnel's, its metrics listener among them.
    NodeAssert.match(
      rules,
      /^ {4}ct state new socket cgroupv2 level 2 "system\.slice\/invz-inv2r-tunnel\.service" reject$/m,
    );
    // What it carries in lands on the zone's own server alone, by its mark; the guard loads that rule.
    NodeAssert.match(
      lo,
      /^ {4}iifname "lo" ct mark 0x7a0003f4 ct state new socket cgroupv2 level 2 "system\.slice\/invz-inv2r\.service" accept$/m,
    );
    NodeAssert.match(
      lo,
      /^ {4}iifname "lo" ct mark 0x7a0003f4 ct state new reject with tcp reset$/m,
    );
    guarded(lo);
    // Its unit: the guard loads its rule first; the token is a credential, read from a file, never an argument; no unix
    // socket, no Tailscale socket, no private, Tailscale, link-local or ULA address.
    for (const line of [
      "ExecStartPre=+/usr/local/sbin/invz-nft-load /etc/invz-inv2r/tunnel.nft",
      "LoadCredential=tunnel-token:/root/invz-review/tunnel-token",
      "ExecStart=/opt/invz-review-tunnel/cloudflared-2026.12.0 tunnel --no-autoupdate run --token-file %d/tunnel-token",
      "User=invz-review-tunnel",
      "NoNewPrivileges=yes",
      "ProtectSystem=strict",
      "ProtectHome=yes",
      "CapabilityBoundingSet=",
      "OnFailure=sovware-alert@%n.service",
      "RestrictAddressFamilies=AF_INET AF_INET6 AF_NETLINK",
      "InaccessiblePaths=-/run/tailscale",
      "IPAddressDeny=10.0.0.0/8 100.64.0.0/10 169.254.0.0/16 172.16.0.0/12 192.168.0.0/16 fc00::/7 fe80::/10",
    ])
      NodeAssert.ok(unit.split("\n").includes(line), line);
    // The step: the binary's sum checked before it's installed; the zone's own unit loads the rule for what the tunnel
    // carries in at each start; a changed rule or unit restarts the tunnel; and the hostname must answer through it.
    const tunnel = read("tunnel.sh");
    NodeAssert.ok(
      tunnel.indexOf("sha256sum --check --quiet") <
        tunnel.indexOf('install -o root -g root -m 755 "$tmp/cloudflared"'),
    );
    NodeAssert.ok(
      tunnel.includes('"ExecStartPre=+/usr/local/sbin/invz-nft-load $REVIEW_ETC/tunnel-lo.nft"'),
    );
    NodeAssert.ok(
      tunnel.includes(
        'after=$(changed)\nif [ "$after" != "$before" ] || ! systemctl is-active --quiet "$TUNNEL_UNIT"; then systemctl restart "$TUNNEL_UNIT"; fi',
      ),
    );
    NodeAssert.ok(tunnel.includes('"https://$REVIEW_HOST/.well-known/t3/environment"'));
  },
);

NodeTest.test(
  "the review's proxy holds DeepSeek alone under a $2 day, takes its key by credential, and each start reopens its run",
  () => {
    const body = heredoc("meter.sh", 'cat > "$config" << CONFIG', "CONFIG");
    const config = NodeChildProcess.spawnSync(
      "bash",
      ["-c", `. "$1"; cat << CONFIG\n${body}CONFIG\n`, "config", NodePath.join(HERE, "vars.sh")],
      { encoding: "utf8", env: { PATH: "/usr/bin:/bin" } },
    );
    NodeAssert.equal(config.status, 0, config.stderr);
    NodeAssert.deepEqual(JSON.parse(config.stdout), {
      listen: ["127.0.0.1:8788"],
      control: "/run/invmeter-review/control.sock",
      stateDir: "/var/lib/invmeter-review",
      dayCapUsd: 2,
      maxInFlight: 8,
      hardened: true,
      upstreams: {
        deepseek: {
          baseUrl: "https://api.deepseek.com",
          format: "openai",
          credential: "deepseek",
          models: ["deepseek-flash"],
          imageTokens: 0,
        },
      },
    });
    const fill = (file: string) =>
      read(file)
        .replaceAll("@ZONE@", "inv2r")
        .replaceAll("@KEY@", "/root/invz-review/deepseek")
        .replaceAll("@GID@", "1234")
        .replaceAll("@RUN@", "app-review")
        .replaceAll("@TOTAL@", "20")
        .replaceAll("@DAY@", "2")
        .replaceAll("@METERMARK@", "0x7b0003f3");
    // The zone's connections to it, marked by the zone's egress rule, land on its unit's listener alone.
    const meterLo = fill("invz-review-meter-lo.nft");
    NodeAssert.match(
      meterLo,
      /^ {4}iifname "lo" ct mark 0x7b0003f3 ct state new socket cgroupv2 level 2 "system\.slice\/invmeter-review\.service" accept$/m,
    );
    NodeAssert.match(
      meterLo,
      /^ {4}iifname "lo" ct mark 0x7b0003f3 ct state new reject with tcp reset$/m,
    );
    guarded(meterLo);
    const proxy = fill("invmeter-review.service").split("\n");
    const opener = fill("invz-review-meter-run.service").split("\n");
    const timer = fill("invz-review-meter-run.timer").split("\n");
    for (const lines of [proxy, opener, timer])
      NodeAssert.ok(!lines.some((line) => /@[A-Z]+@/.test(line)));
    for (const line of [
      "User=invmeter-review",
      "LoadCredential=deepseek:/root/invz-review/deepseek",
      "Wants=network-online.target invz-inv2r-meter-run.service",
      "ExecStartPre=+/usr/local/sbin/invz-nft-load /etc/invz-inv2r/meter-lo.nft",
      "ExecStart=/opt/invmeter-review/bin/node /opt/invmeter-review/app/bench/meter/proxy.ts --config /etc/invmeter-review/meter.json",
      "IPAddressDeny=10.0.0.0/8 100.64.0.0/10 169.254.0.0/16 172.16.0.0/12 192.168.0.0/16 fc00::/7 fe80::/10",
      "NoNewPrivileges=yes",
      "ProtectSystem=strict",
      "CapabilityBoundingSet=",
      "OnFailure=sovware-alert@%n.service",
    ])
      NodeAssert.ok(proxy.includes(line), line);
    for (const line of [
      "After=invmeter-review.service",
      "Requisite=invmeter-review.service",
      "ExecStart=/opt/invmeter-review/bin/node /opt/invmeter-review/meter-run.mjs --control /run/invmeter-review/control.sock --ledger /var/lib/invmeter-review/ledger.jsonl --token /etc/invz-inv2r/meter-token --gid 1234 --run app-review --total-usd 20 --day-usd 2 --proxy-unit invmeter-review.service",
      "ProtectSystem=strict",
      "ReadWritePaths=/etc/invz-inv2r",
    ])
      NodeAssert.ok(opener.includes(line), line);
    NodeAssert.ok(timer.includes("OnCalendar=*-*-* *:00/10:30 UTC"));
    // The step checks the proxy's files against their sums before it installs any of them.
    const meter = read("meter.sh");
    NodeAssert.ok(
      meter.indexOf("sha256sum --check --quiet") <
        meter.indexOf('install -o root -g root -m 0644 "$tmp/$file"'),
    );
  },
);

NodeTest.test(
  "the run opens once with what is left of the review's $20, and no token stays where no run is open",
  async (t) => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "review-meter-"));
    const socket = NodePath.join(dir, "control.sock");
    const ledger = NodePath.join(dir, "ledger.jsonl");
    const token = NodePath.join(dir, "meter-token");
    // The proxy's control socket as the opener uses it: its open runs, and its answer to an open.
    let runs: { run: string }[] = [];
    let answer = { status: 200, reply: { token: "meter-fresh" } as unknown };
    // Where the reply to an open is lost: the run opens all the same, and the connection drops.
    let lostReply = false;
    const asked: unknown[] = [];
    const closed: string[] = [];
    const server = NodeHttp.createServer((request, response) => {
      let body = "";
      request.on("data", (chunk) => (body += chunk));
      request.on("end", () => {
        if (request.method === "DELETE") {
          closed.push(decodeURIComponent((request.url ?? "").replace(/^\/runs\//, "")));
          runs = [];
          response.writeHead(200, { "content-type": "application/json" });
          response.end(JSON.stringify({ run: "app-review", spentUsd: 0, requests: 0 }));
          return;
        }
        if (request.method === "POST" && lostReply) {
          runs = [{ run: "app-review" }];
          request.socket.destroy();
          return;
        }
        if (request.method === "POST") asked.push(JSON.parse(body));
        const [status, reply] =
          request.method === "POST" ? [answer.status, answer.reply] : [200, { runs }];
        response.writeHead(status, { "content-type": "application/json" });
        response.end(JSON.stringify(reply));
      });
    });
    await new Promise<void>((resolve) => server.listen(socket, resolve));
    const said = t.mock.method(console, "log", () => {});
    const gid = process.getgid!();
    const args = [
      "--control",
      socket,
      "--ledger",
      ledger,
      "--token",
      token,
      "--gid",
      String(gid),
      "--run",
      "app-review",
      "--total-usd",
      "20",
      "--day-usd",
      "2",
      "--proxy-unit",
      "invmeter-review.service",
    ];
    // The proxy's restart, as the opener asks systemd for it.
    const restarted: string[] = [];
    const hooks = { restart: (unit: string) => void restarted.push(unit) };
    const entry = (fields: object) =>
      `${JSON.stringify({ t: "2026-12-08T10:00:00.000Z", day: "2026-12-08", month: "2026-12", ...fields })}\n`;
    try {
      // Spent so far: a request's cost, and a reservation that never settled, in full. A torn line counts nothing.
      NodeFS.writeFileSync(
        ledger,
        entry({ kind: "open", run: "app-review", usd: 20, dayUsd: 2 }) +
          entry({ kind: "reserve", id: "a", run: "app-review", upstream: "deepseek", usd: 0.5 }) +
          entry({ kind: "spend", id: "a", run: "app-review", upstream: "deepseek", usd: 1.25 }) +
          entry({ kind: "reserve", id: "b", run: "app-review", upstream: "deepseek", usd: 0.75 }) +
          entry({ kind: "close", run: "app-review", usd: 1.25 }) +
          '{"kind": "spend", "usd": 9\n',
      );
      NodeAssert.equal(spentUsd(NodeFS.readFileSync(ledger, "utf8")), 2);
      // None open: one opens with the $18 left, its token the zone's group's to read and no one else's, never said.
      NodeAssert.equal(await openRun(args, hooks), 0);
      NodeAssert.deepEqual(asked, [
        { run: "app-review", capUsd: 18, dayCapUsd: 2, upstreams: ["deepseek"] },
      ]);
      NodeAssert.equal(NodeFS.readFileSync(token, "utf8"), "meter-fresh\n");
      NodeAssert.equal(NodeFS.statSync(token).mode & 0o777, 0o640);
      NodeAssert.equal(NodeFS.statSync(token).gid, gid);
      NodeAssert.ok(!said.mock.calls.some((call) => String(call.arguments[0]).includes("fresh")));
      // Open already: nothing asked, its token as it was.
      runs = [{ run: "app-review" }];
      NodeAssert.equal(await openRun(args, hooks), 0);
      NodeAssert.equal(asked.length, 1);
      NodeAssert.equal(NodeFS.readFileSync(token, "utf8"), "meter-fresh\n");
      // Ended by a restart on a day spent past its cap: the proxy holds the run back till 00:00 UTC, and the old token goes.
      runs = [];
      answer = { status: 402, reply: { error: "the day's cap can't hold that run" } };
      NodeAssert.equal(await openRun(args, hooks), 0);
      NodeAssert.equal(NodeFS.existsSync(token), false);
      NodeAssert.match(String(said.mock.calls.at(-1)?.arguments[0]), /no run till 00:00 UTC/);
      NodeAssert.deepEqual(restarted, []);
      // Open, and its token not here (lost): only the proxy's restart ends a run without it, and its start opens it again.
      runs = [{ run: "app-review" }];
      NodeAssert.equal(await openRun(args, hooks), 0);
      NodeAssert.deepEqual(restarted, ["invmeter-review.service"]);
      // An open whose reply never came back, the run open all the same: ended the same way. An ended run's token goes
      // before each open, so none stays beside a run it didn't open.
      runs = [];
      answer = { status: 200, reply: { token: "meter-fresh" } };
      lostReply = true;
      NodeFS.writeFileSync(token, "meter-stale\n");
      NodeAssert.equal(await openRun(args, hooks), 0);
      NodeAssert.deepEqual(restarted, ["invmeter-review.service", "invmeter-review.service"]);
      NodeAssert.equal(NodeFS.existsSync(token), false);
      lostReply = false;
      // The ledger is the proxy's user's file: never read through a link.
      runs = [];
      const link = NodePath.join(dir, "ledger-link.jsonl");
      NodeFS.symlinkSync(ledger, link);
      await NodeAssert.rejects(
        openRun(
          args.map((arg) => (arg === ledger ? link : arg)),
          hooks,
        ),
        /ledger-link\.jsonl is a link: not read/,
      );
      // A token that can't be kept where the agent reads it (a full disk, say): the run just opened is closed again, so
      // none stays open without it, and the next go opens another.
      NodeFS.rmSync(link);
      NodeFS.chmodSync(dir, 0o500);
      try {
        await NodeAssert.rejects(
          openRun(args, hooks),
          /its token couldn't be kept .*: the run is closed again/,
        );
      } finally {
        NodeFS.chmodSync(dir, 0o700);
      }
      NodeAssert.deepEqual(closed, ["meter-fresh"]);
      NodeAssert.deepEqual(runs, []);
      // The review's $20 spent: nothing is asked of the proxy.
      NodeFS.appendFileSync(
        ledger,
        entry({ kind: "spend", id: "c", run: "app-review", upstream: "deepseek", usd: 18 }),
      );
      const opens = asked.length;
      NodeAssert.equal(await openRun(args, hooks), 0);
      NodeAssert.equal(asked.length, opens);
    } finally {
      server.closeAllConnections();
      server.close();
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  },
);

// extras.sh's launcher as extras.sh renders it, with the node (under base), token file and agent's copy given.
const renderLauncher = (base: string, token: string, agent: string) =>
  NodeChildProcess.spawnSync(
    "bash",
    [
      "-c",
      `. "$1"; REVIEW_BASE=$2 METER_TOKEN=$3 agent=$4; cat << LAUNCHER\n${heredoc("extras.sh", 'cat > "$tmp" << LAUNCHER', "LAUNCHER")}LAUNCHER\n`,
      "launcher",
      NodePath.join(HERE, "vars.sh"),
      base,
      token,
      agent,
    ],
    { encoding: "utf8", env: { PATH: "/usr/bin:/bin" } },
  );

NodeTest.test(
  "the review agent spends through the proxy with the run's token file, read at each request, never the token: $0.25 a session",
  () => {
    // With the zone's paths, or with a node and a token file of the test's.
    const render = (base: string, token: string) =>
      renderLauncher(base, token, "/home/invz-inv2r/.local/lib/agents/x");
    const zone = render("/opt/invz-inv2r", "/etc/invz-inv2r/meter-token");
    NodeAssert.equal(zone.status, 0, zone.stderr);
    NodeAssert.match(
      zone.stdout,
      /^exec \/opt\/invz-inv2r\/node\/bin\/node "\/home\/invz-inv2r\/\.local\/lib\/agents\/x\/node_modules/m,
    );
    NodeAssert.doesNotMatch(zone.stdout, /\$(SESSION_USD|METER_TOKEN|METER_PORT|REVIEW_BASE)\b/);
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "review-launcher-"));
    try {
      const zoneLauncher = NodePath.join(dir, "zone-launcher.sh");
      NodeFS.writeFileSync(zoneLauncher, zone.stdout);
      NodeAssert.equal(NodeChildProcess.spawnSync("sh", ["-n", zoneLauncher]).status, 0);
      // The agent stood in for: it writes down its environment and its arguments, a line each.
      const token = NodePath.join(dir, "meter-token");
      const secret = "run-token-never-seen-0123456789abcdef";
      NodeFS.writeFileSync(token, `${secret}\n`);
      NodeFS.mkdirSync(NodePath.join(dir, "node", "bin"), { recursive: true });
      NodeFS.writeFileSync(
        NodePath.join(dir, "node", "bin", "node"),
        `#!/bin/sh\nenv > '${dir}/env'\nprintf '%s\\n' "$@" > '${dir}/args'\n`,
        { mode: 0o755 },
      );
      const here = render(dir, token);
      NodeAssert.equal(here.status, 0, here.stderr);
      const launcher = NodePath.join(dir, "review-agent.sh");
      NodeFS.writeFileSync(launcher, here.stdout);
      // Started from an environment that names another key variable, which would come before a key file.
      const ran = NodeChildProcess.spawnSync("sh", [launcher], {
        encoding: "utf8",
        env: {
          PATH: "/usr/bin:/bin",
          INVINCIBLE_AGENT_API_KEY_ENV: "ANOTHER_KEY",
          ANOTHER_KEY: "another",
        },
      });
      NodeAssert.equal(ran.status, 0, ran.stderr);
      const env = NodeFS.readFileSync(NodePath.join(dir, "env"), "utf8").split("\n");
      const args = NodeFS.readFileSync(NodePath.join(dir, "args"), "utf8")
        .split("\n")
        .filter(Boolean);
      // The token file's path in its environment, read at each request; the token itself nowhere.
      NodeAssert.ok(env.includes(`INVINCIBLE_AGENT_API_KEY_FILE=${token}`), env.join("\n"));
      NodeAssert.ok(
        !env.some((line) => line.startsWith("INVINCIBLE_AGENT_API_KEY_ENV=")),
        env.join("\n"),
      );
      NodeAssert.ok(![...env, ...args].some((line) => line.includes(secret)));
      NodeAssert.deepEqual(args, [
        "/home/invz-inv2r/.local/lib/agents/x/node_modules/invincible-agent/dist/cli.js",
        "acp",
        "--provider",
        "openai",
        "--base-url",
        "http://api.deepseek.com:8788/deepseek",
        "--model",
        "deepseek-flash",
        "--max-budget-usd",
        "0.25",
        "--timeout",
        "1800",
      ]);
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
    // api.deepseek.com, in the zone's hosts file, is the proxy on loopback, so the agent's DeepSeek choices hold.
    NodeAssert.match(read("extras.sh"), /"127\.0\.0\.1 api\.deepseek\.com"/);
  },
);

NodeTest.test(
  "the review zone's settings: its agent alone, the built-in ones off, nothing shared outward, the rest as they were",
  () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "review-settings-"));
    try {
      const settings = NodePath.join(dir, "settings.json");
      NodeFS.writeFileSync(
        settings,
        JSON.stringify({
          textGenerators: { x: {} },
          providerInstances: { codex: { driver: "codex", displayName: "Codex" } },
        }),
      );
      const run = NodeChildProcess.spawnSync(
        "python3",
        ["-I", "-", settings, "/etc/invz-inv2r/review-agent.sh"],
        { encoding: "utf8", input: heredoc("extras.sh", "<< 'PY'", "PY") },
      );
      NodeAssert.equal(run.status, 0, run.stderr);
      const written = JSON.parse(NodeFS.readFileSync(settings, "utf8"));
      NodeAssert.deepEqual(written.textGenerators, { x: {} });
      NodeAssert.deepEqual(written.providerInstances, {
        codex: { driver: "codex", displayName: "Codex", enabled: false },
        claudeAgent: { driver: "claudeAgent", enabled: false },
        "invincible-review": {
          driver: "acpRegistry",
          displayName: "Invincible-Agent",
          enabled: true,
          config: {
            source: "local",
            commandPath: "/etc/invz-inv2r/review-agent.sh",
            commandArgs: [],
            customModels: ["deepseek-flash"],
          },
        },
      });
      // Each setting the policy pins for the review zone, as the policy has it.
      const policy = JSON.parse(
        NodeFS.readFileSync(NodePath.join(ULTRA, "zone-policy.json"), "utf8"),
      );
      for (const [key, value] of Object.entries(policy.inv2r.settings as Record<string, unknown>))
        NodeAssert.deepEqual(written[key], value, key);
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  },
);

NodeTest.test("the demo project's own tests pass as demo.sh makes it, in one commit", () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "review-demo-"));
  try {
    const body = heredoc("demo.sh", "as_zone sh -euc '", '\' demo "$demo"');
    const env = {
      PATH: `${NodePath.dirname(process.execPath)}:/usr/bin:/bin`,
      HOME: dir,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
    };
    const demo = NodePath.join(dir, "demo");
    const made = NodeChildProcess.spawnSync("sh", ["-euc", body, "demo", demo], {
      encoding: "utf8",
      env,
    });
    NodeAssert.equal(made.status, 0, made.stderr);
    const tested = NodeChildProcess.spawnSync(process.execPath, ["--test"], {
      cwd: demo,
      encoding: "utf8",
      env,
    });
    NodeAssert.equal(tested.status, 0, tested.stdout + tested.stderr);
    const log = NodeChildProcess.spawnSync("git", ["-C", demo, "log", "--format=%s"], {
      encoding: "utf8",
      env,
    });
    NodeAssert.equal(log.stdout, "A to-do list module and its tests\n");
    NodeAssert.equal(
      NodeChildProcess.spawnSync("git", ["-C", demo, "remote"], { encoding: "utf8", env }).stdout,
      "",
    );
  } finally {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

NodeTest.test(
  "teardown removes every unit and table a zone and the review get, and asks to be told so",
  () => {
    const teardown = read("teardown.sh");
    // Every unit setup.sh or a release installs for a zone, by its template's name, and the review's own.
    const templates = [
      ...NodeFS.readdirSync(ULTRA).filter((name) =>
        /^invz(-[a-z-]+)?\.(service|timer)$/.test(name),
      ),
      ...NodeFS.readdirSync(NodePath.join(ULTRA, "vm")).filter((name) =>
        /^invz-vm.*\.(service|socket|slice)$/.test(name),
      ),
    ];
    NodeAssert.ok(templates.length >= 12, templates.join(" "));
    for (const template of templates) {
      const named =
        template === "invz.service"
          ? "$REVIEW_UNIT"
          : `"invz-$REVIEW_ZONE-${template.replace(/^invz-/, "")}"`;
      NodeAssert.ok(teardown.includes(named), `${template}: ${named}`);
    }
    for (const own of [
      "$TUNNEL_UNIT",
      "invmeter-review.service",
      '"invz-$REVIEW_ZONE-meter-run.service"',
      '"invz-$REVIEW_ZONE-meter-run.timer"',
      '"$REVIEW_HOME_MOUNT"',
    ])
      NodeAssert.ok(teardown.includes(own), own);
    // The accounts are locked and expired, their cron and at jobs gone, before any unit stops; the bucket is listed,
    // never asked to delete.
    NodeAssert.ok(
      teardown.indexOf('usermod --lock --expiredate 1 "$user"') <
        teardown.indexOf('systemctl disable --now "$unit"'),
    );
    NodeAssert.ok(teardown.includes('crontab -r -u "$user"'));
    NodeAssert.ok(teardown.includes("/usr/local/lib/invz/backup.sh list"));
    NodeAssert.doesNotMatch(teardown, /DELETE|backup\.sh (run|drill)/);
    // The tables, as their templates name them.
    for (const [file, table] of [
      ["../invz-egress.nft", '"invz_$REVIEW_ZONE"'],
      ["../invz-loopback.nft", '"invz_${REVIEW_ZONE}_lo"'],
      ["invz-review-tunnel.nft", '"invz_${REVIEW_ZONE}_tunnel"'],
      ["invz-review-tunnel-lo.nft", '"invz_${REVIEW_ZONE}_tunnel_lo"'],
      ["invz-review-meter-lo.nft", '"invz_${REVIEW_ZONE}_meter"'],
    ] as const) {
      NodeAssert.match(
        read(file),
        new RegExp(
          `^table inet ${table.replaceAll('"', "").replace("$REVIEW_ZONE", "@ZONE@").replace("${REVIEW_ZONE}", "@ZONE@")} \\{`,
          "m",
        ),
      );
      NodeAssert.ok(teardown.includes(table), table);
    }
    // Nothing it removes runs another zone: the guard and the shared scripts stay.
    NodeAssert.doesNotMatch(
      teardown,
      /rm [^\n]*(\/usr\/local\/sbin\/invz-nft-load|\/usr\/local\/lib\/invz\b)/,
    );
    const refused = NodeChildProcess.spawnSync("bash", [NodePath.join(HERE, "teardown.sh")], {
      encoding: "utf8",
      env: { PATH: "/usr/bin:/bin" },
    });
    NodeAssert.notEqual(refused.status, 0);
  },
);

NodeTest.test(
  "the review zone runs with no namespaces or mounts, on its home's own file system, and keeps its data on Ultra",
  () => {
    const dropin = heredoc("extras.sh", 'cat > "$tmp" << DROPIN', "DROPIN").split("\n");
    for (const line of [
      "After=invmeter-review.service invz-$REVIEW_ZONE-meter-run.service",
      "RequiresMountsFor=$REVIEW_HOME",
      "RestrictNamespaces=yes",
      "SystemCallFilter=~@mount",
    ])
      NodeAssert.ok(dropin.includes(line), line);
    const extras = read("extras.sh");
    NodeAssert.ok(extras.includes('mountpoint -q "$REVIEW_HOME" || { echo'));
    // Root's marker, which keeps the backups off when setup.sh runs again (backup.test.ts shows backup.sh honours it).
    NodeAssert.ok(extras.includes('install -m 644 /dev/null "$REVIEW_ETC/offsite-off"'));
    const setup = NodeFS.readFileSync(NodePath.join(ULTRA, "setup.sh"), "utf8");
    NodeAssert.ok(
      setup.includes(
        'if [ -e "$ZONE_ETC/offsite-off" ]; then\n  systemctl disable --now "invz-$INVAPP_ZONE-backup.timer" "invz-$INVAPP_ZONE-backup-drill.timer"\nelse\n  systemctl enable --now',
      ),
    );
    // The mount unit home.sh installs: the image over the home, with no devices and no set-uid programs.
    const mount = read("invz-review-home.mount")
      .replaceAll("@IMAGE@", "/var/lib/invz-review/home.img")
      .replaceAll("@HOME@", "/home/invz-inv2r")
      .split("\n");
    for (const line of [
      "What=/var/lib/invz-review/home.img",
      "Where=/home/invz-inv2r",
      "Type=ext4",
      "Options=loop,nodev,nosuid",
      "WantedBy=local-fs.target",
    ])
      NodeAssert.ok(mount.includes(line), line);
    // The image takes all its blocks up front, and keeps them: a full disk later can't break the cap.
    const home = read("home.sh");
    NodeAssert.ok(home.includes('fallocate -l "$REVIEW_HOME_SIZE" "$REVIEW_HOME_IMAGE.new"'));
    NodeAssert.ok(home.includes("mkfs.ext4 -q -F -m 0 -E nodiscard"));
    NodeAssert.ok(home.includes("stat -c '%b * %B'"));
    NodeAssert.ok(!/\btruncate\b/.test(home));
  },
);

NodeTest.test(
  "what root's steps run as the zone's user runs in a session of its own, with no terminal of root's",
  () => {
    NodeAssert.ok(read("vars.sh").includes('(cd / && setsid --wait runuser -u "$REVIEW_USER" --'));
    for (const file of NodeFS.readdirSync(HERE).filter((name) => name.endsWith(".sh")))
      for (const line of read(file).split("\n")) {
        if (line.trimStart().startsWith("#")) continue;
        if (/\brunuser\b|"\/usr\/local\/bin\/invapp-\$REVIEW_ZONE" [a-z]/.test(line))
          NodeAssert.ok(line.includes("setsid --wait"), `${file}: ${line}`);
      }
  },
);

NodeTest.test("a new agent is made and checked beside the live one, which goes only then", () => {
  const agent = read("agent.sh");
  NodeAssert.ok(!agent.includes('rm -rf "$build" "$HOME"/.local/lib/agents'));
  const checked = agent.indexOf("npm audit signatures");
  const swapped = agent.indexOf('if [ -e "$dir" ]; then mv "$dir" "$dir.old"; fi');
  NodeAssert.ok(checked > 0 && swapped > checked);
  NodeAssert.ok(agent.includes(`trap '"'"'rm -rf "$build" "$next"'"'"' EXIT`));
});

NodeTest.test(
  "an agent update cut short after agent.sh still starts the agent the launcher names, and extras.sh removes the old copy",
  () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "review-agent-update-"));
    try {
      const home = NodePath.join(dir, "home");
      const agents = NodePath.join(home, ".local", "lib", "agents");
      const copy = (commit: string) =>
        NodePath.join(agents, `invincible-agent-${commit.slice(0, 12)}-review`);
      const cli = (at: string) =>
        NodePath.join(at, "node_modules", "invincible-agent", "dist", "cli.js");
      const [before, after] = ["a".repeat(40), "b".repeat(40)];
      // The zone as set up: the agent's copy at the commit before, which the launcher names.
      NodeFS.mkdirSync(NodePath.dirname(cli(copy(before))), { recursive: true });
      NodeFS.writeFileSync(cli(copy(before)), "");
      // Stand-ins: git clones a folder and names the commit, npm packs and installs an agent, and node runs a script only
      // where it is.
      const bin = NodePath.join(dir, "bin");
      NodeFS.mkdirSync(NodePath.join(dir, "node", "bin"), { recursive: true });
      NodeFS.mkdirSync(bin);
      const stubs: Record<string, string> = {
        git: 'case "$1" in clone) mkdir -p "$4" ;; -C) [ "$3" != rev-parse ] || echo "$COMMIT" ;; esac',
        npm: [
          'case "$1" in',
          '  pack) while [ "$1" != --pack-destination ]; do shift; done; : > "$2/invincible-agent-1.0.0.tgz" ;;',
          "  install) mkdir -p node_modules/invincible-agent/dist && : > node_modules/invincible-agent/dist/cli.js ;;",
          "esac",
        ].join("\n"),
        node: '[ -f "$1" ]',
      };
      for (const [name, body] of Object.entries(stubs))
        NodeFS.writeFileSync(NodePath.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
      NodeFS.writeFileSync(
        NodePath.join(dir, "node", "bin", "node"),
        `#!/bin/sh\n${stubs.node}\n`,
        {
          mode: 0o755,
        },
      );
      // agent.sh's build at the commit after, as it runs it as the zone's user.
      const step = read("agent.sh");
      const open = "as_zone sh -euc '";
      const body = step
        .slice(step.indexOf(open) + open.length, step.indexOf(`' agent "$build"`))
        .replaceAll(`'"'"'`, "'");
      const built = NodeChildProcess.spawnSync(
        "sh",
        ["-euc", body, "agent", NodePath.join(home, ".cache", "build"), copy(after), after, "repo"],
        { encoding: "utf8", env: { PATH: `${bin}:/usr/bin:/bin`, HOME: home, COMMIT: after } },
      );
      NodeAssert.equal(built.status, 0, built.stdout + built.stderr);
      NodeAssert.ok(NodeFS.existsSync(cli(copy(after))));
      // Cut short here: the launcher still names the copy before, and starts it.
      const rendered = renderLauncher(dir, NodePath.join(dir, "meter-token"), copy(before));
      NodeAssert.equal(rendered.status, 0, rendered.stderr);
      const launcher = NodePath.join(dir, "review-agent.sh");
      NodeFS.writeFileSync(launcher, rendered.stdout);
      const started = NodeChildProcess.spawnSync("sh", [launcher], {
        env: { PATH: "/usr/bin:/bin" },
      });
      NodeAssert.equal(started.status, 0, "the agent the launcher names is gone");
      // extras.sh, run next: with its launcher naming the copy after and the zone stopped, the other copies go, as the
      // zone's user.
      const extras = read("extras.sh");
      const prune = extras.slice(
        extras.indexOf("as_zone sh -euc 'for other in"),
        extras.indexOf('prune "$agent"') + 'prune "$agent"'.length,
      );
      NodeAssert.ok(
        extras.indexOf(prune) > extras.indexOf('mv -f "$tmp" "$REVIEW_ETC/review-agent.sh"'),
      );
      NodeAssert.ok(extras.indexOf(prune) > extras.indexOf('systemctl stop "$REVIEW_UNIT"'));
      const pruned = NodeChildProcess.spawnSync(
        "bash",
        ["-c", `as_zone() { "$@"; }\nagent=$1\n${prune}`, "prune", copy(after)],
        { encoding: "utf8", env: { PATH: "/usr/bin:/bin", HOME: home } },
      );
      NodeAssert.equal(pruned.status, 0, pruned.stderr);
      NodeAssert.deepEqual(NodeFS.readdirSync(agents), [NodePath.basename(copy(after))]);
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  },
);

// teardown.sh as root, with none of the review's users there and its ledger at <dir>/ledger.jsonl: every command it
// runs is a stub that writes its call down in <dir>/calls and exits 0 (the home not mounted), but those given.
const teardownStubbed = (dir: string, stubs: Record<string, string>) => {
  const bin = NodePath.join(dir, "bin");
  NodeFS.mkdirSync(bin);
  const bodies: Record<string, string> = {
    id: '[ "$*" = -u ] && { echo 0; exit 0; }; exit 1',
    mountpoint: "exit 1",
    ...stubs,
  };
  for (const name of [
    "install",
    "rm",
    "nft",
    "systemctl",
    "usermod",
    "userdel",
    "crontab",
    "atq",
    "pgrep",
  ])
    bodies[name] ??= "exit 0";
  for (const [name, body] of Object.entries(bodies))
    NodeFS.writeFileSync(
      NodePath.join(bin, name),
      `#!/bin/sh\necho "${name} $*" >> "${dir}/calls"\n${body}\n`,
      { mode: 0o755 },
    );
  const ran = NodeChildProcess.spawnSync("bash", [NodePath.join(HERE, "teardown.sh"), "--remove"], {
    encoding: "utf8",
    env: {
      PATH: `${bin}:/usr/bin:/bin`,
      INVZ_REVIEW_LEDGER: NodePath.join(dir, "ledger.jsonl"),
      INVZ_REVIEW_KEPT: dir,
    },
  });
  return { ran, calls: NodeFS.readFileSync(NodePath.join(dir, "calls"), "utf8") };
};

NodeTest.test(
  "a teardown whose copy of the review's ledger fails stops before it removes anything",
  () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "review-teardown-"));
    try {
      const ledger = NodePath.join(dir, "ledger.jsonl");
      NodeFS.writeFileSync(ledger, '{"kind":"spend","usd":1}\n');
      const { ran, calls } = teardownStubbed(dir, { install: "exit 1" });
      NodeAssert.equal(ran.status, 1, ran.stdout + ran.stderr);
      NodeAssert.match(
        ran.stderr,
        /the review's ledger couldn't be kept in .*: nothing is removed/,
      );
      NodeAssert.doesNotMatch(calls, /^(rm|nft|userdel) /m);
      NodeAssert.ok(NodeFS.existsSync(ledger));
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  },
);

NodeTest.test(
  "a teardown that finds the zone's home still mounted stops before it removes anything: run again, it stops the mount",
  () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "review-teardown-"));
    try {
      // The home's mount didn't stop with its unit: its unit's file, and every other, stays for the teardown run again.
      const { ran, calls } = teardownStubbed(dir, { mountpoint: "exit 0" });
      NodeAssert.equal(ran.status, 1, ran.stdout + ran.stderr);
      NodeAssert.match(ran.stderr, /is still mounted: nothing more is removed/);
      NodeAssert.doesNotMatch(calls, /^(rm|nft|userdel) /m);
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  },
);

// tunnel.sh's own fingerprint of the tunnel's rule and unit (its changed()), run as the step runs it (set -euo pipefail),
// with what follows it given; its rule and unit in <dir>, and Ultra's sha256sum, or a Mac's shasum where there is none.
const tunnelStep = (dir: string) => {
  const step = read("tunnel.sh");
  const fingerprint = step.slice(step.indexOf("changed()"), step.indexOf("before=$(changed)"));
  const bin = NodePath.join(dir, "bin");
  NodeFS.mkdirSync(bin);
  if (!["/usr/bin/sha256sum", "/bin/sha256sum"].some((tool) => NodeFS.existsSync(tool)))
    NodeFS.writeFileSync(NodePath.join(bin, "sha256sum"), '#!/bin/sh\nexec shasum -a 256 "$@"\n', {
      mode: 0o755,
    });
  const run = (then: string) =>
    NodeChildProcess.spawnSync(
      "bash",
      [
        "-c",
        `set -euo pipefail\nREVIEW_ETC="$1" UNIT_FILE="$2" TUNNEL_UNIT=invz-inv2r-tunnel.service\n${fingerprint}\n${then}`,
        "tunnel",
        dir,
        NodePath.join(dir, "unit.service"),
      ],
      { encoding: "utf8", env: { PATH: `${bin}:/usr/bin:/bin` } },
    );
  return { step, bin, run };
};

NodeTest.test(
  "a teardown whose ledger is a link stops before it copies or removes anything: root follows no link of the proxy's user",
  () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "review-teardown-"));
    try {
      // The proxy's user keeps its state folder, so it could leave the ledger a link to another file.
      const other = NodePath.join(dir, "other.jsonl");
      NodeFS.writeFileSync(other, '{"kind":"spend","usd":0}\n');
      NodeFS.symlinkSync(other, NodePath.join(dir, "ledger.jsonl"));
      const { ran, calls } = teardownStubbed(dir, {});
      NodeAssert.notEqual(ran.status, 0, ran.stdout + ran.stderr);
      NodeAssert.match(ran.stderr, /ledger.* is a link or not a regular file: nothing is removed/);
      NodeAssert.doesNotMatch(calls, /^(install|rm|nft|userdel) /m);
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  },
);

NodeTest.test(
  "the tunnel's step installs it the first time, when neither its rule nor its unit is there yet",
  () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "review-tunnel-"));
    try {
      const { run } = tunnelStep(dir);
      const fingerprint = () => run('before=$(changed)\necho "$before"');
      // Neither there: a fingerprint all the same, and the step goes on.
      const fresh = fingerprint();
      NodeAssert.equal(fresh.status, 0, fresh.stderr);
      NodeAssert.notEqual(fresh.stdout.trim(), "");
      // Both there: another fingerprint, so a change is seen.
      NodeFS.writeFileSync(NodePath.join(dir, "tunnel.nft"), "rule\n");
      NodeFS.writeFileSync(NodePath.join(dir, "unit.service"), "unit\n");
      const there = fingerprint();
      NodeAssert.equal(there.status, 0, there.stderr);
      NodeAssert.notEqual(there.stdout, fresh.stdout);
      // One there that can't be read: an error, never a fingerprint that hides it.
      NodeFS.chmodSync(NodePath.join(dir, "tunnel.nft"), 0o000);
      NodeAssert.notEqual(fingerprint().status, 0);
    } finally {
      NodeFS.rmSync(NodePath.join(dir, "tunnel.nft"), { force: true });
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  },
);

NodeTest.test(
  "the tunnel's step stops, restarting nothing, when its rule can't be read at its second look",
  () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "review-tunnel-"));
    try {
      const { step, bin, run } = tunnelStep(dir);
      // Its restart, as the step decides it once the rule and unit are in place.
      const enabled = 'systemctl enable "$TUNNEL_UNIT"\n';
      const decided = step.slice(
        step.indexOf(enabled) + enabled.length,
        step.indexOf("\n", step.indexOf('systemctl restart "$TUNNEL_UNIT"')),
      );
      const calls = NodePath.join(dir, "calls");
      NodeFS.writeFileSync(
        NodePath.join(bin, "systemctl"),
        `#!/bin/sh\necho "systemctl $*" >> '${calls}'\n`,
        { mode: 0o755 },
      );
      NodeFS.writeFileSync(NodePath.join(dir, "tunnel.nft"), "rule\n");
      NodeFS.writeFileSync(NodePath.join(dir, "unit.service"), "unit\n");
      const decide = (between: string) =>
        run(`before=$(changed)\n${between}\n${decided}\necho went on`);
      // Its unit changed between the two looks: restarted, and the step goes on.
      const restarted = decide(`echo changed >> "$UNIT_FILE"`);
      NodeAssert.equal(restarted.status, 0, restarted.stderr);
      NodeAssert.match(restarted.stdout, /^went on$/m);
      NodeAssert.match(
        NodeFS.readFileSync(calls, "utf8"),
        /^systemctl restart invz-inv2r-tunnel\.service$/m,
      );
      NodeFS.rmSync(calls);
      // Its rule unreadable at the second look: the step stops there, and nothing is asked of systemd.
      const stopped = decide(`chmod 000 "$REVIEW_ETC/tunnel.nft"`);
      NodeAssert.notEqual(stopped.status, 0, stopped.stdout);
      NodeAssert.doesNotMatch(stopped.stdout, /went on/);
      NodeAssert.equal(NodeFS.existsSync(calls), false);
    } finally {
      NodeFS.rmSync(NodePath.join(dir, "tunnel.nft"), { force: true });
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  },
);
