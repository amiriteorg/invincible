// Run: node --test fork/ultra/agents-update.test.ts
// A zone's agents follow their newest builds the server can drive (fork/ultra/agents-update.mjs), from a unit and timer
// of the zone's that zone setup installs.
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import {
  AGENT_BUDGET_MS,
  AGENTS,
  drivable,
  newer,
  pick,
  proof,
  reported,
  restoreLinks,
  switchLinks,
  BY_ITS_UNIT,
  PAUSED,
  status,
  statusLine,
  update,
} from "./agents-update.mjs";
import * as Updater from "./agents-update.mjs";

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
    // The server speaks OpenCode 2's protocol: a 3.x is no update until it is known to drive one.
    NodeAssert.equal(drivable(opencode, "3.0.0"), false);
    NodeAssert.equal(pick(opencode, { ...tags, dev: "3.0.0" }), "2.4.5");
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

NodeTest.test("Claude Code has no major the server stops at", () => {
  NodeAssert.equal(drivable(claude, "3.0.0"), true);
  NodeAssert.equal(drivable(claude, "1.0.0"), false);
});

NodeTest.test(
  "a command's version is read as the server's probe reads it, and compared whole",
  () => {
    NodeAssert.equal(reported("2.1.337 (Claude Code)\n"), "2.1.337");
    NodeAssert.equal(reported("opencode v2.4.5\n"), "2.4.5");
    NodeAssert.notEqual(reported("opencode v2.4.50\n"), "2.4.5");
    NodeAssert.equal(reported("command not found"), null);
  },
);

NodeTest.test("versions compare by number, part by part", () => {
  NodeAssert.equal(newer("2.1.337", "2.1.332"), true);
  NodeAssert.equal(newer("2.10.0", "2.9.9"), true);
  NodeAssert.equal(newer("2.1.332", "2.1.337"), false);
  NodeAssert.equal(newer("2.4.5", "2.4.5"), false);
});

NodeTest.test("a CI job on this machine holds a run off, by the unit's own condition", () => {
  const unit = NodeFS.readFileSync(
    NodePath.join(import.meta.dirname, "invz-agents.service"),
    "utf8",
  );
  const condition = /^ExecCondition=\+\/bin\/sh -c '(.*)'$/m.exec(unit)?.[1];
  NodeAssert.match(unit, /^ProtectProc=invisible$/m);
  NodeAssert.match(unit, /^OnFailure=sovware-alert@%n\.service$/m);
  // systemd skips a run on 1 to 254 and fails it on 255, which alerts: pgrep finding a Runner.Worker (0) skips, finding
  // none (1) runs, and pgrep failing (2: bad usage, 3: fatal, or none there) fails.
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "pgrep-"));
  try {
    for (const [found, exit] of [
      [0, 1],
      [1, 0],
      [2, 255],
      [3, 255],
    ] as const) {
      NodeFS.writeFileSync(
        NodePath.join(dir, "pgrep"),
        `#!/bin/sh\n[ "$*" = "-x Runner.Worker" ] || exit 2\nexit ${found}\n`,
        { mode: 0o755 },
      );
      const ran = NodeChildProcess.spawnSync("/bin/sh", ["-c", condition!], {
        env: { PATH: `${dir}:/usr/bin:/bin` },
      });
      NodeAssert.equal(ran.status, exit, `pgrep ${found}`);
    }
    NodeFS.rmSync(NodePath.join(dir, "pgrep"));
    const none = NodeChildProcess.spawnSync("/bin/sh", ["-c", condition!], { env: { PATH: dir } });
    NodeAssert.equal(none.status, 255, "no pgrep");
  } finally {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
  NodeAssert.equal(
    condition,
    "pgrep -x Runner.Worker > /dev/null; r=$?; [ $r -eq 1 ] && exit 0; [ $r -eq 0 ] && exit 1; exit 255",
  );
});

NodeTest.test("a new version's links switch together, and back as they were", () => {
  const bin = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "bin-"));
  try {
    NodeFS.symlinkSync(
      "../lib/node_modules/@opencode/cli/bin/opencode.exe",
      NodePath.join(bin, "opencode"),
    );
    const before = switchLinks(bin, {
      opencode: "../lib/agents/opencode-2.4.6/node_modules/@opencode/cli/bin/opencode.exe",
      opencode2: "../lib/agents/opencode-2.4.6/node_modules/@opencode/cli/bin/opencode.exe",
    });
    NodeAssert.deepEqual(before, {
      opencode: "../lib/node_modules/@opencode/cli/bin/opencode.exe",
      opencode2: null,
    });
    NodeAssert.match(NodeFS.readlinkSync(NodePath.join(bin, "opencode2")), /opencode-2\.4\.6/);
    restoreLinks(bin, before);
    NodeAssert.equal(
      NodeFS.readlinkSync(NodePath.join(bin, "opencode")),
      "../lib/node_modules/@opencode/cli/bin/opencode.exe",
    );
    NodeAssert.equal(NodeFS.existsSync(NodePath.join(bin, "opencode2")), false);
    NodeAssert.deepEqual(NodeFS.readdirSync(bin), ["opencode"]);
    // A command that is a file, not a link, is someone else's: nothing switches, not even the links before it.
    NodeFS.writeFileSync(NodePath.join(bin, "claude"), "");
    NodeAssert.throws(() => switchLinks(bin, { opencode: "x", claude: "y" }), /not a link/);
    NodeAssert.equal(
      NodeFS.readlinkSync(NodePath.join(bin, "opencode")),
      "../lib/node_modules/@opencode/cli/bin/opencode.exe",
    );
  } finally {
    NodeFS.rmSync(bin, { recursive: true, force: true });
  }
});

NodeTest.test(
  "a link that fails to switch puts back the ones before it; another program's link stops all",
  () => {
    const bin = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "bin-"));
    try {
      const old = "../lib/node_modules/@opencode/cli/bin/opencode.exe";
      const fresh = "../lib/agents/opencode-2.4.6-x/node_modules/@opencode/cli/bin/opencode.exe";
      NodeFS.symlinkSync(old, NodePath.join(bin, "opencode"));
      // opencode2's new link can't be made (a folder sits where it goes) after opencode's has switched.
      NodeFS.mkdirSync(NodePath.join(bin, ".opencode2.new"));
      NodeFS.writeFileSync(NodePath.join(bin, ".opencode2.new", "x"), "");
      NodeAssert.throws(() => switchLinks(bin, { opencode: fresh, opencode2: fresh }));
      NodeAssert.equal(NodeFS.readlinkSync(NodePath.join(bin, "opencode")), old);
      NodeAssert.equal(NodeFS.existsSync(NodePath.join(bin, "opencode2")), false);
      NodeFS.rmSync(NodePath.join(bin, ".opencode2.new"), { recursive: true });
      // A name the release declares but another program's link holds: nothing switches.
      NodeFS.symlinkSync("/usr/bin/true", NodePath.join(bin, "opencode2"));
      const owns = (link: string) => link.includes("/node_modules/@opencode/cli/");
      NodeAssert.throws(
        () => switchLinks(bin, { opencode: fresh, opencode2: fresh }, owns),
        /another program's/,
      );
      NodeAssert.equal(NodeFS.readlinkSync(NodePath.join(bin, "opencode")), old);
      NodeAssert.equal(NodeFS.readlinkSync(NodePath.join(bin, "opencode2")), "/usr/bin/true");
    } finally {
      NodeFS.rmSync(bin, { recursive: true, force: true });
    }
  },
);

/**
 * A home with OpenCode 2.4.5 installed the old, global way, and an npm that names 2.4.6 and installs a stand-in of it
 * (a script that answers "opencode v2.4.6") with no network. Returns what an update needs.
 */
function homeWithOpenCode({
  declares = ["opencode", "opencode2"],
  oldDeclares = ["opencode", "opencode2"],
  oldLinks = ["opencode", "opencode2"],
  oldStandIn = '#!/bin/sh\n[ "$1" = run ] && { echo OK; exit 0; }\necho "opencode v2.4.5"\n',
  standIn = '#!/bin/sh\n[ "$1" = run ] && { echo OK; exit 0; }\necho "opencode v2.4.6"\n',
}: {
  declares?: string[];
  oldDeclares?: string[];
  oldLinks?: string[];
  oldStandIn?: string;
  standIn?: string;
} = {}) {
  const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "home-"));
  const oldPkg = NodePath.join(home, ".local/lib/node_modules/@opencode/cli");
  const oldBin = NodePath.join(oldPkg, "bin");
  NodeFS.mkdirSync(oldBin, { recursive: true });
  NodeFS.writeFileSync(
    NodePath.join(oldPkg, "package.json"),
    JSON.stringify({
      name: "@opencode/cli",
      version: "2.4.5",
      bin: Object.fromEntries(oldDeclares.map((name) => [name, "bin/opencode.exe"])),
    }),
  );
  NodeFS.writeFileSync(NodePath.join(oldBin, "opencode.exe"), oldStandIn, {
    mode: 0o755,
  });
  const binDir = NodePath.join(home, ".local/bin");
  NodeFS.mkdirSync(binDir);
  const oldLink = "../lib/node_modules/@opencode/cli/bin/opencode.exe";
  for (const name of oldLinks) NodeFS.symlinkSync(oldLink, NodePath.join(binDir, name));
  const manifest = JSON.stringify({
    name: "@opencode/cli",
    version: "2.4.6",
    bin: Object.fromEntries(declares.map((name) => [name, "bin/opencode.exe"])),
  });
  const standInFile = NodePath.join(home, "stand-in");
  NodeFS.writeFileSync(standInFile, standIn, { mode: 0o755 });
  const npm = NodePath.join(home, "npm");
  NodeFS.writeFileSync(
    npm,
    [
      "#!/bin/sh",
      // Each call notes the cache it was given: npm's own (the home's .npm) unless the run named one.
      'c=${npm_config_cache:-$(dirname "$0")/.npm}; mkdir -p "$c"; echo "$1" >> "$c/used"',
      "P=node_modules/@opencode/cli",
      'case "$1" in',
      `  view) echo '{"latest":"2.4.6"}' ;;`,
      `  install) mkdir -p $P/bin && printf '%s' '${manifest}' > $P/package.json &&` +
        ` cp '${standInFile}' $P/bin/opencode.exe ;;`,
      "  audit|rebuild) ;;",
      "  *) exit 1 ;;",
      "esac",
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  const done = () => NodeFS.rmSync(home, { recursive: true, force: true });
  return { home, binDir, oldLink, npm, done };
}

const answer = (command: string) =>
  NodeChildProcess.execFileSync(command, ["--version"], { encoding: "utf8" }).trim();

NodeTest.test(
  "an update takes the new version into its own folder and switches both commands to it",
  () => {
    const { home, binDir, oldLink, npm, done } = homeWithOpenCode();
    try {
      NodeAssert.equal(update(opencode, { home, npm }), true);
      for (const name of ["opencode", "opencode2"]) {
        NodeAssert.match(
          NodeFS.readlinkSync(NodePath.join(binDir, name)),
          /^\.\.\/lib\/agents\/opencode-2\.4\.6-/,
        );
        NodeAssert.equal(answer(NodePath.join(binDir, name)), "opencode v2.4.6");
      }
      // The folder the old link pointed into stays, for a switch back by hand.
      NodeAssert.ok(NodeFS.existsSync(NodePath.resolve(binDir, oldLink)));
      NodeAssert.equal(update(opencode, { home, npm }), true);
      // One build's folder, beside the record of its proof.
      NodeAssert.deepEqual(
        NodeFS.readdirSync(NodePath.join(home, ".local/lib/agents")).map((name) =>
          name.replace(/^opencode-2\.4\.6-.*$/, "opencode-2.4.6-*"),
        ),
        ["opencode-2.4.6-*", "opencode.proof"],
      );
    } finally {
      done();
    }
  },
);

/** An OpenCode build that answers its offline proof (--help) as told, and writes down each time it is asked. */
const proving = (reply: string, code = 0) =>
  `#!/bin/sh\n[ "$1" = --help ] && { echo "$*" >> "$(dirname "$0")/turns.log"; echo '${reply}'; exit ${code}; }\necho "opencode v2.4.6"\n`;

/**
 * A Claude Code build as a script: its version; its reply to a turn and the turn's exit, each turn written down in
 * <home>/turns.log with the build's version; and its --help's exit, the offline self-test.
 */
const claudeBuild = (
  home: string,
  version: string,
  { reply = "OK", code = 0, help = 0 }: { reply?: string; code?: number; help?: number } = {},
) =>
  [
    "#!/bin/sh",
    'case "$1" in',
    `  -p) echo "${version} $*" >> '${home}/turns.log'; echo '${reply}'; exit ${code} ;;`,
    `  --help) echo "Usage: claude [options]"; exit ${help} ;;`,
    "esac",
    `echo "${version} (Claude Code)"`,
    "",
  ].join("\n");

/**
 * A home with Claude Code 2.1.337 installed, and an npm that names 2.1.339 and installs a stand-in of it with no network:
 * each build a script claudeBuild makes, told how to answer.
 */
function homeWithClaude(
  old: Parameters<typeof claudeBuild>[2] = {},
  fresh: Parameters<typeof claudeBuild>[2] = {},
) {
  const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "home-"));
  const oldPkg = NodePath.join(home, ".local/lib/node_modules/@anthropic-ai/claude-code");
  NodeFS.mkdirSync(oldPkg, { recursive: true });
  NodeFS.writeFileSync(NodePath.join(oldPkg, "cli.js"), claudeBuild(home, "2.1.337", old), {
    mode: 0o755,
  });
  const binDir = NodePath.join(home, ".local/bin");
  NodeFS.mkdirSync(binDir);
  const oldLink = "../lib/node_modules/@anthropic-ai/claude-code/cli.js";
  NodeFS.symlinkSync(oldLink, NodePath.join(binDir, "claude"));
  const manifest = JSON.stringify({
    name: "@anthropic-ai/claude-code",
    version: "2.1.339",
    bin: { claude: "cli.js" },
  });
  const freshFile = NodePath.join(home, "stand-in");
  NodeFS.writeFileSync(freshFile, claudeBuild(home, "2.1.339", fresh), { mode: 0o755 });
  const npm = NodePath.join(home, "npm");
  NodeFS.writeFileSync(
    npm,
    [
      "#!/bin/sh",
      "P=node_modules/@anthropic-ai/claude-code",
      'case "$1" in',
      `  view) echo '{"latest":"2.1.339","next":"2.1.339"}' ;;`,
      `  install) mkdir -p $P && printf '%s' '${manifest}' > $P/package.json && cp '${freshFile}' $P/cli.js ;;`,
      "  audit|rebuild) ;;",
      "  *) exit 1 ;;",
      "esac",
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  const turns = () => {
    const file = NodePath.join(home, "turns.log");
    return NodeFS.existsSync(file)
      ? NodeFS.readFileSync(file, "utf8").split("\n").filter(Boolean)
      : [];
  };
  const done = () => NodeFS.rmSync(home, { recursive: true, force: true });
  return { home, binDir, oldLink, npm, turns, done };
}

const notSignedIn = { reply: "Not logged in · Please run /login", code: 1 };

NodeTest.test(
  "a switched agent proves itself with one short turn: its model and time said, never its reply",
  (t) => {
    const log = t.mock.method(console, "log", () => {});
    const { home, npm, turns, done } = homeWithClaude();
    try {
      NodeAssert.equal(update(claude, { home, npm }), true);
      const said = log.mock.calls.map((call) => String(call.arguments[0]));
      NodeAssert.ok(
        said.some((line) =>
          /^claude: 2\.1\.339: proof passed \(haiku, [\d.]+ s, a reply of 2 bytes\)$/.test(line),
        ),
        said.join("\n"),
      );
      // Asked once, on its cheapest model, for OK; current again, it isn't asked again.
      NodeAssert.deepEqual(turns(), [
        "2.1.339 -p Reply with OK and nothing else. --model haiku --output-format text",
      ]);
      NodeAssert.equal(status(claude, home), "on 2.1.339, proven");
      NodeAssert.equal(update(claude, { home, npm }), true);
      NodeAssert.equal(turns().length, 1);
    } finally {
      done();
    }
  },
);

NodeTest.test(
  "an agent whose link dangles is reported as running nothing, its proof no longer standing",
  (t) => {
    t.mock.method(console, "log", () => {});
    const { home, binDir, npm, done } = homeWithClaude();
    try {
      NodeAssert.equal(update(claude, { home, npm }), true);
      NodeAssert.equal(statusLine(claude, home), "claude: on 2.1.339, proven");
      const link = NodePath.join(binDir, "claude");
      NodeFS.rmSync(NodePath.resolve(binDir, NodeFS.readlinkSync(link)));
      NodeAssert.equal(
        statusLine(claude, home),
        "claude: on nothing that answers, no proof on record",
      );
      NodeAssert.equal(statusLine(opencode, home), null);
    } finally {
      done();
    }
  },
);

NodeTest.test(
  "a new build that fails the proof the build before passes is held back, the build before proven, never its reply said",
  (t) => {
    const log = t.mock.method(console, "log", () => {});
    const { home, binDir, oldLink, npm, turns, done } = homeWithClaude(
      {},
      { reply: "no, not today", code: 1 },
    );
    try {
      NodeAssert.equal(
        update(claude, { home, npm, reach: () => true }),
        "held back from 2.1.339 (it failed its proof, which 2.1.337 passes)",
      );
      NodeAssert.equal(NodeFS.readlinkSync(NodePath.join(binDir, "claude")), oldLink);
      // The new build's folder gone; the build before's proof and held-version records stay.
      NodeAssert.deepEqual(NodeFS.readdirSync(NodePath.join(home, ".local/lib/agents")).sort(), [
        "claude.held",
        "claude.proof",
      ]);
      const said = log.mock.calls.map((call) => String(call.arguments[0]));
      for (const line of [
        /^claude: 2\.1\.339: proof failed \(haiku, [\d.]+ s, a reply of 13 bytes\)$/,
        /^claude: 2\.1\.339: 2\.1\.337 passes the same proof, so 2\.1\.339 failed it$/,
        /^claude: back to 2\.1\.337$/,
      ])
        NodeAssert.ok(
          said.some((one) => line.test(one)),
          `${line}\n${said.join("\n")}`,
        );
      NodeAssert.ok(!said.some((line) => line.includes("not today")));
      // The same proof on each: the new build's turn, then the one before's.
      NodeAssert.deepEqual(
        turns().map((turn) => turn.split(" ")[0]),
        ["2.1.339", "2.1.337"],
      );
      // The build before passed the same proof just now: proven.
      NodeAssert.equal(status(claude, home), "on 2.1.337, proven");
    } finally {
      done();
    }
  },
);

NodeTest.test(
  "a run whose newer build is held back passes, its status line saying why; a run npm fails still fails",
  (t) => {
    const log = t.mock.method(console, "log", () => {});
    const { home, npm, done } = homeWithClaude({}, { reply: "no, not today", code: 1 });
    try {
      const env = { [BY_ITS_UNIT]: "1" };
      // The build before still works: no alert, and the zone's health line says what was held back.
      NodeAssert.equal(Updater.main({ env, home, npm, reach: () => true }), 0);
      const said = log.mock.calls.map((call) => String(call.arguments[0]));
      NodeAssert.ok(
        said.includes(
          "claude: on 2.1.337, proven, held back from 2.1.339 (it failed its proof, which 2.1.337 passes)",
        ),
        said.join("\n"),
      );
      // npm down: nothing can be checked, and the run fails.
      const down = NodePath.join(home, "npm-down");
      NodeFS.writeFileSync(down, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
      NodeAssert.equal(Updater.main({ env, home, npm: down, reach: () => true }), 1);
    } finally {
      done();
    }
  },
);

NodeTest.test(
  "a switch a run left pending, failing what the build before passes, is held back next run, the build before proven",
  (t) => {
    t.mock.method(console, "log", () => {});
    const { home, binDir, oldLink, npm, done } = homeWithClaude(
      {},
      { reply: "no, not today", code: 1 },
    );
    try {
      // A run cut short after its switch: 2.1.339's folder and link in place, its proof pending, no proof on record.
      const pkg = NodePath.join(
        home,
        ".local/lib/agents/claude-2.1.339-cut/node_modules/@anthropic-ai/claude-code",
      );
      NodeFS.mkdirSync(pkg, { recursive: true });
      NodeFS.copyFileSync(NodePath.join(home, "stand-in"), NodePath.join(pkg, "cli.js"));
      NodeFS.chmodSync(NodePath.join(pkg, "cli.js"), 0o755);
      NodeFS.rmSync(NodePath.join(binDir, "claude"));
      NodeFS.symlinkSync(
        NodePath.relative(binDir, NodePath.join(pkg, "cli.js")),
        NodePath.join(binDir, "claude"),
      );
      NodeFS.writeFileSync(
        NodePath.join(home, ".local/lib/agents/claude.proof-pending"),
        JSON.stringify({ target: "2.1.339", before: { claude: oldLink }, proof: null }),
      );
      const held = update(claude, { home, npm, reach: () => true });
      NodeAssert.equal(
        held,
        "held back from 2.1.339 (it failed its proof, which the build before passes)",
      );
      NodeAssert.equal(NodeFS.readlinkSync(NodePath.join(binDir, "claude")), oldLink);
      // The build before passed its proof in this run: proven, as a run not cut short records it, and the rejected
      // build is remembered so the next run does not reinstall it.
      NodeAssert.equal(statusLine(claude, home, held), `claude: on 2.1.337, proven, ${held}`);
      NodeAssert.equal(
        NodeFS.existsSync(NodePath.join(home, ".local/lib/agents/claude.held")),
        true,
      );
      const viewOnly = NodePath.join(home, "npm-view-only");
      NodeFS.writeFileSync(
        viewOnly,
        '#!/bin/sh\n[ "$1" = view ] && { echo \'{"latest":"2.1.339"}\'; exit 0; }\nexit 1\n',
        { mode: 0o755 },
      );
      NodeAssert.equal(update(claude, { home, npm: viewOnly, reach: () => true }), held);
    } finally {
      done();
    }
  },
);

NodeTest.test(
  "a held-back version is remembered: later runs skip reinstalling it until a newer version passes or the record clears",
  (t) => {
    const log = t.mock.method(console, "log", () => {});
    const { home, binDir, oldLink, turns, done } = homeWithClaude(
      {},
      { reply: "no, not today", code: 1 },
    );
    try {
      const stateFile = NodePath.join(home, "npm-version");
      const npmLog = NodePath.join(home, "npm.log");
      const buildFor = (version: string, opts: Parameters<typeof claudeBuild>[2]) => {
        const file = NodePath.join(home, `stand-in-${version}`);
        NodeFS.writeFileSync(file, claudeBuild(home, version, opts), { mode: 0o755 });
        return file;
      };
      buildFor("2.1.339", { reply: "no, not today", code: 1 });
      buildFor("2.1.340", { reply: "still broken", code: 1 });
      buildFor("2.1.341", { reply: "OK", code: 0 });
      NodeFS.writeFileSync(stateFile, "2.1.339");
      const npm = NodePath.join(home, "npm-dynamic");
      NodeFS.writeFileSync(
        npm,
        [
          "#!/bin/sh",
          `v=$(cat '${stateFile}')`,
          `echo "$1 $v" >> '${npmLog}'`,
          "P=node_modules/@anthropic-ai/claude-code",
          'case "$1" in',
          '  view) printf \'{"latest":"%s","next":"%s"}\' "$v" "$v" ;;',
          `  install) mkdir -p $P && printf '{"name":"@anthropic-ai/claude-code","version":"%s","bin":{"claude":"cli.js"}}' "$v" > $P/package.json && cp '${home}/stand-in-'"$v" $P/cli.js ;;`,
          "  audit|rebuild) ;;",
          "  *) exit 1 ;;",
          "esac",
          "",
        ].join("\n"),
        { mode: 0o755 },
      );
      const npmCalls = () =>
        NodeFS.existsSync(npmLog)
          ? NodeFS.readFileSync(npmLog, "utf8").split("\n").filter(Boolean)
          : [];
      const env = { [BY_ITS_UNIT]: "1" };
      const heldFile = NodePath.join(home, ".local/lib/agents/claude.held");

      // Run 1: installs 2.1.339, fails proof, rolls back, remembers it as held back.
      NodeAssert.equal(Updater.main({ env, home, npm, reach: () => true }), 0);
      NodeAssert.equal(NodeFS.readlinkSync(NodePath.join(binDir, "claude")), oldLink);
      NodeAssert.equal(NodeFS.existsSync(heldFile), true);
      const installsAfter1 = npmCalls().filter((line) => line.startsWith("install ")).length;
      NodeAssert.equal(installsAfter1, 1);
      NodeAssert.equal(turns().length, 2);

      // Run 2: npm still names 2.1.339; remembered hold skips reinstalling and still reports the held status line.
      log.mock.resetCalls();
      NodeAssert.equal(Updater.main({ env, home, npm, reach: () => true }), 0);
      NodeAssert.equal(
        npmCalls().filter((line) => line.startsWith("install ")).length,
        1,
        npmCalls().join("\n"),
      );
      NodeAssert.equal(turns().length, 2);
      const said2 = log.mock.calls.map((call) => String(call.arguments[0]));
      NodeAssert.ok(
        said2.includes(
          "claude: on 2.1.337, proven, held back from 2.1.339 (it failed its proof, which 2.1.337 passes)",
        ),
        said2.join("\n"),
      );

      // Clearing the record lets the next run try 2.1.339 again (and remember it again if it still fails).
      NodeFS.rmSync(heldFile);
      NodeAssert.equal(Updater.main({ env, home, npm, reach: () => true }), 0);
      NodeAssert.equal(npmCalls().filter((line) => line.startsWith("install ")).length, 2);
      NodeAssert.equal(turns().length, 4);
      NodeAssert.equal(NodeFS.existsSync(heldFile), true);

      // A newer version (2.1.340) that also fails is tried once, held back, and remembered in place of 2.1.339.
      NodeFS.writeFileSync(stateFile, "2.1.340");
      NodeAssert.equal(Updater.main({ env, home, npm, reach: () => true }), 0);
      NodeAssert.equal(npmCalls().filter((line) => line.startsWith("install ")).length, 3);
      NodeAssert.equal(Updater.main({ env, home, npm, reach: () => true }), 0);
      NodeAssert.equal(npmCalls().filter((line) => line.startsWith("install ")).length, 3);

      // A newer version (2.1.341) that passes switches live and clears the held record.
      log.mock.resetCalls();
      NodeFS.writeFileSync(stateFile, "2.1.341");
      NodeAssert.equal(Updater.main({ env, home, npm, reach: () => true }), 0);
      NodeAssert.equal(answer(NodePath.join(binDir, "claude")), "2.1.341 (Claude Code)");
      NodeAssert.equal(NodeFS.existsSync(heldFile), false);
      const said6 = log.mock.calls.map((call) => String(call.arguments[0]));
      NodeAssert.ok(said6.includes("claude: on 2.1.341, proven"), said6.join("\n"));
    } finally {
      done();
    }
  },
);

NodeTest.test(
  "a remembered hold still re-proves an unproven build, clears when current, and does not block repair or a changed install",
  (t) => {
    t.mock.method(console, "log", () => {});
    const { home, binDir, oldLink, npm, turns, done } = homeWithClaude(notSignedIn, {
      ...notSignedIn,
      help: 1,
    });
    try {
      const heldFile = NodePath.join(home, ".local/lib/agents/claude.held");
      // First record 2.1.337 as unproven (not signed in), then hold back 2.1.339 on its offline self-test.
      NodeFS.mkdirSync(NodePath.join(home, ".local/lib/agents"), { recursive: true });
      NodeFS.writeFileSync(
        NodePath.join(home, ".local/lib/agents/claude.proof"),
        JSON.stringify({ version: "2.1.337", state: "unproven: not signed in" }),
      );
      NodeAssert.equal(
        update(claude, { home, npm, reach: () => true }),
        "held back from 2.1.339 (it failed its offline self-test, which 2.1.337 passes)",
      );
      NodeAssert.equal(NodeFS.existsSync(heldFile), true);
      const turnsAfterHold = turns().length;

      // Sign Claude in on 2.1.337: the next run skips reinstalling 2.1.339, yet proves 2.1.337 now.
      NodeFS.writeFileSync(
        NodePath.resolve(binDir, oldLink),
        claudeBuild(home, "2.1.337", { reply: "OK", code: 0 }),
        { mode: 0o755 },
      );
      NodeAssert.equal(
        update(claude, { home, npm, reach: () => true }),
        "held back from 2.1.339 (it failed its offline self-test, which 2.1.337 passes)",
      );
      NodeAssert.equal(status(claude, home), "on 2.1.337, proven");
      NodeAssert.equal(turns().length, turnsAfterHold + 1);

      // If npm retracts its tag back to 2.1.337, the held record clears.
      const retracted = NodePath.join(home, "npm-retracted");
      NodeFS.writeFileSync(
        retracted,
        '#!/bin/sh\n[ "$1" = view ] && { echo \'{"latest":"2.1.337"}\'; exit 0; }\nexit 1\n',
        { mode: 0o755 },
      );
      NodeAssert.equal(update(claude, { home, npm: retracted, reach: () => true }), true);
      NodeAssert.equal(NodeFS.existsSync(heldFile), false);

      // If the installed build changes to another version, the old hold no longer matches and target is tried again.
      NodeFS.writeFileSync(
        heldFile,
        JSON.stringify({
          version: "2.1.339",
          on: "2.1.337",
          reason: "it failed its proof, which 2.1.337 passes",
        }),
      );
      NodeFS.writeFileSync(
        NodePath.resolve(binDir, oldLink),
        claudeBuild(home, "2.1.338", { reply: "OK", code: 0 }),
        { mode: 0o755 },
      );
      NodeFS.writeFileSync(
        NodePath.join(home, "stand-in"),
        claudeBuild(home, "2.1.339", { reply: "no", code: 1 }),
        { mode: 0o755 },
      );
      NodeAssert.equal(
        update(claude, { home, npm, reach: () => true }),
        "held back from 2.1.339 (it failed its proof, which 2.1.338 passes)",
      );

      // If the live build stops answering while a hold is on record, the hold does not block repairing onto target.
      NodeFS.writeFileSync(NodePath.resolve(binDir, oldLink), "#!/bin/sh\nexit 1\n", {
        mode: 0o755,
      });
      NodeFS.writeFileSync(
        NodePath.join(home, "stand-in"),
        claudeBuild(home, "2.1.339", { reply: "OK", code: 0 }),
        { mode: 0o755 },
      );
      NodeAssert.equal(update(claude, { home, npm, reach: () => true }), true);
      NodeAssert.equal(answer(NodePath.join(binDir, "claude")), "2.1.339 (Claude Code)");
      NodeAssert.equal(NodeFS.existsSync(heldFile), false);
    } finally {
      done();
    }
  },
);

NodeTest.test(
  "a held-back update checks the restored build's declared, linked companions before suppressing the alert",
  (t) => {
    const log = t.mock.method(console, "log", () => {});
    // Old 2.4.5 declares opencode and opencode2 (both linked): opencode passes --help, opencode2 does not answer.
    // New 2.4.6 passes --version on both commands, but fails its offline --help proof.
    const oldBrokenAlias = [
      "#!/bin/sh",
      'case "$0" in */opencode2) exit 1 ;; esac',
      '[ "$1" = --help ] && { echo "Usage: opencode"; exit 0; }',
      'echo "opencode v2.4.5"',
      "",
    ].join("\n");
    const freshFailingProof = [
      "#!/bin/sh",
      '[ "$1" = --help ] && exit 1',
      'echo "opencode v2.4.6"',
      "",
    ].join("\n");
    const { home, binDir, oldLink, npm, done } = homeWithOpenCode({
      oldStandIn: oldBrokenAlias,
      standIn: freshFailingProof,
    });
    try {
      const env = { [BY_ITS_UNIT]: "1" };
      const heldFile = NodePath.join(home, ".local/lib/agents/opencode.held");
      // Direct rollback: broken declared, linked opencode2 must fail the run (exit 1) and must not record a quiet hold.
      NodeAssert.equal(Updater.main({ env, home, npm, reach: () => true }), 1);
      NodeAssert.equal(NodeFS.readlinkSync(NodePath.join(binDir, "opencode")), oldLink);
      NodeAssert.equal(NodeFS.readlinkSync(NodePath.join(binDir, "opencode2")), oldLink);
      NodeAssert.equal(NodeFS.existsSync(heldFile), false);
      const said = log.mock.calls.map((call) => String(call.arguments[0]));
      NodeAssert.ok(said.includes("opencode: opencode2 did not answer as 2.4.5"), said.join("\n"));

      // Pending-switch recovery: rolling back onto the same broken companion must also fail (no quiet hold).
      const pendingPkg = NodePath.join(
        home,
        ".local/lib/agents/opencode-2.4.6-cut/node_modules/@opencode/cli/bin",
      );
      NodeFS.mkdirSync(pendingPkg, { recursive: true });
      NodeFS.writeFileSync(NodePath.join(pendingPkg, "opencode.exe"), freshFailingProof, {
        mode: 0o755,
      });
      const pendingRel = NodePath.relative(binDir, NodePath.join(pendingPkg, "opencode.exe"));
      for (const name of ["opencode", "opencode2"]) {
        NodeFS.rmSync(NodePath.join(binDir, name));
        NodeFS.symlinkSync(pendingRel, NodePath.join(binDir, name));
      }
      NodeFS.writeFileSync(
        NodePath.join(home, ".local/lib/agents/opencode.proof-pending"),
        JSON.stringify({
          target: "2.4.6",
          before: { opencode: oldLink, opencode2: oldLink },
          proof: null,
        }),
      );
      NodeAssert.equal(update(opencode, { home, npm, reach: () => true }), false);
      NodeAssert.equal(NodeFS.existsSync(heldFile), false);

      // Fix 2.4.5's opencode2: holdback succeeds quietly and is remembered. Then break opencode2 later: the next
      // remembered-hold run catches it without reinstalling 2.4.6 and alerts (exit 1).
      const oldExec = NodePath.resolve(binDir, oldLink);
      NodeFS.writeFileSync(
        oldExec,
        '#!/bin/sh\n[ "$1" = --help ] && { echo "Usage: opencode"; exit 0; }\necho "opencode v2.4.5"\n',
        { mode: 0o755 },
      );
      NodeAssert.equal(Updater.main({ env, home, npm, reach: () => true }), 0);
      NodeAssert.equal(NodeFS.existsSync(heldFile), true);
      NodeFS.writeFileSync(oldExec, oldBrokenAlias, { mode: 0o755 });
      // A view-only npm proves the next run does not reinstall 2.4.6, yet still catches the broken companion and fails.
      const viewOnly = NodePath.join(home, "npm-view-only");
      NodeFS.writeFileSync(
        viewOnly,
        '#!/bin/sh\n[ "$1" = view ] && { echo \'{"latest":"2.4.6"}\'; exit 0; }\nexit 1\n',
        { mode: 0o755 },
      );
      log.mock.resetCalls();
      NodeAssert.equal(Updater.main({ env, home, npm: viewOnly, reach: () => true }), 1);
      NodeAssert.ok(
        log.mock.calls
          .map((call) => String(call.arguments[0]))
          .includes("opencode: opencode2 did not answer as 2.4.5"),
      );
    } finally {
      done();
    }
  },
);

NodeTest.test(
  "a held-back update does not require companion aliases the restored package did not declare, or that were not linked",
  (t) => {
    t.mock.method(console, "log", () => {});
    const oldHealthy =
      '#!/bin/sh\n[ "$1" = --help ] && { echo "Usage: opencode"; exit 0; }\necho "opencode v2.4.5"\n';
    const freshFailingProof = '#!/bin/sh\n[ "$1" = --help ] && exit 1\necho "opencode v2.4.6"\n';

    // Case 1: old 2.4.5 declared only opencode, while opencode2 is a link to an older 2.4.4 build.
    {
      const { home, binDir, oldLink, npm, done } = homeWithOpenCode({
        oldDeclares: ["opencode"],
        oldLinks: ["opencode"],
        oldStandIn: oldHealthy,
        standIn: freshFailingProof,
      });
      try {
        const legacyBin = NodePath.join(
          home,
          ".local/lib/agents/opencode-2.4.4-kept/node_modules/@opencode/cli/bin",
        );
        NodeFS.mkdirSync(legacyBin, { recursive: true });
        NodeFS.writeFileSync(
          NodePath.join(legacyBin, "opencode.exe"),
          '#!/bin/sh\necho "opencode v2.4.4"\n',
          { mode: 0o755 },
        );
        const legacyLink =
          "../lib/agents/opencode-2.4.4-kept/node_modules/@opencode/cli/bin/opencode.exe";
        NodeFS.symlinkSync(legacyLink, NodePath.join(binDir, "opencode2"));
        const env = { [BY_ITS_UNIT]: "1" };
        // Rollback restores opencode -> 2.4.5 and opencode2 -> 2.4.4; holdback passes quietly and stays quiet next run.
        NodeAssert.equal(Updater.main({ env, home, npm, reach: () => true }), 0);
        NodeAssert.equal(NodeFS.readlinkSync(NodePath.join(binDir, "opencode")), oldLink);
        NodeAssert.equal(NodeFS.readlinkSync(NodePath.join(binDir, "opencode2")), legacyLink);
        NodeAssert.equal(Updater.main({ env, home, npm, reach: () => true }), 0);
        NodeAssert.equal(NodeFS.readlinkSync(NodePath.join(binDir, "opencode2")), legacyLink);
      } finally {
        done();
      }
    }

    // Case 2: old 2.4.5 declared opencode2, but opencode2 was never linked in ~/.local/bin.
    {
      const { home, binDir, oldLink, npm, done } = homeWithOpenCode({
        oldDeclares: ["opencode", "opencode2"],
        oldLinks: ["opencode"],
        oldStandIn: oldHealthy,
        standIn: freshFailingProof,
      });
      try {
        const env = { [BY_ITS_UNIT]: "1" };
        NodeAssert.equal(Updater.main({ env, home, npm, reach: () => true }), 0);
        NodeAssert.equal(NodeFS.readlinkSync(NodePath.join(binDir, "opencode")), oldLink);
        NodeAssert.equal(NodeFS.existsSync(NodePath.join(binDir, "opencode2")), false);
      } finally {
        done();
      }
    }
  },
);

NodeTest.test(
  "a zone whose Claude isn't signed in keeps a new build, unproven, on the checks that need no account",
  (t) => {
    const log = t.mock.method(console, "log", () => {});
    const { home, binDir, npm, turns, done } = homeWithClaude(notSignedIn, notSignedIn);
    try {
      // No build can pass here: the one before fails the same proof, so the new one isn't to blame.
      NodeAssert.equal(update(claude, { home, npm, reach: () => true }), true);
      NodeAssert.match(
        NodeFS.readlinkSync(NodePath.join(binDir, "claude")),
        /^\.\.\/lib\/agents\/claude-2\.1\.339-/,
      );
      const said = log.mock.calls.map((call) => String(call.arguments[0]));
      NodeAssert.ok(
        said.includes("claude: 2.1.339: kept unproven: not signed in"),
        said.join("\n"),
      );
      NodeAssert.ok(!said.some((line) => /Please run|Not logged in/.test(line)));
      NodeAssert.equal(status(claude, home), "on 2.1.339, unproven: not signed in");
      NodeAssert.deepEqual(
        turns().map((turn) => turn.split(" ")[0]),
        ["2.1.339", "2.1.337"],
      );
    } finally {
      done();
    }
  },
);

NodeTest.test(
  "a build kept unproven is asked its proof again each run that doesn't switch it, and proven once the zone can",
  (t) => {
    t.mock.method(console, "log", () => {});
    const { home, binDir, npm, turns, done } = homeWithClaude(notSignedIn, notSignedIn);
    try {
      NodeAssert.equal(update(claude, { home, npm, reach: () => true }), true);
      // Still not signed in: asked again, still unproven, nothing switched; and so with npm naming nothing it can take
      // (its registry down).
      NodeAssert.equal(update(claude, { home, npm, reach: () => true }), true);
      const down = NodePath.join(home, "npm-down");
      NodeFS.writeFileSync(down, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
      NodeAssert.equal(update(claude, { home, npm: down, reach: () => true }), false);
      NodeAssert.equal(turns().length, 4);
      NodeAssert.equal(status(claude, home), "on 2.1.339, unproven: not signed in");
      // Signed in: the next run proves it, though the newer build npm names fails to install, and the runs after ask
      // nothing more.
      const live = NodePath.resolve(binDir, NodeFS.readlinkSync(NodePath.join(binDir, "claude")));
      NodeFS.writeFileSync(live, claudeBuild(home, "2.1.339"), { mode: 0o755 });
      const failing = NodePath.join(home, "npm-failing");
      NodeFS.writeFileSync(
        failing,
        `#!/bin/sh\n[ "$1" = view ] && { echo '{"latest":"2.1.340"}'; exit 0; }\necho "network error" >&2\nexit 1\n`,
        { mode: 0o755 },
      );
      NodeAssert.equal(update(claude, { home, npm: failing, reach: () => true }), false);
      NodeAssert.equal(status(claude, home), "on 2.1.339, proven");
      NodeAssert.equal(update(claude, { home, npm, reach: () => true }), true);
      NodeAssert.equal(turns().length, 5);
    } finally {
      done();
    }
  },
);

NodeTest.test(
  "where neither build can prove, the new one stays unproven, and why: its provider silent, or the one before failing too",
  (t) => {
    for (const [answers, why] of [
      [false, "https://api.anthropic.com doesn't answer"],
      [true, "2.1.337 fails the same proof"],
    ] as const) {
      t.mock.method(console, "log", () => {});
      const failing = { reply: "API Error: Connection error.", code: 1 };
      const { home, npm, done } = homeWithClaude(failing, failing);
      try {
        NodeAssert.equal(update(claude, { home, npm, reach: () => answers }), true);
        NodeAssert.equal(status(claude, home), `on 2.1.339, unproven: ${why}`);
      } finally {
        done();
      }
    }
  },
);

NodeTest.test(
  "neither able to prove by a turn, a build that fails its offline self-test where the one before passes it is held back",
  (t) => {
    t.mock.method(console, "log", () => {});
    const { home, binDir, oldLink, npm, done } = homeWithClaude(notSignedIn, {
      ...notSignedIn,
      help: 1,
    });
    try {
      NodeAssert.equal(
        update(claude, { home, npm, reach: () => true }),
        "held back from 2.1.339 (it failed its offline self-test, which 2.1.337 passes)",
      );
      NodeAssert.equal(NodeFS.readlinkSync(NodePath.join(binDir, "claude")), oldLink);
      NodeAssert.equal(status(claude, home), "on 2.1.337, no proof on record");
    } finally {
      done();
    }
  },
);

NodeTest.test(
  "OpenCode is proved offline, by its --help: its free models' limits prove nothing of a build",
  (t) => {
    const log = t.mock.method(console, "log", () => {});
    const { home, binDir, npm, done } = homeWithOpenCode({ standIn: proving("Usage: opencode") });
    try {
      NodeAssert.equal(update(opencode, { home, npm }), true);
      const said = log.mock.calls.map((call) => String(call.arguments[0]));
      NodeAssert.ok(
        said.some((line) =>
          /^opencode: 2\.4\.6: proof passed \(offline: its --help, [\d.]+ s\)$/.test(line),
        ),
        said.join("\n"),
      );
      NodeAssert.equal(NodeFS.readFileSync(NodePath.join(binDir, "turns.log"), "utf8"), "--help\n");
      NodeAssert.equal(status(opencode, home), "on 2.4.6, proven offline");
    } finally {
      done();
    }
  },
);

NodeTest.test(
  "a pending proof keeps its build only where every command its switch moved answers as it, as a switch does",
  (t) => {
    const log = t.mock.method(console, "log", () => {});
    const { home, binDir, oldLink, npm, done } = homeWithOpenCode({ standIn: proving("OK") });
    const turns = () =>
      NodeFS.readFileSync(NodePath.join(binDir, "turns.log"), "utf8").split("\n").filter(Boolean)
        .length;
    try {
      NodeAssert.equal(update(opencode, { home, npm }), true);
      // A switch cut short between its renames: opencode on 2.4.6, opencode2 still on 2.4.5, its proof pending.
      const pending = NodePath.join(home, ".local/lib/agents/opencode.proof-pending");
      NodeFS.writeFileSync(
        pending,
        JSON.stringify({ target: "2.4.6", before: { opencode: oldLink, opencode2: oldLink } }),
      );
      NodeFS.rmSync(NodePath.join(binDir, "opencode2"));
      NodeFS.symlinkSync(oldLink, NodePath.join(binDir, "opencode2"));
      const asked = turns();
      NodeAssert.equal(update(opencode, { home, npm }), false);
      for (const name of ["opencode", "opencode2"])
        NodeAssert.equal(NodeFS.readlinkSync(NodePath.join(binDir, name)), oldLink);
      NodeAssert.equal(NodeFS.existsSync(pending), false);
      // No turn for a build a command of its doesn't answer as.
      NodeAssert.equal(turns(), asked);
    } finally {
      log.mock.restore();
      done();
    }
  },
);

NodeTest.test("no OpenAI or Codex agent is given a proof turn, nor one with no proof here", () => {
  for (const [command, pkg, why] of [
    ["codex", "@openai/codex", "no OpenAI or Codex agent runs in a zone"],
    ["other", "@example/other", "it has no proof here"],
  ] as const)
    NodeAssert.deepEqual(proof({ ...opencode, command, pkg, commands: [command] }, "/bin/false"), {
      skipped: why,
    });
});

NodeTest.test("npm runs on the run's own cache: nothing goes into the zone's ~/.npm", () => {
  const { home, npm, done } = homeWithOpenCode();
  const cache = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "run-cache-"));
  try {
    NodeAssert.equal(update(opencode, { home, npm, cache }), true);
    NodeAssert.ok(
      !NodeFS.existsSync(NodePath.join(home, ".npm")),
      "npm wrote into the zone's ~/.npm",
    );
    NodeAssert.match(NodeFS.readFileSync(NodePath.join(cache, "used"), "utf8"), /^view\ninstall\n/);
  } finally {
    NodeFS.rmSync(cache, { recursive: true, force: true });
    done();
  }
});

NodeTest.test("a run's npm cache goes with it, a run that throws too", () => {
  const seen: string[] = [];
  NodeAssert.equal(
    Updater.withNpmCache((cache: string) => {
      seen.push(cache);
      NodeAssert.ok(NodeFS.statSync(cache).isDirectory());
      return 7;
    }),
    7,
  );
  NodeAssert.throws(() =>
    Updater.withNpmCache((cache: string) => {
      seen.push(cache);
      throw new Error("a run that failed");
    }),
  );
  NodeAssert.equal(seen.length, 2);
  for (const cache of seen) {
    NodeAssert.ok(cache.startsWith(NodeOS.tmpdir()), cache);
    NodeAssert.ok(!NodeFS.existsSync(cache), `${cache} is still there`);
  }
});

NodeTest.test(
  "a run whose npm cache can't be made runs all the same, on npm's own, and says so",
  (t) => {
    const log = t.mock.method(console, "log", () => {});
    const was = process.env.TMPDIR;
    process.env.TMPDIR = NodePath.join(NodeOS.tmpdir(), `no-such-folder-${process.pid}`);
    try {
      NodeAssert.equal(
        Updater.withNpmCache((cache?: string) => `ran on ${cache ?? "npm's own"}`),
        "ran on npm's own",
      );
    } finally {
      if (was === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = was;
    }
    NodeAssert.match(
      String(log.mock.calls.at(-1)?.arguments[0]),
      /^npm's cache: none of the run's own \(.+\), so npm's own this time$/,
    );
  },
);

NodeTest.test("a run's result stands where its npm cache can't be removed, and it says so", (t) => {
  const log = t.mock.method(console, "log", () => {});
  let kept = "";
  try {
    NodeAssert.equal(
      Updater.withNpmCache((cache: string) => {
        kept = cache;
        NodeFS.mkdirSync(NodePath.join(cache, "_cacache"));
        NodeFS.writeFileSync(NodePath.join(cache, "_cacache/index"), "");
        NodeFS.chmodSync(NodePath.join(cache, "_cacache"), 0o500);
        return 0;
      }),
      0,
    );
    NodeAssert.match(
      String(log.mock.calls.at(-1)?.arguments[0]),
      /^npm's cache: the run's own couldn't be removed \(.+\): it goes with the unit's \/tmp$/,
    );
  } finally {
    if (kept) {
      NodeFS.chmodSync(NodePath.join(kept, "_cacache"), 0o700);
      NodeFS.rmSync(kept, { recursive: true, force: true });
    }
  }
});

NodeTest.test(
  "a switch that fails partway is undone, whatever sits where a way back once went",
  () => {
    const { home, binDir, oldLink, npm, done } = homeWithOpenCode();
    try {
      // opencode2's new link can't be made, and a folder sits at the name opencode's way back used to take.
      for (const blocked of [".opencode2.new", ".opencode.old"]) {
        NodeFS.mkdirSync(NodePath.join(binDir, blocked));
        NodeFS.writeFileSync(NodePath.join(binDir, blocked, "x"), "");
      }
      NodeAssert.throws(() => update(opencode, { home, npm }));
      for (const name of ["opencode", "opencode2"])
        NodeAssert.equal(NodeFS.readlinkSync(NodePath.join(binDir, name)), oldLink);
      NodeAssert.deepEqual(NodeFS.readdirSync(NodePath.join(home, ".local/lib/agents")), []);
      // Once the way is clear, the next run takes the new version for both.
      NodeFS.rmSync(NodePath.join(binDir, ".opencode2.new"), { recursive: true });
      NodeAssert.equal(update(opencode, { home, npm }), true);
      for (const name of ["opencode", "opencode2"])
        NodeAssert.equal(answer(NodePath.join(binDir, name)), "opencode v2.4.6");
    } finally {
      done();
    }
  },
);

NodeTest.test("a way back tries every link, and names the ones it couldn't put back", () => {
  const bin = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "bin-"));
  try {
    const old = "../lib/node_modules/@opencode/cli/bin/opencode.exe";
    const fresh = "../lib/agents/opencode-2.4.6-x/node_modules/@opencode/cli/bin/opencode.exe";
    // A folder holds opencode's own name (no link can go there), and another the name a way back once took.
    for (const folder of ["opencode", ".opencode.old"]) {
      NodeFS.mkdirSync(NodePath.join(bin, folder));
      NodeFS.writeFileSync(NodePath.join(bin, folder, "x"), "");
    }
    NodeFS.symlinkSync(fresh, NodePath.join(bin, "opencode2"));
    let failed: unknown;
    try {
      restoreLinks(bin, { opencode: old, opencode2: old });
    } catch (error) {
      failed = error;
    }
    // opencode2 goes back though opencode can't; then opencode is named.
    NodeAssert.equal(NodeFS.readlinkSync(NodePath.join(bin, "opencode2")), old);
    NodeAssert.match(String(failed), /^Error: couldn't be put back: opencode \(/);
    NodeAssert.deepEqual(NodeFS.readdirSync(bin).sort(), [
      ".opencode.old",
      "opencode",
      "opencode2",
    ]);
  } finally {
    NodeFS.rmSync(bin, { recursive: true, force: true });
  }
});

NodeTest.test(
  "a proof that fails when its way back fails too stays pending: the next run settles it before the build counts as current",
  (t) => {
    for (const [passes, beforeFails] of [
      [false, false],
      [true, false],
      [false, true],
    ] as const) {
      const log = t.mock.method(console, "log", () => {});
      // Its first turn fails and leaves the links' folder read-only (the way back fails); the next passes where told.
      const { home, binDir, oldLink, npm, done } = homeWithOpenCode({
        standIn: [
          "#!/bin/sh",
          'd=$(dirname "$0")',
          'if [ "$1" = --help ]; then',
          '  echo "$*" >> "$d/turns.log"',
          '  if [ -e "$d/../blocks" ]; then rm -f "$d/../blocks"; chmod a-w "$d"; echo no; exit 1; fi',
          '  if [ -e "$d/../passes" ]; then echo OK; exit 0; fi',
          "  echo no; exit 1",
          "fi",
          'echo "opencode v2.4.6"',
          "",
        ].join("\n"),
      });
      const pending = NodePath.join(home, ".local/lib/agents/opencode.proof-pending");
      const turns = () =>
        NodeFS.readFileSync(NodePath.join(binDir, "turns.log"), "utf8").split("\n").filter(Boolean);
      try {
        NodeFS.writeFileSync(NodePath.join(home, ".local/blocks"), "");
        NodeAssert.throws(() => update(opencode, { home, npm, reach: () => true }));
        NodeAssert.equal(answer(NodePath.join(binDir, "opencode")), "opencode v2.4.6");
        NodeFS.chmodSync(binDir, 0o755);
        if (passes) NodeFS.writeFileSync(NodePath.join(home, ".local/passes"), "");
        // The build before fails this time (a transient failure): no reason to keep a build already decided against.
        if (beforeFails)
          NodeFS.writeFileSync(
            NodePath.resolve(binDir, oldLink),
            '#!/bin/sh\n[ "$1" = --help ] && exit 1\necho "opencode v2.4.5"\n',
          );
        // Not current unproved: the next run asks its proof again, and keeps the build only if it passes.
        // Settled, the run ends there for the agent, though npm names a newer version now: that, and its turn, are the next
        // run's (one proof turn an agent a run).
        const asked = NodePath.join(home, "npm-asked");
        NodeFS.writeFileSync(
          asked,
          `#!/bin/sh\necho "$*" >> '${asked}.log'\n[ "$1" = view ] && { echo '{"latest":"2.4.7"}'; exit 0; }\nexit 1\n`,
          { mode: 0o755 },
        );
        NodeAssert.equal(update(opencode, { home, npm: asked, reach: () => true }), passes);
        NodeAssert.equal(NodeFS.existsSync(`${asked}.log`), false);
        NodeAssert.equal(turns().length, 2);
        NodeAssert.equal(NodeFS.existsSync(pending), false);
        for (const name of ["opencode", "opencode2"])
          if (passes) NodeAssert.equal(answer(NodePath.join(binDir, name)), "opencode v2.4.6");
          else NodeAssert.equal(NodeFS.readlinkSync(NodePath.join(binDir, name)), oldLink);
      } finally {
        NodeFS.chmodSync(binDir, 0o755);
        log.mock.restore();
        done();
      }
    }
  },
);

NodeTest.test(
  "a failed repair of the linked version leaves the live folder and its link as they were",
  () => {
    const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "home-"));
    try {
      const liveBin = NodePath.join(
        home,
        ".local/lib/agents/opencode-2.4.5/node_modules/@opencode/cli/bin",
      );
      NodeFS.mkdirSync(liveBin, { recursive: true });
      // The live command stops answering, so the version a repair takes is the one that's linked.
      NodeFS.writeFileSync(NodePath.join(liveBin, "opencode.exe"), "#!/bin/sh\nexit 1\n", {
        mode: 0o755,
      });
      NodeFS.mkdirSync(NodePath.join(home, ".local/bin"));
      const link = "../lib/agents/opencode-2.4.5/node_modules/@opencode/cli/bin/opencode.exe";
      NodeFS.symlinkSync(link, NodePath.join(home, ".local/bin/opencode"));
      // An npm that names 2.4.5 and then can't install anything.
      const npm = NodePath.join(home, "npm");
      NodeFS.writeFileSync(
        npm,
        `#!/bin/sh\n[ "$1" = view ] && { echo '{"latest":"2.4.5"}'; exit 0; }\necho offline >&2\nexit 1\n`,
        { mode: 0o755 },
      );
      NodeAssert.equal(update(opencode, { home, npm }), false);
      NodeAssert.ok(NodeFS.existsSync(NodePath.join(liveBin, "opencode.exe")));
      NodeAssert.equal(NodeFS.readlinkSync(NodePath.join(home, ".local/bin/opencode")), link);
      NodeAssert.deepEqual(NodeFS.readdirSync(NodePath.join(home, ".local/lib/agents")), [
        "opencode-2.4.5",
      ]);
    } finally {
      NodeFS.rmSync(home, { recursive: true, force: true });
    }
  },
);

NodeTest.test(
  "a version that answers from its folder but not through the live link is switched back and removed",
  () => {
    // Answers as 2.4.6 when run from its own folder, not when run through ~/.local/bin.
    const standIn =
      '#!/bin/sh\ncase "$0" in */.local/bin/*) exit 1 ;; esac\necho "opencode v2.4.6"\n';
    const { home, binDir, oldLink, npm, done } = homeWithOpenCode({ standIn });
    try {
      NodeAssert.equal(update(opencode, { home, npm }), false);
      for (const name of ["opencode", "opencode2"])
        NodeAssert.equal(NodeFS.readlinkSync(NodePath.join(binDir, name)), oldLink);
      NodeAssert.deepEqual(NodeFS.readdirSync(NodePath.join(home, ".local/lib/agents")), []);
    } finally {
      done();
    }
  },
);

NodeTest.test("every command a switch moves must answer, not the main one alone", () => {
  // opencode answers as 2.4.6; opencode2, the same file by another name, doesn't.
  const standIn = '#!/bin/sh\ncase "$0" in */opencode2) exit 1 ;; esac\necho "opencode v2.4.6"\n';
  const { home, binDir, oldLink, npm, done } = homeWithOpenCode({ standIn });
  try {
    NodeAssert.equal(update(opencode, { home, npm }), false);
    for (const name of ["opencode", "opencode2"])
      NodeAssert.equal(NodeFS.readlinkSync(NodePath.join(binDir, name)), oldLink);
    NodeAssert.deepEqual(NodeFS.readdirSync(NodePath.join(home, ".local/lib/agents")), []);
  } finally {
    done();
  }
});

NodeTest.test(
  "a current agent's other command is brought back to its file, or reported if it won't answer",
  () => {
    const { home, binDir, npm, done } = homeWithOpenCode();
    try {
      NodeAssert.equal(update(opencode, { home, npm }), true);
      const declared = NodeFS.readlinkSync(NodePath.join(binDir, "opencode"));
      const file = NodePath.resolve(binDir, declared);
      // opencode2 moved onto another file of the package, one that doesn't answer: brought back to the declared one.
      NodeFS.writeFileSync(`${file}.other`, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
      NodeFS.rmSync(NodePath.join(binDir, "opencode2"));
      NodeFS.symlinkSync(`${declared}.other`, NodePath.join(binDir, "opencode2"));
      NodeAssert.equal(update(opencode, { home, npm }), true);
      NodeAssert.equal(NodeFS.readlinkSync(NodePath.join(binDir, "opencode2")), declared);
      // The declared file itself stops answering by that name: the run says so and fails.
      NodeFS.writeFileSync(
        file,
        '#!/bin/sh\ncase "$0" in */opencode2) exit 1 ;; esac\necho "opencode v2.4.6"\n',
      );
      NodeAssert.equal(update(opencode, { home, npm }), false);
    } finally {
      done();
    }
  },
);

NodeTest.test("a folder one of the agent's commands still runs from is never pruned", () => {
  // A release that no longer declares opencode2: the alias stays where it was, and so does what it runs.
  const { home, binDir, npm, done } = homeWithOpenCode({ declares: ["opencode"] });
  try {
    const agents = NodePath.join(home, ".local/lib/agents");
    for (const old of ["opencode-2.4.4-kept", "opencode-2.4.4-spare"]) {
      const bin = NodePath.join(agents, old, "node_modules/@opencode/cli/bin");
      NodeFS.mkdirSync(bin, { recursive: true });
      NodeFS.writeFileSync(
        NodePath.join(bin, "opencode.exe"),
        '#!/bin/sh\necho "opencode v2.4.4"\n',
        {
          mode: 0o755,
        },
      );
    }
    const alias = "../lib/agents/opencode-2.4.4-kept/node_modules/@opencode/cli/bin/opencode.exe";
    NodeFS.rmSync(NodePath.join(binDir, "opencode2"));
    NodeFS.symlinkSync(alias, NodePath.join(binDir, "opencode2"));
    NodeAssert.equal(update(opencode, { home, npm }), true);
    NodeAssert.match(NodeFS.readlinkSync(NodePath.join(binDir, "opencode")), /opencode-2\.4\.6-/);
    NodeAssert.equal(NodeFS.readlinkSync(NodePath.join(binDir, "opencode2")), alias);
    NodeAssert.equal(answer(NodePath.join(binDir, "opencode2")), "opencode v2.4.4");
    const left = NodeFS.readdirSync(agents);
    NodeAssert.ok(left.includes("opencode-2.4.4-kept"));
    NodeAssert.ok(!left.includes("opencode-2.4.4-spare"));
    // Later runs find the agent current: the alias its package no longer declares isn't held to its version.
    NodeAssert.equal(update(opencode, { home, npm }), true);
    NodeAssert.equal(answer(NodePath.join(binDir, "opencode2")), "opencode v2.4.4");
  } finally {
    done();
  }
});

NodeTest.test("the updater runs by its unit only: alone it refuses and says how", () => {
  const alone = NodeChildProcess.spawnSync(
    process.execPath,
    [NodePath.join(import.meta.dirname, "agents-update.mjs")],
    { encoding: "utf8", env: { PATH: process.env.PATH ?? "" } },
  );
  NodeAssert.equal(alone.status, 2);
  NodeAssert.match(alone.stdout, /systemctl start invz-<zone>-agents\.service/);
  NodeAssert.ok(read("invz-agents.service").split("\n").includes(`Environment=${BY_ITS_UNIT}=1`));
});

NodeTest.test("a pause taken while a run goes holds from the next agent on", () => {
  const { home, binDir, oldLink, npm, done } = homeWithOpenCode();
  try {
    const pause = NodePath.join(home, "agents-paused");
    NodeFS.writeFileSync(pause, "");
    NodeAssert.equal(update(opencode, { home, npm, pause }), true);
    NodeAssert.equal(NodeFS.readlinkSync(NodePath.join(binDir, "opencode")), oldLink);
    NodeAssert.equal(NodeFS.existsSync(NodePath.join(home, ".local/lib/agents")), false);
    // Nor are commands lined up: opencode current, opencode2 left behind, and paused: opencode2 stays where it is.
    NodeFS.rmSync(pause);
    NodeAssert.equal(update(opencode, { home, npm, pause }), true);
    NodeFS.rmSync(NodePath.join(binDir, "opencode2"));
    NodeFS.symlinkSync(oldLink, NodePath.join(binDir, "opencode2"));
    NodeFS.writeFileSync(pause, "");
    NodeAssert.equal(update(opencode, { home, npm, pause }), true);
    NodeAssert.equal(NodeFS.readlinkSync(NodePath.join(binDir, "opencode2")), oldLink);
  } finally {
    done();
  }
});

const service = new Map(
  read("invz-agents.service")
    .split("\n")
    .filter((line) => /^[A-Z][A-Za-z]+=/.test(line))
    .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)] as const),
);

for (const [key, value] of [
  ["User", "invz-@ZONE@"],
  ["Type", "oneshot"],
  ["ExecStart", "/opt/invz-@ZONE@/node/bin/node /opt/invz-@ZONE@/agents-update.mjs"],
  ["Requires", "invz-@ZONE@-egress.service"],
  ["Nice", "19"],
  ["IOSchedulingClass", "idle"],
  ["NoNewPrivileges", "yes"],
  ["CapabilityBoundingSet", ""],
  ["ProtectSystem", "strict"],
  ["ProtectHome", "tmpfs"],
  ["ReadWritePaths", "/home/invz-@ZONE@"],
  ["InaccessiblePaths", "-/run/tailscale"],
  [
    "IPAddressDeny",
    "127.0.0.0/8 ::1/128 169.254.0.0/16 fe80::/10 10.0.0.0/8 100.64.0.0/10 172.16.0.0/12 192.168.0.0/16 fc00::/7",
  ],
  ["IPAddressAllow", "127.0.0.53"],
] as const)
  NodeTest.test(`the agents' unit says ${key}=${value}`, () => {
    NodeAssert.equal(service.get(key), value);
  });

NodeTest.test(
  "the unit's deadline holds every agent's worst case, so it never stops a run mid-switch",
  () => {
    const limit = /^(\d+)min$/.exec(service.get("TimeoutStartSec") ?? "");
    NodeAssert.ok(limit);
    NodeAssert.ok(Number(limit[1]) * 60_000 >= AGENTS.length * AGENT_BUDGET_MS);
  },
);

NodeTest.test(
  "the agents' unit starts after Tailscale, so its socket folder is there to be hidden",
  () => {
    NodeAssert.ok(read("invz-agents.service").split("\n").includes("After=tailscaled.service"));
  },
);

NodeTest.test("the agents' timer runs every six hours and catches up on a run it missed", () => {
  const timer = read("invz-agents.timer").split("\n");
  NodeAssert.ok(timer.includes("OnCalendar=*-*-* 00/6:00:00"));
  NodeAssert.ok(timer.includes("Persistent=true"));
  // A deploy's daemon-reload must not draw a new delay (6 Dec: a run moved from 00:27 to 06:22).
  NodeAssert.ok(timer.includes("FixedRandomDelay=yes"));
});

NodeTest.test(
  "zone setup gives the zone its own updater, root's, once its egress rule is in",
  () => {
    const setup = read("setup.sh");
    const install = setup.indexOf(
      'install -m 644 "$HERE/agents-update.mjs" "$ZONE_BASE/agents-update.mjs"',
    );
    NodeAssert.ok(install > 0);
    const egress = setup.indexOf('nft list table inet "$ZONE_TABLE" > /dev/null');
    NodeAssert.ok(egress >= 0, "setup checks the zone's egress table");
    NodeAssert.ok(egress < install, "and before the updater goes in");
    NodeAssert.ok(!setup.includes("/usr/local/lib/invz/agents-update.mjs"));
    NodeAssert.match(setup, /systemctl enable "invz-\$INVAPP_ZONE-agents\.timer"/);
  },
);

NodeTest.test(
  "setup always runs the agents' timer; a pause is the zone's own file, which every run honours",
  () => {
    const setup = read("setup.sh");
    NodeAssert.ok(!setup.includes("agents-timer-started"));
    NodeAssert.match(
      setup,
      /systemctl enable "invz-\$INVAPP_ZONE-agents\.timer"\nsystemctl restart "invz-\$INVAPP_ZONE-agents\.timer"/,
    );
    const unit = read("invz-agents.service").split("\n");
    NodeAssert.ok(unit.includes(`Environment=${PAUSED}=/etc/invz-@ZONE@/agents-paused`));
    const pause = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "pause-"));
    try {
      const file = NodePath.join(pause, "agents-paused");
      NodeFS.writeFileSync(file, "");
      const paused = NodeChildProcess.spawnSync(
        process.execPath,
        [NodePath.join(import.meta.dirname, "agents-update.mjs")],
        {
          encoding: "utf8",
          env: { PATH: process.env.PATH ?? "", [BY_ITS_UNIT]: "1", [PAUSED]: file },
        },
      );
      NodeAssert.equal(paused.status, 0);
      NodeAssert.match(paused.stdout, /paused .*: nothing updated/);
    } finally {
      NodeFS.rmSync(pause, { recursive: true, force: true });
    }
  },
);

NodeTest.test("each run checks the zone's egress table is there, as the zone's server does", () => {
  const unit = read("invz-agents.service").split("\n");
  NodeAssert.ok(unit.includes("ExecStartPre=+/usr/sbin/nft list table inet invz_@ZONE@"));
  NodeAssert.ok(
    read("invz.service")
      .split("\n")
      .includes("ExecStartPre=+/usr/sbin/nft list table inet invz_@ZONE@"),
  );
});
