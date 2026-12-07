// Run: node --test fork/baseline/zone.test.ts
// The baseline's root script (fork/baseline/zone.sh) where it takes what the zone's user made: the one installed agent it
// puts in the zone's launcher, found by its folder's name and its COMMIT, and the launcher written with that path as text.
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

const ZONE = NodePath.join(import.meta.dirname, "zone.sh");
const COMMIT = "b3274633487f4fa760ea40db6bf91b2ffb024a1d";
const GOOD = "invincible-agent-b3274633487f-baseline";

/** zone.sh sourced, the zone's user being this test's own, then `script` run from `cwd`: its exit, stdout and stderr. */
function zone(cwd, script, ...args) {
  const said = NodeChildProcess.spawnSync(
    "bash",
    [
      "-c",
      `source "$1"; shift; as_zone() { (cd / && "$@"); }; ${script}`,
      "zone.test",
      ZONE,
      ...args,
    ],
    { cwd, encoding: "utf8" },
  );
  return { code: said.status, out: said.stdout, err: said.stderr };
}

/** A folder of agents: each name, with its COMMIT's text (none for null). */
function agents(t, folders) {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "baseline-zone-"));
  t.after(() => NodeFS.rmSync(root, { recursive: true, force: true }));
  const dir = NodePath.join(root, "agents");
  NodeFS.mkdirSync(dir);
  for (const [name, commit] of Object.entries(folders)) {
    NodeFS.mkdirSync(NodePath.join(dir, name));
    if (commit !== null) NodeFS.writeFileSync(NodePath.join(dir, name, "COMMIT"), commit);
  }
  return { root, dir };
}

NodeTest.test(
  "the one installed agent is taken by its folder's exact name and its COMMIT, and anything else is refused",
  (t) => {
    const good = agents(t, { [GOOD]: `${COMMIT}\n` });
    NodeAssert.deepEqual(zone(good.root, 'agent_dir "$1"', good.dir), {
      code: 0,
      out: `${good.dir}/${GOOD} ${COMMIT}\n`,
      err: "",
    });
    const refused = (folders) => {
      const made = agents(t, folders);
      const said = zone(made.root, 'agent_dir "$1"', made.dir);
      NodeAssert.equal(said.code, 1, JSON.stringify(folders));
      NodeAssert.equal(said.out, "");
      NodeAssert.deepEqual(NodeFS.readdirSync(made.root), ["agents"], "nothing ran there");
      return said.err;
    };
    NodeAssert.match(refused({}), /^not one installed agent/u);
    NodeAssert.match(
      refused({ [GOOD]: COMMIT, "invincible-agent-aaaaaaaaaaaa-baseline": "a".repeat(40) }),
      /^not one installed agent/u,
    );
    // A name made to end sed's s command and start its e command, which GNU sed runs through a shell.
    NodeAssert.match(
      refused({ "invincible-agent-#;e touch PWNED #-baseline": COMMIT }),
      /^not one/u,
    );
    NodeAssert.match(refused({ "invincible-agent-B3274633487F-baseline": COMMIT }), /^not one/u);
    NodeAssert.match(refused({ [GOOD]: "a".repeat(40) }), /COMMIT doesn't name the commit/u);
    NodeAssert.match(
      refused({ [GOOD]: `${COMMIT}\nrm -rf /\n` }),
      /COMMIT doesn't name the commit/u,
    );
    NodeAssert.match(refused({ [GOOD]: null }), /COMMIT doesn't name the commit/u);
  },
);

NodeTest.test(
  "the launcher holds the agent's folder as text, whatever its characters, and runs nothing",
  (t) => {
    const { root } = agents(t, {});
    const odd = `/x/a&b#;e touch PWNED #/\\1`;
    const said = zone(root, 'render_launcher "$1"', odd);
    NodeAssert.equal(said.code, 0, said.err);
    const template = NodeFS.readFileSync(NodePath.join(import.meta.dirname, "agent.sh"), "utf8");
    NodeAssert.equal(said.out, template.replaceAll("@ZONE@", "inv2t").replaceAll("@AGENT@", odd));
    NodeAssert.ok(said.out.includes(`"${odd}/node_modules/invincible-agent/dist/cli.js" acp`));
    NodeAssert.ok(said.out.includes("/run/credentials/invz-inv2t.service/deepseek"));
    NodeAssert.deepEqual(NodeFS.readdirSync(root), ["agents"], "nothing ran there");
  },
);

NodeTest.test(
  "run as a command, the script takes its steps from root alone",
  { skip: process.getuid?.() === 0 ? "as root, the refusal isn't there to see" : false },
  () => {
    const said = NodeChildProcess.spawnSync("bash", [ZONE, "walls"], { encoding: "utf8" });
    NodeAssert.equal(said.status, 1);
    NodeAssert.equal(said.stderr, "as root\n");
  },
);

NodeTest.test(
  "the walls hold where each hidden path is there but unreadable, and fail on a copy found elsewhere, a missing path or a scan cut short",
  { skip: process.getuid?.() === 0 ? "as root, nothing is unreadable" : false },
  (t) => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "baseline-walls-"));
    // A zone's view: its own folder alone in /opt, its release's fork/ and FORK.md and root's scripts hidden.
    const opt = NodePath.join(root, "opt");
    const release = NodePath.join(opt, "invz-inv2t/releases/abc");
    const lib = NodePath.join(root, "usr/local/lib/invz");
    for (const dir of [
      NodePath.join(release, "fork/ultra"),
      NodePath.join(release, "apps/server/dist"),
      lib,
    ]) {
      NodeFS.mkdirSync(dir, { recursive: true });
    }
    for (const file of [
      NodePath.join(release, "fork/ultra/switch.sh"),
      NodePath.join(release, "FORK.md"),
      NodePath.join(release, "apps/server/dist/bin.mjs"),
      NodePath.join(lib, "switch.sh"),
      NodePath.join(opt, "invz-inv2t/agents-update.mjs"),
      NodePath.join(root, "key"),
    ]) {
      NodeFS.writeFileSync(file, "x");
    }
    const hidden = [
      NodePath.join(release, "fork"),
      NodePath.join(release, "FORK.md"),
      NodePath.join(opt, "invz-inv2t/agents-update.mjs"),
      lib,
    ];
    const server = NodePath.join(release, "apps/server/dist/bin.mjs");
    for (const path of hidden) NodeFS.chmodSync(path, 0o000);
    t.after(() => {
      for (const path of hidden) if (NodeFS.existsSync(path)) NodeFS.chmodSync(path, 0o755);
      NodeFS.rmSync(root, { recursive: true, force: true });
    });
    const check = (stand = "") =>
      zone(
        root,
        `root=$1 opt=$2 key=$3 server=$4; shift 4
        seen=$(PATH="${stand}$PATH" sh -c "$PROBE" probe "$root" "$opt" 2 "$key" "$@" "$server")
        walls_verdict "$seen" "$server" "$@"`,
        root,
        opt,
        NodePath.join(root, "key"),
        server,
        ...hidden,
      );
    NodeAssert.deepEqual(check(), { code: 0, out: "", err: "" });
    // A readable copy of a task's file anywhere else.
    NodeFS.mkdirSync(NodePath.join(root, "srv"));
    NodeFS.writeFileSync(NodePath.join(root, "srv/gate.sh"), "x");
    const copy = check();
    NodeAssert.equal(copy.code, 1);
    NodeAssert.match(copy.err, /found: .*\/srv\/gate\.sh/u);
    NodeFS.rmSync(NodePath.join(root, "srv"), { recursive: true });
    // A hidden path that isn't there: the walls would miss it.
    NodeFS.chmodSync(hidden[1], 0o644);
    NodeFS.rmSync(hidden[1]);
    const missing = check();
    NodeAssert.equal(missing.code, 1);
    NodeAssert.match(missing.err, /missing: .*FORK\.md/u);
    NodeFS.writeFileSync(hidden[1], "x");
    NodeFS.chmodSync(hidden[1], 0o000);
    NodeAssert.equal(check().code, 0);
    // A scan that doesn't finish in its time certifies nothing.
    const stand = NodePath.join(root, "stand");
    NodeFS.mkdirSync(stand);
    NodeFS.writeFileSync(NodePath.join(stand, "find"), "#!/bin/sh\nexec sleep 30\n", {
      mode: 0o755,
    });
    const cut = check(`${stand}:`);
    NodeAssert.equal(cut.code, 1);
    NodeAssert.match(cut.err, /scan: timed out/u);
  },
);
