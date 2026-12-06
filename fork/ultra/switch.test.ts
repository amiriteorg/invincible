// Run: node --test fork/ultra/switch.test.ts
// A zone's release goes live (fork/ultra/switch.sh, as release.sh runs it) in folders here: the database's snapshot is in
// place before current moves, one that isn't whole (or kept) stops the release, five stay; current and the two others placed
// most recently stay. Root's commands are stood in for; GNU's ln and mv (gln, gmv on a Mac) and Bash 5 do the moving.
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

const ULTRA = import.meta.dirname;
/** A command's whole path, found before the stand-ins are on PATH: a stand-in named ln must never run itself. */
const which = (command: string) =>
  NodeChildProcess.spawnSync("sh", ["-c", `command -v ${command}`], {
    encoding: "utf8",
  }).stdout.trim();
const gnuTool = (tool: string) =>
  [tool, `g${tool}`]
    .map(which)
    .find(
      (path) =>
        path.startsWith("/") &&
        NodeChildProcess.spawnSync(path, ["--version"], { encoding: "utf8" }).stdout?.includes(
          "GNU",
        ),
    ) ?? null;
/** GNU's ln and mv, which switch.sh's moves need (-T), by their whole paths; null where there are none. */
const GNU = (["ln", "mv"] as const).map(gnuTool);
/** A Bash of 5 or more (switch.sh reads EPOCHREALTIME), as Ultra has; a Mac's own is 3.2. */
const BASH = ["bash", "/opt/homebrew/bin/bash", "/usr/local/bin/bash", "/bin/bash"].find(
  (bash) =>
    Number(
      NodeChildProcess.spawnSync(bash, ["-c", "echo ${BASH_VERSINFO[0]}"], { encoding: "utf8" })
        .stdout,
    ) >= 5,
);
const gnu =
  GNU.every((tool) => tool !== null) && BASH !== undefined
    ? {}
    : { skip: "no GNU ln and mv, or no Bash 5, here (on a Mac: brew install coreutils bash)" };

const sha = (n: number) => `${String(n).repeat(12).slice(0, 12)}${"0".repeat(28)}`;
const A = sha(1);
const B = sha(2);

/** A database as the zone's server keeps it (WAL), with its threads and migrations; `broken` makes one index disagree. */
function database(path: string, threads: number, broken = false) {
  const made = NodeChildProcess.spawnSync(
    "python3",
    [
      "-I",
      "-c",
      `import sqlite3, sys
db = sqlite3.connect(sys.argv[1]); db.execute("PRAGMA journal_mode=WAL")
db.execute("CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT PRIMARY KEY)")
db.executemany("INSERT INTO orchestration_v2_projection_threads VALUES (?)", [(f"t{i}",) for i in range(int(sys.argv[2]))])
db.execute("CREATE TABLE effect_sql_migrations (migration_id INTEGER PRIMARY KEY, created_at TEXT, name TEXT)")
db.executemany("INSERT INTO effect_sql_migrations VALUES (?, '', ?)", [(i, f"m{i}") for i in range(1, 131)])
db.execute("CREATE INDEX by_name ON effect_sql_migrations (name)")
db.commit()
if sys.argv[3] == "1":
    db.execute("PRAGMA writable_schema=ON")
    db.execute("UPDATE sqlite_schema SET sql = 'CREATE INDEX by_name ON effect_sql_migrations (created_at)' WHERE name = 'by_name'")
    db.commit()
db.close()`,
      path,
      String(threads),
      broken ? "1" : "0",
    ],
    { encoding: "utf8" },
  );
  NodeAssert.equal(made.status, 0, made.stderr);
}

const STUBS: Readonly<Record<string, string>> = {
  // date as the zone's names ask it: a second of its own each time (a snapshot's name is its second), as on a machine
  // slower than a test. Anything else, the real date.
  date: [
    `[ "$*" = "-u +%Y%m%dT%H%M%SZ" ] || exec '${which("date")}' "$@"`,
    'n=$(($(cat "$STATE/clock" 2> /dev/null || echo 0) + 1)); echo "$n" > "$STATE/clock"',
    "printf '20261206T%06dZ\\n' \"$n\"",
  ].join("\n"),
  // runuser -u <user> -- <command...>, as whoever runs the test.
  runuser: 'echo "runuser $*" >> "$CALLS"; while [ "$1" != -- ]; do shift; done; shift; exec "$@"',
  // systemd-run [options] <command...>: the command, here.
  "systemd-run":
    'echo "systemd-run $*" >> "$CALLS"; while [ $# -gt 0 ]; do case $1 in -p) shift 2 ;; -*) shift ;; *) break ;; esac; done; exec "$@"',
  // systemctl for the zone's unit: a stop it remembers (inactive, no main process) till the next start; a restart that
  // fails once where told; the main process as the stand-in curl may have replaced it.
  systemctl: [
    'echo "systemctl $*" >> "$CALLS"',
    'case "$1 ${3:-}" in',
    '  "stop "*) touch "$STATE/stopped" ;;',
    '  "restart "* | "start "*)',
    '    rm -f "$STATE/stopped" "$STATE/asks" "$STATE/mainpid"',
    '    if [ "$1" = restart ] && [ -e "$STATE/restart-fails" ]; then rm -f "$STATE/restart-fails"; exit 1; fi ;;',
    '  "is-active "*) if [ -e "$STATE/stopped" ]; then [ "$2" = --quiet ] || echo inactive; exit 3; fi; [ "$2" = --quiet ] || echo active ;;',
    '  "show MainPID") if [ -e "$STATE/stopped" ]; then echo 0; else cat "$STATE/mainpid" 2> /dev/null || echo 4242; fi ;;',
    '  "show NRestarts") echo 0 ;;',
    "esac",
  ].join("\n"),
  // The zone's server answers where current's release says it does. At the nth answer after a restart (bump-at), the
  // process answering is another one than the restart started: systemd replaced it.
  curl: [
    '[ -e "$CURRENT/answers" ] || exit 1',
    'n=$(($(cat "$STATE/asks" 2> /dev/null || echo 0) + 1)); echo "$n" > "$STATE/asks"',
    '[ "$n" != "$(cat "$STATE/bump-at" 2> /dev/null)" ] || echo 4343 > "$STATE/mainpid"',
  ].join("\n"),
  sleep: "true",
  // Every move of current: what the snapshots' folder held as it moved. A snapshot's keeping fails where told to.
  mv: [
    'if [ "${*: -1}" = "$CURRENT" ]; then n=$(ls "$STATE" | grep -c "^at-move" || true); ls "$BACKUPS" > "$STATE/at-move-$n" 2> /dev/null || true; fi',
    'case "$1" in *.sqlite.new) [ ! -e "$STATE/keeping-fails" ] || exit 1 ;; esac',
    'case "${*: -1}" in */history.incomplete) [ ! -e "$STATE/marking-fails" ] || exit 1 ;; esac',
    'exec "$GNU_MV" "$@"',
  ].join("\n"),
  ln: 'exec "$GNU_LN" "$@"',
};

/**
 * A zone in folders of its own: its releases (each folder a minute newer than the one before, as tar may leave them), what
 * the history says was placed (oldest first), and current.
 */
function zone(options: {
  releases: ReadonlyArray<string>;
  current?: string;
  placed?: ReadonlyArray<string>;
  answers?: ReadonlyArray<string>;
  threads?: number | null;
  /** false: no unit staged, before a release or after; each release otherwise finds one, as both callers stage one. */
  staged?: boolean;
}) {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "inv-switch-"));
  // The zone's unit in place, whose ExecStart names its node, and the one a release brings, staged beside it as deploy.sh
  // leaves it.
  const unit = NodePath.join(root, "invz-t1.service");
  const staged = NodePath.join(root, ".invz-t1.service.new");
  NodeFS.writeFileSync(NodePath.join(root, "node"), "a node\n");
  const unitText = (note: string) =>
    `[Service]\nExecStart=${NodePath.join(root, "node")} /opt/invz-t1/current/apps/server/dist/bin.mjs serve\n# ${note}\n`;
  NodeFS.writeFileSync(unit, unitText("the unit in place"));
  const base = NodePath.join(root, "opt");
  const data = NodePath.join(root, "userdata");
  const backups = NodePath.join(root, "backups");
  const state = NodePath.join(root, "state");
  const bin = NodePath.join(root, "bin");
  for (const dir of [data, state, bin]) NodeFS.mkdirSync(dir, { recursive: true });
  const t0 = 1_700_000_000;
  options.releases.forEach((release, index) => {
    const dir = NodePath.join(base, "releases", release);
    NodeFS.mkdirSync(NodePath.join(dir, "apps/server/dist"), { recursive: true });
    if (options.answers?.includes(release)) NodeFS.writeFileSync(NodePath.join(dir, "answers"), "");
    NodeFS.utimesSync(dir, t0 + index * 60, t0 + index * 60);
  });
  if (options.current !== undefined)
    NodeFS.symlinkSync(`releases/${options.current}`, NodePath.join(base, "current"));
  if (options.placed !== undefined)
    NodeFS.writeFileSync(
      NodePath.join(base, "history"),
      options.placed
        .map((release, index) => `2026120${index + 1}T000000Z placed ${release}\n`)
        .join(""),
    );
  if (options.threads !== null)
    database(NodePath.join(data, "statev2.sqlite"), options.threads ?? 3);
  for (const [name, body] of Object.entries(STUBS))
    NodeFS.writeFileSync(NodePath.join(bin, name), `#!/usr/bin/env bash\n${body}\n`, {
      mode: 0o755,
    });
  const run = (...args: string[]) => {
    if (options.staged !== false && !NodeFS.existsSync(staged))
      NodeFS.writeFileSync(staged, unitText("the unit the release brings"));
    const script = [
      NodeFS.readFileSync(NodePath.join(ULTRA, "zone.sh"), "utf8"),
      `ZONE_BASE='${base}' ZONE_DATA='${data}' ZONE_BACKUPS='${backups}' INVZ_LIB='${ULTRA}'`,
      `ZONE_UNIT_FILE='${unit}' ZONE_UNIT_STAGED='${staged}' ZONE_STARTED='${NodePath.join(state, "started")}'`,
      NodeFS.readFileSync(NodePath.join(ULTRA, "switch.sh"), "utf8"),
      "set -euo pipefail",
      'switch_to "$@"',
    ].join("\n");
    const ran = NodeChildProcess.spawnSync(BASH ?? "bash", ["-s", "--", ...args], {
      input: script,
      encoding: "utf8",
      env: {
        PATH: `${bin}:${process.env.PATH}`,
        INVAPP_ZONE: "t1",
        INVAPP_PORT: "7400",
        INVZ_WATCH_SECONDS: "2",
        CALLS: NodePath.join(state, "calls"),
        STATE: state,
        BACKUPS: backups,
        CURRENT: NodePath.join(base, "current"),
        GNU_LN: GNU[0] ?? "ln",
        GNU_MV: GNU[1] ?? "mv",
      },
    });
    const calls = NodeFS.existsSync(NodePath.join(state, "calls"))
      ? NodeFS.readFileSync(NodePath.join(state, "calls"), "utf8")
      : "";
    return { ...ran, calls };
  };
  const read = {
    current: () => NodeFS.readlinkSync(NodePath.join(base, "current")),
    releases: () => NodeFS.readdirSync(NodePath.join(base, "releases")).sort(),
    snapshots: () => (NodeFS.existsSync(backups) ? NodeFS.readdirSync(backups).sort() : []),
    atMove: () =>
      NodeFS.readdirSync(state)
        .filter((name) => name.startsWith("at-move-"))
        .sort()
        .map((name) =>
          NodeFS.readFileSync(NodePath.join(state, name), "utf8").split("\n").filter(Boolean),
        ),
  };
  return {
    root,
    base,
    data,
    backups,
    state,
    unit,
    staged,
    unitText,
    run,
    read,
    done: () => NodeFS.rmSync(root, { recursive: true, force: true }),
  };
}

const SNAPSHOT_OF_A = new RegExp(`^${A.slice(0, 12)}-\\d{8}T\\d{6}Z\\.sqlite$`);

NodeTest.test(
  "the database's snapshot is in place, whole and root's alone, before current moves",
  gnu,
  () => {
    const z = zone({ releases: [A, B], current: A, answers: [B] });
    try {
      const ran = z.run(B);
      NodeAssert.equal(ran.status, 0, ran.stdout + ran.stderr);
      NodeAssert.equal(z.read.current(), `releases/${B}`);
      const [first] = z.read.atMove();
      NodeAssert.equal(first?.length, 1, `at the move: ${first}`);
      NodeAssert.match(first![0]!, SNAPSHOT_OF_A);
      const file = NodePath.join(z.backups, first![0]!);
      NodeAssert.equal(NodeFS.statSync(file).mode & 0o777, 0o600);
      NodeAssert.equal(NodeFS.statSync(z.backups).mode & 0o777, 0o700);
      // Read by the zone's user, checked by nobody (systemd-run), both stood in for here.
      NodeAssert.match(
        ran.calls,
        new RegExp(`^runuser -u invz-t1 -- .* snapshot ${z.data}/statev2\\.sqlite$`, "m"),
      );
      NodeAssert.match(
        ran.calls,
        /^systemd-run .*-p DynamicUser=yes .*-p PrivateNetwork=yes .*userdata\.py check$/m,
      );
      const checked = NodeChildProcess.spawnSync(
        "python3",
        ["-I", NodePath.join(ULTRA, "userdata.py"), "check"],
        {
          input: NodeFS.readFileSync(file),
          encoding: "utf8",
        },
      );
      NodeAssert.equal(checked.stdout.trim(), "ok 3 130");
      NodeAssert.match(ran.stdout, /snapshotted, whole \(3 threads, migration 130\)/);
      NodeAssert.ok(ran.calls.indexOf("snapshot") < ran.calls.indexOf("systemctl restart"));
    } finally {
      z.done();
    }
  },
);

for (const [why, setUp] of [
  [
    "isn't whole (an index that disagrees with its table)",
    (z: ReturnType<typeof zone>) => database(NodePath.join(z.data, "statev2.sqlite"), 3, true),
  ],
  [
    "isn't a database",
    (z: ReturnType<typeof zone>) =>
      NodeFS.writeFileSync(NodePath.join(z.data, "statev2.sqlite"), "not a database\n"),
  ],
] as const)
  NodeTest.test(`a database that ${why} stops the release before current moves`, gnu, () => {
    const z = zone({ releases: [A, B], current: A, answers: [B], threads: null });
    try {
      setUp(z);
      const ran = z.run(B);
      NodeAssert.equal(ran.status, 1, ran.stdout + ran.stderr);
      NodeAssert.match(
        ran.stderr,
        /no release of [0-9a-f]{40}: no snapshot of the database to go back to/,
      );
      NodeAssert.equal(z.read.current(), `releases/${A}`);
      NodeAssert.deepEqual(z.read.snapshots(), []);
      NodeAssert.doesNotMatch(ran.calls, /systemctl restart/);
    } finally {
      z.done();
    }
  });

NodeTest.test(
  "a refused release leaves the zone's unit as it was, byte for byte, and drops the one it brought",
  gnu,
  () => {
    const z = zone({ releases: [A, B], current: A, answers: [B], threads: null });
    try {
      database(NodePath.join(z.data, "statev2.sqlite"), 3, true);
      const before = NodeFS.readFileSync(z.unit);
      const ran = z.run(B);
      NodeAssert.equal(ran.status, 1, ran.stdout + ran.stderr);
      NodeAssert.ok(NodeFS.readFileSync(z.unit).equals(before));
      NodeAssert.ok(!NodeFS.existsSync(z.staged));
    } finally {
      z.done();
    }
  },
);

NodeTest.test(
  "a release past its gate puts its unit in place; one that doesn't answer puts the one before back",
  gnu,
  () => {
    const z = zone({ releases: [A, B, sha(3)], current: A, answers: [A, B] });
    try {
      NodeAssert.equal(z.run(B).status, 0);
      NodeAssert.match(NodeFS.readFileSync(z.unit, "utf8"), /the unit the release brings/);
      NodeAssert.ok(!NodeFS.existsSync(z.staged));
      // sha(3) brings another unit, and doesn't answer: B comes back, and so does B's unit.
      NodeFS.writeFileSync(z.staged, z.unitText("a third"));
      const ran = z.run(sha(3));
      NodeAssert.equal(ran.status, 1);
      NodeAssert.equal(z.read.current(), `releases/${B}`);
      NodeAssert.match(NodeFS.readFileSync(z.unit, "utf8"), /the unit the release brings/);
    } finally {
      z.done();
    }
  },
);

NodeTest.test("a release with no unit staged for it is refused before anything moves", gnu, () => {
  const z = zone({ releases: [A, B], current: A, answers: [B], staged: false });
  try {
    const unit = NodeFS.readFileSync(z.unit);
    const ran = z.run(B);
    NodeAssert.equal(ran.status, 1, ran.stdout + ran.stderr);
    NodeAssert.match(ran.stderr, /no release of [0-9a-f]{40}: no unit staged for it/);
    NodeAssert.equal(z.read.current(), `releases/${A}`);
    NodeAssert.ok(NodeFS.readFileSync(z.unit).equals(unit));
    NodeAssert.deepEqual(z.read.snapshots(), []);
    NodeAssert.doesNotMatch(ran.calls, /systemctl restart/);
  } finally {
    z.done();
  }
});

NodeTest.test(
  "a restart that fails or doesn't answer puts the unit before back, onto the same release too, which starts again",
  gnu,
  () => {
    for (const how of ["fails", "doesn't answer"] as const) {
      const z = zone({ releases: [A], current: A, answers: how === "fails" ? [A] : [] });
      try {
        if (how === "fails") NodeFS.writeFileSync(NodePath.join(z.state, "restart-fails"), "");
        const unit = NodeFS.readFileSync(z.unit);
        const ran = z.run(A);
        NodeAssert.equal(ran.status, 1, ran.stdout + ran.stderr);
        NodeAssert.ok(NodeFS.readFileSync(z.unit).equals(unit), how);
        // Started again under the unit before, after the start limit is cleared; the release failed all the same.
        NodeAssert.equal(ran.calls.match(/^systemctl restart/gm)?.length, 2, how);
        NodeAssert.ok(
          ran.calls.lastIndexOf("systemctl reset-failed") <
            ran.calls.lastIndexOf("systemctl restart"),
          how,
        );
        NodeAssert.match(
          ran.stderr,
          how === "fails"
            ? /^111111111111 runs again under the unit before, and answers; the release failed all the same$/m
            : /^111111111111 doesn't answer under the unit before either: a person looks$/m,
        );
      } finally {
        z.done();
      }
    }
  },
);

NodeTest.test(
  "a release whose process was replaced, before it answered or as its watch ended, isn't live",
  gnu,
  () => {
    for (const at of ["1", "2"]) {
      const z = zone({ releases: [A, B], current: A, answers: [A, B] });
      try {
        // The nth answer after the restart is another process's: 1, the first (readiness); 2, the watch's last.
        NodeFS.writeFileSync(NodePath.join(z.state, "bump-at"), at);
        const ran = z.run(B);
        NodeAssert.equal(ran.status, 1, ran.stdout + ran.stderr);
        NodeAssert.match(ran.stderr, /doesn't stay up/, at);
        NodeAssert.equal(z.read.current(), `releases/${A}`, at);
        NodeAssert.doesNotMatch(
          NodeFS.readFileSync(NodePath.join(z.base, "history"), "utf8"),
          new RegExp(` live ${B}$`, "m"),
          at,
        );
      } finally {
        z.done();
      }
    }
  },
);

NodeTest.test(
  "a release that didn't finish leaves the unit the zone ran under to go back to, not its own",
  gnu,
  () => {
    const z = zone({ releases: [A, B], current: A, answers: [A] });
    try {
      // Cut short once its unit had gone in: the zone's unit is its, the one the zone ran under kept beside it.
      const ranUnder = z.unitText("the unit the zone ran under");
      NodeFS.writeFileSync(`${z.staged}.before`, ranUnder);
      NodeFS.writeFileSync(z.unit, z.unitText("the unit of a release cut short"));
      const ran = z.run(B);
      NodeAssert.equal(ran.status, 1, ran.stdout + ran.stderr);
      NodeAssert.match(
        ran.stdout,
        /an earlier release didn't finish: the unit before it stays the one to go back to/,
      );
      NodeAssert.equal(NodeFS.readFileSync(z.unit, "utf8"), ranUnder);
      NodeAssert.equal(z.read.current(), `releases/${A}`);
    } finally {
      z.done();
    }
  },
);

NodeTest.test(
  "the unit before stays beside the zone's till a release answers, and goes then",
  gnu,
  () => {
    const z = zone({ releases: [A, B], current: A, answers: [B] });
    try {
      // An earlier release that didn't finish left it.
      NodeFS.writeFileSync(`${z.staged}.before`, z.unitText("the unit the zone ran under"));
      const ran = z.run(B);
      NodeAssert.equal(ran.status, 0, ran.stdout + ran.stderr);
      NodeAssert.ok(!NodeFS.existsSync(`${z.staged}.before`));
    } finally {
      z.done();
    }
  },
);

NodeTest.test(
  "current moves only with a restart: switch_to takes no --no-start, release.sh --candidate alone",
  gnu,
  () => {
    const z = zone({ releases: [A, B], current: A, answers: [A, B] });
    try {
      const ran = z.run(B, "--no-start");
      NodeAssert.equal(ran.status, 2, ran.stdout + ran.stderr);
      NodeAssert.match(ran.stderr, /^switch_to <sha>$/m);
      NodeAssert.equal(z.read.current(), `releases/${A}`);
      const release = NodeFS.readFileSync(NodePath.join(ULTRA, "release.sh"), "utf8");
      NodeAssert.match(
        release,
        /^case "\$\{3:-\}" in "" \| --candidate\) ;; \*\) echo "bad option/m,
      );
    } finally {
      z.done();
    }
  },
);

/** flock [-s] [-w seconds] <fd>, as util-linux's, on a file descriptor it inherits (a Mac has no flock). */
const FLOCK = `#!/usr/bin/env python3
import fcntl, sys, time
args = sys.argv[1:]
shared = "-s" in args
wait = float(args[args.index("-w") + 1]) if "-w" in args else None
fd = int(args[-1])
deadline = time.monotonic() + (wait or 0)
while True:
    try:
        fcntl.flock(fd, (fcntl.LOCK_SH if shared else fcntl.LOCK_EX) | fcntl.LOCK_NB)
        sys.exit(0)
    except OSError:
        if wait is not None and time.monotonic() >= deadline:
            sys.exit(1)
        time.sleep(0.1)
`;

/**
 * fork/release-ultra.sh, from a commit of its own, with its host stood in for: ssh runs the release's session here, where
 * release.sh is a probe that writes down what it finds as it starts (the zone's lock, the unit staged) and ends as told.
 */
function manual(option: string | null, probeExit = 0) {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "inv-manual-"));
  const at = (...parts: string[]) => NodePath.join(root, ...parts);
  for (const dir of ["repo/fork/ultra", "host", "bin"])
    NodeFS.mkdirSync(at(dir), { recursive: true });
  NodeFS.copyFileSync(
    NodePath.join(ULTRA, "../release-ultra.sh"),
    at("repo/fork/release-ultra.sh"),
  );
  for (const file of ["switch.sh", "invz.service", "gate.sh"])
    NodeFS.copyFileSync(NodePath.join(ULTRA, file), at("repo/fork/ultra", file));
  NodeFS.writeFileSync(
    at("repo/fork/ultra/zone.sh"),
    `${NodeFS.readFileSync(NodePath.join(ULTRA, "zone.sh"), "utf8")}ZONE_LOCK='${at("host/zone.lock")}' ZONE_UNIT_STAGED='${at("host/staged")}' ZONE_ETC='${at("host/etc")}'\n`,
  );
  // With its #!: a file with none, bash runs in a copy of itself, which crashed once (SIGSEGV) on a Mac here.
  NodeFS.writeFileSync(
    at("repo/fork/sync-ultra.sh"),
    `#!/usr/bin/env bash\necho "sync $*" >> '${at("host/log")}'\n`,
    {
      mode: 0o755,
    },
  );
  NodeFS.writeFileSync(
    at("repo/fork/ultra/release.sh"),
    [
      "{",
      `  python3 -I -c 'import fcntl, sys; fcntl.flock(open(sys.argv[1]), fcntl.LOCK_EX | fcntl.LOCK_NB)' "$ZONE_LOCK" 2> /dev/null && echo "lock free" || echo "lock held"`,
      `  if [ -f "$ZONE_UNIT_STAGED" ]; then cp "$ZONE_UNIT_STAGED" '${at("host/seen")}'; echo staged; else echo "staged: none"; fi`,
      '  echo "release $*"',
      `} >> '${at("host/log")}'`,
      `exit ${probeExit}`,
      "",
    ].join("\n"),
  );
  const git = (...args: string[]) =>
    NodeChildProcess.execFileSync(
      "git",
      [
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@example.invalid",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ],
      { cwd: at("repo"), encoding: "utf8" },
    ).trim();
  git("init", "-q");
  git("add", "-A");
  git("-c", "core.hooksPath=/dev/null", "commit", "-qm", "a release");
  const stubs: Record<string, string> = {
    // The host: the gate's verdict, the release's session run here, anything else taken in and done.
    ssh: [
      "#!/usr/bin/env bash",
      'while [ "$1" = -o ]; do shift 2; done',
      "shift",
      `echo "ssh $*" >> '${at("host/log")}'`,
      'case "$*" in',
      '  *"runuser -u invbuild"*) cat > /dev/null; echo "gate passed: ${*##* } (12 suites)" ;;',
      '  *"bash -s -- "*) eval "$*" ;;',
      "  *) cat > /dev/null ;;",
      "esac",
      "",
    ].join("\n"),
    flock: FLOCK,
  };
  for (const [name, body] of Object.entries(stubs))
    NodeFS.writeFileSync(at("bin", name), body, { mode: 0o755 });
  const ran = NodeChildProcess.spawnSync(
    "bash",
    [at("repo/fork/release-ultra.sh"), ...(option === null ? [] : [option])],
    {
      encoding: "utf8",
      env: {
        PATH: `${at("bin")}:${process.env.PATH}`,
        INVAPP_BUILD_HOST: "root@ultra",
        INVAPP_ZONE: "t1",
        INVAPP_PORT: "7400",
      },
    },
  );
  const log = NodeFS.existsSync(at("host/log")) ? NodeFS.readFileSync(at("host/log"), "utf8") : "";
  const seen = NodeFS.existsSync(at("host/seen"))
    ? NodeFS.readFileSync(at("host/seen"), "utf8")
    : null;
  const sha = git("rev-parse", "HEAD");
  NodeFS.rmSync(root, { recursive: true, force: true });
  return { ran, log, seen, sha };
}

NodeTest.test(
  "a release by hand holds the zone's lock from staging to switching, in one session, built in a folder of its own",
  () => {
    const ok = manual(null);
    NodeAssert.equal(ok.ran.status, 0, ok.ran.stdout + ok.ran.stderr);
    const name = /^sync (rel-[0-9a-f]{12}-manual-\d{8}t\d{6}z)$/m.exec(ok.log)?.[1];
    NodeAssert.ok(name, ok.log);
    NodeAssert.match(ok.log, /^lock held$/m);
    // The unit this checkout brings, as the zone's, staged by the session that releases it.
    NodeAssert.equal(
      ok.seen,
      NodeFS.readFileSync(NodePath.join(ULTRA, "invz.service"), "utf8")
        .replaceAll("@ZONE@", "t1")
        .replaceAll("@PORT@", "7400"),
    );
    NodeAssert.match(ok.log, new RegExp(`^release ${name} ${ok.sha}$`, "m"));
    const sessions = ok.log.split("\n").filter((line) => /^ssh .*bash -s -- rel-/.test(line));
    NodeAssert.equal(sessions.length, 1, ok.log);
    NodeAssert.doesNotMatch(ok.log, /\/etc\/systemd\/system/);
    NodeAssert.ok(
      ok.log.indexOf(sessions[0]!) < ok.log.indexOf(`rm -rf /home/invrelease/src/${name}`),
      ok.log,
    );
    // Refused: its build stays for a look, and says where.
    const refused = manual(null, 1);
    NodeAssert.notEqual(refused.ran.status, 0);
    NodeAssert.doesNotMatch(refused.log, /rm -rf \/home\/invrelease\/src\//);
    NodeAssert.match(
      refused.ran.stderr,
      /its build stays in \/home\/invrelease\/src\/rel-[0-9a-f]{12}-manual-/,
    );
    // A candidate brings no unit: none is staged, under the lock all the same.
    const candidate = manual("--candidate");
    NodeAssert.equal(candidate.ran.status, 0, candidate.ran.stdout + candidate.ran.stderr);
    NodeAssert.match(candidate.log, /^lock held$/m);
    NodeAssert.match(candidate.log, /^staged: none$/m);
    NodeAssert.match(
      candidate.log,
      /^release rel-[0-9a-f]{12}-manual-\S+ [0-9a-f]{40} --candidate$/m,
    );
  },
);

NodeTest.test(
  "the zone's lock is root's alone, an older one tightened, wherever it is opened",
  () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "inv-lock-"));
    try {
      const open = (lock: string) =>
        NodeChildProcess.spawnSync(
          "bash",
          [
            "-c",
            `. '${NodePath.join(ULTRA, "zone.sh")}'; ZONE_LOCK='${lock}'; open_lock && flock -n 9 2> /dev/null; ls -l '${lock}' > /dev/null`,
          ],
          {
            encoding: "utf8",
            env: { PATH: process.env.PATH, INVAPP_ZONE: "t1", INVAPP_PORT: "7400" },
          },
        );
      const made = NodePath.join(dir, "made.lock");
      const older = NodePath.join(dir, "older.lock");
      NodeFS.writeFileSync(older, "", { mode: 0o644 });
      NodeFS.chmodSync(older, 0o644);
      for (const lock of [made, older]) {
        NodeAssert.equal(open(lock).status, 0);
        NodeAssert.equal(NodeFS.statSync(lock).mode & 0o777, 0o600, lock);
      }
      for (const [file, line] of [
        ["release.sh", /^\{ true >&9; \} 2> \/dev\/null \|\| open_lock$/m],
        ["runner/deploy.sh", /^open_lock$/m],
      ] as const) {
        const text = NodeFS.readFileSync(NodePath.join(ULTRA, file), "utf8");
        NodeAssert.match(text, line, file);
        NodeAssert.doesNotMatch(text, /exec 9> "\/run\//, file);
      }
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  },
);

NodeTest.test("the zone's Node switches under the zone's lock, by one rename", gnu, async () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "inv-node-"));
  const at = (...parts: string[]) => NodePath.join(dir, ...parts);
  let release: NodeChildProcess.ChildProcess | undefined;
  let switching: NodeChildProcess.ChildProcess | undefined;
  let same: NodeChildProcess.ChildProcess | undefined;
  try {
    for (const one of ["base/node-v1", "base/node-v2", "bin"])
      NodeFS.mkdirSync(at(one), { recursive: true });
    NodeFS.symlinkSync("node-v1", at("base/node"));
    NodeFS.writeFileSync(at("bin/ln"), `#!/usr/bin/env bash\nexec '${GNU[0]}' "$@"\n`, {
      mode: 0o755,
    });
    NodeFS.writeFileSync(at("bin/mv"), `#!/usr/bin/env bash\nexec '${GNU[1]}' "$@"\n`, {
      mode: 0o755,
    });
    // flock as util-linux's, that says when it waits.
    NodeFS.writeFileSync(
      at("bin/flock"),
      "#!/usr/bin/env python3\nimport fcntl, sys, time\nsaid = False\nwhile True:\n    try:\n        fcntl.flock(int(sys.argv[-1]), fcntl.LOCK_EX | fcntl.LOCK_NB)\n        sys.exit(0)\n    except OSError:\n        if not said:\n            print('waits', flush=True)\n            said = True\n        time.sleep(0.05)\n",
      { mode: 0o755 },
    );
    // A release holds the zone's lock, as deploy.sh does, till its stdin ends.
    NodeFS.writeFileSync(at("zone.lock"), "");
    release = NodeChildProcess.spawn(
      "python3",
      [
        "-I",
        "-c",
        "import fcntl, sys; f = open(sys.argv[1]); fcntl.flock(f, fcntl.LOCK_EX); print('held', flush=True); sys.stdin.read()",
        at("zone.lock"),
      ],
      { stdio: ["pipe", "pipe", "ignore"] },
    );
    await new Promise<void>((resolve) => release!.stdout!.once("data", () => resolve()));
    // Already the Node asked for (setup.sh run again for its rules, say): nothing waits for the release, nothing moves.
    same = NodeChildProcess.spawn(
      BASH ?? "bash",
      [
        "-c",
        `. '${NodePath.join(ULTRA, "zone.sh")}'; ZONE_BASE='${at("base")}' ZONE_LOCK='${at("zone.lock")}'; use_node v1`,
      ],
      {
        env: { PATH: `${at("bin")}:${process.env.PATH}`, INVAPP_ZONE: "t1", INVAPP_PORT: "7400" },
        stdio: ["ignore", "pipe", "ignore"],
      },
    );
    const sameEnded = new Promise<string>((resolve) =>
      same!.once("exit", (code) => resolve(`ended ${code}`)),
    );
    const sameWaits = new Promise<string>((resolve) =>
      same!.stdout!.once("data", () => resolve("waits")),
    );
    NodeAssert.equal(await Promise.race([sameWaits, sameEnded]), "ended 0");
    NodeAssert.equal(NodeFS.readlinkSync(at("base/node")), "node-v1");
    // Another Node waits for it.
    switching = NodeChildProcess.spawn(
      BASH ?? "bash",
      [
        "-c",
        `. '${NodePath.join(ULTRA, "zone.sh")}'; ZONE_BASE='${at("base")}' ZONE_LOCK='${at("zone.lock")}'; use_node v2`,
      ],
      {
        env: { PATH: `${at("bin")}:${process.env.PATH}`, INVAPP_ZONE: "t1", INVAPP_PORT: "7400" },
        stdio: ["ignore", "pipe", "ignore"],
      },
    );
    const switched = new Promise<number | null>((resolve) => switching!.once("exit", resolve));
    const waits = new Promise<string>((resolve) =>
      switching!.stdout!.once("data", () => resolve("waits")),
    );
    // It waits for the release's lock, and the Node stays as it was meanwhile.
    NodeAssert.equal(await Promise.race([waits, switched.then(() => "ended")]), "waits");
    NodeAssert.equal(NodeFS.readlinkSync(at("base/node")), "node-v1");
    release.stdin!.end();
    NodeAssert.equal(await switched, 0);
    NodeAssert.equal(NodeFS.readlinkSync(at("base/node")), "node-v2");
    NodeAssert.ok(!NodeFS.existsSync(at("base/.node")));
    // setup.sh switches it so, and no longer by hand.
    const setup = NodeFS.readFileSync(NodePath.join(ULTRA, "setup.sh"), "utf8");
    NodeAssert.match(setup, /^use_node "\$NODE"$/m);
    NodeAssert.doesNotMatch(setup, /ln -sfnT "node-/);
  } finally {
    same?.kill();
    switching?.kill();
    release?.kill();
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

NodeTest.test("the five newest snapshots stay", gnu, () => {
  const z = zone({ releases: [A, B], current: A, answers: [B] });
  try {
    NodeFS.mkdirSync(z.backups);
    const old = [1, 2, 3, 4, 5, 6].map((day) => `${A.slice(0, 12)}-2026110${day}T000000Z.sqlite`);
    old.forEach((name, index) => {
      NodeFS.writeFileSync(NodePath.join(z.backups, name), "");
      NodeFS.utimesSync(
        NodePath.join(z.backups, name),
        1_700_000_000 + index,
        1_700_000_000 + index,
      );
    });
    NodeAssert.equal(z.run(B).status, 0);
    const kept = z.read.snapshots();
    NodeAssert.equal(kept.length, 5, kept.join(" "));
    NodeAssert.deepEqual(
      kept.filter((name) => old.includes(name)),
      old.slice(2),
    );
  } finally {
    z.done();
  }
});

NodeTest.test("a snapshot that can't be set aside goes, and says so", gnu, () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "inv-set-aside-"));
  try {
    const snapshot = NodePath.join(dir, `${A.slice(0, 12)}-20261206T120000Z.sqlite`);
    NodeFS.writeFileSync(snapshot, "a snapshot\n");
    // Its rename refused (a stand-in mv that fails), as on a folder that takes no new name.
    NodeFS.mkdirSync(NodePath.join(dir, "bin"));
    NodeFS.writeFileSync(NodePath.join(dir, "bin", "mv"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const ran = NodeChildProcess.spawnSync(
      BASH ?? "bash",
      ["-c", `. '${NodePath.join(ULTRA, "switch.sh")}'; set_aside '${snapshot}'`],
      {
        encoding: "utf8",
        env: { ...process.env, PATH: `${NodePath.join(dir, "bin")}:${process.env.PATH}` },
      },
    );
    NodeAssert.ok(!NodeFS.existsSync(snapshot));
    NodeAssert.match(ran.stderr, new RegExp(`^couldn't set ${snapshot} aside; removed it$`, "m"));
  } finally {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

NodeTest.test("the five newest snapshots set aside stay too, and older ones go", gnu, () => {
  const z = zone({ releases: [A, B], current: A, answers: [B] });
  try {
    NodeFS.mkdirSync(z.backups);
    // The oldest a second copy by one name (numbered): it counts as any other.
    const aside = [1, 2, 3, 4, 5, 6, 7].map(
      (day) => `${A.slice(0, 12)}-2026110${day}T000000Z.sqlite${day === 1 ? ".2" : ""}.suspect`,
    );
    aside.forEach((name, index) => {
      NodeFS.writeFileSync(NodePath.join(z.backups, name), "");
      NodeFS.utimesSync(
        NodePath.join(z.backups, name),
        1_700_000_000 + index,
        1_700_000_000 + index,
      );
    });
    NodeAssert.equal(z.run(B).status, 0);
    NodeAssert.deepEqual(
      z.read.snapshots().filter((name) => name.endsWith(".suspect")),
      aside.slice(2),
    );
  } finally {
    z.done();
  }
});

NodeTest.test(
  "a zone's first release, with no live release and no database yet, needs no snapshot",
  gnu,
  () => {
    const z = zone({ releases: [A, B], answers: [B], threads: null });
    try {
      const ran = z.run(B);
      NodeAssert.equal(ran.status, 0, ran.stderr);
      NodeAssert.equal(z.read.current(), `releases/${B}`);
      NodeAssert.deepEqual(z.read.snapshots(), []);
    } finally {
      z.done();
    }
  },
);

NodeTest.test("a zone with a live release and no database refuses the release", gnu, () => {
  const z = zone({ releases: [A, B], current: A, answers: [B], threads: null });
  try {
    const ran = z.run(B);
    NodeAssert.equal(ran.status, 1, ran.stdout + ran.stderr);
    NodeAssert.match(
      ran.stderr,
      /111111111111 is live in zone t1, but there is no database at .*: a person looks/,
    );
    NodeAssert.equal(z.read.current(), `releases/${A}`);
    NodeAssert.doesNotMatch(ran.calls, /systemctl restart/);
  } finally {
    z.done();
  }
});

NodeTest.test("a snapshot that can't be kept stops the release before current moves", gnu, () => {
  const z = zone({ releases: [A, B], current: A, answers: [B] });
  try {
    NodeFS.writeFileSync(NodePath.join(z.state, "keeping-fails"), "");
    const ran = z.run(B);
    NodeAssert.equal(ran.status, 1, ran.stdout + ran.stderr);
    NodeAssert.match(ran.stderr, /the snapshot couldn't be kept as /);
    NodeAssert.equal(z.read.current(), `releases/${A}`);
    NodeAssert.deepEqual(z.read.snapshots(), []);
    NodeAssert.doesNotMatch(ran.calls, /systemctl restart/);
  } finally {
    z.done();
  }
});

NodeTest.test(
  "once a release answers, current and the two others placed most recently stay, whatever their folders' times",
  gnu,
  () => {
    const releases = [1, 2, 3, 4, 5, 6].map(sha);
    // Placed 1, 3, 2, 4, the folders' times saying otherwise; 6 was staged and never placed (a candidate).
    const z = zone({
      releases,
      current: releases[3],
      placed: [releases[0]!, releases[2]!, releases[1]!, releases[3]!],
      answers: [releases[4]!],
    });
    try {
      NodeFS.mkdirSync(NodePath.join(z.base, "releases", ".new-cut-short"));
      const ran = z.run(releases[4]!);
      NodeAssert.equal(ran.status, 0, ran.stdout + ran.stderr);
      NodeAssert.deepEqual(z.read.releases(), [releases[1], releases[3], releases[4]]);
      NodeAssert.equal(ran.stdout.match(/^pruned release /gm)?.length, 3);
      NodeAssert.match(
        NodeFS.readFileSync(NodePath.join(z.base, "history"), "utf8"),
        new RegExp(
          `placed ${releases[4]}\n(\\S+ live ${releases[3]}\n)?\\S+ live ${releases[4]}\n$`,
        ),
      );
    } finally {
      z.done();
    }
  },
);

NodeTest.test("a release gone back from stays, to go forward to again", gnu, () => {
  const C = sha(3);
  const D = sha(4);
  const z = zone({ releases: [A, B, C], current: C, placed: [A, B, C], answers: [A, B, C] });
  try {
    // Back to B, by hand: C, placed after it, stays to go forward to.
    NodeAssert.equal(z.run(B).status, 0);
    NodeAssert.deepEqual(z.read.releases(), [A, B, C]);
    NodeAssert.equal(z.run(C).status, 0);
    NodeAssert.equal(z.read.current(), `releases/${C}`);
    // D, staged now and placed: B and C, placed last before it, stay; A goes.
    NodeFS.mkdirSync(NodePath.join(z.base, "releases", D, "apps/server/dist"), { recursive: true });
    NodeFS.writeFileSync(NodePath.join(z.base, "releases", D, "answers"), "");
    const ran = z.run(D);
    NodeAssert.equal(ran.status, 0, ran.stderr);
    NodeAssert.deepEqual(z.read.releases(), [B, C, D]);
  } finally {
    z.done();
  }
});

NodeTest.test(
  "releases placed back and forth never push an older one out of the history",
  gnu,
  () => {
    const C = sha(3);
    const D = sha(4);
    // A placed once, then B and C 120 times over; D staged since, its folder the newest, and never placed.
    const flips = Array.from({ length: 120 }, (_, index) => (index % 2 === 0 ? B : C));
    const z = zone({
      releases: [A, B, C, D],
      current: C,
      placed: [A, ...flips],
      answers: [A, B, C, D],
    });
    try {
      const ran = z.run(B);
      NodeAssert.equal(ran.status, 0, ran.stdout + ran.stderr);
      // Current B and the two others placed most recently, C and A, stay: D goes, never A.
      NodeAssert.deepEqual(z.read.releases(), [A, B, C]);
      const history = NodeFS.readFileSync(NodePath.join(z.base, "history"), "utf8")
        .trimEnd()
        .split("\n");
      NodeAssert.deepEqual(
        history.filter((line) => line.split(" ")[1] === "placed").map((line) => line.split(" ")[2]),
        [A, C, B],
      );
    } finally {
      z.done();
    }
  },
);

NodeTest.test(
  "a history that can't be written stops pruning, release after release, and says so",
  gnu,
  () => {
    const Z = sha(9);
    const C = sha(3);
    const D = sha(4);
    // Z, the oldest folder, from before the history; A, B and C placed, C live.
    const z = zone({
      releases: [Z, A, B, C],
      current: C,
      placed: [A, B, C],
      answers: [A, B, C, D],
    });
    try {
      // The history can't be appended to (a folder in its place).
      NodeFS.rmSync(NodePath.join(z.base, "history"));
      NodeFS.mkdirSync(NodePath.join(z.base, "history"));
      const back = z.run(A);
      NodeAssert.equal(back.status, 0, back.stdout + back.stderr);
      NodeAssert.match(
        back.stderr,
        /history couldn't be written .*: nothing is pruned till it's repaired/,
      );
      NodeAssert.match(
        back.stderr,
        /nothing pruned: zone t1's history missed a placing .*history\.incomplete/,
      );
      NodeAssert.ok(NodeFS.existsSync(NodePath.join(z.base, "history.incomplete")));
      NodeAssert.ok(!NodeFS.existsSync(NodePath.join(z.base, "history.pending")));
      NodeFS.mkdirSync(NodePath.join(z.base, "releases", D, "apps/server/dist"), {
        recursive: true,
      });
      NodeFS.writeFileSync(NodePath.join(z.base, "releases", D, "answers"), "");
      const next = z.run(D);
      NodeAssert.equal(next.status, 0, next.stdout + next.stderr);
      NodeAssert.match(next.stderr, /nothing pruned: zone t1's history missed a placing/);
      NodeAssert.deepEqual(z.read.releases(), [Z, A, B, C, D].sort());
      // The history written again: the mark stays till a person removes it.
      NodeFS.rmSync(NodePath.join(z.base, "history"), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(z.base, "history"), `20261201T000000Z placed ${D}\n`);
      const again = z.run(C);
      NodeAssert.equal(again.status, 0, again.stdout + again.stderr);
      NodeAssert.match(
        NodeFS.readFileSync(NodePath.join(z.base, "history"), "utf8"),
        new RegExp(`placed ${C}\n(\\S+ live [0-9a-f]{40}\n)?\\S+ live ${C}\n$`),
      );
      NodeAssert.ok(NodeFS.existsSync(NodePath.join(z.base, "history.incomplete")));
      NodeAssert.ok(!NodeFS.existsSync(NodePath.join(z.base, "history.pending")));
      NodeAssert.deepEqual(z.read.releases(), [Z, A, B, C, D].sort());
    } finally {
      z.done();
    }
  },
);

NodeTest.test(
  "a history that can't be marked before current moves refuses the move, and the zone stays as it was",
  gnu,
  () => {
    const z = zone({ releases: [A, B], current: A, placed: [A], answers: [A, B] });
    try {
      // The mark can't be made: a link into a folder that isn't there, as a full disk would refuse it.
      NodeFS.symlinkSync(
        NodePath.join(z.root, "gone", "pending"),
        NodePath.join(z.base, "history.pending"),
      );
      const unit = NodeFS.readFileSync(z.unit);
      const history = NodeFS.readFileSync(NodePath.join(z.base, "history"), "utf8");
      const ran = z.run(B);
      NodeAssert.equal(ran.status, 1, ran.stdout + ran.stderr);
      NodeAssert.match(ran.stderr, /current not moved: zone t1's history can't be marked first/);
      NodeAssert.match(ran.stderr, /no release of [0-9a-f]{40}: current couldn't be moved to it/);
      NodeAssert.equal(z.read.current(), `releases/${A}`);
      NodeAssert.ok(NodeFS.readFileSync(z.unit).equals(unit));
      NodeAssert.equal(NodeFS.readFileSync(NodePath.join(z.base, "history"), "utf8"), history);
      NodeAssert.doesNotMatch(ran.calls, /systemctl restart/);
    } finally {
      z.done();
    }
  },
);

NodeTest.test(
  "a placing whose line and mark both can't be written after current moved still stops pruning",
  gnu,
  () => {
    const Z = sha(9);
    const C = sha(3);
    const z = zone({ releases: [Z, A, B, C], current: B, placed: [A, B], answers: [A, B, C] });
    try {
      // A full disk once current has moved: no line goes into the history (a folder in its place), and no mark is
      // written or renamed to history.incomplete (a link into a folder that isn't there; mv refused).
      NodeFS.rmSync(NodePath.join(z.base, "history"));
      NodeFS.mkdirSync(NodePath.join(z.base, "history"));
      NodeFS.symlinkSync(
        NodePath.join(z.root, "gone", "incomplete"),
        NodePath.join(z.base, "history.incomplete"),
      );
      NodeFS.writeFileSync(NodePath.join(z.state, "marking-fails"), "");
      const ran = z.run(C);
      NodeAssert.equal(ran.status, 0, ran.stdout + ran.stderr);
      NodeAssert.equal(z.read.current(), `releases/${C}`);
      NodeAssert.match(
        ran.stderr,
        /nothing pruned: zone t1's history missed a placing .*history\.pending/,
      );
      NodeAssert.deepEqual(z.read.releases(), [Z, A, B, C].sort());
    } finally {
      z.done();
    }
  },
);

NodeTest.test(
  "a mark a placing cut short left behind becomes history.incomplete, and nothing is pruned",
  gnu,
  () => {
    const Z = sha(9);
    const C = sha(3);
    const z = zone({ releases: [Z, A, B, C], current: B, placed: [A, B], answers: [A, B, C] });
    try {
      // A placing cut short once current had moved: its mark is there, its line maybe not. The server's start record says
      // B runs (with none, which release runs isn't guessed, and the release is refused).
      NodeFS.writeFileSync(NodePath.join(z.base, "history.pending"), "");
      NodeFS.writeFileSync(NodePath.join(z.state, "started"), `4242 ${B} node unit\n`);
      const ran = z.run(C);
      NodeAssert.equal(ran.status, 0, ran.stdout + ran.stderr);
      NodeAssert.ok(NodeFS.existsSync(NodePath.join(z.base, "history.incomplete")));
      NodeAssert.ok(!NodeFS.existsSync(NodePath.join(z.base, "history.pending")));
      NodeAssert.match(
        ran.stderr,
        /nothing pruned: zone t1's history missed a placing .*history\.incomplete/,
      );
      NodeAssert.deepEqual(z.read.releases(), [Z, A, B, C].sort());
    } finally {
      z.done();
    }
  },
);

NodeTest.test("with no history yet, the newest folders stay beside current", gnu, () => {
  const releases = [1, 2, 3, 4, 5, 6].map(sha);
  const z = zone({ releases, current: releases[3], answers: [releases[4]!] });
  try {
    const ran = z.run(releases[4]!);
    NodeAssert.equal(ran.status, 0, ran.stdout + ran.stderr);
    NodeAssert.deepEqual(z.read.releases(), [releases[3], releases[4], releases[5]]);
  } finally {
    z.done();
  }
});

NodeTest.test(
  "a release that doesn't answer goes back to the one before, and nothing is pruned",
  gnu,
  () => {
    const releases = [1, 2, 3, 4].map(sha);
    const z = zone({ releases, current: releases[2], answers: [releases[2]!] });
    try {
      const ran = z.run(releases[3]!);
      NodeAssert.equal(ran.status, 1);
      NodeAssert.match(ran.stderr, /doesn't stay up/);
      NodeAssert.match(ran.stderr, /back on /);
      NodeAssert.equal(z.read.current(), `releases/${releases[2]}`);
      NodeAssert.deepEqual(z.read.releases(), releases);
      NodeAssert.equal(ran.calls.match(/^systemctl restart/gm)?.length, 2);
    } finally {
      z.done();
    }
  },
);

NodeTest.test("release.sh puts a release live through switch.sh, after its checks", () => {
  const release = NodeFS.readFileSync(NodePath.join(ULTRA, "release.sh"), "utf8");
  NodeAssert.match(release, /^declare -F switch_to > \/dev\/null \|\| /m);
  NodeAssert.ok(release.trimEnd().endsWith('switch_to "$SHA"'));
  NodeAssert.doesNotMatch(release, /^point\(\)|ln -sfnT/m);
  for (const caller of ["../release-ultra.sh", "runner/deploy.sh"])
    NodeAssert.doesNotMatch(
      NodeFS.readFileSync(NodePath.join(ULTRA, caller), "utf8"),
      /zone\.sh"? "?\S*release\.sh/,
      `${caller} sends switch.sh between zone.sh and release.sh`,
    );
});
