// Run: node --test fork/ultra/agents-update.test.ts
// A zone's agents follow their newest builds the server can drive (fork/ultra/agents-update.mjs), from a unit and timer
// of the zone's that zone setup installs.
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import { AGENTS, ciJobRunning, drivable, newer, pick } from "./agents-update.mjs";

const claude = AGENTS.find((agent) => agent.command === "claude")!;
const opencode = AGENTS.find((agent) => agent.command === "opencode")!;
const read = (file: string) =>
  NodeFS.readFileSync(NodePath.join(import.meta.dirname, file), "utf8");

NodeTest.test(
  "Claude Code follows npm's newest of next and latest, not the trailing stable",
  () => {
    // npm's tags on 5 Dec 2026.
    NodeAssert.equal(
      pick(claude, { stable: "2.1.332", latest: "2.1.337", next: "2.1.337" }),
      "2.1.337",
    );
    NodeAssert.equal(
      pick(claude, { stable: "2.1.400", latest: "2.1.337", next: "2.1.338" }),
      "2.1.338",
    );
    NodeAssert.equal(pick(claude, { latest: "2.1.340", next: "2.1.337" }), "2.1.340");
  },
);

NodeTest.test(
  "OpenCode follows 2.x releases; its 0.0.0 builds are read as OpenCode 1, so they don't count",
  () => {
    // @opencode/cli's tags on 5 Dec 2026.
    const tags = {
      latest: "2.4.5",
      next: "0.0.0-next-202606270058",
      beta: "0.0.0-beta-19507",
      dev: "0.0.0-dev-1404",
    };
    NodeAssert.equal(pick(opencode, tags), "2.4.5");
    NodeAssert.equal(pick(opencode, { ...tags, dev: "2.5.0" }), "2.5.0");
    NodeAssert.equal(pick(opencode, { ...tags, beta: "2.5.0-beta.1" }), "2.4.5");
    NodeAssert.equal(drivable(opencode, "1.19.6"), false);
    NodeAssert.equal(pick(opencode, { latest: "1.19.6", dev: "0.0.0-dev-1" }), null);
    NodeAssert.equal(pick(opencode, {}), null);
  },
);

NodeTest.test(
  "OpenCode's lowest major is the one upstream's version probe calls OpenCode 2",
  () => {
    const probe = NodeFS.readFileSync(
      NodePath.join(
        import.meta.dirname,
        "../../packages/provider-opencode/src/server/versionProbe.ts",
      ),
      "utf8",
    );
    NodeAssert.match(probe, new RegExp(`major >= ${opencode.minMajor} \\? "v2" : "v1"`));
  },
);

NodeTest.test("versions compare by number, part by part", () => {
  NodeAssert.equal(newer("2.1.337", "2.1.332"), true);
  NodeAssert.equal(newer("2.10.0", "2.9.9"), true);
  NodeAssert.equal(newer("2.1.332", "2.1.337"), false);
  NodeAssert.equal(newer("2.4.5", "2.4.5"), false);
});

NodeTest.test(
  "a job on one of the machine's CI runners is a Runner.Worker process, found by its name alone",
  () => {
    const proc = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "proc-"));
    try {
      const add = (pid: string, comm: string) => {
        NodeFS.mkdirSync(NodePath.join(proc, pid));
        NodeFS.writeFileSync(NodePath.join(proc, pid, "comm"), `${comm}\n`);
      };
      add("1", "systemd");
      add("42", "Runner.Listener");
      NodeFS.mkdirSync(NodePath.join(proc, "self"));
      NodeAssert.equal(ciJobRunning(proc), false);
      add("4242", "Runner.Worker");
      NodeAssert.equal(ciJobRunning(proc), true);
    } finally {
      NodeFS.rmSync(proc, { recursive: true, force: true });
    }
  },
);

const service = new Map(
  read("invz-agents.service")
    .split("\n")
    .filter((line) => /^[A-Z][A-Za-z]+=/.test(line))
    .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)] as const),
);

for (const [key, value] of [
  ["User", "invz-@ZONE@"],
  ["Type", "oneshot"],
  ["ExecStart", "/opt/invz-@ZONE@/node/bin/node /usr/local/lib/invz/agents-update.mjs"],
  ["Requires", "invz-@ZONE@-egress.service"],
  ["Nice", "19"],
  ["IOSchedulingClass", "idle"],
  ["NoNewPrivileges", "yes"],
  ["CapabilityBoundingSet", ""],
  ["ProtectSystem", "strict"],
  ["ProtectHome", "tmpfs"],
  ["ReadWritePaths", "/home/invz-@ZONE@"],
] as const)
  NodeTest.test(`the agents' unit says ${key}=${value}`, () => {
    NodeAssert.equal(service.get(key), value);
  });

NodeTest.test("the agents' timer runs every six hours and catches up on a run it missed", () => {
  const timer = read("invz-agents.timer").split("\n");
  NodeAssert.ok(timer.includes("OnCalendar=*-*-* 00/6:00:00"));
  NodeAssert.ok(timer.includes("Persistent=true"));
});

NodeTest.test("zone setup installs the updater as root's and starts the zone's timer", () => {
  const setup = read("setup.sh");
  NodeAssert.match(
    setup,
    /install -m 644 "\$HERE\/agents-update\.mjs" \/usr\/local\/lib\/invz\/agents-update\.mjs/,
  );
  NodeAssert.match(setup, /systemctl enable --now "invz-\$INVAPP_ZONE-agents\.timer"/);
});
