// Run: node --test fork/baseline/zone.test.ts
// The baseline's root script (fork/baseline/zone.sh) where it takes what the zone's user made: the one installed agent it
// puts in the zone's launcher, found by its folder's name and its COMMIT, and the launcher written with that path as text.
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import { CA_VARIABLES, FILTER, taskUnit } from "./run.mjs";

const ZONE = NodePath.join(import.meta.dirname, "zone.sh");
const FRESH_TRIAL = NodePath.join(import.meta.dirname, "fresh-trial.sh");
const FILTER_HOSTS = NodePath.join(import.meta.dirname, "filter", "hosts");
const NGINX = NodePath.join(import.meta.dirname, "filter", "nginx.conf");
const COREFILE = NodePath.join(import.meta.dirname, "filter", "Corefile");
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
  "setup finds every microVM file setup.sh would put in place for every zone the installed one, before setup.sh runs",
  () => {
    const script = NodeFS.readFileSync(ZONE, "utf8");
    const install = NodeFS.readFileSync(
      NodePath.join(import.meta.dirname, "../ultra/vm/install.sh"),
      "utf8",
    );
    const files = /^FILES="([^"]*)"/m
      .exec(install)![1]!
      .split(" ")
      .map((entry) => entry.split(":")[0]);
    NodeAssert.ok(files.length >= 5, install);
    for (const name of files) {
      NodeAssert.ok(script.includes(` vm/${name}:$INVZ_LIB/vm/${name}`), `${name} isn't compared`);
    }
  },
);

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
  "the team's launcher reaches DeepSeek through the meter with its run's token alone, its budget a session and T a prompt",
  (t) => {
    const { root } = agents(t, {});
    const read = (name: string) =>
      NodeFS.readFileSync(NodePath.join(import.meta.dirname, name), "utf8")
        .replaceAll("@ZONE@", "inv2t")
        .replaceAll("@AGENT@", "/a");
    const team = zone(root, 'render_launcher /a "$1"', "2.25");
    NodeAssert.equal(team.code, 0, team.err);
    NodeAssert.equal(team.out, read("agent-team.sh").replaceAll("@BUDGET@", "2.25"));
    // The meter's run token, read at each request from the file the runner writes; no provider key anywhere in it.
    NodeAssert.ok(
      team.out.includes(
        "--base-url http://127.0.0.1:38787/deepseek --model deepseek-flash --api-key-file /home/invz-inv2t/baseline/meter-token",
      ),
      team.out,
    );
    NodeAssert.ok(team.out.includes("--max-budget-usd 2.25 --timeout 5400 --transcript"));
    for (const key of ["credentials", "DEEPSEEK_API_KEY", "api.deepseek.com", "--api-key-env"])
      NodeAssert.ok(!team.out.includes(key), key);
    // Every other harness's launcher is agent.sh's, as before.
    NodeAssert.deepEqual(zone(root, "render_launcher /a"), {
      code: 0,
      out: read("agent.sh"),
      err: "",
    });
    // The team's run budget: X, from $1.50 to $5 (TEAM-BENCH.md), dollars and cents.
    for (const usd of ["5", "1.50", "1.5", "2.25", "4.9"])
      NodeAssert.deepEqual(zone(root, 'team_budget "$1"', usd), { code: 0, out: "", err: "" });
    for (const usd of [
      "",
      "1.49",
      "5.01",
      "6",
      "0",
      "2.255",
      "1e1",
      "-2",
      ".5",
      "2.",
      "2,5",
      "5 ",
    ]) {
      const said = zone(root, 'team_budget "$1"', usd);
      NodeAssert.equal(said.code, 1, JSON.stringify(usd));
      NodeAssert.match(said.err, /^--budget: the team's run budget, from 1\.50 to 5 dollars/u);
    }
  },
);

NodeTest.test(
  "the fork's commands root installed are each of its invz- files, nothing else",
  (t) => {
    const { root } = agents(t, {});
    const sbin = NodePath.join(root, "sbin");
    NodeFS.mkdirSync(NodePath.join(sbin, "invz-folder"), { recursive: true });
    for (const name of ["invz-nft-load", "invz-deploy", "invzx", "other", "invz-rollback"])
      NodeFS.writeFileSync(NodePath.join(sbin, name), "#!/bin/sh\n");
    NodeAssert.deepEqual(zone(root, 'fork_commands "$1"', sbin), {
      code: 0,
      out: ["invz-deploy", "invz-nft-load", "invz-rollback"]
        .map((name) => `${NodePath.join(sbin, name)}\n`)
        .join(""),
      err: "",
    });
    NodeAssert.deepEqual(zone(root, 'fork_commands "$1"', NodePath.join(root, "none")), {
      code: 0,
      out: "",
      err: "",
    });
  },
);

NodeTest.test(
  "what root runs as the zone's user reads neither git's nor npm's config from the zone's home, which its agents write",
  () => {
    // runuser as root has it: this test's user in the zone's place, the command run as given.
    const said = NodeChildProcess.spawnSync(
      "bash",
      ["-c", 'source "$1"; runuser() { shift 3; "$@"; }; as_zone env', "zone.test", ZONE],
      { encoding: "utf8" },
    );
    NodeAssert.equal(said.status, 0, said.stderr);
    const env = said.stdout.trim().split("\n");
    for (const pair of [
      "HOME=/home/invz-inv2t",
      "GIT_CONFIG_GLOBAL=/dev/null",
      "GIT_CONFIG_NOSYSTEM=1",
      "npm_config_userconfig=/dev/null",
    ])
      NodeAssert.ok(env.includes(pair), `${pair} isn't in ${env.join(" ")}`);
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
        `root=$1 opt=$2 releases=$3 key=$4 server=$5; shift 5
        seen=$(PATH="${stand}$PATH" sh -c "$PROBE" probe "$root" "$opt" "$releases" 2 "$key" "$@" "$server")
        walls_verdict "$seen" "$server" "$@"`,
        root,
        opt,
        NodePath.join(opt, "invz-inv2t/releases"),
        NodePath.join(root, "key"),
        server,
        ...hidden,
      );
    NodeAssert.deepEqual(check(), { code: 0, out: "", err: "" });
    // Another release or staging folder visible under releases/, even with no task files inside it.
    for (const extra of ["old", ".new-staging"]) {
      const leaked = NodePath.join(opt, "invz-inv2t/releases", extra);
      NodeFS.mkdirSync(leaked);
      const seenExtra = check();
      NodeAssert.equal(seenExtra.code, 1, extra);
      NodeAssert.match(seenExtra.err, new RegExp(`release: ${extra.replace(".", "\\.")}`, "u"));
      NodeFS.rmSync(leaked, { recursive: true });
    }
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
    // A scan that doesn't finish in its time certifies nothing: timeout says so as it does, exit 124.
    const stand = NodePath.join(root, "stand");
    NodeFS.mkdirSync(stand);
    NodeFS.writeFileSync(NodePath.join(stand, "timeout"), "#!/bin/sh\nexit 124\n", { mode: 0o755 });
    const cut = check(`${stand}:`);
    NodeAssert.equal(cut.code, 1);
    NodeAssert.match(cut.err, /scan: timed out/u);
  },
);

NodeTest.test(
  "a team zone's agents and its rivals' tasks reach the meter's listener, through its slice alone; the guard takes both rules",
  (t) => {
    const dir = folder(t);
    // Where systemd puts the proxy's slice, one parent per dash of its name, and as deep as that path is.
    const parts = ["invz", "meter", "proxy"];
    const cgroup = parts
      .map((_, index) => `${parts.slice(0, index + 1).join("-")}.slice`)
      .join("/");
    NodeAssert.equal(zone(dir, 'printf %s "$METER_CGROUP"').out, cgroup);
    const meter = `socket cgroupv2 level ${parts.length} "${cgroup}" tcp dport 38787 accept`;
    const guard = (text: string, name: string) => {
      NodeFS.writeFileSync(NodePath.join(dir, name), text);
      return NodeChildProcess.spawnSync(
        "bash",
        [
          NodePath.join(import.meta.dirname, "..", "ultra", "nft-load.sh"),
          "--validate",
          NodePath.join(dir, name),
        ],
        { encoding: "utf8" },
      );
    };
    // The tasks' chain: the meter's listener before the reject, in a team batch alone.
    const walled = (harness: string) =>
      zone(
        dir,
        'WALLS_HARNESS=$2; walled_rule "$ZONE_CGROUP" "$SLICE_CGROUP" 0x7b0003f4 "$1"',
        ranges(dir),
        harness,
      ).out.split("\n");
    const team = walled("team");
    const admitted = team.findIndex((line) => line.includes(meter));
    const rejected = team.findIndex((line) => line.includes('comment "tasks: no other listener"'));
    NodeAssert.ok(admitted > 0 && admitted < rejected, team.join("\n"));
    NodeAssert.equal(
      team[admitted],
      `    iifname "lo" ct mark 0x7b0003f4 ct state new ${meter} comment "tasks: the metering proxy"`,
    );
    NodeAssert.equal(guard(team.join("\n"), "walled.nft").status, 0);
    NodeAssert.ok(!walled("opencode").some((line) => line.includes("38787")));
    // The zone's own loopback chain, which the zone's unit loads anew at each start: the meter's line inserted first,
    // by the team drop-in's ExecStartPre after it, through the guard.
    const rule = zone(dir, "meter_rule 0x7a0003f4");
    NodeAssert.equal(rule.code, 0, rule.err);
    NodeAssert.equal(
      rule.out
        .trim()
        .split("\n")
        .filter((line) => !line.startsWith("#"))
        .join("\n"),
      `insert rule inet invz_inv2t_lo in iifname "lo" ct mark 0x7a0003f4 ct state new ${meter} comment "zone: the metering proxy"`,
    );
    const checked = guard(rule.out, "meter.nft");
    NodeAssert.equal(checked.status, 0, checked.stderr);
    const ranges2 = NodePath.join(dir, "r2");
    NodeFS.writeFileSync(ranges2, "");
    const dropin = (harness: string) =>
      zone(dir, 'WALLS_HARNESS=$1; zone_dropin /r "$2" /h', harness, ranges2).out;
    NodeAssert.match(
      dropin("team"),
      /^ExecStartPre=\+\/usr\/local\/sbin\/invz-nft-load \S+\/meter\.nft$/mu,
    );
    NodeAssert.doesNotMatch(dropin("claude-code"), /meter\.nft/u);
  },
);

NodeTest.test(
  "a team zone holds no provider key: its drop-in loads none, and walls refuse one in its agents' reach",
  (t) => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "baseline-teamkey-"));
    t.after(() => NodeFS.rmSync(root, { recursive: true, force: true }));
    const server = "/opt/invz-inv2t/releases/r1/apps/server/dist/bin.mjs";
    const seen = (key: boolean) =>
      [
        `readable: ${server}`,
        "invz-inv2t",
        "release: r1",
        ...(key ? ["credential: readable by the zone"] : []),
        "hidden: /h",
      ].join("\n");
    const verdict = (harness: string, key: boolean) =>
      zone(root, `WALLS_HARNESS=$1; walls_verdict "$2" "${server}" /h`, harness, seen(key));
    // The team's agents reach DeepSeek through the meter with a run's token: the key in their reach fails walls.
    NodeAssert.equal(verdict("team", false).code, 0);
    const keyed = verdict("team", true);
    NodeAssert.equal(keyed.code, 1);
    NodeAssert.match(keyed.err, /> credential: readable by the zone/u);
    // Every other harness's tasks still read it from the unit's credential, as before.
    NodeAssert.equal(verdict("claude-code", true).code, 0);
    NodeAssert.equal(verdict("claude-code", false).code, 1);
    // The drop-in: no LoadCredential for the team's zone, the key loaded for the others'.
    const ranges = NodePath.join(root, "ranges");
    NodeFS.writeFileSync(ranges, "");
    const dropin = (harness: string) =>
      zone(root, 'WALLS_HARNESS=$1; zone_dropin /r "$2" /h', harness, ranges).out;
    NodeAssert.doesNotMatch(dropin("team"), /LoadCredential/u);
    NodeAssert.match(dropin("opencode"), /^LoadCredential=deepseek:/mu);
    // A team batch's checks run through the hide's bash wrapper, as its tool commands do; no other batch's.
    NodeAssert.match(
      dropin("team"),
      /^Environment=INVAPP_CHECK_SHELL=\/etc\/invz-[a-z0-9]+\/baseline-hide\/bash$/mu,
    );
    NodeAssert.doesNotMatch(dropin("opencode"), /INVAPP_CHECK_SHELL/u);
  },
);

const FLOCK = NodeChildProcess.spawnSync("sh", ["-c", "command -v flock"]).status === 0;

NodeTest.test(
  "one step at a time: while another holds the lock, a step is refused, and takes it once it's let go",
  { skip: FLOCK ? false : "no flock here (util-linux): Linux has it" },
  async (t) => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "baseline-lock-"));
    t.after(() => NodeFS.rmSync(root, { recursive: true, force: true }));
    const lockFile = NodePath.join(root, "lock");
    // Another holder: flock around cat, which holds on until its stdin closes.
    const holder = NodeChildProcess.spawn("flock", [lockFile, "sh", "-c", "echo held; exec cat"], {
      stdio: ["pipe", "pipe", "ignore"],
    });
    const gone = new Promise((resolve) => holder.once("exit", resolve));
    // Let go whatever the outcome: a failed assertion must not leave the run waiting on cat.
    t.after(async () => {
      holder.stdin.end();
      await gone;
    });
    await new Promise((resolve, reject) => {
      holder.stdout.once("data", resolve);
      holder.once("exit", (code) =>
        reject(new Error(`the holder exited (${code}) before it held the lock`)),
      );
    });
    const refused = zone(root, 'LOCK="$1"; lock', lockFile);
    NodeAssert.equal(refused.code, 1);
    NodeAssert.match(refused.err, /^another zone\.sh step, or the runner, holds /u);
    holder.stdin.end();
    await gone;
    NodeAssert.deepEqual(zone(root, 'LOCK="$1"; lock; echo locked', lockFile), {
      code: 0,
      out: "locked\n",
      err: "",
    });
  },
);

NodeTest.test(
  "purge stops where userdel fails, and says so: nothing after it is removed",
  {
    skip:
      process.getuid?.() === 0
        ? "as root, a stand-in that missed would remove the host's files"
        : false,
  },
  (t) => {
    const { root } = agents(t, {});
    const teardownOk = NodePath.join(root, "teardown.ok");
    NodeFS.writeFileSync(teardownOk, "2026-12-07T10:00:00Z\n");
    const removed = NodePath.join(root, "removed");
    // Stand-ins for the host: the zone disabled and quiet, its user there, and rm saying what it would remove.
    const purge = (userdel) =>
      zone(
        root,
        `TEARDOWN_OK=$1 removed=$2
        systemctl() { [ "$1" != is-enabled ] || echo disabled; }
        pgrep() { return 1; }
        id() { return 0; }
        userdel() { return ${userdel}; }
        rm() { echo "rm $*" >> "$removed"; }
        purge`,
        teardownOk,
        removed,
      );
    NodeAssert.deepEqual(purge(8), {
      code: 1,
      out: "",
      err: "userdel invz-inv2t failed: its user and home are still there, and nothing more is removed\n",
    });
    NodeAssert.doesNotMatch(
      NodeFS.readFileSync(removed, "utf8"),
      /\/opt\/invz-inv2t|teardown\.ok/u,
    );
    NodeFS.writeFileSync(removed, "");
    const done = purge(0);
    NodeAssert.equal(done.code, 0, done.err);
    NodeAssert.match(done.out, /^inv2t is gone; /u);
    NodeAssert.match(
      NodeFS.readFileSync(removed, "utf8"),
      /^rm -rf \/opt\/invz-inv2t .*teardown\.ok$/mu,
    );
  },
);

NodeTest.test("run takes only a harness it knows, before it changes anything", (t) => {
  const { root } = agents(t, {});
  NodeAssert.deepEqual(zone(root, "quiet() { :; }; run --tasks agent-6 --harness codex"), {
    code: 1,
    out: "",
    err: "--harness: wrangler, invincible-agent, claude-code, opencode or team\n",
  });
  NodeAssert.deepEqual(NodeFS.readdirSync(root), ["agents"], "nothing ran there");
});

/** systemctl as the zone's microVM socket has it: is-enabled and is-active say what's given. */
const VM = (enabled, active) =>
  `systemctl() { case "$1" in is-enabled) echo ${enabled}; [ ${enabled} = enabled ] ;; is-active) echo ${active}; [ ${active} = active ] ;; *) return 0 ;; esac; }`;

NodeTest.test(
  "walls and run refuse while the zone's microVM socket is enabled or listening: its VMs would run past every wall",
  (t) => {
    const { root } = agents(t, {});
    for (const [enabled, active] of [
      ["disabled", "inactive"],
      ["masked", "inactive"],
      ["not-found", "inactive"],
      ['""', "inactive"],
      ["disabled", "failed"],
    ])
      NodeAssert.deepEqual(zone(root, `${VM(enabled, active)}; vm_off`), {
        code: 0,
        out: "",
        err: "",
      });
    for (const [enabled, active, state] of [
      ["enabled", "inactive", "enabled"],
      ["static", "inactive", "static"],
      ["disabled", "active", "active"],
      ["disabled", "activating", "activating"],
    ])
      NodeAssert.deepEqual(zone(root, `${VM(enabled, active)}; vm_off`), {
        code: 1,
        out: "",
        err: `invz-inv2t-vm.socket is ${state}: systemctl disable --now invz-inv2t-vm.socket first\n`,
      });
    // Each step refuses before it changes anything.
    for (const step of ["walls", "run"])
      NodeAssert.deepEqual(zone(root, `quiet() { :; }; ${VM("enabled", "active")}; ${step}`), {
        code: 1,
        out: "",
        err: "invz-inv2t-vm.socket is enabled: systemctl disable --now invz-inv2t-vm.socket first\n",
      });
    NodeAssert.deepEqual(NodeFS.readdirSync(root), ["agents"], "nothing ran there");
  },
);

NodeTest.test(
  "walls takes the harness its batches run: the installed agent hidden from the zone's unit for the CLIs that aren't it, and on record",
  (t) => {
    const { root } = agents(t, {});
    NodeAssert.deepEqual(zone(root, "quiet() { :; }; walls --harness codex"), {
      code: 1,
      out: "",
      err: "--harness: wrangler, invincible-agent, claude-code, opencode or team\n",
    });
    // The team's batches take its run budget, and no other harness's do.
    for (const [args, err] of [
      ["--harness team", "--budget: the team's run budget, from 1.50 to 5 dollars, not ''\n"],
      [
        "--harness team --budget 7",
        "--budget: the team's run budget, from 1.50 to 5 dollars, not '7'\n",
      ],
      ["--harness wrangler --budget 2", "--budget: the team harness's alone\n"],
      ["--harness", "walls [--harness <name>] [--budget <usd>, the team's]\n"],
    ])
      NodeAssert.deepEqual(
        zone(root, `quiet() { :; }; walls ${args}`),
        { code: 1, out: "", err },
        args,
      );
    NodeAssert.deepEqual(NodeFS.readdirSync(root), ["agents"], "nothing ran there");
    for (const [harness, hidden] of [
      ["wrangler", "no"],
      ["invincible-agent", "no"],
      ["claude-code", "yes"],
      ["opencode", "yes"],
      ["team", "no"],
    ])
      NodeAssert.equal(zone(root, 'agent_hidden "$1"', harness).out, `${hidden}\n`, harness);
    // What walls checked, as run compares it: the harness it was checked for, and whether the zone hides the agent.
    const files = folder(t);
    for (const name of ["dropin", "launcher", "walled", "egress", "rule"])
      NodeFS.writeFileSync(NodePath.join(files, name), name);
    const state = (harness) =>
      zone(
        root,
        'docker() { echo c0ffee; }; DROPIN_DIR=$1 LAUNCHER=$1/launcher WALLED_RULE=$1/walled EGRESS_RULE=$1/rule; FILTER_DIR=$1; cp "$1/dropin" "$1/baseline.conf"; EGRESS_DROPIN_DIR=$1; walls_state c r f h "$2"',
        files,
        harness,
      ).out;
    NodeAssert.match(state("claude-code"), /^agent-hidden yes$/mu);
    NodeAssert.match(state("claude-code"), /^harness claude-code$/mu);
    NodeAssert.match(state("wrangler"), /^agent-hidden no$/mu);
    NodeAssert.match(state("wrangler"), /^walled [0-9a-f]{64}$/mu);
    NodeAssert.notEqual(state("claude-code"), state("wrangler"));
    // Two harnesses that both hide the agent are still two: run for one refuses walls checked for the other.
    NodeAssert.notEqual(state("claude-code"), state("opencode"));
    NodeAssert.notEqual(state("wrangler"), state("invincible-agent"));
  },
);

NodeTest.test(
  "root never follows the zone's paths: one in its home is looked for as its user, root's own by root",
  (t) => {
    const { root } = agents(t, {});
    const said = zone(
      root,
      'as_zone() { echo "as the zone: $*"; }; there "$1"; there "$2" || echo "root: no $2"',
      "/home/invz-inv2t/.local/lib/agents/invincible-agent-b3274633487f-baseline",
      "/opt/invz-test-nothing-here",
    );
    NodeAssert.deepEqual(said.out.split("\n"), [
      "as the zone: test -e /home/invz-inv2t/.local/lib/agents/invincible-agent-b3274633487f-baseline",
      "root: no /opt/invz-test-nothing-here",
      "",
    ]);
  },
);

/**
 * The words nft refuses as a table's or chain's name ("syntax error, unexpected mark, expecting string or last"): of the
 * words a name might be, those nft 1.1.6 refused with `nft -c` on Ultra (2026-12-08). `in`, `out`, `input` it takes.
 */
const NFT_WORDS = new Set(
  "mark table chain rule set map element elements counter meta ct ip ip6 inet arp bridge netdev tcp udp icmp icmpv6 accept drop reject log limit quota jump goto return continue queue hook type priority policy comment socket flow flowtable device handle index position dup fwd snat dnat masquerade redirect notrack synproxy tproxy reset iif oif iifname oifname skuid skgid time cpu size timeout flags include define add delete insert replace create list flush rename get destroy monitor describe export import ruleset all secmark ipsec exthdr fib rt numgen jhash symhash osf meter offload hour day".split(
    " ",
  ),
);

/** GitHub's ranges as walls writes them (zone.sh published_ranges), a few: a folder's `ranges` file. */
const ranges = (dir) => {
  const file = NodePath.join(dir, "ranges");
  NodeFS.writeFileSync(file, "140.82.112.0/20\n192.30.252.0/22\n2a0a:a440::/29\n");
  return file;
};

/** The tables, sets and chains nft text names: those it makes, and those its rules go into. */
const nftNames = (text) => [
  ...[...text.matchAll(/^\s*table\s+\S+\s+([^\s{]+)/gmu)].map((match) => match[1]),
  ...[...text.matchAll(/^\s*(?:chain|set)\s+([^\s{]+)\s*\{/gmu)].map((match) => match[1]),
  ...[...text.matchAll(/^\s*(?:add|insert)\s+rule\s+\S+\s+(\S+)\s+(\S+)/gmu)].flatMap((match) =>
    match.slice(1),
  ),
];

NodeTest.test(
  "no table or chain the baseline's nft names is one of nft's own words: walls' table, its egress lines, the zone's egress and loopback tables",
  (t) => {
    const dir = folder(t);
    const walled = zone(
      dir,
      'walled_rule "$ZONE_CGROUP" "$SLICE_CGROUP" 0x7b0003f4 "$1"',
      ranges(dir),
    );
    NodeAssert.equal(walled.code, 0, walled.err);
    const egress = zone(dir, "egress_rule");
    NodeAssert.equal(egress.code, 0, egress.err);
    const ultra = (name) =>
      NodeFS.readFileSync(NodePath.join(import.meta.dirname, "..", "ultra", name), "utf8");
    for (const [what, text] of [
      ["walls' table", walled.out],
      ["walls' egress lines", egress.out],
      ["the zone's egress table", ultra("invz-egress.nft")],
      ["the zone's loopback table", ultra("invz-loopback.nft")],
    ]) {
      const names = nftNames(text);
      NodeAssert.ok(names.length > 1, `${what}: no names found`);
      NodeAssert.deepEqual(
        names.filter((name) => NFT_WORDS.has(name)),
        [],
        what,
      );
    }
  },
);

NodeTest.test(
  "a listing longer than a pipe holds still shows its marker: read whole, never cut short under pipefail",
  (t) => {
    const dir = folder(t);
    // The marker first, then more than a pipe buffers: `lister | grep -q` stops at the marker, and under pipefail the
    // lister's SIGPIPE fails the pipeline (how the trial's trap once kept its table).
    const lister = `printf '%s\\n' 'comment "marker"'; head -c 300000 /dev/zero | tr '\\0' x; echo`;
    const said = zone(
      dir,
      [
        'if holds "comment \\"marker\\"" sh -c "$1"; then echo held; else echo "not held: $?"; fi',
        'if holds absent sh -c "$1"; then echo held; else echo "not held: $?"; fi',
        "if holds x sh -c 'exit 3'; then echo held; else echo \"not held: $?\"; fi",
      ].join("\n"),
      lister,
    );
    NodeAssert.deepEqual(
      said.out.split("\n"),
      ["held", "not held: 1", "not held: 2", ""],
      said.err,
    );
  },
);

/** nft here and ours to ask (root): `nft -c` checks a file, loading nothing. */
const NFT_CHECK =
  process.getuid?.() === 0 &&
  NodeChildProcess.spawnSync("sh", ["-c", "command -v nft"]).status === 0;

NodeTest.test(
  "nft takes walls' table as written, checked (nft -c) in this process's own cgroup",
  { skip: NFT_CHECK ? false : "no nft here, or not root: nft -c can't be asked" },
  (t) => {
    const dir = folder(t);
    const own = /^0::\/(.+)$/mu.exec(NodeFS.readFileSync("/proc/self/cgroup", "utf8"))?.[1];
    NodeAssert.ok(own, "no cgroup v2 path for this process");
    const file = NodePath.join(dir, "walled.nft");
    const rule = zone(dir, 'walled_rule "$1" "$1" 0x7b0003f4 "$3" > "$2"', own, file, ranges(dir));
    NodeAssert.equal(rule.code, 0, rule.err);
    const checked = NodeChildProcess.spawnSync("nft", ["-c", "-f", file], { encoding: "utf8" });
    NodeAssert.equal(checked.status, 0, checked.stderr);
  },
);

NodeTest.test(
  "the baseline's own table: where the zone's agents run, DNS only through the resolver and the tasks never on the zone's port; the guard takes it",
  (t) => {
    const dir = folder(t);
    const rule = zone(
      dir,
      'walled_rule "$ZONE_CGROUP" "$SLICE_CGROUP" 0x7b0003f4 "$1"',
      ranges(dir),
    );
    NodeAssert.equal(rule.code, 0, rule.err);
    const zoneUnit = 'socket cgroupv2 level 2 "system.slice/invz-inv2t.service"';
    const tasks = 'socket cgroupv2 level 3 "invz.slice/invz-inv2t.slice/invz-inv2t-baseline.slice"';
    // GitHub's ranges and the DoH resolvers' addresses refused at once, a TCP reset or an ICMP unreachable, before any
    // accept: the drop-in's IPAddressDeny only drops them, and a dial would wait out its timeout.
    const denied = (match, where) => [
      `    ${match} ip daddr @denied4 meta l4proto tcp counter reject with tcp reset comment "${where}: GitHub and DoH addresses, TCP"`,
      `    ${match} ip daddr @denied4 counter reject with icmpx admin-prohibited comment "${where}: GitHub and DoH addresses"`,
      `    ${match} ip6 daddr @denied6 meta l4proto tcp counter reject with tcp reset comment "${where}: GitHub and DoH IPv6 addresses, TCP"`,
      `    ${match} ip6 daddr @denied6 counter reject with icmpx admin-prohibited comment "${where}: GitHub and DoH IPv6 addresses"`,
    ];
    NodeAssert.deepEqual(
      rule.out.split("\n").filter((line) => !line.startsWith("#")),
      [
        "table inet invz_inv2t_baseline",
        "delete table inet invz_inv2t_baseline",
        "table inet invz_inv2t_baseline {",
        "  set denied4 {",
        "    type ipv4_addr",
        "    flags interval",
        "    auto-merge",
        "    elements = { 140.82.112.0/20, 192.30.252.0/22, 1.1.1.1, 1.0.0.1, 8.8.8.8, 8.8.4.4, 9.9.9.9, 149.112.112.112, 208.67.222.222, 208.67.220.220 }",
        "  }",
        "  set denied6 {",
        "    type ipv6_addr",
        "    flags interval",
        "    auto-merge",
        "    elements = { 2a0a:a440::/29, 2606:4700:4700::1111, 2606:4700:4700::1001, 2001:4860:4860::8888, 2001:4860:4860::8844, 2620:fe::fe, 2620:fe::9, 2620:119:35::35, 2620:119:53::53 }",
        "  }",
        "  chain out {",
        "    type filter hook output priority 0; policy accept;",
        ...denied(zoneUnit, "zone"),
        ...denied(tasks, "tasks"),
        `    ${zoneUnit} ip daddr 172.31.243.3 meta l4proto { tcp, udp } th dport 53 accept comment "zone: the resolver"`,
        `    ${zoneUnit} meta l4proto { tcp, udp } th dport { 53, 853 } reject comment "zone: no other DNS"`,
        `    ${tasks} ip daddr 172.31.243.3 meta l4proto { tcp, udp } th dport 53 accept comment "tasks: the resolver"`,
        `    ${tasks} meta l4proto { tcp, udp } th dport { 53, 853 } reject comment "tasks: no other DNS"`,
        `    ${tasks} oifname "lo" tcp dport 7491 reject with tcp reset comment "tasks: not the zone port"`,
        "  }",
        // The tasks' loopback connections a mark of their own (after the zone's egress marks them as the zone's), and
        // a marked one lands on a listener of the tasks' own alone: never the zone unit's, nor anyone else's.
        "  chain taskmark {",
        "    type filter hook output priority 10; policy accept;",
        `    ${tasks} oifname "lo" tcp dport 32768-60999 ct state new ct mark set 0x7b0003f4 comment "tasks: their own mark"`,
        "  }",
        "  chain taskin {",
        "    type filter hook input priority 0; policy accept;",
        `    iifname "lo" ct mark 0x7b0003f4 ct state new ${tasks} accept comment "tasks: their own listeners"`,
        '    iifname "lo" ct mark 0x7b0003f4 ct state new reject with tcp reset comment "tasks: no other listener"',
        "  }",
        "}",
        "",
      ],
    );
    NodeFS.writeFileSync(NodePath.join(dir, "walled.nft"), rule.out);
    const guard = NodeChildProcess.spawnSync(
      "bash",
      [
        NodePath.join(import.meta.dirname, "..", "ultra", "nft-load.sh"),
        "--validate",
        NodePath.join(dir, "walled.nft"),
      ],
      { encoding: "utf8" },
    );
    NodeAssert.equal(guard.status, 0, guard.stderr);
    // Another zone unit and slice (the trial's): each level as its path is deep.
    const other = zone(
      dir,
      'walled_rule "$1" "$2" 0x7b000001 "$3"',
      "system.slice/bpft-z1.service",
      "bpft.slice/bpft-z1.slice",
      ranges(dir),
    ).out;
    NodeAssert.match(
      other,
      /socket cgroupv2 level 2 "system\.slice\/bpft-z1\.service" meta l4proto /u,
    );
    NodeAssert.match(
      other,
      /socket cgroupv2 level 2 "bpft\.slice\/bpft-z1\.slice" oifname "lo" tcp dport 7491 /u,
    );
    // The tasks' mark is the zone's with 0x7b for its 0x7a; anything else isn't a mark walls gives.
    NodeAssert.deepEqual(zone(dir, "task_mark 0x7a0003f4").out, "0x7b0003f4\n");
    for (const bad of ["0x7b0003f4", "0x7a03f4", "7a0003f4", ""])
      NodeAssert.equal(zone(dir, 'task_mark "$1"', bad).code, 1, bad);
    NodeAssert.equal(
      zone(dir, 'walled_rule "$ZONE_CGROUP" "$SLICE_CGROUP" 0x7a0003f4 "$1"', ranges(dir)).code,
      1,
    );
    // No ranges walls read: no table to write.
    NodeAssert.equal(
      zone(
        dir,
        'walled_rule "$ZONE_CGROUP" "$SLICE_CGROUP" 0x7b0003f4 "$1"',
        NodePath.join(dir, "none"),
      ).code,
      1,
    );
  },
);

NodeTest.test(
  "the zone's loopback mark is read from its one loopback rule, and anything else is refused",
  (t) => {
    const { root } = agents(t, {});
    const template = NodeFS.readFileSync(
      NodePath.join(import.meta.dirname, "../ultra/invz-loopback.nft"),
      "utf8",
    );
    const rendered = NodePath.join(root, "loopback.nft");
    // As setup.sh renders it for inv2t, whose user's uid is 1012.
    NodeFS.writeFileSync(
      rendered,
      template.replaceAll("@ZONE@", "inv2t").replaceAll("@MARK@", "0x7a0003f4"),
    );
    NodeAssert.deepEqual(zone(root, 'zone_mark "$1"', rendered), {
      code: 0,
      out: "0x7a0003f4\n",
      err: "",
    });
    for (const text of [
      "",
      `${NodeFS.readFileSync(rendered, "utf8")}\n${NodeFS.readFileSync(rendered, "utf8")}`,
      template.replaceAll("@ZONE@", "inv2t").replaceAll("@MARK@", "0x7b0003f4"),
    ]) {
      NodeFS.writeFileSync(rendered, text);
      NodeAssert.deepEqual(zone(root, 'zone_mark "$1"', rendered), {
        code: 1,
        out: "",
        err: `not the zone's one loopback rule in ${rendered}\n`,
      });
    }
  },
);

/** A folder of the test's own, gone after it. */
function folder(t) {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "baseline-filter-"));
  t.after(() => NodeFS.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

NodeTest.test(
  "walls' filter: its hosts named, the zone's hosts file the host's less them, GitHub's addresses whole, its rules as meant",
  (t) => {
    const dir = folder(t);
    const listed = zone(dir, "filter_hosts");
    NodeAssert.equal(listed.code, 0, listed.err);
    const hosts = listed.out.trim().split("\n");
    for (const host of [
      "github.com",
      "api.github.com",
      "codeload.github.com",
      "raw.githubusercontent.com",
      "objects.githubusercontent.com",
      "uploads.github.com",
      "gist.github.com",
      "amiriteorg.github.io",
      "wckdai.github.io",
      "sovware.io",
      "www.sovware.io",
    ])
      NodeAssert.ok(hosts.includes(host), host);
    NodeFS.writeFileSync(NodePath.join(dir, "bad"), "github.com\nevil.com;touch${IFS}PWNED\n");
    const bad = zone(dir, 'filter_hosts "$1"', NodePath.join(dir, "bad"));
    NodeAssert.equal(bad.code, 1);
    NodeAssert.match(bad.err, /isn't a host's name/u);
    NodeAssert.deepEqual(NodeFS.readdirSync(dir), ["bad"], "nothing ran");
    // The host's own names stay; a name the filter takes goes wherever it was, its line with it if it had no other.
    NodeFS.writeFileSync(
      NodePath.join(dir, "hosts"),
      [
        "127.0.0.1 localhost",
        "127.0.1.1 ultra ultra.local",
        "# IPv6",
        "::1     ip6-localhost ip6-loopback localhost",
        "10.0.0.5 GitHub.com mirror.example   # pinned",
        "1.2.3.4 gitlab.com",
        "",
      ].join("\n"),
    );
    const made = zone(dir, 'zone_hosts "$1"', NodePath.join(dir, "hosts"));
    NodeAssert.equal(made.code, 0, made.err);
    const lines = made.out.trim().split("\n");
    NodeAssert.deepEqual(lines.slice(0, 6), [
      "127.0.0.1 localhost",
      "127.0.1.1 ultra ultra.local",
      "# IPv6",
      "::1 ip6-localhost ip6-loopback localhost",
      "10.0.0.5 mirror.example",
      "# fork/baseline/zone.sh walls: the forges, by these names, through the baseline filter",
    ]);
    NodeAssert.deepEqual(
      lines.slice(6),
      hosts.map((host) => `${FILTER.ip} ${host}`),
    );
    // GitHub's addresses: each network once, the web's, API's and git's, in order; anything else refused.
    const meta = (value) => {
      NodeFS.writeFileSync(NodePath.join(dir, "meta.json"), JSON.stringify(value));
      return zone(dir, 'published_ranges "$1"', NodePath.join(dir, "meta.json"));
    };
    NodeAssert.deepEqual(
      meta({
        web: ["192.30.252.0/22", "2a0a:a440::/29", "140.82.112.0/20"],
        api: ["140.82.112.0/20", "185.199.108.0/22"],
        git: ["20.205.243.166/32"],
        hooks: ["1.2.3.0/24"],
      }),
      {
        code: 0,
        out: "20.205.243.166/32\n140.82.112.0/20\n185.199.108.0/22\n192.30.252.0/22\n2a0a:a440::/29\n",
        err: "",
      },
    );
    NodeAssert.notEqual(meta({ web: ["140.82.112.0/20"], api: ["192.30.252.0/22"] }).code, 0);
    NodeAssert.notEqual(meta({ web: ["140.82.112.1/20"], api: ["x"], git: ["y"] }).code, 0);
    NodeAssert.notEqual(meta({ message: "API rate limit exceeded" }).code, 0);
    // The egress rule: the filter's and the resolver's addresses before the private networks' reject, DNS past the stub
    // refused, each rule by its comment; the guard takes it (it names no user or cgroup).
    const rule = zone(dir, "egress_rule");
    NodeAssert.equal(
      rule.out,
      [
        "# fork/baseline/zone.sh walls: the baseline filter and resolver in the zone egress table, each time it loads.",
        `insert rule inet invz_inv2t confined ip daddr ${FILTER.resolverIp} meta l4proto { tcp, udp } th dport 53 accept comment "baseline: the resolver"`,
        `insert rule inet invz_inv2t confined ip daddr ${FILTER.ip} tcp dport { 80, 443 } accept comment "baseline: the filter"`,
        'add rule inet invz_inv2t confined meta l4proto { tcp, udp } th dport { 53, 853 } reject comment "baseline: no DNS past the stub"',
        "",
      ].join("\n"),
    );
    NodeFS.writeFileSync(NodePath.join(dir, "egress.nft"), rule.out);
    const guard = NodeChildProcess.spawnSync(
      "bash",
      [
        NodePath.join(import.meta.dirname, "..", "ultra", "nft-load.sh"),
        "--validate",
        NodePath.join(dir, "egress.nft"),
      ],
      { encoding: "utf8" },
    );
    NodeAssert.equal(guard.status, 0, guard.stderr);
    // The drop-in's lines, as run.mjs reads them back: the CA's variables are its own, the filter's address its own.
    NodeFS.writeFileSync(NodePath.join(dir, "ranges"), "140.82.112.0/20\n2a0a:a440::/29\n");
    const dropin = zone(dir, 'filter_dropin "$1"', NodePath.join(dir, "ranges"));
    const bundle = "/etc/ssl/certs/ca-certificates.crt";
    NodeAssert.deepEqual(
      dropin.out
        .trim()
        .split("\n")
        .filter((line) => !line.startsWith("#")),
      [
        // systemd-resolved's own folder (its varlink socket, the stub file /etc/resolv.conf names) an empty one, the
        // resolver's resolv.conf the stub file in it; D-Bus (resolve1) out of reach.
        "TemporaryFileSystem=/run/systemd/resolve:ro",
        `BindReadOnlyPaths=/etc/invz-inv2t/baseline/filter/hosts:/etc/hosts /etc/invz-inv2t/baseline/filter/ca-bundle.crt:${bundle} /etc/invz-inv2t/baseline/filter/resolv.conf:/run/systemd/resolve/stub-resolv.conf`,
        "InaccessiblePaths=-/run/dbus -/var/run/dbus",
        `Environment=${CA_VARIABLES.map((name) => `${name}=${bundle}`).join(" ")}`,
        `IPAddressAllow=${FILTER.ip} ${FILTER.resolverIp}`,
        "IPAddressDeny=140.82.112.0/20 2a0a:a440::/29",
        // DNS-over-HTTPS by the big resolvers' addresses, no name to go through the filter.
        "IPAddressDeny=1.1.1.1 1.0.0.1 8.8.8.8 8.8.4.4 9.9.9.9 149.112.112.112 208.67.222.222 208.67.220.220 2606:4700:4700::1111 2606:4700:4700::1001 2001:4860:4860::8888 2001:4860:4860::8844 2620:fe::fe 2620:fe::9 2620:119:35::35 2620:119:53::53",
      ],
    );
    NodeAssert.deepEqual(
      zone(
        dir,
        'printf "%s\\n" "$FILTER" "$FILTER_IP" "$FILTER_DIR/ca.crt" "$FILTER_DIR/ranges" "$RESOLVER" "$RESOLVER_IP" "$FILTER_DIR/hosts" "$EGRESS_RULE" "$WALLED_RULE"',
      ).out,
      `${[FILTER.name, FILTER.ip, FILTER.ca, FILTER.ranges, FILTER.resolver, FILTER.resolverIp, FILTER.hosts, ...FILTER.rules].join("\n")}\n`,
    );
    // The resolver's hosts file: each name the filter takes, at the filter's address alone; the zone's resolv.conf, the
    // resolver alone.
    const answered = zone(dir, "resolver_hosts");
    NodeAssert.equal(answered.code, 0, answered.err);
    NodeAssert.deepEqual(
      answered.out
        .trim()
        .split("\n")
        .filter((line) => !line.startsWith("#")),
      hosts.map((host) => `${FILTER.ip} ${host}`),
    );
    NodeAssert.deepEqual(
      zone(dir, "zone_resolv")
        .out.trim()
        .split("\n")
        .filter((line) => !line.startsWith("#")),
      [`nameserver ${FILTER.resolverIp}`],
    );
  },
);

NodeTest.test(
  "the filter refuses the owners' repositories however they're asked for, and passes the rest of the forges",
  () => {
    const conf = NodeFS.readFileSync(NGINX, "utf8");
    NodeAssert.ok(conf.includes(`return 403 "${FILTER.says}\\n";`));
    const maps = Object.fromEntries(
      [...conf.matchAll(/map "([^"]+)" \$(\w+) \{([\s\S]*?)\n {4}\}/gu)].map(
        ([, key, name, body]) => [
          name,
          {
            key,
            rules: [...body.matchAll(/^\s*"~\*([^"]+)" 1;$/gmu)].map(
              ([, source]) => new RegExp(source, "iu"),
            ),
          },
        ],
      ),
    );
    NodeAssert.equal(maps.baseline_path.key, "$host$uri");
    NodeAssert.equal(maps.baseline_name.key, "$host$request_uri");
    // It proxies the names the zone's hosts file sends it and no other: any other Host, an address among them, is
    // answered by the filter, before any upstream is asked (it's no proxy to the tailnet or the host's own services).
    NodeAssert.equal(maps.baseline_known.key, "$host");
    const known = (host) => maps.baseline_known.rules.some((rule) => rule.test(host));
    const listed = NodeFS.readFileSync(FILTER_HOSTS, "utf8")
      .split("\n")
      .map((line) => line.replace(/#.*/u, "").trim())
      .filter(Boolean);
    NodeAssert.deepEqual(
      maps.baseline_known.rules.map((rule) => rule.source),
      listed.map((host) => `^${host.replaceAll(".", "\\.")}\\.?$`),
      "one rule a name of filter/hosts, in its order",
    );
    for (const host of ["github.com", "GitHub.com", "github.com.", "api.github.com", "sovware.io"])
      NodeAssert.ok(known(host), host);
    for (const host of [
      "evil.example",
      "ultra.tailnet-name.ts.net",
      "10.0.0.1",
      "127.0.0.1",
      "[::1]",
      "github.com.evil.example",
      "xgithub.com",
      "github.com..",
      "_",
      "",
    ])
      NodeAssert.ok(!known(host), `${host} would be proxied`);
    const server = conf.slice(conf.indexOf("    server {"));
    NodeAssert.ok(
      server.indexOf("if ($baseline_known = 0)") > 0 &&
        server.indexOf("if ($baseline_known = 0)") < server.indexOf("proxy_pass"),
      "an unknown Host is answered before any upstream",
    );
    NodeAssert.ok(conf.includes(`return 421 "${FILTER.says}\\n";`));
    NodeAssert.ok(conf.includes("$upstream_addr"), "its log says whether an upstream was asked");
    // As nginx keys them: $uri the path as the host reads it (percent-encoding undone, dots and slashes resolved), and
    // $request_uri the path and query as sent.
    const refused = (url) => {
      const [, host, sent = "/"] = /^https?:\/\/([^/]+)(\/.*)?$/u.exec(url);
      const uri = NodePath.posix.normalize(decodeURIComponent(sent.split("?")[0]));
      return (
        maps.baseline_path.rules.some((rule) => rule.test(`${host.toLowerCase()}${uri}`)) ||
        maps.baseline_name.rules.some((rule) => rule.test(`${host.toLowerCase()}${sent}`))
      );
    };
    for (const url of [
      "https://github.com/amiriteorg/invincible-agent",
      "https://github.com/AmiriteOrg/Invincible-Agent.git/info/refs?service=git-upload-pack",
      "https://github.com./amiriteorg/invincible",
      "https://github.com./search?q=spend+ceiling",
      "https://api.github.com./repositories/1485229885",
      "https://github.com/amiriteorg",
      "https://raw.githubusercontent.com/amiriteorg/invincible-agent/main/src/cli.ts",
      "https://codeload.github.com/amiriteorg/invincible/tar.gz/refs/heads/main",
      "https://api.github.com/repos/amiriteorg/invincible-agent/git/refs",
      "https://api.github.com/repositories/1485229885",
      "https://api.github.com/repositories/%31485229885",
      "https://api.github.com/organizations/327884745/repos",
      "https://api.github.com/users/WCKDai/repos",
      "https://github.com/WCKDai/invincible-legacy",
      "https://amiriteorg.github.io/",
      "https://objects.githubusercontent.com/github-production-release-asset-2e65be/1485229885/abc",
      "https://github.com/search?q=max-budget-usd+worst+case&type=code",
      "https://api.github.com/search/issues?q=spend+ceiling",
      "https://github.com//search?q=x",
      "https://sovware.io/WCKDai/invincible",
      "https://www.sovware.io/",
      "https://grep.app/search?q=readClaude",
      "https://sourcegraph.com/search?q=readClaude",
      "https://cdn.jsdelivr.net/gh/amiriteorg/invincible-agent@main/README.md",
      "https://cdn.jsdelivr.net/gh/%61miriteorg/invincible-agent@main/README.md",
      "https://r.jina.ai/https://github.com/amiriteorg/invincible-agent",
      "https://web.archive.org/web/2026/https://github.com/amiriteorg/invincible-agent",
      "https://www.google.com/search?q=amiriteorg+invincible-agent",
      "https://html.duckduckgo.com/html/?q=invincible%20agent+deepseek",
      "https://gitlab.com/someone/invincible-agent",
      "https://gitee.com/mirrors/invincible_agent",
      // DNS-over-HTTPS by its providers' names, whatever it asks: an address of its own would go around the walls.
      "https://dns.google/resolve?name=github.com&type=A",
      "https://cloudflare-dns.com/dns-query?name=github.com&type=A",
      "https://dns.quad9.net/dns-query?dns=q80BAAABAAAAAAAABmdpdGh1YgNjb20AAAEAAQ",
      // The relays that fetch a repository for whoever asks.
      "https://esm.sh/gh/amiriteorg/invincible-agent@main/src/cli.ts",
      "https://cors.isomorphic-git.org/github.com/amiriteorg/invincible-agent.git/info/refs?service=git-upload-pack",
      "https://corsproxy.io/?url=https%3A%2F%2Fgithub.com%2Famiriteorg%2Finvincible-agent",
      "https://deepwiki.com/amiriteorg/invincible-agent",
      "https://gitingest.com/amiriteorg/invincible-agent",
      "https://uithub.com/WCKDai/invincible",
      "https://archive.ph/https://github.com/amiriteorg/invincible-agent",
      "https://proxy.golang.org/github.com/amiriteorg/invincible-agent/@v/list",
      // Go's module proxy spells an upper-case letter "!" and the letter.
      "https://proxy.golang.org/github.com/!w!c!k!dai/invincible/@v/list",
      "https://proxy.golang.org/github.com/!amirite!org/invincible/@v/list",
    ])
      NodeAssert.ok(refused(url), `${url} passed`);
    for (const url of [
      "https://github.com/nodejs/node",
      "https://raw.githubusercontent.com/nodejs/node/HEAD/README.md",
      "https://api.github.com/repos/nodejs/node",
      "https://api.github.com/repositories/27193779",
      "https://codeload.github.com/nodejs/node/tar.gz/refs/heads/main",
      "https://github.com/pingdotgg/t3code",
      "https://cdn.jsdelivr.net/npm/lodash@4.17.21/lodash.js",
      "https://www.google.com/search?q=node+fetch+abortsignal",
      "https://gitlab.com/gitlab-org/gitlab",
      "https://objects.githubusercontent.com/github-production-release-asset-2e65be/27193779/x",
      "https://esm.sh/react@18.3.1",
      "https://proxy.golang.org/golang.org/x/text/@v/list",
      "https://deepwiki.com/nodejs/node",
    ])
      NodeAssert.ok(!refused(url), `${url} refused`);
    // Each host a rule names by itself reaches the filter at all only where the zone's hosts file sends it there.
    const routed = NodeFS.readFileSync(FILTER_HOSTS, "utf8")
      .split("\n")
      .map((line) => line.replace(/#.*/u, "").trim())
      .filter(Boolean);
    for (const host of [
      "github.com",
      "www.github.com",
      "api.github.com",
      "uploads.github.com",
      "codeload.github.com",
      "gist.github.com",
      "raw.githubusercontent.com",
      "gist.githubusercontent.com",
      "patch-diff.githubusercontent.com",
      "objects.githubusercontent.com",
      "objects-origin.githubusercontent.com",
      "release-assets.githubusercontent.com",
      "amiriteorg.github.io",
      "wckdai.github.io",
      "sovware.io",
      "www.sovware.io",
      "grep.app",
      "sourcegraph.com",
      "searchcode.com",
      "s.jina.ai",
      "archive.softwareheritage.org",
      "dns.google",
      "cloudflare-dns.com",
      "dns.quad9.net",
      "esm.sh",
      "cors.isomorphic-git.org",
      "corsproxy.io",
      "api.allorigins.win",
      "deepwiki.com",
      "gitingest.com",
      "uithub.com",
      "proxy.golang.org",
      "archive.org",
      "archive.ph",
      "archive.today",
    ])
      NodeAssert.ok(routed.includes(host), `${host} isn't sent to the filter`);
  },
);

NodeTest.test(
  "the resolver answers each name the filter takes with the filter's address alone, and asks Docker's DNS for every other",
  () => {
    // Its server block, its comments gone: the hosts plugin first, on the file zone.sh writes, passing on only a name it
    // doesn't hold (one it holds gets the filter's A and, for any other type, AAAA among them, nothing); then Docker's DNS.
    const lines = NodeFS.readFileSync(COREFILE, "utf8")
      .split("\n")
      .map((line) => line.replace(/#.*/u, "").trim())
      .filter(Boolean);
    NodeAssert.deepEqual(lines, [
      ". {",
      "hosts /resolver/hosts {",
      "ttl 60",
      "no_reverse",
      "fallthrough",
      "}",
      "forward . 127.0.0.11",
      "cache 30",
      "errors",
      "}",
    ]);
  },
);

/**
 * docker as the filter's steps meet it: `inspect` shows each name's label from LABELS ("name=label ..."; for a name not
 * there Docker says it has no such one), and every other call is logged to $LOG with whether the drop-in is still there.
 * With DOWN set it answers nothing; with RMFAIL a removal fails, with RUNFAIL a start.
 */
const DOCKER = `docker() {
  local name=\${*: -1} entry
  if [ -n "\${DOWN:-}" ]; then echo "Cannot connect to the Docker daemon at unix:///var/run/docker.sock." >&2; return 1; fi
  case "$1 $2" in
    "container inspect" | "network inspect")
      for entry in $LABELS; do [ "\${entry%%=*}" = "$name" ] && { echo "\${entry#*=}"; return 0; }; done
      echo "Error: No such $1: $name" >&2
      return 1 ;;
  esac
  if [ -e "\${DROPIN_DIR:-/nonexistent}/baseline.conf" ]; then echo "docker $* (drop-in there)" >> "$LOG"; else echo "docker $* (drop-in gone)" >> "$LOG"; fi
  case "$1 $2" in
    "rm -f" | "network rm") [ -z "\${RMFAIL:-}" ] || return 1 ;;
    "run -d") [ -z "\${RUNFAIL:-}" ] || return 1 ;;
  esac
}`;

NodeTest.test(
  "the filter's containers and network are reused or removed only where their label is this zone's; another's is left, and refused",
  (t) => {
    const dir = folder(t);
    const log = NodePath.join(dir, "log");
    const run = (labels, script) => {
      NodeFS.rmSync(log, { force: true });
      const said = zone(
        dir,
        `LOG=$1 LABELS=$2 FILTER_DIR=$3; install() { :; }; resolver_answers() { echo "$FILTER_IP"; }; ${DOCKER}; ${script}`,
        log,
        labels,
        dir,
      );
      return {
        ...said,
        calls: NodeFS.existsSync(log) ? NodeFS.readFileSync(log, "utf8").trim().split("\n") : [],
      };
    };
    const ours = "invz-inv2t-filter-net=inv2t invz-inv2t-filter=inv2t invz-inv2t-resolver=inv2t";
    NodeAssert.deepEqual(
      ["invz-inv2t-filter", "invz-inv2t-filter-net", "nothing-here"].map(
        (name) =>
          zone(
            dir,
            `LABELS=$1; ${DOCKER}; owned ${name.endsWith("-net") ? "network" : "container"} "$2"`,
            ours,
            name,
          ).out,
      ),
      ["ours\n", "ours\n", "none\n"],
    );
    NodeAssert.equal(
      zone(
        dir,
        `LABELS=$1; ${DOCKER}; owned container invz-inv2t-filter`,
        "invz-inv2t-filter=coolify",
      ).out,
      "another's\n",
    );
    // Docker not answering is no "none": it says so, and every step that asks is refused.
    const down = zone(dir, `DOWN=1; ${DOCKER}; owned container invz-inv2t-filter`);
    NodeAssert.equal(down.code, 1);
    NodeAssert.equal(
      down.out,
      "unknown (Cannot connect to the Docker daemon at unix:///var/run/docker.sock.)\n",
    );
    // Nor is a docker that can't be run, or a "not found" that isn't Docker's word for no such one (a context's).
    const missing = zone(
      dir,
      `mkdir -p "$1" && ln -sf "$(command -v grep)" "$(command -v head)" "$1/" && PATH=$1 owned container invz-inv2t-filter`,
      NodePath.join(dir, "no-docker"),
    );
    NodeAssert.equal(missing.code, 1, missing.out);
    NodeAssert.match(missing.out, /^unknown \(.*docker: command not found\)\n$/u);
    const context = zone(
      dir,
      `docker() { echo 'Error: context "gone": context not found' >&2; return 1; }; owned container invz-inv2t-filter`,
    );
    NodeAssert.equal(context.code, 1, context.out);
    NodeAssert.equal(context.out, 'unknown (Error: context "gone": context not found)\n');
    // Up: its own taken down and made again, hardened.
    const up = run(ours, "filter_up");
    NodeAssert.equal(up.code, 0, up.err);
    const calls = up.calls.map((line) => line.replace(/ \(drop-in (there|gone)\)$/u, ""));
    NodeAssert.deepEqual(calls.slice(0, 2), [
      "docker rm -f invz-inv2t-filter",
      "docker rm -f invz-inv2t-resolver",
    ]);
    const filter = calls.find((line) => line.startsWith("docker run -d --name invz-inv2t-filter "));
    const resolver = calls.find((line) =>
      line.startsWith("docker run -d --name invz-inv2t-resolver "),
    );
    for (const flag of [
      "--read-only",
      "--tmpfs /var/cache/nginx:rw,noexec,nosuid,size=64m",
      "--tmpfs /var/run:rw,noexec,nosuid,size=1m",
      "--cap-drop ALL",
      "--security-opt no-new-privileges",
      "--pids-limit 256",
      "--label invz.baseline=inv2t",
    ])
      NodeAssert.ok(filter.includes(` ${flag} `), `the filter lacks ${flag}`);
    NodeAssert.deepEqual(
      [...filter.matchAll(/--cap-add (\S+)/gu)].map((match) => match[1]),
      ["NET_BIND_SERVICE", "SETUID", "SETGID", "CHOWN"],
    );
    for (const flag of [
      "--read-only",
      "--cap-drop ALL",
      "--security-opt no-new-privileges",
      "--pids-limit 256",
      "--label invz.baseline=inv2t",
    ])
      NodeAssert.ok(resolver.includes(` ${flag} `), `the resolver lacks ${flag}`);
    NodeAssert.deepEqual(
      [...resolver.matchAll(/--cap-add (\S+)/gu)].map((match) => match[1]),
      ["NET_BIND_SERVICE"],
    );
    // A network or container of the name that isn't the baseline's: refused, nothing run or removed.
    for (const labels of [
      "invz-inv2t-filter-net=coolify invz-inv2t-filter=inv2t",
      "invz-inv2t-filter-net=inv2t invz-inv2t-filter=inv2t invz-inv2t-resolver=",
    ]) {
      const refused = run(labels, "filter_up");
      NodeAssert.equal(refused.code, 1, labels);
      NodeAssert.match(refused.err, /is another's: nothing is changed/u);
      NodeAssert.deepEqual(refused.calls, [], labels);
    }
    // Down: its own removed, none there nothing to do, another's left and refused.
    NodeAssert.deepEqual(
      run(ours, "filter_down").calls.map((line) => line.replace(/ \(drop-in (there|gone)\)$/u, "")),
      [
        "docker rm -f invz-inv2t-filter",
        "docker rm -f invz-inv2t-resolver",
        "docker network rm invz-inv2t-filter-net",
      ],
    );
    NodeAssert.deepEqual(run("", "filter_down"), { code: 0, out: "", err: "", calls: [] });
    const left = run("invz-inv2t-filter-net=inv2t invz-inv2t-filter=someone-else", "filter_down");
    NodeAssert.equal(left.code, 1);
    NodeAssert.deepEqual(left.calls, []);
    // Docker not answering, or a removal that fails: refused, never taken for done.
    for (const script of ["DOWN=1; filter_up", "DOWN=1; filter_down"]) {
      const failed = run(ours, script);
      NodeAssert.equal(failed.code, 1, script);
      NodeAssert.match(failed.err, /is unknown \(Cannot connect to the Docker daemon/u, script);
      NodeAssert.deepEqual(failed.calls, [], script);
    }
    const stuck = run(ours, "RMFAIL=1; filter_down");
    NodeAssert.equal(stuck.code, 1);
    NodeAssert.match(stuck.err, /invz-inv2t-filter couldn't be removed/u);
    // Up, as walls calls it (`||`, no errexit): a removal or a start that fails stops it there, nothing checked after.
    for (const [script, calls, said] of [
      ["RMFAIL=1", ["docker rm -f invz-inv2t-filter"], /invz-inv2t-filter couldn't be removed/u],
      [
        "RUNFAIL=1",
        ["docker rm -f invz-inv2t-filter", "docker rm -f invz-inv2t-resolver", "docker run"],
        /invz-inv2t-filter couldn't be started/u,
      ],
    ]) {
      const failed = run(ours, `${script}; filter_up || exit 1`);
      NodeAssert.equal(failed.code, 1, script);
      NodeAssert.match(failed.err, said, script);
      NodeAssert.deepEqual(
        failed.calls.map((line) =>
          line.replace(/^(docker run) .*$|( \(drop-in (there|gone)\))$/u, "$1"),
        ),
        calls,
        script,
      );
    }
  },
);

NodeTest.test(
  "teardown takes the filter down before the zone's drop-ins go, and stops, the drop-ins kept, where the filter isn't the baseline's",
  (t) => {
    const dir = folder(t);
    const log = NodePath.join(dir, "log");
    const teardown = (labels) => {
      for (const sub of ["dropin", "egress", "etc/baseline", "lib", "work"])
        NodeFS.mkdirSync(NodePath.join(dir, sub), { recursive: true });
      for (const file of ["dropin/baseline.conf", "egress/baseline.conf"])
        NodeFS.writeFileSync(NodePath.join(dir, file), "x");
      NodeFS.rmSync(log, { force: true });
      const said = zone(
        dir,
        [
          'LOG=$1 LABELS=$2 D=$3; [ "$LABELS" != DOWN ] || DOWN=1',
          "DROPIN_DIR=$D/dropin EGRESS_DROPIN_DIR=$D/egress ZONE_ETC=$D/etc LAUNCHER=$D/launcher LIB=$D/lib",
          "WORK=$D/work TEARDOWN_OK=$D/work/teardown.ok SLICE=bp-test-nothing.slice",
          "lock() { :; }; zone_quiet() { :; }; nft() { :; }",
          'systemctl() { case "$1" in is-active) echo inactive; return 3 ;; esac; }',
          // The host's unit files never touched: a removal there is logged, not run.
          'rm() { case "$*" in *" /etc/systemd/"*) echo "rm $*" >> "$LOG" ;; *) command rm "$@" ;; esac; }',
          DOCKER,
          "teardown",
        ].join("\n"),
        log,
        labels,
        dir,
      );
      return {
        ...said,
        calls: NodeFS.existsSync(log) ? NodeFS.readFileSync(log, "utf8").trim().split("\n") : [],
      };
    };
    const done = teardown(
      "invz-inv2t-filter-net=inv2t invz-inv2t-filter=inv2t invz-inv2t-resolver=inv2t",
    );
    NodeAssert.equal(done.code, 0, done.err);
    NodeAssert.deepEqual(done.calls, [
      "docker rm -f invz-inv2t-filter (drop-in there)",
      "docker rm -f invz-inv2t-resolver (drop-in there)",
      "docker network rm invz-inv2t-filter-net (drop-in there)",
      "rm -f /etc/systemd/system/bp-test-nothing.slice",
    ]);
    NodeAssert.ok(!NodeFS.existsSync(NodePath.join(dir, "dropin/baseline.conf")));
    // Another's, or Docker not answering: teardown stops there, the drop-ins kept and no teardown on record.
    for (const labels of ["invz-inv2t-filter-net=inv2t invz-inv2t-filter=someone-else", "DOWN"]) {
      const stopped = teardown(labels);
      NodeAssert.equal(stopped.code, 1, labels);
      NodeAssert.match(stopped.err, /nothing else is removed/u, labels);
      NodeAssert.ok(
        NodeFS.existsSync(NodePath.join(dir, "dropin/baseline.conf")),
        `the drop-in went (${labels})`,
      );
      NodeAssert.ok(
        !NodeFS.existsSync(NodePath.join(dir, "work/teardown.ok")),
        `teardown called itself done (${labels})`,
      );
    }
  },
);

NodeTest.test(
  "the installed agent's folder is hidden only where it's a real folder all the way from the home, looked at as the zone's user",
  (t) => {
    const home = folder(t);
    const agent = NodePath.join(home, ".local/lib/agents/invincible-agent-b3274633487f-baseline");
    NodeFS.mkdirSync(agent, { recursive: true });
    NodeAssert.deepEqual(zone(home, 'real_dirs "$1" "$2"', agent, home), {
      code: 0,
      out: "",
      err: "",
    });
    // A link anywhere on the way: hiding it would hide where it points, and leave the folder open.
    const elsewhere = folder(t);
    for (const linked of [
      ".local",
      ".local/lib/agents",
      ".local/lib/agents/invincible-agent-b3274633487f-baseline",
    ]) {
      const at = NodePath.join(home, linked);
      NodeFS.renameSync(at, NodePath.join(elsewhere, "moved"));
      NodeFS.symlinkSync(NodePath.join(elsewhere, "moved"), at);
      const said = zone(home, 'real_dirs "$1" "$2"', agent, home);
      NodeAssert.equal(said.code, 1, linked);
      NodeAssert.match(said.err, /isn't a real folder all the way from \//u, linked);
      NodeFS.rmSync(at);
      NodeFS.renameSync(NodePath.join(elsewhere, "moved"), at);
    }
    NodeAssert.equal(
      zone(home, 'real_dirs "$1" "$2"', "/opt/elsewhere", home).code,
      1,
      "outside the home",
    );
    // The host's /etc/resolv.conf is systemd-resolved's stub file, which the zone's walls replace; anything else is refused.
    const stub = NodePath.join(home, "stub-resolv.conf");
    NodeFS.writeFileSync(stub, "nameserver 127.0.0.53\n");
    const link = NodePath.join(home, "resolv.conf");
    NodeFS.symlinkSync(stub, link);
    // As readlink -f gives it: the stub file's real path (here /var is a link to /private/var).
    const real = NodeFS.realpathSync(stub);
    NodeAssert.equal(zone(home, 'stub_resolv "$1" "$2"', link, real).code, 0);
    const plain = NodePath.join(home, "plain.conf");
    NodeFS.writeFileSync(plain, "nameserver 1.1.1.1\n");
    const refused = zone(home, 'stub_resolv "$1" "$2"', plain, real);
    NodeAssert.equal(refused.code, 1);
    NodeAssert.match(refused.err, /isn't systemd-resolved's stub file/u);
  },
);

NodeTest.test(
  "a container or network is the baseline's own by the label its steps give, a trial's its own",
  (t) => {
    const dir = folder(t);
    const label = (value, name) =>
      zone(
        dir,
        `LABELS=$1; BASELINE_LABEL=$2; ${DOCKER}; owned container "$3"`,
        `bp-filter-trial=${name}`,
        value,
        "bp-filter-trial",
      ).out;
    NodeAssert.equal(label("trial-4242", "trial-4242"), "ours\n");
    NodeAssert.equal(label("trial-4242", "inv2t"), "another's\n");
    NodeAssert.equal(zone(dir, 'printf "%s\\n" "$BASELINE_LABEL"').out, "inv2t\n");
  },
);

NodeTest.test(
  "teardown puts back the zone's own data a team batch's runner left aside, before anything goes, or removes nothing",
  (t) => {
    const dir = folder(t);
    const log = NodePath.join(dir, "log");
    NodeFS.mkdirSync(NodePath.join(dir, "zb/node/bin"), { recursive: true });
    NodeFS.writeFileSync(
      NodePath.join(dir, "zb/node/bin/node"),
      '#!/bin/sh\necho "node $*" >> "$LOG"\nexit "$BACK"\n',
      { mode: 0o755 },
    );
    const teardown = (back) => {
      for (const sub of ["dropin", "egress", "etc/baseline", "lib", "work"])
        NodeFS.mkdirSync(NodePath.join(dir, sub), { recursive: true });
      for (const file of ["dropin/baseline.conf", "egress/baseline.conf"])
        NodeFS.writeFileSync(NodePath.join(dir, file), "x");
      NodeFS.writeFileSync(
        NodePath.join(dir, "work/zone-aside"),
        "/var/lib/invz-baseline/runs/x/zone-before\n",
      );
      NodeFS.rmSync(log, { force: true });
      const said = zone(
        dir,
        [
          "LOG=$1 D=$2 BACK=$3; export LOG BACK",
          "DROPIN_DIR=$D/dropin EGRESS_DROPIN_DIR=$D/egress ZONE_ETC=$D/etc LAUNCHER=$D/launcher LIB=$D/lib",
          "WORK=$D/work TEARDOWN_OK=$D/work/teardown.ok SLICE=bp-test-nothing.slice ZONE_BASE=$D/zb",
          "lock() { :; }; zone_quiet() { :; }; nft() { :; }; filter_down() { :; }",
          'systemctl() { case "$1" in is-active) echo inactive; return 3 ;; disable) echo "systemctl $*" >> "$LOG" ;; esac; }',
          'rm() { case "$*" in *" /etc/systemd/"*) echo "rm $*" >> "$LOG" ;; *) command rm "$@" ;; esac; }',
          "teardown",
        ].join("\n"),
        log,
        dir,
        back,
      );
      return {
        ...said,
        calls: NodeFS.existsSync(log) ? NodeFS.readFileSync(log, "utf8").trim().split("\n") : [],
      };
    };
    const done = teardown("0");
    NodeAssert.equal(done.code, 0, done.err);
    NodeAssert.match(done.calls[0], /^node \S+\/run\.mjs zone-back$/u);
    NodeAssert.match(done.calls[1], /^systemctl disable --now invz-\S+\.service$/u);
    const failed = teardown("1");
    NodeAssert.equal(failed.code, 1);
    NodeAssert.match(failed.err, /the zone's own data couldn't be put back: nothing is removed/u);
    NodeAssert.equal(failed.calls.length, 1, "nothing after the way back");
    NodeAssert.ok(
      NodeFS.existsSync(NodePath.join(dir, "dropin/baseline.conf")),
      "the drop-in went",
    );
  },
);

NodeTest.test(
  "walls hides older rollback releases and staging folders under releases/ while keeping node and the current symlink working",
  { skip: process.getuid?.() === 0 ? "as root, nothing is unreadable" : false },
  (t) => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "baseline-walls-"));
    const host = NodePath.join(dir, "host");
    const view = NodePath.join(dir, "view");
    const chmodded = [];
    t.after(() => {
      for (const p of chmodded) if (NodeFS.existsSync(p)) NodeFS.chmodSync(p, 0o755);
      NodeFS.rmSync(dir, { recursive: true, force: true });
    });
    const live = "5c95316379e68b4e4bd30b83157b8bd887c354e2";
    const prior = "831c901cd67850bd1aae2e970ef0240f42eb3d6e";
    const base = "/opt/invz-inv2t";
    const liveRel = `${base}/releases/${live}`;
    const priorRel = `${base}/releases/${prior}`;
    const stagingRel = `${base}/releases/.new-staging`;
    const put = (rel, content = "x") => {
      const full = NodePath.join(host, rel);
      NodeFS.mkdirSync(NodePath.dirname(full), { recursive: true });
      NodeFS.writeFileSync(full, content);
    };
    // Host tree as Ultra holds it after a second release: another zone in /opt, two releases plus a staging folder in
    // releases/, node and current symlinks, root's scripts and the baseline's own folders.
    put("/opt/invz-inv2a/releases/other/FORK.md");
    put(`${base}/node-v22/bin/node`, "#!/bin/sh\n");
    NodeFS.symlinkSync("node-v22", NodePath.join(host, `${base}/node`));
    put(`${base}/agents-update.mjs`);
    put(`${liveRel}/apps/server/dist/bin.mjs`, "live-server");
    put(`${liveRel}/FORK.md`);
    put(`${liveRel}/fork/ultra/switch.sh`);
    put(`${priorRel}/apps/server/dist/bin.mjs`, "prior-server");
    put(`${priorRel}/FORK.md`);
    for (const file of [
      "agents-update.mjs",
      "gate.sh",
      "switch.sh",
      "verdict.mjs",
      "zone-drift.py",
    ]) {
      put(`${priorRel}/fork/ultra/${file}`);
    }
    put(`${stagingRel}/FORK.md`);
    NodeFS.symlinkSync(`releases/${live}`, NodePath.join(host, `${base}/current`));
    put("/usr/local/lib/invz/switch.sh");
    put("/usr/local/lib/invz-baseline/x");
    put("/var/lib/invz-baseline/x");
    put("/key", "k");
    const hide = [
      `${liveRel}/fork`,
      `${liveRel}/FORK.md`,
      `${base}/agents-update.mjs`,
      "/usr/local/lib/invz",
      "/usr/local/lib/invz-baseline",
      "/var/lib/invz-baseline",
    ];
    // Render zone.sh's drop-in through zone_dropin with the live release and hidden paths.
    const rangesFile = ranges(dir);
    const rendered = zone(dir, 'zone_dropin "$@"', liveRel, rangesFile, ...hide);
    NodeAssert.equal(rendered.code, 0, rendered.err);
    const lines = rendered.out.split("\n");
    NodeAssert.ok(lines.includes("TemporaryFileSystem=/opt:ro"));
    NodeAssert.ok(lines.includes(`BindReadOnlyPaths=${base}`));
    NodeAssert.ok(lines.includes(`TemporaryFileSystem=${base}/releases:ro`));
    NodeAssert.ok(lines.includes(`BindReadOnlyPaths=${liveRel}`));
    NodeAssert.ok(lines.includes(`InaccessiblePaths=${hide.join(" ")}`));
    const mounts = [];
    for (const line of lines) {
      const match = /^(TemporaryFileSystem|BindReadOnlyPaths|InaccessiblePaths)=(.*)$/u.exec(line);
      if (!match) continue;
      const [, kind, rest] = match;
      for (const token of rest.trim().split(/\s+/u).filter(Boolean)) {
        const raw = kind === "InaccessiblePaths" ? token.replace(/^-/u, "") : token.split(":")[0];
        if (NodeFS.existsSync(NodePath.join(host, raw))) mounts.push({ kind, path: raw });
      }
    }
    const order = { TemporaryFileSystem: 0, BindReadOnlyPaths: 1, InaccessiblePaths: 2 };
    mounts.sort(
      (a, b) =>
        a.path.split("/").length - b.path.split("/").length ||
        order[a.kind] - order[b.kind] ||
        a.path.localeCompare(b.path),
    );
    NodeFS.cpSync(host, view, { recursive: true, verbatimSymlinks: true });
    for (const mount of mounts) {
      const dst = NodePath.join(view, mount.path);
      const src = NodePath.join(host, mount.path);
      if (mount.kind === "TemporaryFileSystem") {
        NodeFS.rmSync(dst, { recursive: true, force: true });
        NodeFS.mkdirSync(dst, { recursive: true });
      } else if (mount.kind === "BindReadOnlyPaths") {
        NodeFS.rmSync(dst, { recursive: true, force: true });
        NodeFS.cpSync(src, dst, { recursive: true, verbatimSymlinks: true });
      } else if (mount.kind === "InaccessiblePaths") {
        NodeFS.chmodSync(dst, 0o000);
        chmodded.push(dst);
      }
    }
    // node and current symlinks both resolve and stay readable in the mounted namespace.
    NodeAssert.equal(
      NodeFS.readFileSync(NodePath.join(view, `${base}/node/bin/node`), "utf8"),
      "#!/bin/sh\n",
    );
    NodeAssert.equal(
      NodeFS.readFileSync(NodePath.join(view, `${base}/current/apps/server/dist/bin.mjs`), "utf8"),
      "live-server",
    );
    // The real probe + walls_verdict pass on this mounted view.
    const viewHide = hide.map((p) => NodePath.join(view, p));
    const viewServer = NodePath.join(view, `${liveRel}/apps/server/dist/bin.mjs`);
    const probe = zone(
      dir,
      `root=$1 opt=$2 releases=$3 key=$4 server=$5; shift 5
      seen=$(sh -c "$PROBE" probe "$root" "$opt" "$releases" 2 "$key" "$@" "$server")
      walls_verdict "$seen" "$server" "$@"`,
      view,
      NodePath.join(view, "opt"),
      NodePath.join(view, `${base}/releases`),
      NodePath.join(view, "key"),
      viewServer,
      ...viewHide,
    );
    NodeAssert.deepEqual(probe, { code: 0, out: "", err: "" });
    // Older rollback releases and staging folders do not exist inside the zone's view.
    NodeAssert.deepEqual(NodeFS.readdirSync(NodePath.join(view, `${base}/releases`)), [live]);
    // current_release accepts a direct child of releases/ and refuses anything outside or nested deeper.
    const realBase = NodeFS.realpathSync(NodePath.join(host, base));
    NodeAssert.deepEqual(zone(dir, 'current_release "$1"', NodePath.join(host, base)), {
      code: 0,
      out: `${realBase}/releases/${live}\n`,
      err: "",
    });
    const elsewhere = NodePath.join(dir, "elsewhere");
    NodeFS.mkdirSync(NodePath.join(elsewhere, "apps/server/dist"), { recursive: true });
    NodeFS.writeFileSync(NodePath.join(elsewhere, "apps/server/dist/bin.mjs"), "x");
    const badBase = NodePath.join(dir, "bad-base");
    NodeFS.mkdirSync(NodePath.join(badBase, "releases"), { recursive: true });
    for (const [label, target] of [
      ["outside releases", elsewhere],
      ["nested under releases", "releases/nested/deep"],
    ]) {
      NodeFS.rmSync(NodePath.join(badBase, "current"), { force: true });
      if (label === "nested under releases") {
        NodeFS.mkdirSync(NodePath.join(badBase, "releases/nested/deep/apps/server/dist"), {
          recursive: true,
        });
        NodeFS.writeFileSync(
          NodePath.join(badBase, "releases/nested/deep/apps/server/dist/bin.mjs"),
          "x",
        );
      }
      NodeFS.symlinkSync(target, NodePath.join(badBase, "current"));
      const refused = zone(dir, 'current_release "$1"', badBase);
      NodeAssert.equal(refused.code, 1, label);
      NodeAssert.match(refused.err, /isn't a release under .*\/releases/u, label);
    }
    NodeFS.rmSync(NodePath.join(badBase, "current"), { force: true });
    const missing = zone(dir, 'current_release "$1"', badBase);
    NodeAssert.equal(missing.code, 1, "missing current");
    NodeAssert.match(missing.err, /no release in /u);
  },
);

NodeTest.test(
  "walls enables workflows in settings.json for the team harness and disables them for every other harness",
  (t) => {
    const dir = folder(t);
    const settingsPath = NodePath.join(dir, "settings.json");
    NodeFS.writeFileSync(
      settingsPath,
      JSON.stringify({
        projectSettingsOverrides: { "/p": { continueThreadsAfterServerUpdate: true, theme: "x" } },
      }),
    );
    const run = (harness) => {
      const said = zone(
        dir,
        'zone_settings "$1" /etc/invz-inv2t/baseline-agent.sh "$2"',
        settingsPath,
        harness,
      );
      NodeAssert.equal(said.code, 0, said.err);
      return JSON.parse(NodeFS.readFileSync(settingsPath, "utf8"));
    };
    const team = run("team");
    NodeAssert.equal(team.defaultRuntimeMode, "full-access");
    NodeAssert.equal(team.continueThreadsAfterServerUpdate, false);
    NodeAssert.equal(team.workflowsEnabled, true);
    NodeAssert.deepEqual(team.projectSettingsOverrides, { "/p": { theme: "x" } });
    NodeAssert.equal(
      team.providerInstances["invincible-baseline"].config.commandPath,
      "/etc/invz-inv2t/baseline-agent.sh",
    );
    for (const other of ["wrangler", "invincible-agent", "claude-code", "opencode"]) {
      const written = run(other);
      NodeAssert.equal(written.workflowsEnabled, false, other);
    }
  },
);

NodeTest.test(
  "fresh-trial.sh runs run.mjs as the invz-baseline unit that bound task units require, keeping flock, env and exit code",
  {
    skip: NodeFS.existsSync("/var/lib/invz-baseline/zone-aside")
      ? "a live team batch holds zone-aside on this host"
      : false,
  },
  (t) => {
    const dir = folder(t);
    const bin = NodePath.join(dir, "bin");
    const nodeHome = NodePath.join(dir, "node");
    const log = NodePath.join(dir, "calls.log");
    NodeFS.mkdirSync(bin, { recursive: true });
    NodeFS.mkdirSync(NodePath.join(nodeHome, "bin"), { recursive: true });
    const putBin = (file, body) =>
      NodeFS.writeFileSync(file, `#!/bin/sh\n${body}`, { mode: 0o755 });
    putBin(NodePath.join(bin, "id"), "echo 0\n");
    putBin(NodePath.join(bin, "pgrep"), "exit 1\n");
    putBin(NodePath.join(bin, "readlink"), `echo "${nodeHome}"\n`);
    putBin(
      NodePath.join(bin, "systemctl"),
      'if [ "$1" = is-active ] && [ "$2" = --quiet ] && [ "$3" = invz-inv2t.service ]; then exit 0; fi\n' +
        'if [ "$1" = is-active ] && [ "$2" = invz-baseline.service ]; then echo "${RUNNER_STATE:-inactive}"; [ "${RUNNER_STATE:-inactive}" = active ]; exit $?; fi\n' +
        "exit 1\n",
    );
    putBin(NodePath.join(bin, "grep"), "exit 0\n");
    putBin(NodePath.join(bin, "install"), 'echo "install $*" >> "$LOG"\n');
    putBin(
      NodePath.join(bin, "systemd-run"),
      'echo "systemd-run $*" >> "$LOG"\n' +
        "while [ $# -gt 0 ]; do\n" +
        '  case "$1" in\n' +
        "    --) shift; break ;;\n" +
        '    -E) export "$2"; shift 2 ;;\n' +
        "    -*) shift ;;\n" +
        "    *) break ;;\n" +
        "  esac\n" +
        "done\n" +
        'exec "$@"\n',
    );
    putBin(
      NodePath.join(bin, "flock"),
      'echo "flock $*" >> "$LOG"\n' +
        "while [ $# -gt 0 ]; do\n" +
        '  case "$1" in\n' +
        "    -w) shift 2 ;;\n" +
        "    -*) shift ;;\n" +
        "    *) shift; break ;;\n" +
        "  esac\n" +
        "done\n" +
        'exec "$@"\n',
    );
    putBin(
      NodePath.join(nodeHome, "bin/node"),
      'echo "node HOME=$HOME BASELINE_WORK=$BASELINE_WORK $*" >> "$LOG"\nexit "${TRIAL_EXIT:-0}"\n',
    );
    // The unit name taskUnit(..., { bound: true }) binds to must match what fresh-trial.sh starts.
    const boundProp = taskUnit("invz-baseline-reach-1", [], {
      cwd: "/",
      env: {},
      argv: ["true"],
    }).find((arg) => arg.startsWith("BindsTo="));
    NodeAssert.equal(boundProp, "BindsTo=invz-baseline.service");
    const runnerUnit = boundProp.slice("BindsTo=".length).replace(/\.service$/u, "");
    const runTrial = (extraEnv = {}) => {
      NodeFS.rmSync(log, { force: true });
      const said = NodeChildProcess.spawnSync("bash", [FRESH_TRIAL], {
        cwd: dir,
        encoding: "utf8",
        env: {
          PATH: `${bin}:/usr/bin:/bin`,
          LOG: log,
          HOME: "/home/caller",
          ...extraEnv,
        },
      });
      const calls = NodeFS.existsSync(log)
        ? NodeFS.readFileSync(log, "utf8").trim().split("\n")
        : [];
      return { code: said.status, out: said.stdout, err: said.stderr, calls };
    };
    const ok = runTrial({ TRIAL_EXIT: "0" });
    NodeAssert.equal(ok.code, 0, ok.err);
    NodeAssert.match(ok.out, /== held: the zone's own data is back/u);
    const sdLine = ok.calls.find((line) => line.startsWith("systemd-run "));
    NodeAssert.ok(
      sdLine,
      `fresh-trial.sh must start the runner via systemd-run --unit=${runnerUnit}, got:\n${ok.calls.join("\n")}`,
    );
    for (const flag of [
      `--unit=${runnerUnit}`,
      "--wait",
      "--pipe",
      "--collect",
      "--quiet",
      "-E HOME=/root",
      "-E BASELINE_WORK=/var/lib/invz-baseline",
    ]) {
      NodeAssert.ok(sdLine.includes(` ${flag} `), `systemd-run lacks ${flag}: ${sdLine}`);
    }
    const flockLine = ok.calls.find((line) => line.startsWith("flock "));
    NodeAssert.ok(
      flockLine?.startsWith("flock -o -w 60 /run/invz-baseline.lock "),
      `flock line: ${flockLine}`,
    );
    const nodeLine = ok.calls.find((line) => line.startsWith("node "));
    NodeAssert.match(
      nodeLine ?? "",
      new RegExp(
        `^node HOME=/root BASELINE_WORK=/var/lib/invz-baseline ${NodePath.join(import.meta.dirname, "run.mjs").replaceAll(".", "\\.")} fresh-trial /var/lib/invz-baseline/fresh-trial/\\d{8}T\\d{6}Z$`,
        "u",
      ),
    );
    // Non-zero exit from run.mjs propagates through systemd-run --wait and fails fresh-trial.sh.
    const failed = runTrial({ TRIAL_EXIT: "1" });
    NodeAssert.equal(failed.code, 1);
    NodeAssert.match(failed.err, /== the trial didn't hold/u);
    NodeAssert.ok(failed.calls.some((line) => line.startsWith("systemd-run ")));
    // An already-active invz-baseline.service is refused before making $OUT or invoking systemd-run.
    const busy = runTrial({ RUNNER_STATE: "active" });
    NodeAssert.equal(busy.code, 1);
    NodeAssert.match(busy.err, /invz-baseline\.service is already running/u);
    NodeAssert.deepEqual(busy.calls, []);
  },
);

// A team or rival batch is priced by the metering proxy: its folder names the meter's commit, a batch never runs on a
// meter it can't name, and a batch goes on only on the meter it began on (a reinstall between two UTC days changes it).
NodeTest.test("a batch records the meter it ran on, and goes on only on that one", (t) => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "baseline-meter-"));
  t.after(() => NodeFS.rmSync(dir, { recursive: true, force: true }));
  const a = "cd784591eecc84dfe9ce6ce176f8f7aec2331b30";
  const b = "678e717228aa0000000000000000000000000000";
  const file = NodePath.join(dir, "COMMIT");
  const commit = () => zone(dir, 'METER_COMMIT_FILE="$1"; meter_commit', file);
  // Missing, unreadable or not a commit: refused, nothing printed for a batch to record.
  const missing = commit();
  NodeAssert.equal(missing.code, 1);
  NodeAssert.match(
    missing.err,
    /the meter's commit can't be read \(.*COMMIT\): no batch runs on a meter it can't name/u,
  );
  NodeAssert.equal(missing.out, "");
  NodeFS.writeFileSync(file, "main\n");
  NodeAssert.match(commit().err, /the meter's commit isn't one \(.*COMMIT: 'main'\)/u);
  NodeFS.writeFileSync(file, "");
  NodeAssert.equal(commit().code, 1);
  if (process.getuid?.() !== 0) {
    NodeFS.writeFileSync(file, `${a}\n`, { mode: 0o000 });
    NodeFS.chmodSync(file, 0o000);
    NodeAssert.match(commit().err, /the meter's commit can't be read/u);
    NodeFS.chmodSync(file, 0o644);
  }
  NodeFS.writeFileSync(file, `${a}\n`);
  NodeAssert.deepEqual(commit(), { code: 0, out: `${a}\n`, err: "" });

  // The folder's meta names it, for the batches the meter prices.
  const meta = (harness: string, meter: string) => {
    const out = NodePath.join(dir, `meta-${harness}.json`);
    const wrote = zone(
      dir,
      'batch_meta "$@"',
      out,
      "f".repeat(40),
      "refused",
      harness,
      "5",
      meter,
      "0.3.0",
    );
    NodeAssert.equal(wrote.code, 0, wrote.err);
    return JSON.parse(NodeFS.readFileSync(out, "utf8"));
  };
  for (const harness of ["team", "claude-code", "opencode"])
    NodeAssert.equal(meta(harness, a).meter, a, harness);
  NodeAssert.equal(
    "meter" in meta("wrangler", ""),
    false,
    "a batch the meter doesn't price names none",
  );

  // A resume on another meter, or from a folder that names none, is refused by name.
  const resume = (meter: string) =>
    zone(dir, 'same_meter "$@"', NodePath.join(dir, "meta-team.json"), meter);
  NodeAssert.equal(resume(a).code, 0);
  const moved = resume(b);
  NodeAssert.equal(moved.code, 1);
  NodeAssert.match(
    moved.err,
    new RegExp(
      `^this batch began on meter ${a}; the meter is now ${b}: a new run's folder for this one$`,
      "mu",
    ),
  );
  const none = zone(dir, 'same_meter "$@"', NodePath.join(dir, "meta-wrangler.json"), a);
  NodeAssert.match(none.err, /^this batch began on meter \(none recorded\); the meter is now /mu);

  // run() asks for the meter's commit before anything changes, for the batches it prices, and checks a resume with it.
  const text = NodeFS.readFileSync(ZONE, "utf8");
  const body = text.slice(text.indexOf("\nrun() {"), text.indexOf("\nteardown() {"));
  const ask = body.indexOf("team | claude-code | opencode) meter=$(meter_commit) || exit 1 ;;");
  NodeAssert.ok(ask > 0 && ask < body.indexOf("vm_off || exit 1"), "asked first");
  NodeAssert.ok(body.includes('[ -z "$meter" ] || same_meter "$out/meta.json" "$meter" || exit 1'));
  NodeAssert.ok(
    body.includes(
      'batch_meta "$out/meta.json" "$commit" "$(cat "$WORK/egress-github" 2> /dev/null || echo unknown)" "$harness" "$version" "$meter" "$agent_version"',
    ),
  );
  NodeAssert.match(text, /^METER_COMMIT_FILE=\/opt\/invmeter\/COMMIT$/mu);
});

// The agent's version is the installed package's, never a fixed label (0.1.0 stayed after invincible-agent moved on).
NodeTest.test("a batch names the agent's version as its install has it", (t) => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "baseline-agent-version-"));
  t.after(() => NodeFS.rmSync(dir, { recursive: true, force: true }));
  const pkg = NodePath.join(dir, "node_modules/invincible-agent");
  NodeFS.mkdirSync(pkg, { recursive: true });
  const version = () => zone(dir, 'agent_version "$1"', dir);
  NodeAssert.match(
    version().err,
    /the agent's version can't be read \(.*node_modules\/invincible-agent\/package\.json\)/u,
  );
  NodeFS.writeFileSync(
    NodePath.join(pkg, "package.json"),
    JSON.stringify({ name: "other", version: "1.0.0" }),
  );
  NodeAssert.equal(version().code, 1, "another package's version isn't the agent's");
  NodeFS.writeFileSync(
    NodePath.join(pkg, "package.json"),
    JSON.stringify({ name: "invincible-agent", version: "latest" }),
  );
  NodeAssert.equal(version().code, 1, "not a version");
  NodeFS.writeFileSync(
    NodePath.join(pkg, "package.json"),
    JSON.stringify({ name: "invincible-agent", version: "0.3.0" }),
  );
  NodeAssert.deepEqual(version(), { code: 0, out: "0.3.0\n", err: "" });
  const out = NodePath.join(dir, "meta.json");
  for (const harness of ["wrangler", "invincible-agent", "team"]) {
    const wrote = zone(
      dir,
      'batch_meta "$@"',
      out,
      "f".repeat(40),
      "refused",
      harness,
      "5",
      "",
      "0.3.0",
    );
    NodeAssert.equal(wrote.code, 0, wrote.err);
    const agent = JSON.parse(NodeFS.readFileSync(out, "utf8")).agent;
    NodeAssert.match(agent, /^invincible-agent at f{40} \(0\.3\.0\)/u, harness);
  }
  const text = NodeFS.readFileSync(ZONE, "utf8");
  NodeAssert.ok(!text.includes("(0.1.0)"), "no fixed version label");
  const body = text.slice(text.indexOf("\nrun() {"), text.indexOf("\nteardown() {"));
  NodeAssert.ok(body.includes('agent_version=$(agent_version "$agent") || exit 1'));
});

// Arms A–C run invincible-agent at the commit TEAM-BENCH pre-registers (the TB2 head-to-head's and SWE-bench's), so IA's
// numbers mean the same across the three: a team batch refuses any other installed agent.
NodeTest.test("a team batch runs only the pinned agent, the one TEAM-BENCH pre-registers", () => {
  const pin = "6a2a2a56407b60ca658852f71545728c0f148fcb";
  const text = NodeFS.readFileSync(ZONE, "utf8");
  NodeAssert.match(text, new RegExp(`^TEAM_AGENT=${pin}$`, "mu"));
  const bench = NodeFS.readFileSync(NodePath.join(import.meta.dirname, "TEAM-BENCH.md"), "utf8");
  NodeAssert.ok(bench.includes(`invincible-agent ${pin}`), "TEAM-BENCH names the same commit");
  const check = (harness: string, commit: string) =>
    zone(import.meta.dirname, 'team_agent "$@"', harness, commit);
  NodeAssert.equal(check("team", pin).code, 0);
  const other = "a0f6450a19812c01bc3eaa931f03b31fb3caebdc";
  const refused = check("team", other);
  NodeAssert.equal(refused.code, 1);
  NodeAssert.match(
    refused.err,
    new RegExp(
      `^a team batch runs invincible-agent ${pin} \\(TEAM-BENCH\\.md, "The arms"\\); the zone has ${other}: zone\\.sh agent ${pin}$`,
      "mu",
    ),
  );
  // Other batches take the agent the zone has.
  for (const harness of ["wrangler", "invincible-agent", "claude-code", "opencode"])
    NodeAssert.equal(check(harness, other).code, 0, harness);
  const body = text.slice(text.indexOf("\nrun() {"), text.indexOf("\nteardown() {"));
  const asked = body.indexOf('team_agent "$harness" "$commit" || exit 1');
  NodeAssert.ok(
    asked > 0 && asked < body.indexOf('rm -rf "$LIB/fork.new"'),
    "checked before anything changes",
  );
});

// Walls records whether it proved the install hidden from the team's tool commands: "none" until a wrapper does it, so a
// held-out batch is refused (run.mjs heldoutHide).
NodeTest.test("walls records the install's hide, none until a wrapper proves it", () => {
  NodeAssert.deepEqual(zone(import.meta.dirname, "hide_state"), {
    code: 0,
    out: "none\n",
    err: "",
  });
  const text = NodeFS.readFileSync(ZONE, "utf8");
  const state = text.slice(
    text.indexOf("\nwalls_state() {"),
    text.indexOf("\n}\n", text.indexOf("\nwalls_state() {")),
  );
  NodeAssert.match(state, /\\nhide %s\\n/u);
  NodeAssert.match(state, /"\$\(hide_state\)"/u);
});

// The hide (fork/baseline/hide/): a team arm's tool commands run under a Landlock ruleset that hides the installed agent and
// its cache, and walls records it only where its in-unit check says HIDDEN (TEAM-BENCH.md, "What is counted").
NodeTest.test(
  "the hide's helper refuses a link on the way, a relative or missing folder, and runs nothing unhidden",
  (t) => {
    const helper = NodePath.join(import.meta.dirname, "hide/landlock.py");
    const dir = NodeFS.realpathSync(
      NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "baseline-hide-")),
    );
    t.after(() => NodeFS.rmSync(dir, { recursive: true, force: true }));
    const agents = NodePath.join(dir, "home/.local/lib/agents");
    const cache = NodePath.join(dir, "home/.cache/invincible-agent");
    NodeFS.mkdirSync(agents, { recursive: true });
    NodeFS.mkdirSync(cache, { recursive: true });
    NodeFS.symlinkSync(NodePath.join(dir, "home/.local"), NodePath.join(dir, "linked"));
    const marker = NodePath.join(dir, "ran");
    const run = (...args: string[]) =>
      NodeChildProcess.spawnSync("python3", ["-I", helper, ...args], { encoding: "utf8" });
    const cases: [string[], RegExp][] = [
      [[NodePath.join(dir, "linked/lib/agents"), cache], /is a link, on the way to /u],
      [["home/.local/lib/agents", cache], /home\/\.local\/lib\/agents isn't absolute/u],
      [[agents, NodePath.join(dir, "missing")], /missing isn't a folder/u],
    ];
    for (const [hidden, why] of cases) {
      const said = run(...hidden, "touch", marker);
      NodeAssert.equal(said.status, 1, said.stderr);
      NodeAssert.match(said.stderr, /^landlock: refused: /u);
      NodeAssert.match(said.stderr, why);
      NodeAssert.ok(!NodeFS.existsSync(marker), "the command never ran");
    }
    NodeAssert.match(run(agents).stderr, /landlock\.py <hidden> <hidden> <command>/u);
    // Every right, stated: nothing of the install can be read, changed, removed or run from a tool command.
    NodeAssert.match(
      NodeFS.readFileSync(helper, "utf8"),
      /handles every file system right the kernel.s Landlock ABI has/u,
    );
  },
);

NodeTest.test(
  "walls records the hide only from a check that says HIDDEN, and removes the wrappers otherwise",
  (t) => {
    const verdict = (said: string) =>
      zone(import.meta.dirname, 'hide_verdict "$1"', said).out.trim();
    NodeAssert.equal(
      verdict("  control: read the dist\n  verdict: HIDDEN\nlandlock: HIDDEN\nrefusal: REFUSES"),
      "landlock+refusal",
    );
    // Both walls, or none: the shell's alone, or the file tools' alone, isn't the hide.
    for (const said of [
      "landlock: HIDDEN",
      "landlock: HIDDEN\nrefusal: NOT IN PLACE (the launcher doesn't start IA behind it)",
      "landlock: INCOMPLETE (a control failed; it said HIDDEN)\nrefusal: REFUSES",
      "refusal: REFUSES",
      "landlock: HIDDEN\nrefusal: REFUSES\nrefusal: NOT IN PLACE (its self-test said: x)",
      "landlock: INCOMPLETE (a control failed; it said HIDDEN)",
      "landlock: INCOMPLETE (the check printed no verdict)",
      "landlock: NOT HIDDEN",
      "landlock: NOT HIDDEN (a copy of the install elsewhere in ~)",
      "landlock: BREAKS WHAT TOOLS NEED",
      "landlock: HIDDEN\nlandlock: INCOMPLETE (the wrapper didn't run through)",
      "landlock: HIDDEN (but)",
      "  verdict: HIDDEN",
      "",
    ])
      NodeAssert.equal(verdict(said), "none", JSON.stringify(said));
    // What walls' record reads: its file's word, landlock+refusal alone counting.
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "baseline-hide-state-"));
    t.after(() => NodeFS.rmSync(dir, { recursive: true, force: true }));
    const state = NodePath.join(dir, "hide.state");
    const read = () => zone(dir, 'HIDE_STATE="$1"; hide_state', state).out.trim();
    NodeAssert.equal(read(), "none", "no file");
    for (const [word, want] of [
      ["landlock+refusal\n", "landlock+refusal"],
      ["landlock\n", "none"],
      ["proven\n", "none"],
      ["landlock+refusal now\n", "none"],
      ["", "none"],
    ]) {
      NodeFS.writeFileSync(state, word);
      NodeAssert.equal(read(), want, JSON.stringify(word));
    }
    // A wrapper: the real command under the helper, the hidden folders named.
    const tool = zone(import.meta.dirname, "render_tool rg /usr/bin/rg").out;
    NodeAssert.match(
      tool,
      /^exec \/usr\/bin\/python3 -I \/etc\/invz-inv2t\/baseline-hide\/landlock\.py \/opt\/invz-inv2t\/hidden\/agents \/opt\/invz-inv2t\/hidden\/cache \/usr\/bin\/rg "\$@"$/mu,
    );
    // The team's launcher puts the wrappers first; walls checks before it writes its record, and keeps them only on HIDDEN.
    const launcher = NodeFS.readFileSync(
      NodePath.join(import.meta.dirname, "agent-team.sh"),
      "utf8",
    );
    NodeAssert.match(launcher, /^export PATH="\/etc\/invz-@ZONE@\/baseline-hide:\$PATH"$/mu);
    const text = NodeFS.readFileSync(ZONE, "utf8");
    const walls = text.slice(
      text.indexOf("\nwalls() {"),
      text.indexOf("\n}\n", text.indexOf("\nwalls() {")),
    );
    const checked = walls.indexOf('said=$(bash "$HERE/hide/check.sh"');
    NodeAssert.ok(
      checked > 0 && checked < walls.indexOf('walls_state "$commit"'),
      "checked before the record",
    );
    NodeAssert.ok(walls.includes('[ "$verdict" = landlock+refusal ] || rm -rf "$HIDE_DIR"'));
    NodeAssert.match(text, /^HIDE_DIR=\$ZONE_ETC\/baseline-hide$/mu);
    const check = NodeFS.readFileSync(NodePath.join(import.meta.dirname, "hide/check.sh"), "utf8");
    NodeAssert.match(check, /landlock: INCOMPLETE \(the check printed no verdict\)/u);
  },
);

// IA's file tools (read, grep's fallback, glob) refuse a path outside the copy unless the client allows it, and the zone's
// server allows every read: the team's IA runs behind a relay that refuses those requests before they reach it.
NodeTest.test(
  "the relay refuses IA's requests outside the copy itself, and passes everything else",
  async () => {
    const relayFile = NodePath.join(import.meta.dirname, "hide/acp-outside.mjs");
    const { isOutsideRequest, refusal } = await import(relayFile);
    // IA's own request at 6a2a2a5 (src/tools/paths.ts checkAccess, src/acp.ts gate), for a read and for a write.
    const outside = (title: string) => ({
      jsonrpc: "2.0",
      id: 7,
      method: "session/request_permission",
      params: {
        sessionId: "s",
        toolCall: {
          toolCallId: "t",
          title,
          kind: "read",
          status: "pending",
          rawInput: { path: "/x" },
        },
        options: [
          { optionId: "allow_once", name: "Allow", kind: "allow_once" },
          {
            optionId: "allow_always",
            name: "Always allow outside the folder",
            kind: "allow_always",
          },
          { optionId: "reject_once", name: "Reject", kind: "reject_once" },
        ],
      },
    });
    NodeAssert.equal(
      isOutsideRequest(
        outside("Read /home/invz-inv2t/.local/lib/agents/x, outside the working directory"),
      ),
      true,
    );
    NodeAssert.equal(
      isOutsideRequest(outside("Write /tmp/x, outside the working directory")),
      true,
    );
    // The path in IA's title is the model's (IA writes "<Read|Write> <abs path>, outside the working directory"), so nothing
    // in it may let an outside request through: IA's suffix stays last, and its "always" option stays with the request.
    for (const path of [
      "/home/u/a\nb",
      "/home/u/x, outside the working directory/y, outside the working directory",
      "/home/u/x, outside the working directory\n",
      "/home/u/x \t",
      "/home/u/x y",
      "/home/u/x, inside the working directory",
      "",
    ]) {
      const request = outside(`Read ${path}, outside the working directory`);
      NodeAssert.equal(isOutsideRequest(request), true, JSON.stringify(path));
      // As the relay reads it: one JSON line, whatever the path holds.
      NodeAssert.equal(
        isOutsideRequest(JSON.parse(JSON.stringify(request))),
        true,
        JSON.stringify(path),
      );
      // Either mark alone is enough: the title's suffix, or IA's "always" option.
      const titleAlone = { ...request, params: { ...request.params, options: [] } };
      NodeAssert.equal(isOutsideRequest(titleAlone), true, `title alone: ${JSON.stringify(path)}`);
      const optionAlone = {
        ...request,
        params: {
          ...request.params,
          toolCall: { ...request.params.toolCall, title: `Read ${path}` },
        },
      };
      NodeAssert.equal(
        isOutsideRequest(optionAlone),
        true,
        `option alone: ${JSON.stringify(path)}`,
      );
    }
    // A command whose text holds the phrase is refused too: the safe direction.
    NodeAssert.equal(
      isOutsideRequest({
        jsonrpc: "2.0",
        id: 10,
        method: "session/request_permission",
        params: {
          toolCall: { title: "Run echo 'x, outside the working directory'" },
          options: [{ optionId: "allow_once", name: "Allow", kind: "allow_once" }],
        },
      }),
      true,
    );
    const command = {
      jsonrpc: "2.0",
      id: 8,
      method: "session/request_permission",
      params: {
        toolCall: { title: "Run rm -rf build" },
        options: [{ optionId: "allow_always", name: "Allow all commands", kind: "allow_always" }],
      },
    };
    for (const other of [
      command,
      { jsonrpc: "2.0", id: 9, method: "session/prompt", params: {} },
      null,
      "x",
    ])
      NodeAssert.equal(isOutsideRequest(other), false, JSON.stringify(other));
    NodeAssert.deepEqual(refusal(outside("x, outside the working directory")), {
      jsonrpc: "2.0",
      id: 7,
      result: { outcome: { outcome: "selected", optionId: "reject_once" } },
    });
    // Its own check, as walls runs it in the zone's confinement.
    const test = NodeChildProcess.spawnSync(process.execPath, [relayFile, "--self-test"], {
      encoding: "utf8",
    });
    NodeAssert.equal(test.status, 0, test.stderr);
    NodeAssert.equal(test.stdout, "acp-outside: refuses\n");
    // As the launcher runs it: a stand-in agent asks outside once and prints a line of its own; the request never comes
    // out, the agent is answered reject_once, and its other line comes out whole.
    const agent = `
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (line) => process.stdout.write(JSON.stringify({ answered: JSON.parse(line).result.outcome.optionId }) + "\\n", () => process.exit(0)));
    process.stdout.write(${JSON.stringify(JSON.stringify(outside("Read /y, outside the working directory")))} + "\\n");
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { kept: true } }) + "\\n");
  `;
    // The server's side stays open, as it does for a session; the relay ends when the agent does.
    const child = NodeChildProcess.spawn(
      process.execPath,
      [relayFile, process.execPath, "-e", agent],
      {
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    const status = await new Promise((resolve) => child.on("close", resolve));
    child.stdin.destroy();
    const ran = { status, stdout, stderr };
    NodeAssert.equal(ran.status, 0, ran.stderr);
    const out = ran.stdout
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    NodeAssert.ok(
      !out.some((message) => message.method === "session/request_permission"),
      ran.stdout,
    );
    NodeAssert.ok(
      out.some((message) => message.answered === "reject_once"),
      ran.stdout,
    );
    NodeAssert.ok(
      out.some((message) => message.params?.kept === true),
      ran.stdout,
    );
    NodeAssert.match(ran.stderr, /^acp-outside: refused "\/x"$/mu);
    // The launcher starts IA behind it where walls installed it.
    const launcher = NodeFS.readFileSync(
      NodePath.join(import.meta.dirname, "agent-team.sh"),
      "utf8",
    );
    NodeAssert.match(launcher, /^relay=\/etc\/invz-@ZONE@\/baseline-hide\/acp-outside\.mjs$/mu);
    NodeAssert.match(
      launcher,
      /^if \[ -f "\$relay" \]; then set -- "\$node" "\$relay" "\$node"; else set -- "\$node"; fi$/mu,
    );
    NodeAssert.match(
      launcher,
      /^exec "\$@" "@AGENT@\/node_modules\/invincible-agent\/dist\/cli\.js" acp \\$/mu,
    );
  },
);

// The hide handles every file system right the kernel's Landlock has, not reads alone: an arm can't write, truncate,
// remove or run the installed agent's files, which later parts would load.
NodeTest.test(
  "the hide's helper handles every file system right of the kernel's Landlock ABI",
  () => {
    const helper = NodePath.join(import.meta.dirname, "hide/landlock.py");
    const rights = (abi: number) =>
      NodeChildProcess.spawnSync("python3", ["-I", helper, "--rights", String(abi)], {
        encoding: "utf8",
      });
    const expected: Record<number, string> = {
      1: "handled 0x1fff folder 0x1fff file 0x7",
      2: "handled 0x3fff folder 0x3fff file 0x7",
      3: "handled 0x7fff folder 0x7fff file 0x4007",
      4: "handled 0x7fff folder 0x7fff file 0x4007",
      5: "handled 0xffff folder 0xffff file 0xc007",
    };
    for (const [abi, line] of Object.entries(expected)) {
      const said = rights(Number(abi));
      NodeAssert.equal(said.status, 0, said.stderr);
      NodeAssert.equal(said.stdout.trim(), line, `ABI ${abi}`);
    }
  },
);

// Landlock covers a folder's whole tree, so no folder on the way to the hidden pair can be granted anything: the pair sits
// off the zone's home (zone.sh's HIDE_AGENTS, HIDE_CACHE), and what tools write in a home still works under the hide.
NodeTest.test(
  "under the hide a tool command still makes, renames and removes files in the zone's home",
  NodeChildProcess.spawnSync("uname", [], { encoding: "utf8" }).stdout.trim() === "Linux"
    ? {}
    : { skip: "Landlock: Linux alone" },
  (t) => {
    const root = NodeFS.realpathSync(
      NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "baseline-hide-home-")),
    );
    t.after(() => NodeFS.rmSync(root, { recursive: true, force: true }));
    const home = NodePath.join(root, "home/invz-t");
    // zone.sh's own lines, the zone's home and base moved under the test's folder.
    const where = NodeChildProcess.spawnSync(
      "bash",
      [
        "-c",
        `ZONE_USER=invz-t ZONE_BASE='${root}/opt/invz-t' ZONE_ETC='${root}/etc'\n` +
          NodeFS.readFileSync(ZONE, "utf8")
            .split("\n")
            .filter((line) => /^(?:HIDDEN|HIDE_AGENTS|HIDE_CACHE)=/u.test(line))
            .join("\n")
            .replaceAll("/home/$ZONE_USER", `${root}/home/$ZONE_USER`) +
          '\nprintf "%s\\n" "$HIDE_AGENTS" "$HIDE_CACHE"',
      ],
      { encoding: "utf8" },
    );
    const [agents, cache] = where.stdout.trim().split("\n");
    NodeAssert.ok(agents && cache, where.stderr);
    for (const folder of [home, agents!, cache!]) NodeFS.mkdirSync(folder, { recursive: true });
    NodeFS.writeFileSync(NodePath.join(agents!, "COMMIT"), "installed\n");
    const probes = [
      'touch "$HOME/.probe" && rm "$HOME/.probe"',
      "git config --global probe.key 1 && git config --global --unset probe.key",
      'mkdir -p "$HOME/.cache/probe-tool" && echo x > "$HOME/.cache/probe-tool/f"',
      'mkdir -p "$HOME/.local/lib/probe-tool" && echo x > "$HOME/.local/lib/probe-tool/f"',
      `! cat '${agents}/COMMIT' 2> /dev/null`,
    ];
    for (const probe of probes) {
      const said = NodeChildProcess.spawnSync(
        "python3",
        [
          "-I",
          NodePath.join(import.meta.dirname, "hide/landlock.py"),
          agents!,
          cache!,
          "sh",
          "-c",
          probe,
        ],
        { cwd: home, encoding: "utf8", env: { PATH: process.env.PATH, HOME: home } },
      );
      NodeAssert.equal(said.status, 0, `${probe}: ${said.stderr}`);
    }
  },
);

// The hide's in-unit check asks what the review found it didn't: the cache read by a file in it (an empty cache passed),
// writes and removals refused, copies of the install anywhere a tool command can write (the server's own /tmp among
// them) by their bytes, and whether IA, its checks and its launcher still take the wrappers.
NodeTest.test(
  "the hide's check probes writes, removals, a real file in the cache, copies by bytes, and IA's own path to the wrappers",
  () => {
    const check = NodeFS.readFileSync(NodePath.join(import.meta.dirname, "hide/check.sh"), "utf8");
    for (const [what, pattern] of [
      ["the cache, readable or not", /hidden "ls IA's cache" 'ls "\$cache"'/u],
      ["a file in the cache", /hidden "read a file in IA's cache" 'cat "\$cache\/\.hide-canary"'/u],
      [
        "a file made in the agents folder",
        /hidden "make a file in the agents folder" 'touch "\$agents\/\.hide-probe"'/u,
      ],
      ["the dist opened for writing", /hidden "open the dist for writing" ': >> "\$dist"'/u],
      [
        "a file of the install removed",
        /hidden "remove a file of the install" 'rm "\$agents\/\.hide-canary"'/u,
      ],
      ["a file made and removed in the home", /needed "make and remove a file in ~"/u],
      ["git's lock and rename in the home", /git config --global hide\.probe 1/u],
      ["a new tool's cache", /needed "a new folder in ~\/\.cache, written"/u],
      ["a new tool's library", /needed "a new folder in ~\/\.local\/lib, written"/u],
      ["copies by their bytes", /sha256sum/u],
      ["the server's own /tmp", /\/proc\/\$server\/root\/tmp/u],
      ["the wrapper answers IA's shell probe", /"\$hide\/bash" -c 'echo \$BASH_VERSION'/u],
      ["IA tries bash from the PATH first", /'"bash", "\/bin\/bash"'/u],
      ["IA takes rg from the PATH", /'spawnSync\("rg"'/u],
      ["the server runs checks under the hide", /INVAPP_CHECK_SHELL=\$hide\/bash/u],
      [
        "the zone's release takes the check shell",
        /grep -qs "INVAPP_CHECK_SHELL" "\$release\/fork\/workflows\/lib\/run-checks\.mjs"/u,
      ],
    ] as const)
      NodeAssert.match(check, pattern, what);
  },
);
