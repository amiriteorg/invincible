// Run: node --test fork/ultra/runner.test.ts
// Ultra's CI runner takes only main of amiriteorg/invincible (a push, a schedule or a dispatch, of a workflow as main has it,
// of a commit on main), and only while its egress rule holds (fork/ultra/runner/job-started.sh). A local repository stands
// in for GitHub's, and stub ss and timeout for the machine's.
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

const HOOK = NodePath.join(import.meta.dirname, "runner/job-started.sh");
const REPO = "amiriteorg/invincible";
const WORKFLOW = `${REPO}/.github/workflows/ultra.yml`;

const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "inv-ultra-runner-"));
NodeTest.after(() => NodeFS.rmSync(home, { recursive: true, force: true }));
const origin = NodePath.join(home, "origin");
const stubs = NodePath.join(home, "bin");
const gitEnv = {
  PATH: "/usr/bin:/bin",
  HOME: home,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "test",
  GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "test",
  GIT_COMMITTER_EMAIL: "test@example.invalid",
};
function git(...args: string[]) {
  return NodeChildProcess.execFileSync("git", ["-C", origin, ...args], {
    encoding: "utf8",
    env: gitEnv,
  }).trim();
}
NodeFS.mkdirSync(origin);
git("init", "-q", "-b", "main");
git("commit", "-q", "--allow-empty", "-m", "on main");
const ON_MAIN = git("rev-parse", "HEAD");
git("switch", "-q", "-c", "side");
git("commit", "-q", "--allow-empty", "-m", "on a branch");
const OFF_MAIN = git("rev-parse", "HEAD");

// ss lists what LISTENING says; timeout stands for the hook's one probe, and answers when ANSWERS says so: no test leans on
// this machine's own network or walls.
NodeFS.mkdirSync(stubs);
NodeFS.writeFileSync(
  NodePath.join(stubs, "ss"),
  '#!/bin/bash\n[ -z "${LISTENING:-}" ] || echo "LISTEN 0 4096 $LISTENING 0.0.0.0:*"\n',
  { mode: 0o755 },
);
NodeFS.writeFileSync(NodePath.join(stubs, "timeout"), '#!/bin/bash\n[ "${ANSWERS:-}" = 1 ]\n', {
  mode: 0o755,
});

function hook(
  repository: string,
  event: string,
  ref: string,
  workflowRef: string,
  sha: string = ON_MAIN,
  options: { from?: string; listening?: string; answers?: boolean } = {},
) {
  return NodeChildProcess.spawnSync("bash", [HOOK], {
    encoding: "utf8",
    env: {
      ...gitEnv,
      PATH: `${stubs}:/usr/bin:/bin`,
      LISTENING: options.listening ?? "",
      ANSWERS: options.answers ? "1" : "",
      // GitHub's repository, read from the local one.
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: `url.file://${options.from ?? origin}.insteadOf`,
      GIT_CONFIG_VALUE_0: `https://github.com/${REPO}`,
      GITHUB_REPOSITORY: repository,
      GITHUB_EVENT_NAME: event,
      GITHUB_REF: ref,
      GITHUB_WORKFLOW_REF: workflowRef,
      GITHUB_SHA: sha,
    },
  });
}

const MAIN = `${WORKFLOW}@refs/heads/main`;
for (const event of ["push", "schedule", "workflow_dispatch"])
  NodeTest.test(`a ${event} of a commit on main is taken`, () => {
    const run = hook(REPO, event, "refs/heads/main", MAIN);
    NodeAssert.equal(run.status, 0, run.stderr);
    NodeAssert.match(run.stdout, /on main of amiriteorg\/invincible/);
  });

for (const [why, args, said] of [
  [
    "a pull request",
    [REPO, "pull_request", "refs/pull/5/merge", `${WORKFLOW}@refs/pull/5/merge`],
    /event pull_request/,
  ],
  [
    "a pull_request_target",
    [REPO, "pull_request_target", "refs/heads/main", MAIN],
    /event pull_request_target/,
  ],
  [
    "a push to a branch",
    [REPO, "push", "refs/heads/side", `${WORKFLOW}@refs/heads/side`],
    /ref refs\/heads\/side/,
  ],
  ["a tag", [REPO, "push", "refs/tags/v1.0.0", `${WORKFLOW}@refs/tags/v1.0.0`], /ref refs\/tags/],
  [
    "a dispatch on a branch",
    [REPO, "workflow_dispatch", "refs/heads/side", `${WORKFLOW}@refs/heads/side`],
    /ref/,
  ],
  [
    "main running a branch's workflow",
    [REPO, "push", "refs/heads/main", `${WORKFLOW}@refs/heads/side`],
    /workflow/,
  ],
  [
    "another repository",
    [
      "someone/invincible",
      "push",
      "refs/heads/main",
      `someone/invincible/.github/workflows/ultra.yml@refs/heads/main`,
    ],
    /repository/,
  ],
  ["nothing said", ["", "", "", ""], /repository/],
  [
    "a commit that isn't on main",
    [REPO, "push", "refs/heads/main", MAIN, OFF_MAIN],
    /isn't on main/,
  ],
  [
    "a commit that isn't named in full",
    [REPO, "push", "refs/heads/main", MAIN, ON_MAIN.slice(0, 12)],
    /commit/,
  ],
] as const)
  NodeTest.test(`${why} is refused`, () => {
    const run = hook(...(args as unknown as [string, string, string, string, string?]));
    NodeAssert.equal(run.status, 1);
    NodeAssert.match(run.stderr, /invincible-ultra: refused/);
    NodeAssert.match(run.stderr, said);
  });

NodeTest.test("a main that can't be read refuses the job", () => {
  const run = hook(REPO, "push", "refs/heads/main", MAIN, ON_MAIN, {
    from: NodePath.join(home, "missing"),
  });
  NodeAssert.equal(run.status, 1);
  NodeAssert.match(run.stderr, /main couldn't be fetched/);
});

NodeTest.test(
  "a port below the ephemeral range that answers (the egress rule is gone) refuses the job",
  () => {
    const open = hook(REPO, "push", "refs/heads/main", MAIN, ON_MAIN, {
      listening: "127.0.0.1:7480",
      answers: true,
    });
    NodeAssert.equal(open.status, 1);
    NodeAssert.match(open.stderr, /egress rule doesn't hold: 127\.0\.0\.1:7480 answered/);
    // The same port shut, as the rule makes it: taken.
    const shut = hook(REPO, "push", "refs/heads/main", MAIN, ON_MAIN, {
      listening: "127.0.0.1:7480",
    });
    NodeAssert.equal(shut.status, 0, shut.stderr);
    // Only ports below loopback's ephemeral range are tried: an answering one above it is a job's own.
    const ephemeral = hook(REPO, "push", "refs/heads/main", MAIN, ON_MAIN, {
      listening: "127.0.0.1:40000",
      answers: true,
    });
    NodeAssert.equal(ephemeral.status, 0, ephemeral.stderr);
  },
);

NodeTest.test("the runner's egress rule loads through the guard alone", () => {
  const setup = NodeFS.readFileSync(NodePath.join(import.meta.dirname, "runner/setup.sh"), "utf8");
  NodeAssert.match(
    setup,
    /^ExecStartPre=\+\/usr\/local\/sbin\/invz-nft-load \/etc\/\$U\/egress\.nft$/m,
  );
  // Checked by the staged guard before anything changes (swap.sh's check_staged), and never loaded by hand.
  NodeAssert.match(
    setup,
    /^check_staged \/usr\/local\/sbin\/invz-nft-load "\/etc\/\$U\/egress\.nft" \/etc\/sudoers\.d\/invci$/m,
  );
  const swap = NodeFS.readFileSync(NodePath.join(import.meta.dirname, "runner/swap.sh"), "utf8");
  NodeAssert.match(swap, /^ {2}bash "\$guard" --validate "\$nft" > \/dev\/null \|\| /m);
  for (const text of [setup, swap]) NodeAssert.doesNotMatch(text, /nft (-f|--file)/);
});

// A release's build folder is a whole install (5 GB on 6 Dec), and every deploy left its own behind.
NodeTest.test("the deploy removes its build's folder, as its user, once the release is in", () => {
  const deploy = NodeFS.readFileSync(NodePath.join(import.meta.dirname, "runner/deploy.sh"), "utf8")
    .trimEnd()
    .split("\n");
  NodeAssert.equal(
    deploy.at(-2),
    'cat "$LIB/zone.sh" "$LIB/switch.sh" "$LIB/release.sh" | bash -s -- "$NAME" "$SHA"',
  );
  NodeAssert.equal(deploy.at(-1), 'as invrelease rm -rf "/home/invrelease/src/$NAME"');
  NodeAssert.match(deploy.join("\n"), /^set -euo pipefail$/m);
});

NodeTest.test(
  "the runner's unit runs at systemd's default CPU and IO weight and nice, as the machine's others",
  () => {
    const setup = NodeFS.readFileSync(
      NodePath.join(import.meta.dirname, "runner/setup.sh"),
      "utf8",
    );
    const dropIn = setup.slice(setup.indexOf("<< CONF"), setup.indexOf("\nCONF\n"));
    for (const key of ["Nice=", "CPUWeight=", "IOWeight="])
      NodeAssert.ok(!dropIn.includes(key), key);
  },
);

const ULTRA_DIR = import.meta.dirname;
const TREE = NodePath.join(ULTRA_DIR, "../..");
/** Root's copies as setup.sh installs them from this tree, then changed as asked (null: gone). */
function drift(changes: Record<string, string | null>) {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "inv-drift-"));
  NodeFS.mkdirSync(NodePath.join(root, "etc"), { recursive: true });
  NodeFS.writeFileSync(NodePath.join(root, "etc/invz-deploy.zones"), "inv2a 7490\n");
  const script = NodeFS.readFileSync(NodePath.join(ULTRA_DIR, "runner/drift.sh"), "utf8");
  const listed = /^COPIES="([^"]*)"/m
    .exec(script)![1]!
    .split("\n")
    .map((line) => line.split(" "));
  const copies: Record<string, string | null> = {};
  for (const [copy, file, filled] of listed) {
    const text = NodeFS.readFileSync(NodePath.join(TREE, file!), "utf8");
    copies[copy!.replaceAll("@ZONE@", "inv2a")] =
      filled === undefined ? text : text.replaceAll("@ZONE@", "inv2a").replaceAll("@PORT@", "7490");
  }
  for (const [copy, text] of Object.entries({ ...copies, ...changes })) {
    if (text === null) continue;
    NodeFS.mkdirSync(NodePath.dirname(NodePath.join(root, copy)), { recursive: true });
    NodeFS.writeFileSync(NodePath.join(root, copy), text);
  }
  const summary = NodePath.join(root, "summary.md");
  const ran = NodeChildProcess.spawnSync(
    "bash",
    [NodePath.join(ULTRA_DIR, "runner/drift.sh"), TREE, "inv2a"],
    {
      encoding: "utf8",
      env: { PATH: process.env.PATH, DRIFT_ROOT: root, GITHUB_STEP_SUMMARY: summary },
    },
  );
  const said = NodeFS.existsSync(summary) ? NodeFS.readFileSync(summary, "utf8") : "";
  NodeFS.rmSync(root, { recursive: true, force: true });
  return { ...ran, summary: said };
}

NodeTest.test(
  "each of root's copies in /usr/local/lib/invz the deploy names, a setup installs",
  () => {
    const read = (file: string) => NodeFS.readFileSync(NodePath.join(ULTRA_DIR, file), "utf8");
    const listed = /^COPIES="([^"]*)"/m
      .exec(read("runner/drift.sh"))![1]!
      .split("\n")
      .map((line) => line.split(" ")[0]!)
      .filter((copy) => copy.startsWith("/usr/local/lib/invz/"));
    // setup.sh runs vm/install.sh, which installs each file its FILES names.
    NodeAssert.match(read("setup.sh"), /^bash "\$HERE\/vm\/install\.sh"$/m);
    const installs = [
      ...`${read("setup.sh")}\n${read("runner/setup.sh")}`
        .split("\n")
        .filter((line) => /\binstall -m\b|^(for .*; do )?stage \d{3} /.test(line)),
      /^FILES="([^"]*)"/m.exec(read("vm/install.sh"))![1]!,
    ].join("\n");
    NodeAssert.ok(listed.length > 0);
    for (const copy of listed) NodeAssert.ok(installs.includes(NodePath.basename(copy)), copy);
  },
);

NodeTest.test(
  "the deploy names each of root's copies that isn't the commit's, and never fails for it",
  () => {
    const read = (file: string) => NodeFS.readFileSync(NodePath.join(ULTRA_DIR, file), "utf8");
    // Every copy as this tree has it, the units with the zone's names filled in, but gate.sh changed and release.sh gone.
    const ran = drift({
      "/usr/local/lib/invz/gate.sh": `${read("gate.sh")}# changed by hand\n`,
      "/usr/local/lib/invz/release.sh": null,
    });
    NodeAssert.equal(ran.status, 0, ran.stderr);
    NodeAssert.match(
      ran.stdout,
      /^::warning title=Root's copy drifted::\/usr\/local\/lib\/invz\/gate\.sh isn't fork\/ultra\/gate\.sh as /m,
    );
    NodeAssert.match(
      ran.stdout,
      /^::warning title=Root's copy drifted::\/usr\/local\/lib\/invz\/release\.sh isn't there$/m,
    );
    NodeAssert.equal(ran.stdout.match(/^::warning /gm)?.length, 2);
    NodeAssert.match(ran.stdout, /^root's copies: 32 of 34 as /m);
    NodeAssert.match(
      ran.summary,
      /^- `\/usr\/local\/lib\/invz\/gate\.sh` isn't fork\/ultra\/gate\.sh as /m,
    );
  },
);

NodeTest.test(
  "the deploy names a zone's units that are missing or differ, its backups' too",
  () => {
    const read = (file: string) => NodeFS.readFileSync(NodePath.join(ULTRA_DIR, file), "utf8");
    const ran = drift({
      "/etc/systemd/system/invz-inv2a-health.service": null,
      "/etc/systemd/system/invz-inv2a-agents.timer": null,
      "/etc/systemd/system/invz-inv2a-agents.service": read("invz-agents.service"),
      "/etc/systemd/system/invz-inv2a-backup-drill.timer": null,
      "/etc/systemd/system/invz-inv2a-backup.service": `${read("invz-backup.service")}# by hand\n`,
      "/etc/systemd/system/invz-inv2a-health.timer":
        `${read("invz-health.timer")}# by hand\n`.replaceAll("@ZONE@", "inv2a"),
    });
    NodeAssert.equal(ran.status, 0, ran.stderr);
    const named = [
      ...ran.stdout.matchAll(/^::warning title=Root's copy drifted::(\S+) (.*)$/gm),
    ].map(([, copy, why]) => `${copy} ${why!.replace(/ as .*/, "")}`);
    NodeAssert.deepEqual(named.sort(), [
      "/etc/systemd/system/invz-inv2a-agents.service isn't fork/ultra/invz-agents.service",
      "/etc/systemd/system/invz-inv2a-agents.timer isn't there",
      "/etc/systemd/system/invz-inv2a-backup-drill.timer isn't there",
      "/etc/systemd/system/invz-inv2a-backup.service isn't fork/ultra/invz-backup.service",
      "/etc/systemd/system/invz-inv2a-health.service isn't there",
      "/etc/systemd/system/invz-inv2a-health.timer isn't fork/ultra/invz-health.timer",
    ]);
    NodeAssert.match(ran.stdout, /^root's copies: 28 of 34 as /m);
  },
);

NodeTest.test(
  "the gate builds and tests on the zone's Node, and the deploy compares root's copies first",
  () => {
    const workflow = NodeFS.readFileSync(
      NodePath.join(TREE, ".github/workflows/ultra.yml"),
      "utf8",
    );
    NodeAssert.match(workflow, /\n {4}env:\n {6}INVAPP_ZONE: inv2a\n {4}steps:/);
    NodeAssert.ok(
      workflow.indexOf("runner/drift.sh") <
        workflow.indexOf("run: sudo -n /usr/local/sbin/invz-deploy"),
    );
    for (const [script, node] of [
      ["build.sh", 'NODE_HOME=$(readlink -f "${INVAPP_NODE:-/opt/invz-$ZONE/node}")'],
      ["tests.sh", 'NODE_HOME=$(readlink -f "${INVAPP_NODE:-/opt/invz-$ZONE/node}")'],
    ]) {
      const text = NodeFS.readFileSync(NodePath.join(ULTRA_DIR, script), "utf8");
      NodeAssert.ok(text.includes(node), script);
      NodeAssert.doesNotMatch(text, /\/opt\/invincible-app\/node/, script);
    }
    const deploy = NodeFS.readFileSync(NodePath.join(ULTRA_DIR, "runner/deploy.sh"), "utf8");
    NodeAssert.match(deploy, /GATE_NODE=\$\(as invci cat "\$GATE\/gate-out\/\$SHA\/node-version"/);
    NodeAssert.match(
      deploy,
      /\[ "\$GATE_NODE" = "\$UNIT_NODE" \] \|\|\n {2}\{ echo "no release of \$SHA: its gate ran on Node/,
    );
    NodeAssert.ok(
      deploy.indexOf("GATE_NODE=") < deploy.indexOf('as invrelease env INVAPP_ZONE="$ZONE" bash'),
    );
    NodeAssert.match(deploy, /as invrelease env INVAPP_ZONE="\$ZONE" bash .*build\.sh/);
  },
);

NodeTest.test(
  "a release runs on the Node it was built on: build.sh records it, deploy.sh holds it to the gate's, release.sh to the unit's",
  () => {
    const build = NodeFS.readFileSync(NodePath.join(ULTRA_DIR, "build.sh"), "utf8");
    const deploy = NodeFS.readFileSync(NodePath.join(ULTRA_DIR, "runner/deploy.sh"), "utf8");
    const release = NodeFS.readFileSync(NodePath.join(ULTRA_DIR, "release.sh"), "utf8");
    // Recorded last, of the Node pinned at the start; an earlier build's record goes before anything is installed or built,
    // so a build cut short has none.
    NodeAssert.ok(build.trimEnd().endsWith('\n"$NODE_HOME/bin/node" -v > .fork-node-version'));
    const cleared = build.indexOf("\nrm -f .fork-node-version\n");
    NodeAssert.ok(cleared > build.indexOf('\ncd "$1"\n'));
    NodeAssert.ok(cleared < build.indexOf("pnpm install --frozen-lockfile"));
    // Read as its builder, once it is built and before release.sh runs.
    const read = deploy.indexOf(
      'BUILT_NODE=$(as invrelease cat "/home/invrelease/src/$NAME/.fork-node-version"',
    );
    NodeAssert.ok(read > deploy.indexOf('fork/ultra/build.sh" "/home/invrelease/src/$NAME"'));
    NodeAssert.ok(read < deploy.indexOf('"$LIB/release.sh" | bash -s --'));
    NodeAssert.match(
      deploy,
      /\[ "\$BUILT_NODE" = "\$GATE_NODE" \] \|\|\n {2}\{ echo "no release of \$SHA: it was built on Node /,
    );
    // Of the folder that goes live, made now or kept from an earlier build: a record of another Node, or none, is no release.
    const held = release.indexOf('BUILT=$(cat "$DEST/.fork-node-version"');
    NodeAssert.ok(held > release.indexOf('[ -x "$NODE" ]'));
    NodeAssert.ok(held > release.lastIndexOf('mv -T "$STAGE" "$DEST"'));
    NodeAssert.ok(held < release.indexOf('[ "${3:-}" = --candidate ]'));
    NodeAssert.match(
      release,
      /\[\[ \$BUILT =~ \^v\[0-9\]\+\\\.\[0-9\]\+\\\.\[0-9\]\+\$ \]\] && \[ "\$BUILT" = "\$RUNS" \] \|\|\n {2}\{ echo "no release of \$SHA: it was built on Node /,
    );
    // Pinned once, and first on the PATH: the zone's node link switched while it builds changes nothing of what runs or
    // what it records, and a node of the user's own (~/.local/bin, beside pnpm) runs nothing.
    const nodes = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "node-pin-"));
    try {
      for (const version of ["v24.11.1", "v24.12.0"]) {
        NodeFS.mkdirSync(NodePath.join(nodes, `node-${version}/bin`), { recursive: true });
        NodeFS.writeFileSync(
          NodePath.join(nodes, `node-${version}/bin/node`),
          `#!/bin/sh\necho ${version}\n`,
          {
            mode: 0o755,
          },
        );
      }
      NodeFS.symlinkSync("node-v24.11.1", NodePath.join(nodes, "node"));
      NodeFS.mkdirSync(NodePath.join(nodes, "home/.local/bin"), { recursive: true });
      NodeFS.writeFileSync(
        NodePath.join(nodes, "home/.local/bin/node"),
        "#!/bin/sh\necho decoy\n",
        {
          mode: 0o755,
        },
      );
      const pin = build.slice(
        build.indexOf("NODE_HOME=$(readlink -f"),
        build.indexOf("exit 1; }\n", build.indexOf("NODE_HOME=$(readlink -f")) +
          "exit 1; }\n".length,
      );
      const path = build.split("\n").find((line) => line.startsWith('export PATH="')) ?? "";
      const ran = NodeChildProcess.spawnSync(
        "bash",
        [
          "-c",
          `set -euo pipefail\nZONE=t1\n${pin.replaceAll("/opt/invz-$ZONE/node", NodePath.join(nodes, "node"))}` +
            `${path}\necho "runs $(node -v)"\n` +
            `ln -sfn node-v24.12.0 '${NodePath.join(nodes, "node")}'\ncd '${nodes}'\n` +
            `${build.trimEnd().split("\n").at(-1)}\necho "records $(cat .fork-node-version)"`,
        ],
        {
          encoding: "utf8",
          // Whatever INVAPP_ the run has (a Node beside the zone's, say) is no part of this one.
          env: {
            ...Object.fromEntries(
              Object.entries(process.env).filter(([name]) => !name.startsWith("INVAPP_")),
            ),
            HOME: NodePath.join(nodes, "home"),
          },
        },
      );
      NodeAssert.equal(ran.stdout, "runs v24.11.1\nrecords v24.11.1\n", ran.stderr);
    } finally {
      NodeFS.rmSync(nodes, { recursive: true, force: true });
    }
    // Each check run as its script runs it: no record, another Node's, and the same Node's.
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "node-record-"));
    try {
      const node = NodePath.join(dir, "node");
      NodeFS.writeFileSync(node, "#!/bin/sh\necho v24.11.1\n", { mode: 0o755 });
      const lines = (text: string, from: number) =>
        text.slice(from, text.indexOf("exit 1; }\n", from) + "exit 1; }\n".length);
      const checks = {
        release: `NODE='${node}' DEST='${dir}'\n${lines(release, held)}`,
        deploy: `as() { shift; "$@"; }\nGATE_NODE=v24.11.1 NAME=n\n${lines(deploy, read).replaceAll("/home/invrelease/src/$NAME", dir)}`,
      };
      for (const [record, status] of [
        [null, 1],
        ["v24.10.0\n", 1],
        ["v24.11.1\n", 0],
      ] as const) {
        NodeFS.rmSync(NodePath.join(dir, ".fork-node-version"), { force: true });
        if (record !== null) NodeFS.writeFileSync(NodePath.join(dir, ".fork-node-version"), record);
        for (const [script, check] of Object.entries(checks)) {
          const ran = NodeChildProcess.spawnSync(
            "bash",
            ["-c", `set -euo pipefail\nSHA=${"a".repeat(40)}\n${check}`],
            { encoding: "utf8" },
          );
          NodeAssert.equal(ran.status, status, `${script}, record ${record}: ${ran.stderr}`);
          if (status === 1)
            NodeAssert.match(ran.stderr, /^no release of a{40}: it was built on Node /);
        }
      }
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  },
);

NodeTest.test(
  "no date format in fork/ cuts %N to a width: Ultra's date (uutils coreutils) drops the leading zeros",
  () => {
    const cut: string[] = [];
    const walk = (dir: string) => {
      for (const entry of NodeFS.readdirSync(dir, { withFileTypes: true })) {
        const at = NodePath.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== "node_modules") walk(at);
        } else if (entry.isFile() && /\.(sh|mjs|js|ts|service|timer|yml)$/.test(entry.name))
          for (const [n, line] of NodeFS.readFileSync(at, "utf8").split("\n").entries())
            if (/\+\S*%\d+N/.test(line)) cut.push(`${NodePath.relative(TREE, at)}:${n + 1}`);
      }
    };
    walk(NodePath.join(TREE, "fork"));
    NodeAssert.deepEqual(cut, []);
  },
);

/**
 * fork/ultra/quiet.sh with the machine stood in for: its runners' jobs, ancestors, threads and load; and, where given, the awk
 * it reads the load with.
 */
function quiet(
  machine: { others?: number[]; busyFor?: number; mine?: boolean; load?: string },
  most = "60",
  awk?: string,
) {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "inv-quiet-"));
  if (awk !== undefined) NodeFS.symlinkSync(awk, NodePath.join(dir, "awk"));
  const at = (name: string) => NodePath.join(dir, name);
  NodeFS.writeFileSync(at("loadavg"), `${machine.load ?? "1.50"} 2.00 2.00 1/100 1\n`);
  // Another runner's job runs for the first busyFor asks, then ends; this job's own worker (pid 4242) always runs.
  const stubs: Record<string, string> = {
    nproc: "echo 32",
    sleep: "true",
    pgrep: [
      'n=$(cat "$DIR/asked" 2> /dev/null || echo 0); echo $((n + 1)) > "$DIR/asked"',
      `[ "${machine.mine ? 1 : 0}" = 0 ] || echo 4242`,
      `[ "$n" -ge "${machine.busyFor ?? 0}" ] || printf '%s\\n' ${(machine.others ?? [777]).join(" ")}`,
    ].join("\n"),
    // The script's parent is this job's Runner.Worker, where there is one.
    ps: [
      'case "$*" in',
      `  "-o comm= -p 4242") echo Runner.Worker ;;`,
      `  "-o ppid= -p "*) [ "${machine.mine ? 1 : 0}" = 1 ] && echo 4242 || echo 1 ;;`,
      "  *) echo bash ;;",
      "esac",
    ].join("\n"),
  };
  for (const [name, body] of Object.entries(stubs))
    NodeFS.writeFileSync(at(name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
  const ran = NodeChildProcess.spawnSync("bash", [NodePath.join(ULTRA_DIR, "quiet.sh"), most], {
    encoding: "utf8",
    env: { PATH: `${dir}:${process.env.PATH}`, DIR: dir, QUIET_LOADAVG: at("loadavg") },
  });
  NodeFS.rmSync(dir, { recursive: true, force: true });
  return ran;
}

NodeTest.test("the browser tests wait for a quiet machine, and say what they waited for", () => {
  const now = quiet({ busyFor: 0 });
  NodeAssert.equal(now.status, 0);
  NodeAssert.equal(now.stdout, "quiet: no other runner's job, load 1.50 (under 8)\n");
  const later = quiet({ busyFor: 3 });
  NodeAssert.equal(later.status, 0);
  NodeAssert.match(
    later.stdout,
    /^busy: 1 other runners' jobs, load 1\.50 \(under 8 wanted\); waiting \(0 s of 60 at most\)$/m,
  );
  NodeAssert.match(later.stdout, /^quiet after 45 s: no other runner's job/m);
  // This job's own worker isn't another runner's job.
  NodeAssert.match(quiet({ busyFor: 0, mine: true }).stdout, /^quiet: /);
  // A load at or over a quarter of the threads is busy too.
  NodeAssert.match(
    quiet({ busyFor: 0, load: "8.00" }, "30").stdout,
    /^busy still after 30 s \(0 other runners' jobs, load 8\.00/m,
  );
});

/** Each awk here, by its whole path: Ultra's is gawk, which reserves names (load) that mawk and a Mac's awk don't. */
const AWKS = [
  ...new Set(
    ["awk", "gawk", "mawk"]
      .map((name) =>
        NodeChildProcess.spawnSync("sh", ["-c", `command -v ${name}`], {
          encoding: "utf8",
        }).stdout.trim(),
      )
      .filter((path) => path.startsWith("/"))
      .map((path) => NodeFS.realpathSync(path)),
  ),
];

NodeTest.test("the load is read alike with every awk here, numbers compared as numbers", () => {
  NodeAssert.ok(AWKS.length > 0);
  for (const awk of AWKS) {
    NodeAssert.equal(
      quiet({ busyFor: 0 }, "60", awk).stdout,
      "quiet: no other runner's job, load 1.50 (under 8)\n",
      awk,
    );
    // As text, "10.00" sorts before "8".
    NodeAssert.match(
      quiet({ busyFor: 0, load: "10.00" }, "30", awk).stdout,
      /^busy still after 30 s \(0 other runners' jobs, load 10\.00, under 8 wanted\)/m,
      awk,
    );
  }
});

NodeTest.test("the wait for a quiet machine ends, and the tests run all the same", () => {
  const ran = quiet({ busyFor: 1000 });
  NodeAssert.equal(ran.status, 0);
  NodeAssert.match(
    ran.stdout,
    /^busy still after 60 s \(1 other runners' jobs, load 1\.50, under 8 wanted\): the tests run all the same$/m,
  );
  const tests = NodeFS.readFileSync(NodePath.join(ULTRA_DIR, "tests.sh"), "utf8");
  NodeAssert.ok(tests.indexOf("bash fork/ultra/quiet.sh 1200") < tests.indexOf("run web apps/web"));
  NodeAssert.match(tests, /^node -v > "\$OUT\/node-version"$/m);
  // Four of the web's test files at a time, as upstream's CI runs them, not Vitest's default for Ultra's threads;
  // and the stall reporter, which run's own --reporter flags would otherwise drop.
  NodeAssert.match(
    tests,
    /^run web apps\/web "\$VP" run --no-cache test --maxWorkers="\$WEB_WORKERS" \$stall$/m,
  );
  NodeAssert.match(
    tests,
    /^stall=; \[ -f apps\/web\/test\/stalledTestReporter\.ts \] && stall=--reporter=\.\/test\/stalledTestReporter\.ts$/m,
  );
  NodeAssert.match(tests, /\bWEB_WORKERS=\$\{TESTS_WEB_WORKERS:-4\}/);
});

// Upstream moved its tests' commands out of the package.json files, and the gate, which read them there, found two
// workspaces of forty. Read from the folders: a gate's own has no git.
NodeTest.test("the gate runs the tests of every workspace that has some", () => {
  const root = NodePath.join(ULTRA_DIR, "../..");
  const tests = NodeFS.readFileSync(NodePath.join(ULTRA_DIR, "tests.sh"), "utf8");
  const list = /^VP=.*\nlist_workspaces\(\) \{\n[\s\S]*?\n\}\n/m.exec(tests)?.[0];
  NodeAssert.ok(list, "tests.sh defines VP and list_workspaces");
  const listed = NodeChildProcess.execFileSync("bash", ["-c", `${list}list_workspaces`], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, CHECKOUT: root },
  }).split("\n");
  const tested = NodeFS.globSync("{*,{apps,infra,packages}/*}/package.json", { cwd: root })
    .map((file) => NodePath.dirname(file))
    .filter(
      (folder) =>
        NodeFS.globSync("**/*.test.{ts,tsx}", {
          cwd: NodePath.join(root, folder),
          exclude: (name) => NodePath.basename(name) === "node_modules",
        }).length > 0,
    );
  NodeAssert.ok(tested.length > 20, `${tested.length} workspaces have tests`);
  NodeAssert.deepEqual(
    tested.filter((folder) => ![...listed, "apps/server", "apps/web"].includes(folder)),
    [],
  );
});

// The zone's Node, pinned at the start and first on the PATH: its link switched while the gate runs (setup.sh) changes
// neither what the tests run on nor the Node the gate records, a link to no Node runs nothing, and a node of the user's own
// (~/.local/bin, beside pnpm) runs none of the gate's tests.
NodeTest.test(
  "the gate's tests run on the zone's Node as it was at their start, not a node of the user's own",
  () => {
    const tests = NodeFS.readFileSync(NodePath.join(ULTRA_DIR, "tests.sh"), "utf8");
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "inv-tests-node-"));
    try {
      for (const [at, says] of [
        ["node-v24.11.1/bin", "v24.11.1"],
        ["node-v24.12.0/bin", "v24.12.0"],
        ["home/.local/bin", "decoy"],
      ] as const) {
        NodeFS.mkdirSync(NodePath.join(dir, at), { recursive: true });
        NodeFS.writeFileSync(NodePath.join(dir, at, "node"), `#!/bin/sh\necho ${says}\n`, {
          mode: 0o755,
        });
      }
      const link = NodePath.join(dir, "node");
      NodeFS.symlinkSync("node-v24.11.1", link);
      // tests.sh from its Node to its PATH, on the link here, then its record of the Node it runs on.
      const pin = tests
        .slice(
          tests.indexOf("\nNODE_HOME=") + 1,
          tests.indexOf("\n", tests.indexOf('\nexport PATH="') + 1) + 1,
        )
        .replaceAll("/opt/invz-$ZONE/node", link);
      const record =
        tests.split("\n").find((line) => line.endsWith(' > "$OUT/node-version"')) ?? "";
      const run = (then: string) =>
        NodeChildProcess.spawnSync(
          "bash",
          ["-c", `set -uo pipefail\nZONE=t1 OUT='${dir}'\n${pin}${then}`],
          {
            encoding: "utf8",
            env: { PATH: process.env.PATH, HOME: NodePath.join(dir, "home") },
          },
        );
      const switched = run(
        `${record}\nln -sfn node-v24.12.0 '${link}'\n` +
          `echo "records $(cat "$OUT/node-version")"\necho "runs $(node -v)"\n`,
      );
      NodeFS.rmSync(link);
      NodeFS.symlinkSync("node-v24.13.0", link);
      const none = run("echo ran\n");
      NodeAssert.deepEqual(
        [switched.stdout, none.status, none.stdout, none.stderr],
        ["records v24.11.1\nruns v24.11.1\n", 1, "", `no Node at ${link}\n`],
        switched.stderr,
      );
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  },
);

NodeTest.test(
  "the runner's sudo rule pins each zone's deploy and rollback, and nothing else",
  () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "inv-sudoers-"));
    try {
      const zones = NodePath.join(dir, "zones");
      const rule = (text: string) => {
        NodeFS.writeFileSync(zones, text);
        return NodeChildProcess.spawnSync(
          "bash",
          [NodePath.join(import.meta.dirname, "runner/sudoers.sh"), "invci", zones],
          { encoding: "utf8" },
        );
      };
      const one = rule("inv2a 7490\n# not a zone\nBAD 1\nsh;rm 2\n");
      NodeAssert.equal(one.status, 0, one.stderr);
      NodeAssert.equal(
        one.stdout,
        "invci ALL=(root) NOPASSWD: /usr/local/sbin/invz-deploy inv2a *, /usr/local/sbin/invz-rollback inv2a, /usr/local/sbin/invz-rollback inv2a --now\n",
      );
      NodeAssert.match(
        rule("inv2a 7490\ninv3b 7491\n").stdout,
        /invz-rollback inv2a --now, \/usr\/local\/sbin\/invz-deploy inv3b \*, /,
      );
      NodeAssert.equal(rule("# none\n").status, 1);
      // A last line with no newline after it is a zone too.
      NodeAssert.match(
        rule("inv2a 7490").stdout,
        /^invci ALL=\(root\) NOPASSWD: \/usr\/local\/sbin\/invz-deploy inv2a \*, /,
      );
      const setup = NodeFS.readFileSync(
        NodePath.join(import.meta.dirname, "runner/setup.sh"),
        "utf8",
      );
      NodeAssert.match(setup, /^check_staged .* \/etc\/sudoers\.d\/invci$/m);
      const swap = NodeFS.readFileSync(
        NodePath.join(import.meta.dirname, "runner/swap.sh"),
        "utf8",
      );
      NodeAssert.match(swap, /^ {2}visudo -cqf "\$sudoers" \|\| /m);
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  },
);

NodeTest.test(
  "a dispatch with rollback set runs invz-rollback alone, through the runner's sudo rule",
  () => {
    const setup = NodeFS.readFileSync(
      NodePath.join(import.meta.dirname, "runner/setup.sh"),
      "utf8",
    );
    NodeAssert.match(
      setup,
      /^bash "\$HERE\/sudoers\.sh" "\$U" \/etc\/invz-deploy\.zones \| stage 440 \/etc\/sudoers\.d\/invci$/m,
    );
    NodeAssert.match(
      setup,
      /^stage 755 \/usr\/local\/sbin\/invz-rollback < "\$HERE\/rollback\.sh"$/m,
    );
    const workflow = NodeFS.readFileSync(
      NodePath.join(import.meta.dirname, "../../.github/workflows/ultra.yml"),
      "utf8",
    );
    const job = (name: string) =>
      workflow.slice(workflow.indexOf(`\n  ${name}:\n`) + 1).split(/\n {2}(?=[a-z]+:\n)/)[0]!;
    NodeAssert.match(job("gate"), /if: .*&& !inputs\.rollback$/m);
    NodeAssert.match(
      job("rollback"),
      /if: github\.event_name == 'workflow_dispatch' && inputs\.rollback && /,
    );
    // --now only where the dispatch asks for it: otherwise turns under way end first.
    NodeAssert.match(
      job("rollback"),
      /run: sudo -n \/usr\/local\/sbin\/invz-rollback inv2a \$\{\{ inputs\.now && '--now' \|\| '' \}\}$/m,
    );
    NodeAssert.match(workflow, /^ {6}now:\n {8}description: With rollback, go back at once/m);
    NodeAssert.match(job("rollback"), /group: zone-inv2a$/m);
  },
);

NodeTest.test(
  "gates queue as one: a waiting gate a newer push supersedes is cancelled, a running one never, a rollback never",
  () => {
    const workflow = NodeFS.readFileSync(
      NodePath.join(import.meta.dirname, "../../.github/workflows/ultra.yml"),
      "utf8",
    );
    // The workflow's own group: one for every gate (not one per commit, which ran every merged commit's gate back to back),
    // so GitHub keeps the running run and the newest waiting one, and cancels the waiting one before it. A rollback
    // dispatch queues apart, so no push cancels it while it waits.
    const top = workflow.slice(0, workflow.indexOf("\njobs:\n"));
    NodeAssert.match(
      top,
      /^concurrency:\n {2}group: ultra-\$\{\{ inputs\.rollback && 'rollback' \|\| 'gate' \}\}\n {2}cancel-in-progress: false$/m,
    );
  },
);

// 10 Dec: the machine's OOM killer took a test the runner had started, systemd stopped the whole unit (OOMPolicy=stop) and
// nothing started it again (no Restart=), so gates queued for six hours with no runner.
NodeTest.test(
  "the runner's unit outlives an OOM kill of a job, and comes back when it fails itself",
  () => {
    const setup = NodeFS.readFileSync(NodePath.join(ULTRA_DIR, "runner/setup.sh"), "utf8");
    const dropIn = setup.slice(setup.indexOf("<< CONF"), setup.indexOf("\nCONF\n")).split("\n");
    for (const line of ["OOMPolicy=continue", "Restart=on-failure", "RestartSec=30s"])
      NodeAssert.ok(dropIn.includes(line), line);
  },
);

// The gate runner stops or restarts only when no job of its lives: setup.sh refuses while one runs, and a restart comes after
// the runner itself died, its job lost. A dead job's leftover processes (ports, CPU) make the next gate flaky.
NodeTest.test(
  "the runner's unit leaves nothing of an instance behind when it stops or restarts",
  () => {
    const setup = NodeFS.readFileSync(NodePath.join(ULTRA_DIR, "runner/setup.sh"), "utf8");
    const dropIn = setup.slice(setup.indexOf("<< CONF"), setup.indexOf("\nCONF\n")).split("\n");
    NodeAssert.ok(dropIn.includes("KillMode=mixed"), "the drop-in's KillMode");
    // The drop-in's, after the unit's own KillMode=process (svc.sh's), is the one systemd takes.
    const lines = setup.split("\n");
    NodeAssert.ok(lines.indexOf("KillMode=process") < lines.indexOf("KillMode=mixed"));
    // And setup.sh holds every zone's lock and refuses while a deploy, rollback or job of this runner's runs (mixed would end
    // a running job), before anything is installed; then stages and checks every file before the one stop (switch_runner).
    const at = (line: string) => lines.indexOf(line);
    const locks = at("hold_zone_locks /etc/invz-deploy.zones /run");
    const busy = at('refuse_busy "$U"');
    const installs = lines.findIndex((line) => /^(install|useradd|id "\$U")\b/u.test(line));
    NodeAssert.ok(
      locks > 0 && locks < busy && busy < installs,
      "locks, then the refusal, then installs",
    );
    const checked = lines.findIndex((line) => line.startsWith("check_staged "));
    const kept = at("back_up");
    const switched = at('switch_runner "$UNIT" egress_loaded');
    NodeAssert.ok(
      busy < checked && checked < kept && kept < switched,
      "checked, kept, then switched",
    );
    // The one other stop is a first registration's, which has no runner to keep.
    const stops = lines.flatMap((line, n) =>
      /systemctl (stop|restart) "\$UNIT"/u.test(line) ? [n] : [],
    );
    NodeAssert.deepEqual(
      stops.map((n) => lines[n]),
      ['  if systemctl is-active --quiet "$UNIT"; then systemctl stop "$UNIT"; fi'],
    );
    NodeAssert.ok(
      lines.slice(0, stops[0]).some((line) => line === 'if [ ! -e "$R/.runner" ]; then'),
    );
    NodeAssert.ok(
      !lines.some((line) => /^(install -m|cat >|mv) /u.test(line)),
      "every file goes through stage",
    );
  },
);

/**
 * runner-health.sh, sample by sample, against a stand-in systemctl and uptime, with a state folder of its own kept across
 * samples (the unit's RuntimeDirectory). Each sample: the seconds since boot, the unit's state, when it last became
 * active (seconds since boot, or null for never) and its restarts.
 */
function runnerHealth(
  samples: ReadonlyArray<{
    at: number;
    state: string;
    entered: number | null;
    restarts?: number;
    memoryMax?: string;
  }>,
) {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "inv-runner-health-"));
  // Made by systemd before each look (RuntimeDirectory=), and kept between them (RuntimeDirectoryPreserve=yes).
  NodeFS.mkdirSync(NodePath.join(dir, "state"));
  try {
    return samples.map(({ at, state, entered, restarts = 0, memoryMax = "68719476736" }) => {
      NodeFS.writeFileSync(
        NodePath.join(dir, "systemctl"),
        `#!/bin/sh\ncase "$*" in\n*ActiveState*) echo ${state} ;;\n` +
          `*ActiveEnterTimestampMonotonic*) echo ${entered === null ? 0 : entered * 1_000_000} ;;\n` +
          `*NRestarts*) echo ${restarts} ;;\n*MemoryMax*) echo ${memoryMax} ;;\nesac\n`,
        { mode: 0o755 },
      );
      NodeFS.writeFileSync(NodePath.join(dir, "uptime"), `${at}.25 1.00\n`);
      return NodeChildProcess.spawnSync(
        "bash",
        [NodePath.join(ULTRA_DIR, "runner/runner-health.sh"), "actions.runner.x.service", "10"],
        {
          encoding: "utf8",
          env: {
            PATH: `${dir}:/usr/bin:/bin`,
            INVZ_UPTIME: NodePath.join(dir, "uptime"),
            INVZ_RUNNER_HEALTH_STATE: NodePath.join(dir, "state"),
          },
        },
      );
    });
  } finally {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
}

NodeTest.test(
  "the runner's health alerts once it hasn't run steadily for 10 minutes, a crash loop too",
  () => {
    // Steady, then a restart it comes back from: never an alert.
    const steady = runnerHealth([
      { at: 1000, state: "active", entered: 500 },
      { at: 1300, state: "active", entered: 1250, restarts: 1 },
      { at: 1600, state: "active", entered: 1250, restarts: 1 },
      { at: 1900, state: "active", entered: 1250, restarts: 1 },
    ]);
    NodeAssert.deepEqual(
      steady.map((ran) => ran.status),
      [0, 0, 0, 0],
      steady.map((ran) => ran.stderr).join(""),
    );
    // A runner that dies right after it starts, restarted every 30 s: each sample sees it active for a moment, or
    // restarting, never steady. Its last steady sample was at 1000; 11 minutes on, it alerts.
    const loop = runnerHealth([
      { at: 1000, state: "active", entered: 500 },
      { at: 1300, state: "active", entered: 1295, restarts: 10 },
      { at: 1600, state: "activating", entered: 1570, restarts: 20 },
      { at: 1700, state: "active", entered: 1698, restarts: 23 },
    ]);
    NodeAssert.deepEqual(
      loop.map((ran) => ran.status),
      [0, 0, 0, 1],
    );
    NodeAssert.match(
      loop[3]!.stderr,
      /gate runner actions\.runner\.x\.service hasn't run steadily for 11 minutes \(active now, 23 restarts\)/u,
    );
    // Down for good: inactive from 1000 on, alerting from 11 minutes on.
    const down = runnerHealth([
      { at: 1000, state: "active", entered: 500 },
      { at: 1300, state: "inactive", entered: 500 },
      { at: 1601, state: "inactive", entered: 500 },
      { at: 1700, state: "failed", entered: 500 },
    ]);
    NodeAssert.deepEqual(
      down.map((ran) => ran.status),
      [0, 0, 0, 1],
    );
    NodeAssert.match(
      down[3]!.stderr,
      /hasn't run steadily for 11 minutes \(failed now, 0 restarts\)/u,
    );
    // The first sample after boot has nothing kept: it starts the count, and alerts only 10 minutes on.
    const boot = runnerHealth([
      { at: 60, state: "activating", entered: null },
      { at: 360, state: "activating", entered: null },
      { at: 721, state: "inactive", entered: null },
    ]);
    NodeAssert.deepEqual(
      boot.map((ran) => ran.status),
      [0, 0, 1],
    ); // No state folder (the unit without its RuntimeDirectory): says so, never a quiet pass.
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "inv-runner-health-"));
    try {
      NodeFS.writeFileSync(NodePath.join(dir, "uptime"), "1000.25 1.00\n");
      NodeFS.writeFileSync(NodePath.join(dir, "systemctl"), "#!/bin/sh\necho 0\n", { mode: 0o755 });
      const ran = NodeChildProcess.spawnSync(
        "bash",
        [NodePath.join(ULTRA_DIR, "runner/runner-health.sh"), "actions.runner.x.service", "10"],
        {
          encoding: "utf8",
          env: {
            PATH: `${dir}:/usr/bin:/bin`,
            INVZ_UPTIME: NodePath.join(dir, "uptime"),
            INVZ_RUNNER_HEALTH_STATE: NodePath.join(dir, "none"),
          },
        },
      );
      NodeAssert.equal(ran.status, 1);
      NodeAssert.match(ran.stderr, /can't keep the runner's last steady look/u);
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  },
);

// 10 Dec: two global OOMs (01:55, 22:03) each killed a gate worker while the gate's unit had no memory cap at all, unlike
// the machine's other runners. The cap is setup.sh's, and the health check alerts while it isn't in place.
NodeTest.test(
  "the gate runner's unit is capped (MemoryHigh 56G, MemoryMax 64G), and its health alerts while it isn't",
  () => {
    const setup = NodeFS.readFileSync(NodePath.join(ULTRA_DIR, "runner/setup.sh"), "utf8");
    const dropIn = setup.slice(setup.indexOf("<< CONF"), setup.indexOf("\nCONF\n")).split("\n");
    for (const line of ["MemoryHigh=56G", "MemoryMax=64G"])
      NodeAssert.ok(dropIn.includes(line), line);
    // Uncapped (systemd shows infinity) or unreadable: an alert, even while the runner runs steadily.
    for (const memoryMax of ["infinity", ""]) {
      const uncapped = runnerHealth([
        { at: 1000, state: "active", entered: 500, memoryMax },
        { at: 1300, state: "active", entered: 500, memoryMax },
      ]);
      NodeAssert.deepEqual(
        uncapped.map((ran) => ran.status),
        [1, 1],
      );
      NodeAssert.match(
        uncapped[1]!.stderr,
        /gate runner actions\.runner\.x\.service has no memory cap \(MemoryMax [^)]*\): setup\.sh's drop-in isn't in place/u,
      );
    }
    // Down and uncapped: both said. Capped again: steady, no alert, the steady look kept all along.
    const both = runnerHealth([
      { at: 1000, state: "active", entered: 500, memoryMax: "infinity" },
      { at: 1700, state: "failed", entered: 500, memoryMax: "infinity" },
      { at: 1800, state: "active", entered: 500 },
    ]);
    NodeAssert.deepEqual(
      both.map((ran) => ran.status),
      [1, 1, 0],
    );
    NodeAssert.match(both[1]!.stderr, /hasn't run steadily for 11 minutes/u);
    NodeAssert.match(both[1]!.stderr, /has no memory cap/u);
  },
);

NodeTest.test(
  "the runner's setup installs its health check and its timer, and the deploy watches them for drift",
  () => {
    const setup = NodeFS.readFileSync(NodePath.join(ULTRA_DIR, "runner/setup.sh"), "utf8");
    NodeAssert.match(
      setup,
      /^stage 755 \/usr\/local\/lib\/invz\/runner-health\.sh < "\$HERE\/runner-health\.sh"$/m,
    );
    NodeAssert.match(setup, /^systemctl enable --now --quiet invz-runner-health\.timer$/m);
    const service = NodeFS.readFileSync(
      NodePath.join(ULTRA_DIR, "runner/invz-runner-health.service"),
      "utf8",
    );
    NodeAssert.match(service, /^OnFailure=sovware-alert@%n\.service$/m);
    for (const line of ["RuntimeDirectory=invz-runner-health", "RuntimeDirectoryPreserve=yes"])
      NodeAssert.ok(service.split("\n").includes(line), line);
    NodeAssert.match(
      service,
      /^ExecStart=\/usr\/local\/lib\/invz\/runner-health\.sh actions\.runner\.amiriteorg\.invincible-ultra\.service 10$/m,
    );
    const timer = NodeFS.readFileSync(
      NodePath.join(ULTRA_DIR, "runner/invz-runner-health.timer"),
      "utf8",
    );
    NodeAssert.match(timer, /^OnUnitActiveSec=5min$/m);
    const drift = NodeFS.readFileSync(NodePath.join(ULTRA_DIR, "runner/drift.sh"), "utf8");
    for (const line of [
      "/usr/local/lib/invz/runner-health.sh fork/ultra/runner/runner-health.sh",
      "/etc/systemd/system/invz-runner-health.service fork/ultra/runner/invz-runner-health.service",
      "/etc/systemd/system/invz-runner-health.timer fork/ultra/runner/invz-runner-health.timer",
    ])
      NodeAssert.ok(drift.split("\n").includes(line) || drift.includes(`${line}"`), line);
  },
);

// 10 Dec: a deploy or rollback the runner's job started ran in the runner's cgroup, so a stop or restart of the runner
// (KillMode=mixed) would SIGKILL it between go_back's steps and leave the zone half-switched. Each runs in a unit of its own.
NodeTest.test(
  "the deploy and the rollback run in a unit of their own, outside the runner's cgroup",
  () => {
    for (const [script, args] of [
      ["deploy.sh", ["inv2a", "0123456789abcdef0123456789abcdef01234567"]],
      ["rollback.sh", ["inv2a", "--now"]],
      ["rollback.sh", ["inv2a"]],
    ] as const) {
      const text = NodeFS.readFileSync(NodePath.join(ULTRA_DIR, "runner", script), "utf8").split(
        "\n",
      );
      const reexec = text.findIndex((line) => line.includes("INVZ_OWN_UNIT"));
      const work = text.findIndex((line) => line.startsWith('[ "$(id -u)" = 0 ]'));
      NodeAssert.ok(reexec > 0 && reexec < work, `${script}: the re-exec before any work`);
      const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "inv-own-unit-"));
      try {
        const called = NodePath.join(dir, "called");
        NodeFS.writeFileSync(
          NodePath.join(dir, "systemd-run"),
          `#!/bin/sh\nfor a in "$@"; do printf '%s\\n' "$a"; done > '${called}'\nexit 3\n`,
          { mode: 0o755 },
        );
        NodeFS.writeFileSync(
          NodePath.join(dir, "journalctl"),
          "#!/bin/sh\necho 'what the unit said'\n",
          {
            mode: 0o755,
          },
        );
        const ran = NodeChildProcess.spawnSync(
          "bash",
          [NodePath.join(ULTRA_DIR, "runner", script), ...args],
          {
            encoding: "utf8",
            env: { PATH: `${dir}:/usr/bin:/bin` },
          },
        );
        // Its unit's exit code, and what it said, are the job's.
        NodeAssert.equal(ran.status, 3, `${script} ${args.join(" ")}: ${ran.stderr}`);
        NodeAssert.match(ran.stdout, /^what the unit said$/mu);
        const argv = NodeFS.readFileSync(called, "utf8").trimEnd().split("\n");
        for (const flag of [
          "--wait",
          "--collect",
          "--quiet",
          "--expand-environment=no",
          "--setenv=INVZ_OWN_UNIT=1",
          "KillMode=control-group",
          "StandardOutput=journal",
          "StandardError=journal",
        ])
          NodeAssert.ok(argv.includes(flag), `${script}: ${flag}`);
        NodeAssert.ok(
          argv.some((one) => /^--unit=invz-(deploy|rollback)-\d+$/u.test(one)),
          argv.join(" "),
        );
        // The script itself, then its arguments exactly as given.
        const at = argv.findIndex((one) => one.endsWith(`runner/${script}`));
        NodeAssert.deepEqual(argv.slice(at + 1), [...args]);
      } finally {
        NodeFS.rmSync(dir, { recursive: true, force: true });
      }
    }
    // Inside its own unit it doesn't go again: it gets on with its work (here, refused as no root). A stand-in id says
    // so even where the suite runs as root, so this never reaches a real rollback.
    const fake = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "inv-own-unit-id-"));
    try {
      const asked = NodePath.join(fake, "asked");
      NodeFS.writeFileSync(
        NodePath.join(fake, "id"),
        `#!/bin/sh\nprintf '%s\\n' "$*" >> '${asked}'\necho 1000\n`,
        { mode: 0o755 },
      );
      const inside = NodeChildProcess.spawnSync(
        "bash",
        [NodePath.join(ULTRA_DIR, "runner/rollback.sh"), "inv2a"],
        {
          encoding: "utf8",
          env: { PATH: `${fake}:/usr/bin:/bin`, INVZ_OWN_UNIT: "1" },
        },
      );
      NodeAssert.equal(inside.status, 1);
      NodeAssert.match(inside.stderr, /as root/u);
      NodeAssert.equal(NodeFS.readFileSync(asked, "utf8"), "-u\n", "the stand-in id answered");
    } finally {
      NodeFS.rmSync(fake, { recursive: true, force: true });
    }
  },
);

/** flock(1)'s two forms this needs (-n <fd>, -n <file> <command>), where the host has none (macOS): flock(2) alike. */
const FLOCK_STAND_IN = `#!/usr/bin/env python3
import fcntl, os, sys
args = sys.argv[1:]
flags = fcntl.LOCK_EX
if args[:1] == ["-n"]:
    flags |= fcntl.LOCK_NB
    args = args[1:]
fd = int(args[0]) if len(args) == 1 and args[0].isdigit() else os.open(args[0], os.O_RDONLY | os.O_CREAT, 0o600)
try:
    fcntl.flock(fd, flags)
except BlockingIOError:
    sys.exit(1)
if len(args) > 1:
    os.execvp(args[1], args[1:])
`;
/** A Bash with {fd} redirections (4.1+), as Ultra's: macOS's own /bin/bash is 3.2. */
const BASH4 = ["/opt/homebrew/bin/bash", "/usr/local/bin/bash", "/usr/bin/bash", "/bin/bash"].find(
  (bash) =>
    NodeFS.existsSync(bash) &&
    NodeChildProcess.spawnSync(bash, ["-c", "exec {fd}> /dev/null"]).status === 0,
);
const HOST_FLOCK =
  NodeChildProcess.spawnSync("sh", ["-c", "command -v flock"], { encoding: "utf8" }).status === 0;

/**
 * swap.sh's functions run as setup.sh runs them, in a folder of their own ($ROOT), against stand-ins: systemctl (each call
 * logged to $LOG; `systemctl` is the shell its body runs, "$1" the verb), pgrep, visudo and sleep.
 */
function swapRun(
  body: string,
  {
    systemctl = "",
    pgrep = 1,
    visudo = 0,
    tools = {},
  }: { systemctl?: string; pgrep?: number; visudo?: number; tools?: Record<string, string> } = {},
) {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "inv-swap-"));
  const bin = NodePath.join(dir, "bin");
  const root = NodePath.join(dir, "root");
  for (const one of [bin, root, NodePath.join(root, "run"), NodePath.join(dir, "stage")])
    NodeFS.mkdirSync(one, { recursive: true });
  const log = NodePath.join(dir, "calls");
  NodeFS.writeFileSync(log, "");
  const tool = (name: string, text: string) =>
    NodeFS.writeFileSync(NodePath.join(bin, name), text, { mode: 0o755 });
  tool(
    "systemctl",
    `#!/bin/bash\nprintf 'systemctl %s\\n' "$*" >> "$LOG"\n${systemctl}\ncase "$1" in list-units) exit 0 ;; esac\nexit 0\n`,
  );
  tool("pgrep", `#!/bin/sh\nexit ${pgrep}\n`);
  tool("visudo", `#!/bin/sh\nexit ${visudo}\n`);
  tool("sleep", "#!/bin/sh\nexit 0\n");
  if (!HOST_FLOCK) tool("flock", FLOCK_STAND_IN);
  for (const [name, text] of Object.entries(tools)) tool(name, text);
  if (BASH4 === undefined)
    throw new Error(
      "no Bash 4.1+ ({fd} redirections) here: swap.sh's tests need one, as Ultra's Bash 5",
    );
  const ran = NodeChildProcess.spawnSync(
    BASH4,
    [
      "-c",
      `set -euo pipefail\n. "${NodePath.join(ULTRA_DIR, "runner/swap.sh")}"\nSTAGE="$1"\n: > "$STAGE/plan"\n${body}`,
      "swap",
      NodePath.join(dir, "stage"),
    ],
    {
      encoding: "utf8",
      env: {
        PATH: `${bin}:/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin`,
        ROOT: root,
        LOG: log,
        ULTRA: ULTRA_DIR,
      },
    },
  );
  const at = (rel: string) => NodePath.join(root, rel);
  const result = {
    ...ran,
    root,
    bin,
    calls: NodeFS.readFileSync(log, "utf8").trimEnd().split("\n").filter(Boolean),
    read: (rel: string) =>
      NodeFS.existsSync(at(rel)) ? NodeFS.readFileSync(at(rel), "utf8") : null,
    lockFree: (zone: string) =>
      NodeChildProcess.spawnSync(HOST_FLOCK ? "flock" : NodePath.join(bin, "flock"), [
        "-n",
        at(`run/invz-${zone}.lock`),
        "true",
      ]).status === 0,
  };
  return { result, done: () => NodeFS.rmSync(dir, { recursive: true, force: true }) };
}

// A deploy or rollback now outlives the job that started it, so setup.sh can't take "no job" for "no
// deploy": it refuses while either kind of unit runs, and holds every zone's release lock while the files change.
NodeTest.test(
  "the runner's setup refuses while a deploy or a rollback runs, or a job of its runner's",
  () => {
    const cases: [string, { systemctl?: string; pgrep?: number }, RegExp | null][] = [
      [
        "a deploy",
        {
          systemctl:
            'if [ "$1" = list-units ]; then echo "invz-deploy-1733.service loaded active running x"; exit 0; fi',
        },
        /a deploy or rollback runs \(invz-deploy-1733\.service\): again when it's done/u,
      ],
      [
        "a rollback, still starting",
        {
          systemctl:
            'if [ "$1" = list-units ]; then echo "invz-rollback-9.service loaded activating start x"; exit 0; fi',
        },
        /a deploy or rollback runs \(invz-rollback-9\.service\)/u,
      ],
      [
        "units that can't be listed",
        { systemctl: 'if [ "$1" = list-units ]; then exit 1; fi' },
        /systemd's units can't be listed: nothing changes/u,
      ],
      ["a job of its runner's", { pgrep: 0 }, /a gate's job runs \(Runner\.Worker\)/u],
      ["nothing", {}, null],
    ];
    for (const [why, stubs, refused] of cases) {
      const { result, done } = swapRun("refuse_busy invci", stubs);
      try {
        if (refused === null) NodeAssert.equal(result.status, 0, `${why}: ${result.stderr}`);
        else {
          NodeAssert.equal(result.status, 1, why);
          NodeAssert.match(result.stderr, refused, why);
        }
        const listed = result.calls[0] ?? "";
        for (const part of [
          "list-units",
          "invz-deploy-*",
          "invz-rollback-*",
          "--state=active,activating,",
        ])
          NodeAssert.ok(listed.includes(part), `${why}: ${listed}`);
      } finally {
        done();
      }
    }
  },
);

NodeTest.test(
  "the runner's setup holds every zone's release lock from before the stop to after the restart, and refuses where one is held",
  () => {
    // The lock a deploy and a rollback take (zone.sh's ZONE_LOCK, in /run), each zone that setup.sh's sudo rule names.
    NodeAssert.match(
      NodeFS.readFileSync(NodePath.join(ULTRA_DIR, "zone.sh"), "utf8"),
      /^ZONE_LOCK="\/run\/invz-\$INVAPP_ZONE\.lock"$/m,
    );
    const zones = 'printf "inv2a 7490\\ninv3b 7491" > "$ROOT/zones"\n';
    const probe = (verb: string) =>
      `if [ "$1" = ${verb} ]; then for z in inv2a inv3b; do flock -n "$ROOT/run/invz-$z.lock" true && echo "$1 $z free" >> "$LOG" || echo "$1 $z held" >> "$LOG"; done; fi`;
    const held = swapRun(
      `${zones}hold_zone_locks "$ROOT/zones" "$ROOT/run"\necho new | stage 644 "$ROOT/file"\nback_up\nswitch_runner the.service`,
      { systemctl: `${probe("stop")}\n${probe("restart")}` },
    );
    try {
      NodeAssert.equal(held.result.status, 0, held.result.stderr);
      for (const line of [
        "stop inv2a held",
        "stop inv3b held",
        "restart inv2a held",
        "restart inv3b held",
      ])
        NodeAssert.ok(held.result.calls.includes(line), held.result.calls.join("\n"));
      NodeAssert.ok(
        held.result.lockFree("inv2a") && held.result.lockFree("inv3b"),
        "free once setup ends",
      );
      NodeAssert.equal(
        NodeFS.statSync(NodePath.join(held.result.root, "run/invz-inv2a.lock")).mode & 0o777,
        0o600,
      );
    } finally {
      held.done();
    }
    // A deploy holds inv3b's: refused, and nothing is stopped.
    const taken = swapRun(
      `${zones}: > "$ROOT/run/invz-inv3b.lock"\nexec 8> "$ROOT/run/invz-inv3b.lock"\nflock -n 8\nhold_zone_locks "$ROOT/zones" "$ROOT/run"\nswitch_runner the.service`,
    );
    try {
      NodeAssert.equal(taken.result.status, 1);
      NodeAssert.match(
        taken.result.stderr,
        /zone inv3b's release lock is held \(a deploy or a rollback\)/u,
      );
      NodeAssert.deepEqual(taken.result.calls, []);
    } finally {
      taken.done();
    }
  },
);

/** A runner's files as setup.sh stages them, a few: the guard, an egress rule with <rule>, a sudo rule and a script. */
const stageFiles = (rule: string, script = "#!/usr/bin/env bash\necho deploy\n") =>
  [
    'echo before > "$ROOT/deploy"',
    'stage 755 "$ROOT/guard" < "$ULTRA/nft-load.sh"',
    `printf 'table inet t {\\n  chain out {\\n    type filter hook output priority 0; policy accept;\\n${rule}\\n  }\\n}\\n' | stage 644 "$ROOT/egress.nft"`,
    'echo "invci ALL=(root) NOPASSWD: /usr/local/sbin/invz-deploy inv2a *" | stage 440 "$ROOT/sudoers"',
    `printf '%s' '${script}' | stage 755 "$ROOT/deploy"`,
    'check_staged "$ROOT/guard" "$ROOT/egress.nft" "$ROOT/sudoers"',
    "back_up",
    "switch_runner the.service",
  ].join("\n");

NodeTest.test(
  "a staged file that doesn't check leaves every file and the runner as they were",
  () => {
    const cases: [string, string, string, number, RegExp][] = [
      [
        "an egress rule the guard refuses",
        "    meta skuid 0 goto confined",
        "#!/usr/bin/env bash\necho deploy\n",
        0,
        /the staged egress rule is refused/u,
      ],
      [
        "a sudo rule visudo refuses",
        "    meta skuid 1010 goto confined",
        "#!/usr/bin/env bash\necho deploy\n",
        1,
        /the staged sudo rule doesn't check/u,
      ],
      [
        "a script that doesn't parse",
        "    meta skuid 1010 goto confined",
        "#!/usr/bin/env bash\nif then\n",
        0,
        /deploy as staged doesn't parse \(bash -n\)/u,
      ],
    ];
    for (const [why, rule, script, visudo, said] of cases) {
      const { result, done } = swapRun(stageFiles(rule, script), { visudo });
      try {
        NodeAssert.equal(result.status, 1, why);
        NodeAssert.match(result.stderr, said, why);
        NodeAssert.deepEqual(result.calls, [], `${why}: systemctl untouched`);
        NodeAssert.equal(result.read("deploy"), "before\n", why);
        for (const file of ["guard", "egress.nft", "sudoers"])
          NodeAssert.equal(result.read(file), null, `${why}: ${file}`);
      } finally {
        done();
      }
    }
    // All checked: each in place, the runner stopped once, reloaded, restarted.
    const { result, done } = swapRun(stageFiles("    meta skuid 1010 goto confined"));
    try {
      NodeAssert.equal(result.status, 0, result.stderr);
      NodeAssert.equal(result.read("deploy"), "#!/usr/bin/env bash\necho deploy\n");
      NodeAssert.equal(NodeFS.statSync(NodePath.join(result.root, "sudoers")).mode & 0o777, 0o440);
      NodeAssert.deepEqual(result.calls, [
        "systemctl is-active --quiet the.service",
        "systemctl stop the.service",
        "systemctl daemon-reload",
        "systemctl enable --quiet the.service",
        "systemctl restart the.service",
        "systemctl is-active --quiet the.service",
      ]);
      NodeAssert.deepEqual(
        NodeFS.readdirSync(result.root).filter((name) => name.endsWith(".invz-new")),
        [],
      );
    } finally {
      done();
    }
  },
);

NodeTest.test(
  "a failure or an end after the runner stopped puts the files before back and restarts the runner on them",
  () => {
    const body = (check = "") =>
      [
        'echo before > "$ROOT/kept"',
        'echo new | stage 644 "$ROOT/kept"',
        'echo new | stage 644 "$ROOT/added"',
        "back_up",
        `${check}switch_runner the.service ${check === "" ? "" : "fails"}`,
      ].join("\n");
    const firstOnly = (verb: string, then: string) =>
      `if [ "$1" = ${verb} ] && [ ! -e "$ROOT/.${verb}-once" ]; then : > "$ROOT/.${verb}-once"; ${then}; fi`;
    const cases: [string, string, { systemctl?: string }][] = [
      ["its restart fails", body(), { systemctl: firstOnly("restart", "exit 1") }],
      [
        "it doesn't stay up",
        body(),
        {
          systemctl: [
            'if [ "$1" = is-active ] && [ -e "$ROOT/.restarted" ] && [ ! -e "$ROOT/.down" ]; then : > "$ROOT/.down"; exit 3; fi',
            'if [ "$1" = restart ]; then : > "$ROOT/.restarted"; fi',
          ].join("\n"),
        },
      ],
      ["a check after it fails", body("fails() { false; }\n"), {}],
      [
        "setup is ended mid-way (its ssh gone)",
        body(),
        { systemctl: firstOnly("daemon-reload", 'kill -HUP "$PPID"') },
      ],
    ];
    for (const [why, script, stubs] of cases) {
      const { result, done } = swapRun(script, stubs);
      try {
        NodeAssert.equal(result.status, 1, `${why}: ${result.stderr}`);
        NodeAssert.match(
          result.stderr,
          /the files before go back, and the\.service restarts on them/u,
          why,
        );
        NodeAssert.match(result.stderr, /the\.service runs again, on the files before/u, why);
        NodeAssert.equal(result.read("kept"), "before\n", why);
        NodeAssert.equal(result.read("added"), null, `${why}: a file that wasn't there goes`);
        NodeAssert.ok(result.calls.includes("systemctl stop the.service"), why);
        const last = result.calls.lastIndexOf("systemctl restart the.service");
        NodeAssert.ok(
          last > result.calls.lastIndexOf("systemctl daemon-reload"),
          `${why}: reloaded, then restarted`,
        );
        NodeAssert.equal(result.calls.at(-1), "systemctl is-active --quiet the.service", why);
      } finally {
        done();
      }
    }
  },
);

NodeTest.test(
  "an incomplete restore leaves the runner stopped on it, and keeps the files before with a way to put them back",
  () => {
    // The restart fails, then a file before can't go back: a stand-in mv refuses that one destination while $ROOT/.locked
    // is there (root passes a read-only folder, so the failure is the command's, the same as root or not).
    const mv = NodeChildProcess.spawnSync("sh", ["-c", "command -v mv"], {
      encoding: "utf8",
    }).stdout.trim();
    const { result, done } = swapRun(
      [
        'mkdir -p "$ROOT/sub"',
        'echo before > "$ROOT/kept"',
        'echo before > "$ROOT/sub/locked"',
        'echo new | stage 644 "$ROOT/kept"',
        'echo new | stage 644 "$ROOT/sub/locked"',
        "back_up",
        'switch_runner the.service || { echo "kept=${KEEP_STAGE:-}"; exit 1; }',
      ].join("\n"),
      {
        systemctl:
          'if [ "$1" = restart ] && [ ! -e "$ROOT/.locked" ]; then : > "$ROOT/.locked"; exit 1; fi',
        tools: {
          mv:
            "#!/bin/sh\nfor last; do :; done\n" +
            'if [ -e "$ROOT/.locked" ] && [ "$last" = "$ROOT/sub/locked" ]; then echo "mv: refused $last" >&2; exit 1; fi\n' +
            `exec ${mv} "$@"\n`,
        },
      },
    );
    try {
      NodeAssert.equal(result.status, 1, result.stderr);
      NodeAssert.match(result.stdout, /^kept=1$/mu, "setup.sh's exit keeps the stage");
      NodeAssert.match(
        result.stderr,
        /the runner is stopped on a partial set; a person restores from \/.+\/before \(bash \/.+\/restore\.sh puts every file before back\)/u,
      );
      // No restart after the failed restore, and the unit left stopped.
      const failed = result.calls.indexOf("systemctl restart the.service");
      NodeAssert.deepEqual(result.calls.slice(failed + 1), ["systemctl stop the.service"]);
      NodeAssert.equal(result.read("kept"), "before\n", "what could go back did");
      NodeAssert.equal(result.read("sub/locked"), "new\n");
      // restore.sh, while that file still can't go back: it does the rest, and fails naming it.
      const stage = /restores from (\/\S+)\/before/u.exec(result.stderr)![1]!;
      const restore = () =>
        NodeChildProcess.spawnSync("bash", [NodePath.join(stage, "restore.sh")], {
          encoding: "utf8",
          env: { PATH: `${result.bin}:/usr/bin:/bin`, ROOT: result.root },
        });
      const partial = restore();
      NodeAssert.equal(partial.status, 1, partial.stdout + partial.stderr);
      NodeAssert.match(
        partial.stderr,
        new RegExp(`^not put back: ${result.root}/sub/locked$`, "mu"),
      );
      NodeAssert.match(partial.stderr, /still a partial set: put those back, then run this again/u);
      NodeAssert.doesNotMatch(partial.stdout, /every file before is back/u);
      // Once it can, the same script puts every file back and says so.
      NodeFS.rmSync(NodePath.join(result.root, ".locked"));
      const back = restore();
      NodeAssert.equal(back.status, 0, back.stderr);
      NodeAssert.match(back.stdout, /^every file before is back/mu);
      NodeAssert.equal(result.read("sub/locked"), "before\n");
      NodeAssert.equal(result.read("kept"), "before\n");
    } finally {
      done();
    }
    // setup.sh's exit removes the stage only where no partial restore needs it.
    const setup = NodeFS.readFileSync(NodePath.join(ULTRA_DIR, "runner/setup.sh"), "utf8");
    NodeAssert.match(
      setup,
      /^trap '\[ -z "\$T" \] \|\| rm -rf "\$T"; \[ -z "\$STAGE" \] \|\| \[ -n "\$\{KEEP_STAGE:-\}" \] \|\| rm -rf "\$STAGE"' EXIT$/mu,
    );
  },
);

NodeTest.test("invz-rollback refuses --from without a release after it, before anything", () => {
  const fake = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "inv-rollback-args-"));
  try {
    // As root by a stand-in id, in its own unit: the arguments are the first thing read after that.
    NodeFS.writeFileSync(NodePath.join(fake, "id"), "#!/bin/sh\necho 0\n", { mode: 0o755 });
    for (const args of [["--now", "--from", ""], ["--from", ""], ["--from"], ["--now", "--from"]]) {
      const ran = NodeChildProcess.spawnSync(
        "bash",
        [NodePath.join(ULTRA_DIR, "runner/rollback.sh"), "t1", ...args],
        { encoding: "utf8", env: { PATH: `${fake}:/usr/bin:/bin`, INVZ_OWN_UNIT: "1" } },
      );
      NodeAssert.equal(ran.status, 2, `${JSON.stringify(args)}: ${ran.stderr}`);
      NodeAssert.match(ran.stderr, /^usage: invz-rollback <zone> \[--now\] \[--from <sha>\]$/mu);
    }
  } finally {
    NodeFS.rmSync(fake, { recursive: true, force: true });
  }
});

NodeTest.test(
  "a signal in the middle of the recovery never lets setup.sh's exit take the stage away",
  () => {
    // The restart fails, so the files before go back; a TERM arrives while the first one moves (setup.sh's ssh gone).
    const mv = NodeChildProcess.spawnSync("sh", ["-c", "command -v mv"], {
      encoding: "utf8",
    }).stdout.trim();
    const { result, done } = swapRun(
      [
        'echo before > "$ROOT/kept"',
        'echo new | stage 644 "$ROOT/kept"',
        "back_up",
        // setup.sh's EXIT trap, as it decides.
        `trap '[ -n "\${KEEP_STAGE:-}" ] && echo "stage kept" || echo "stage removed"' EXIT`,
        "switch_runner the.service",
      ].join("\n"),
      {
        systemctl:
          'if [ "$1" = restart ] && [ ! -e "$ROOT/.recovering" ]; then : > "$ROOT/.recovering"; exit 1; fi',
        tools: {
          mv:
            "#!/bin/sh\nfor last; do :; done\n" +
            'if [ -e "$ROOT/.recovering" ] && [ "$last" = "$ROOT/kept" ] && [ ! -e "$ROOT/.signalled" ]; then : > "$ROOT/.signalled"; kill -TERM "$PPID"; fi\n' +
            `exec ${mv} "$@"\n`,
        },
      },
    );
    try {
      NodeAssert.ok(
        NodeFS.existsSync(NodePath.join(result.root, ".signalled")),
        "the signal came mid-recovery",
      );
      NodeAssert.match(result.stdout, /^stage kept$/mu, result.stdout + result.stderr);
    } finally {
      done();
    }
  },
);

NodeTest.test(
  "a runner that can't be stopped for the recovery changes no file, and keeps the stage",
  () => {
    const { result, done } = swapRun(
      [
        'echo before > "$ROOT/kept"',
        'echo new | stage 644 "$ROOT/kept"',
        "back_up",
        'switch_runner the.service || { echo "kept=${KEEP_STAGE:-}"; exit 1; }',
      ].join("\n"),
      {
        // The restart fails; then the stop the recovery asks for fails too.
        systemctl: [
          'if [ "$1" = restart ] && [ ! -e "$ROOT/.recovering" ]; then : > "$ROOT/.recovering"; exit 1; fi',
          'if [ "$1" = stop ] && [ -e "$ROOT/.recovering" ]; then exit 1; fi',
        ].join("\n"),
      },
    );
    try {
      NodeAssert.equal(result.status, 1, result.stderr);
      NodeAssert.match(result.stdout, /^kept=1$/mu);
      NodeAssert.match(
        result.stderr,
        /^the\.service couldn't be stopped: files left unchanged; stage kept at \/\S+$/mu,
      );
      // Nothing of the recovery ran past the stop: no file back, no reload, no restart.
      NodeAssert.equal(result.read("kept"), "new\n");
      const failed = result.calls.lastIndexOf("systemctl stop the.service");
      NodeAssert.deepEqual(result.calls.slice(failed + 1), []);
    } finally {
      done();
    }
  },
);
