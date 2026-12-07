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
