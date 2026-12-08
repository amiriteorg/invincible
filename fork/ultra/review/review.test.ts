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
    );
    NodeAssert.match(v.IA_COMMIT!, /^[0-9a-f]{40}$/);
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
  },
);

NodeTest.test(
  "the tunnel reaches Cloudflare, the zone's port on loopback and DNS alone, and takes its token by credential",
  () => {
    const fill = (file: string) =>
      read(file)
        .replaceAll("@ZONE@", "inv2r")
        .replaceAll("@USER@", "invz-review-tunnel")
        .replaceAll("@PORT@", "7492")
        .replaceAll("@VERSION@", "2026.12.0")
        .replaceAll("@TOKEN@", "/root/invz-review/tunnel-token");
    const rules = fill("invz-review-tunnel.nft");
    const unit = fill("invz-review-tunnel.service");
    for (const text of [rules, unit]) NodeAssert.doesNotMatch(text, /@[A-Z]+@/);
    // Its egress: matched by its user; on loopback the zone's port and DNS, then a refusal; the zones' refused ranges.
    NodeAssert.match(rules, /meta skuid "invz-review-tunnel" goto confined/);
    const loopback = rules.split("\n").filter((line) => line.includes('oifname "lo"'));
    NodeAssert.deepEqual(
      loopback.map((line) => line.trim()),
      [
        'ip daddr 127.0.0.53 oifname "lo" meta l4proto { tcp, udp } th dport 53 accept',
        'oifname "lo" ip daddr 127.0.0.1 tcp dport 7492 accept',
        'oifname "lo" reject',
      ],
    );
    const refused = (text: string) =>
      [...text.matchAll(/^\s*(ip6? daddr \{[^}]+\} reject.*)$/gm)].map(([, line]) => line);
    NodeAssert.deepEqual(refused(rules), refused(read("../invz-egress.nft")));
    // Its unit: the guard loads its egress first; the token is a credential, read from a file, never an argument.
    NodeAssert.match(
      unit,
      /^ExecStartPre=\+\/usr\/local\/sbin\/invz-nft-load \/etc\/invz-inv2r\/tunnel\.nft$/m,
    );
    NodeAssert.match(unit, /^LoadCredential=tunnel-token:\/root\/invz-review\/tunnel-token$/m);
    NodeAssert.match(
      unit,
      /^ExecStart=\/opt\/invz-review-tunnel\/cloudflared-2026\.12\.0 tunnel --no-autoupdate run --token-file %d\/tunnel-token$/m,
    );
    for (const line of [
      "User=invz-review-tunnel",
      "NoNewPrivileges=yes",
      "ProtectSystem=strict",
      "ProtectHome=yes",
      "CapabilityBoundingSet=",
      "OnFailure=sovware-alert@%n.service",
    ])
      NodeAssert.ok(unit.split("\n").includes(line), line);
    // The step checks the binary's sum before installing it, and again before starting what's installed.
    const tunnel = read("tunnel.sh");
    NodeAssert.ok(
      tunnel.indexOf("sha256sum --check --quiet") <
        tunnel.indexOf('install -o root -g root -m 755 "$tmp/cloudflared"'),
    );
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
        .replaceAll("@DAY@", "2");
    const proxy = fill("invmeter-review.service").split("\n");
    const opener = fill("invz-review-meter-run.service").split("\n");
    const timer = fill("invz-review-meter-run.timer").split("\n");
    for (const lines of [proxy, opener, timer])
      NodeAssert.ok(!lines.some((line) => /@[A-Z]+@/.test(line)));
    for (const line of [
      "User=invmeter-review",
      "LoadCredential=deepseek:/root/invz-review/deepseek",
      "Wants=network-online.target invz-inv2r-meter-run.service",
      "ExecStart=/opt/invmeter-review/bin/node /opt/invmeter-review/app/bench/meter/proxy.ts --config /etc/invmeter-review/meter.json",
      "NoNewPrivileges=yes",
      "ProtectSystem=strict",
      "CapabilityBoundingSet=",
      "OnFailure=sovware-alert@%n.service",
    ])
      NodeAssert.ok(proxy.includes(line), line);
    for (const line of [
      "After=invmeter-review.service",
      "Requisite=invmeter-review.service",
      "ExecStart=/opt/invmeter-review/bin/node /opt/invmeter-review/meter-run.mjs --control /run/invmeter-review/control.sock --ledger /var/lib/invmeter-review/ledger.jsonl --token /etc/invz-inv2r/meter-token --gid 1234 --run app-review --total-usd 20 --day-usd 2",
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
    const asked: unknown[] = [];
    const server = NodeHttp.createServer((request, response) => {
      let body = "";
      request.on("data", (chunk) => (body += chunk));
      request.on("end", () => {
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
    ];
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
      NodeAssert.equal(await openRun(args), 0);
      NodeAssert.deepEqual(asked, [
        { run: "app-review", capUsd: 18, dayCapUsd: 2, upstreams: ["deepseek"] },
      ]);
      NodeAssert.equal(NodeFS.readFileSync(token, "utf8"), "meter-fresh\n");
      NodeAssert.equal(NodeFS.statSync(token).mode & 0o777, 0o640);
      NodeAssert.equal(NodeFS.statSync(token).gid, gid);
      NodeAssert.ok(!said.mock.calls.some((call) => String(call.arguments[0]).includes("fresh")));
      // Open already: nothing asked, its token as it was.
      runs = [{ run: "app-review" }];
      NodeAssert.equal(await openRun(args), 0);
      NodeAssert.equal(asked.length, 1);
      NodeAssert.equal(NodeFS.readFileSync(token, "utf8"), "meter-fresh\n");
      // Ended by a restart on a day with spend: the proxy holds the run back till 00:00 UTC, and the old token goes.
      runs = [];
      answer = { status: 402, reply: { error: "the day's cap can't hold that run" } };
      NodeAssert.equal(await openRun(args), 0);
      NodeAssert.equal(NodeFS.existsSync(token), false);
      NodeAssert.match(String(said.mock.calls.at(-1)?.arguments[0]), /no run till 00:00 UTC/);
      // The review's $20 spent: nothing is asked of the proxy.
      NodeFS.appendFileSync(
        ledger,
        entry({ kind: "spend", id: "c", run: "app-review", upstream: "deepseek", usd: 18 }),
      );
      NodeAssert.equal(await openRun(args), 0);
      NodeAssert.equal(asked.length, 2);
    } finally {
      server.closeAllConnections();
      server.close();
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  },
);

NodeTest.test(
  "the review agent spends through the proxy with the run's token read at each start, $0.25 a session",
  () => {
    const body = heredoc("extras.sh", 'cat > "$tmp" << LAUNCHER', "LAUNCHER");
    const run = NodeChildProcess.spawnSync(
      "bash",
      [
        "-c",
        `. "$1"; agent=/home/invz-inv2r/.local/lib/agents/x; cat << LAUNCHER\n${body}LAUNCHER\n`,
        "launcher",
        NodePath.join(HERE, "vars.sh"),
      ],
      { encoding: "utf8", env: { PATH: "/usr/bin:/bin" } },
    );
    NodeAssert.equal(run.status, 0, run.stderr);
    const launcher = run.stdout;
    NodeAssert.match(launcher, /^DEEPSEEK_API_KEY=\$\(cat "\/etc\/invz-inv2r\/meter-token"\)$/m);
    NodeAssert.match(
      launcher,
      /--provider openai --base-url http:\/\/api\.deepseek\.com:8788\/deepseek --model deepseek-flash \\\n\s+--api-key-env DEEPSEEK_API_KEY --max-budget-usd 0\.25 --timeout 1800$/m,
    );
    NodeAssert.match(
      launcher,
      /^exec \/opt\/invz-inv2r\/node\/bin\/node "\/home\/invz-inv2r\/\.local\/lib\/agents\/x\/node_modules/m,
    );
    NodeAssert.doesNotMatch(launcher, /\$(SESSION_USD|METER_TOKEN|METER_PORT|REVIEW_BASE)\b/);
    const file = NodePath.join(NodeOS.tmpdir(), `review-agent-${process.pid}.sh`);
    NodeFS.writeFileSync(file, launcher);
    try {
      NodeAssert.equal(NodeChildProcess.spawnSync("sh", ["-n", file]).status, 0);
    } finally {
      NodeFS.rmSync(file, { force: true });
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
    ])
      NodeAssert.ok(teardown.includes(own), own);
    // The tables, as their templates name them.
    for (const [file, table] of [
      ["../invz-egress.nft", '"invz_$REVIEW_ZONE"'],
      ["../invz-loopback.nft", '"invz_${REVIEW_ZONE}_lo"'],
      ["invz-review-tunnel.nft", '"invz_${REVIEW_ZONE}_tunnel"'],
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
