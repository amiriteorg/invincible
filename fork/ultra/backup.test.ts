// Run: node --test fork/ultra/backup.test.ts
// A zone's data offsite (fork/ultra/backup.sh): packed by the zone's user, encrypted, put at a key of its own with its sha256,
// never overwritten or deleted; the drill reads the newest back. A folder stands in for the bucket (curl here refuses an
// overwrite, as its lock does), age's stand-in writes its header, and the pack opens with fork/ultra/userdata.py verify.
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

const ULTRA = import.meta.dirname;
const LIVE = `${"c".repeat(12)}${"0".repeat(28)}`;
const KEY_ID = "AKIDTEST0123456789";
const SECRET = "s3cretTEST9876543210abcdef";
const ENDPOINT = "https://account.r2.example.invalid";
const BUCKET = "invincible-backups";
const OBJECT = /^invz-t1\/\d{4}\/\d{2}\/\d{2}\/userdata-\d{8}T\d{6}Z\.tar\.gz\.age$/;

/** curl as backup.sh asks it, against a folder that stands for the bucket. */
const CURL = `#!/usr/bin/env node
const fs = require("node:fs"), path = require("node:path"), crypto = require("node:crypto");
const args = process.argv.slice(2);
let method = "GET", out = null, upload = null, dump = null, write = null, config = false, sigv4 = null, url = null, most = null;
const headers = {};
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === "-K") config = args[++i] === "-";
  else if (a === "-sS") {}
  else if (a === "--connect-timeout") ++i;
  else if (a === "--max-time") most = Number(args[++i]);
  else if (a === "--aws-sigv4") sigv4 = args[++i];
  else if (a === "-X") method = args[++i];
  else if (a === "-o") out = args[++i];
  else if (a === "-w") write = args[++i];
  else if (a === "-T") upload = args[++i];
  else if (a === "-D") dump = args[++i];
  else if (a === "-H") { const h = args[++i], at = h.indexOf(":"); headers[h.slice(0, at).trim().toLowerCase()] = h.slice(at + 1).trim(); }
  else if (!a.startsWith("-")) url = a;
  else { console.error("curl stand-in: no such option " + a); process.exit(2); }
}
const user = config ? (/^user = "([^"]*)"$/m.exec(fs.readFileSync(0, "utf8")) ?? [])[1] : undefined;
fs.appendFileSync(process.env.S3_LOG, JSON.stringify({ args, method, url, user, most }) + "\\n");
const reply = (status, body = Buffer.alloc(0), extra = {}) => {
  if (out) fs.writeFileSync(out, body);
  if (dump) fs.writeFileSync(dump, "HTTP/1.1 " + status + "\\r\\n" + Object.entries(extra).map(([k, v]) => k + ": " + v + "\\r\\n").join("") + "\\r\\n");
  if (write === "%{http_code}") process.stdout.write(String(status));
  process.exit(0);
};
// A bucket that never answers: curl gives up at its --max-time (exit 28, status 000), or waits forever with none.
if (fs.existsSync(path.join(process.env.BUCKET_DIR, ".silent"))) {
  if (most === null) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
  if (write === "%{http_code}") process.stdout.write("000");
  process.exit(28);
}
const u = new URL(url);
const [, bucket, ...rest] = u.pathname.split("/");
if (user !== process.env.S3_USER || sigv4 !== "aws:amz:auto:s3" || u.origin !== process.env.S3_ENDPOINT || bucket !== process.env.S3_BUCKET) reply(403);
const key = decodeURIComponent(rest.join("/")), dir = process.env.BUCKET_DIR;
const file = (k) => path.join(dir, encodeURIComponent(k));
if (method === "PUT") {
  // Held, where the test asks: its fifo opened first (r+ waits for no writer), then it says so, then it reads till the test
  // writes to it.
  const hold = path.join(dir, ".hold");
  if (fs.existsSync(hold)) {
    const fd = fs.openSync(hold, "r+");
    fs.writeSync(2, "stand-in: the upload goes, as pid " + process.pid + "\\n");
    fs.readSync(fd, Buffer.alloc(2), 0, 2, null);
    fs.closeSync(fd);
  }
  const body = fs.readFileSync(upload);
  if (crypto.createHash("sha256").update(body).digest("hex") !== headers["x-amz-content-sha256"]) reply(400);
  if (fs.existsSync(file(key))) reply(409);
  fs.writeFileSync(file(key), body);
  fs.writeFileSync(file(key) + ".meta", JSON.stringify({ sha256: headers["x-amz-meta-sha256"] }));
  reply(200);
}
if (method === "GET" && key === "" && u.searchParams.get("list-type") === "2") {
  const prefix = u.searchParams.get("prefix") ?? "";
  const keys = fs.readdirSync(dir).filter((n) => !n.endsWith(".meta")).map(decodeURIComponent).filter((k) => k.startsWith(prefix)).sort();
  reply(200, Buffer.from('<?xml version="1.0" encoding="UTF-8"?><ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><IsTruncated>false</IsTruncated>' +
    keys.map((k) => "<Contents><Key>" + k + "</Key><Size>" + fs.statSync(file(k)).size + "</Size></Contents>").join("") + "</ListBucketResult>"));
}
if (method === "GET") {
  if (!fs.existsSync(file(key))) reply(404);
  reply(200, fs.readFileSync(file(key)), { "x-amz-meta-sha256": JSON.parse(fs.readFileSync(file(key) + ".meta", "utf8")).sha256 });
}
reply(405);
`;

/** age -R <recipients>: the header age writes (to one X25519 recipient), then what it was given, as it is. */
const AGE = `#!/usr/bin/env bash
[ "$1" = -R ] && grep -q '^age1' "$2" || exit 1
printf 'age-encryption.org/v1\\n-> X25519 c3RhbmQtaW4\\nc3RhbmQtaW4gYm9keQ\\n--- c3RhbmQtaW4gbWFj\\n'
cat
`;

function database(path: string, threads: number) {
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
db.commit(); db.close()`,
      path,
      String(threads),
    ],
    { encoding: "utf8" },
  );
  NodeAssert.equal(made.status, 0, made.stderr);
}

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

function world() {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "inv-backup-"));
  const at = (...parts: string[]) => NodePath.join(root, ...parts);
  for (const dir of [
    "opt/releases",
    "userdata/secrets",
    "backups",
    "bucket",
    "creds",
    "bin",
    "etc",
  ])
    NodeFS.mkdirSync(at(dir), { recursive: true });
  NodeFS.mkdirSync(at("opt/releases", LIVE));
  NodeFS.symlinkSync(`releases/${LIVE}`, at("opt/current"));
  database(at("userdata/statev2.sqlite"), 3);
  NodeFS.writeFileSync(at("userdata/settings.json"), '{"providers":{}}\n');
  NodeFS.writeFileSync(at("userdata/secrets/server-signing-key"), "a secret of the server's\n");
  NodeFS.writeFileSync(
    at("creds/r2"),
    `AWS_ACCESS_KEY_ID=${KEY_ID}\nAWS_SECRET_ACCESS_KEY="${SECRET}"\nR2_ENDPOINT=${ENDPOINT}/\nR2_BUCKET=${BUCKET}\n`,
  );
  NodeFS.writeFileSync(at("creds/recipient"), `age1${"q".repeat(58)}\n`);
  const stubs: Record<string, string> = {
    curl: CURL,
    age: AGE,
    id: '#!/usr/bin/env bash\n[ "$1" = -u ] && echo 0 || exec /usr/bin/id "$@"\n',
    runuser:
      '#!/usr/bin/env bash\necho "runuser $*" >> "$CALLS"\nwhile [ "$1" != -- ]; do shift; done; shift; exec "$@"\n',
    flock: FLOCK,
    // The zone's unit's main process: 4242, or what the test put in mainpid.
    systemctl:
      '#!/usr/bin/env bash\n[ "$1 $2 $3 $4" = "show -p MainPID --value" ] || exit 0\ncat "$(dirname "$0")/../mainpid" 2> /dev/null || echo 4242\n',
  };
  NodeFS.writeFileSync(at("zone.lock"), "");
  for (const [name, body] of Object.entries(stubs))
    NodeFS.writeFileSync(at("bin", name), body, { mode: 0o755 });
  const run = (mode: string, env: Readonly<Record<string, string>> = {}) => {
    const script = [
      NodeFS.readFileSync(NodePath.join(ULTRA, "zone.sh"), "utf8"),
      `ZONE_BASE='${at("opt")}' ZONE_DATA='${at("userdata")}' ZONE_BACKUPS='${at("backups")}' INVZ_LIB='${ULTRA}'`,
      `ZONE_LOCK='${at("zone.lock")}' ZONE_STARTED='${at("started")}' ZONE_ETC='${at("etc")}'`,
      NodeFS.readFileSync(NodePath.join(ULTRA, "backup.sh"), "utf8"),
    ].join("\n");
    return NodeChildProcess.spawnSync("bash", ["-s", "--", mode], {
      input: script,
      encoding: "utf8",
      env: {
        PATH: `${at("bin")}:${process.env.PATH}`,
        INVAPP_ZONE: "t1",
        INVAPP_PORT: "7400",
        CREDENTIALS_DIRECTORY: at("creds"),
        CALLS: at("calls"),
        S3_LOG: at("requests"),
        S3_USER: `${KEY_ID}:${SECRET}`,
        S3_ENDPOINT: ENDPOINT,
        S3_BUCKET: BUCKET,
        BUCKET_DIR: at("bucket"),
        ...env,
      },
      timeout: 60_000,
    });
  };
  const objects = () =>
    NodeFS.readdirSync(at("bucket"))
      .filter((name) => !name.endsWith(".meta"))
      .map(decodeURIComponent)
      .sort();
  const object = (key: string) => NodePath.join(at("bucket"), encodeURIComponent(key));
  const requests = () =>
    NodeFS.existsSync(at("requests"))
      ? NodeFS.readFileSync(at("requests"), "utf8")
          .split("\n")
          .filter(Boolean)
          .map(
            (line) =>
              JSON.parse(line) as {
                args: string[];
                method: string;
                url: string;
                most: number | null;
              },
          )
      : [];
  /** An object put by hand, as the bucket would hold it. */
  const put = (key: string, body: Buffer) => {
    NodeFS.writeFileSync(object(key), body);
    const sha256 = NodeCrypto.createHash("sha256").update(body).digest("hex");
    NodeFS.writeFileSync(`${object(key)}.meta`, JSON.stringify({ sha256 }));
  };
  /** An object as this machine logs one it put (offsite.log: "<utc> <key> <bytes> <sha256>"). */
  const log = (key: string, body: Buffer) => {
    const sha256 = NodeCrypto.createHash("sha256").update(body).digest("hex");
    NodeFS.appendFileSync(
      at("backups/offsite.log"),
      `20261101T000000Z ${key} ${body.length} ${sha256}\n`,
    );
  };
  return {
    root,
    at,
    run,
    objects,
    object,
    requests,
    put,
    log,
    done: () => NodeFS.rmSync(root, { recursive: true, force: true }),
  };
}

/** What the recipient's identity would open: the pack under age's header. */
function opened(body: Buffer): Buffer {
  const end = body.indexOf("\n--- ");
  return body.subarray(body.indexOf("\n", end + 1) + 1);
}

NodeTest.test(
  "the zone's data goes to the bucket packed by its user, encrypted, at a key of its own",
  () => {
    const w = world();
    try {
      const ran = w.run("run");
      NodeAssert.equal(ran.status, 0, ran.stdout + ran.stderr);
      const [key, ...others] = w.objects();
      NodeAssert.match(key ?? "", OBJECT);
      NodeAssert.deepEqual(others, []);
      const body = NodeFS.readFileSync(w.object(key!));
      const sha256 = NodeCrypto.createHash("sha256").update(body).digest("hex");
      NodeAssert.equal(
        JSON.parse(NodeFS.readFileSync(`${w.object(key!)}.meta`, "utf8")).sha256,
        sha256,
      );
      NodeAssert.match(
        ran.stdout,
        new RegExp(`^put ${key}: ${body.length} bytes, sha256 ${sha256}$`, "m"),
      );
      NodeAssert.equal(
        NodeFS.readFileSync(w.at("backups/offsite.log"), "utf8")
          .trim()
          .split(" ")
          .slice(1)
          .join(" "),
        `${key} ${body.length} ${sha256}`,
      );
      NodeAssert.ok(body.subarray(0, 22).equals(Buffer.from("age-encryption.org/v1\n")));
      NodeAssert.match(
        NodeFS.readFileSync(w.at("calls"), "utf8"),
        new RegExp(`^runuser -u invz-t1 -- env -i .* pack ${w.at("userdata")} t1 ${LIVE}$`, "m"),
      );
      const verified = NodeChildProcess.spawnSync(
        "python3",
        ["-I", NodePath.join(ULTRA, "userdata.py"), "verify"],
        {
          input: opened(body),
          encoding: "utf8",
        },
      );
      NodeAssert.equal(verified.status, 0, verified.stderr);
      NodeAssert.match(
        verified.stdout.trim(),
        new RegExp(
          `^ok: zone t1 of .*, release ${LIVE.slice(0, 12)}: 3 threads, as made; migration 130; integrity ok; 4 files$`,
        ),
      );
      // Put, and nothing else; the bucket's key never in an argument.
      NodeAssert.deepEqual(
        w.requests().map((one) => one.method),
        ["PUT"],
      );
      for (const one of w.requests())
        NodeAssert.ok(
          !JSON.stringify(one.args).includes(SECRET) && !JSON.stringify(one.args).includes(KEY_ID),
        );
    } finally {
      w.done();
    }
  },
);

NodeTest.test("a database that isn't whole puts nothing in the bucket", () => {
  const w = world();
  try {
    NodeFS.writeFileSync(w.at("userdata/statev2.sqlite"), "not a database\n");
    const ran = w.run("run");
    NodeAssert.equal(ran.status, 1);
    NodeAssert.match(ran.stderr, /backup of zone t1: its data couldn't be packed and encrypted/);
    NodeAssert.deepEqual(w.objects(), []);
    NodeAssert.deepEqual(NodeFS.readdirSync(w.at("backups")), []);
  } finally {
    w.done();
  }
});

NodeTest.test("no backup while the zone's history may miss an event", () => {
  for (const mark of ["history.incomplete", "history.pending"]) {
    const w = world();
    try {
      NodeFS.writeFileSync(w.at("opt", mark), "");
      const ran = w.run("run");
      NodeAssert.equal(ran.status, 1, mark);
      NodeAssert.match(
        ran.stderr,
        new RegExp(
          `zone t1's history may miss an event \\(.*${mark}\\): no backup till a person repairs it`,
        ),
      );
      NodeAssert.deepEqual(w.objects(), []);
    } finally {
      w.done();
    }
  }
});

NodeTest.test(
  "a start record whose process the unit no longer runs names nothing: current does",
  () => {
    const w = world();
    try {
      // systemd started the server again (another main process): the record is of a process gone.
      NodeFS.writeFileSync(
        w.at("started"),
        `1111 ${"d".repeat(12)}${"0".repeat(28)} nodehash unithash\n`,
      );
      const ran = w.run("run");
      NodeAssert.equal(ran.status, 0, ran.stdout + ran.stderr);
      NodeAssert.match(
        NodeFS.readFileSync(w.at("calls"), "utf8"),
        new RegExp(` pack ${w.at("userdata")} t1 ${LIVE}$`, "m"),
      );
    } finally {
      w.done();
    }
  },
);

NodeTest.test(
  "a backup is named for the release the server runs, not the one current names",
  () => {
    const w = world();
    try {
      // The server runs another release than current names (its start record says so).
      const runs = `${"d".repeat(12)}${"0".repeat(28)}`;
      NodeFS.writeFileSync(w.at("started"), `4242 ${runs} nodehash unithash\n`);
      const ran = w.run("run");
      NodeAssert.equal(ran.status, 0, ran.stdout + ran.stderr);
      NodeAssert.match(
        NodeFS.readFileSync(w.at("calls"), "utf8"),
        new RegExp(` pack ${w.at("userdata")} t1 ${runs}$`, "m"),
      );
      const [key] = w.objects();
      const verified = NodeChildProcess.spawnSync(
        "python3",
        ["-I", NodePath.join(ULTRA, "userdata.py"), "verify"],
        {
          input: opened(NodeFS.readFileSync(w.object(key!))),
          encoding: "utf8",
        },
      );
      NodeAssert.match(verified.stdout, new RegExp(`, release ${runs.slice(0, 12)}: `));
    } finally {
      w.done();
    }
  },
);

NodeTest.test("the drill reads the newest backup back whole, and never deletes", () => {
  const w = world();
  try {
    NodeAssert.equal(w.run("run").status, 0);
    // An older one beside it: the drill takes the newest.
    w.put(
      "invz-t1/2026/11/01/userdata-20261101T032000Z.tar.gz.age",
      Buffer.from("age-encryption.org/v1\nold\n"),
    );
    const drilled = w.run("drill");
    NodeAssert.equal(drilled.status, 0, drilled.stdout + drilled.stderr);
    const [, newest] = w.objects();
    NodeAssert.match(
      drilled.stdout,
      new RegExp(
        `^drill: ${newest}, 0 h old, \\d+ bytes, sha256 as put \\([0-9a-f]{64}\\), an age file to an X25519 recipient;`,
      ),
    );
    NodeAssert.deepEqual(
      w.requests().map((one) => one.method),
      ["PUT", "GET", "GET"],
    );
  } finally {
    w.done();
  }
});

for (const [why, spoil, said] of [
  [
    "came back changed",
    (w: ReturnType<typeof world>, key: string) => {
      const body = NodeFS.readFileSync(w.object(key));
      body[body.length - 1] ^= 1;
      NodeFS.writeFileSync(w.object(key), body);
    },
    /came back with sha256 [0-9a-f]{64}, put with [0-9a-f]{64}/,
  ],
  [
    "isn't an age file",
    (w: ReturnType<typeof world>, key: string) => {
      NodeFS.rmSync(w.object(key));
      NodeFS.rmSync(`${w.object(key)}.meta`);
      NodeFS.rmSync(w.at("backups/offsite.log"));
      const zip = Buffer.from("PK\u0003\u0004 a zip, not age\n");
      w.put(key, zip);
      w.log(key, zip);
    },
    /isn't an age file to an X25519 recipient/,
  ],
  [
    "is over 36 hours old",
    (w: ReturnType<typeof world>, key: string) => {
      NodeFS.rmSync(w.object(key));
      NodeFS.rmSync(`${w.object(key)}.meta`);
      const old = Buffer.from("age-encryption.org/v1\n");
      w.put("invz-t1/2026/11/01/userdata-20261101T032000Z.tar.gz.age", old);
      w.log("invz-t1/2026/11/01/userdata-20261101T032000Z.tar.gz.age", old);
    },
    /its newest backup, invz-t1\/2026\/11\/01\/userdata-20261101T032000Z\.tar\.gz\.age, is over 36 hours old \(\d+ h \d+ min\)/,
  ],
  [
    "isn't there",
    (w: ReturnType<typeof world>, key: string) => {
      NodeFS.rmSync(w.object(key));
      NodeFS.rmSync(`${w.object(key)}.meta`);
    },
    /no backup of it in the bucket/,
  ],
] as const)
  NodeTest.test(`the drill fails where the newest backup ${why}`, () => {
    const w = world();
    try {
      NodeAssert.equal(w.run("run").status, 0);
      spoil(w, w.objects()[0]!);
      const drilled = w.run("drill");
      NodeAssert.equal(drilled.status, 1, drilled.stdout + drilled.stderr);
      NodeAssert.match(drilled.stderr, said);
    } finally {
      w.done();
    }
  });

NodeTest.test(
  "a zone whose data stays on the machine is neither backed up nor drilled, and its objects can be listed, never deleted",
  () => {
    const w = world();
    try {
      NodeAssert.equal(w.run("run").status, 0);
      const [put] = w.objects();
      const listed = w.run("list");
      NodeAssert.equal(listed.status, 0, listed.stderr);
      NodeAssert.match(
        listed.stdout,
        /^zone t1: 1 object\(s\) of it in the bucket, none deleted here:\n/,
      );
      NodeAssert.ok(listed.stdout.includes(`\n${put} `), listed.stdout);
      // Root's marker (the review zone's): nothing is put or read back, and the bucket isn't asked.
      NodeFS.writeFileSync(w.at("etc/offsite-off"), "");
      const asked = w.requests().length;
      for (const mode of ["run", "drill"]) {
        const off = w.run(mode);
        NodeAssert.equal(off.status, 0, off.stderr);
        NodeAssert.match(
          off.stdout,
          new RegExp(`keeps its data on this machine \\(.*offsite-off\\): no ${mode}`),
        );
      }
      NodeAssert.equal(w.requests().length, asked);
      NodeAssert.deepEqual(w.objects(), [put]);
      // A teardown still lists what is left there; deleting is a step of its own.
      NodeAssert.equal(w.run("list").status, 0);
      NodeAssert.ok(
        w.requests().every((request) => request.method === "GET" || request.method === "PUT"),
      );
    } finally {
      w.done();
    }
  },
);

NodeTest.test(
  "a backup under way when the marker is placed puts nothing it snapshotted after it: its snapshot is discarded",
  () => {
    const w = world();
    try {
      // The marker placed after the run's first look (while it waited on a release, say), as its snapshot starts.
      NodeFS.writeFileSync(
        w.at("bin", "runuser"),
        `#!/usr/bin/env bash\necho "runuser $*" >> "$CALLS"\n: > '${w.at("etc/offsite-off")}'\nwhile [ "$1" != -- ]; do shift; done; shift; exec "$@"\n`,
      );
      const ran = w.run("run");
      NodeAssert.equal(ran.status, 0, ran.stdout + ran.stderr);
      NodeAssert.match(NodeFS.readFileSync(w.at("calls"), "utf8"), /^runuser -u invz-t1 /m);
      NodeAssert.deepEqual(w.objects(), []);
      NodeAssert.deepEqual(w.requests(), []);
      // Neither the encrypted snapshot nor a line in offsite.log is left.
      NodeAssert.deepEqual(NodeFS.readdirSync(w.at("backups")), []);
      NodeAssert.match(
        ran.stdout,
        /keeps its data on this machine \(.*offsite-off\): placed during this run, its snapshot discarded and nothing put/,
      );
    } finally {
      w.done();
    }
  },
);

NodeTest.test("the drill takes no object this machine didn't put, nor any without its log", () => {
  const w = world();
  try {
    NodeAssert.equal(w.run("run").status, 0);
    // Newer than this machine's, whole as an age file and as its metadata says, and put from elsewhere.
    const foreign = "invz-t1/2099/01/01/userdata-20990101T000000Z.tar.gz.age";
    w.put(foreign, Buffer.from("age-encryption.org/v1\n-> X25519 x\n--- y\n"));
    const drilled = w.run("drill");
    NodeAssert.equal(drilled.status, 1, drilled.stdout + drilled.stderr);
    NodeAssert.match(
      drilled.stderr,
      /the newest object in the bucket, invz-t1\/2099\/01\/01\/userdata-20990101T000000Z\.tar\.gz\.age, isn't one this machine put \(offsite\.log\)/,
    );
    NodeFS.rmSync(w.object(foreign));
    NodeFS.rmSync(`${w.object(foreign)}.meta`);
    NodeAssert.equal(w.run("drill").status, 0);
    NodeFS.rmSync(w.at("backups/offsite.log"));
    const blind = w.run("drill");
    NodeAssert.equal(blind.status, 1, blind.stdout + blind.stderr);
    NodeAssert.match(
      blind.stderr,
      /offsite\.log: what this machine put can't be told from anything else in the bucket/,
    );
  } finally {
    w.done();
  }
});

NodeTest.test(
  "each zone's units back up daily and read back after, as root with its credentials, and alert on failure",
  () => {
    const unit = (name: string) =>
      NodeFS.readFileSync(NodePath.join(ULTRA, name), "utf8").split("\n");
    for (const [service, mode] of [
      ["invz-backup.service", "run"],
      ["invz-backup-drill.service", "drill"],
    ] as const) {
      const lines = unit(service);
      for (const line of [
        "OnFailure=sovware-alert@%n.service",
        `ExecStart=/usr/local/lib/invz/backup.sh ${mode}`,
        "Environment=INVAPP_ZONE=@ZONE@ INVAPP_PORT=@PORT@",
        "LoadCredential=r2:/root/invincible-backups/r2/credentials.env",
      ])
        NodeAssert.ok(lines.includes(line), `${service}: ${line}`);
    }
    NodeAssert.ok(
      unit("invz-backup.service").includes(
        "LoadCredential=recipient:/root/invincible-backups/r2/recipient.txt",
      ),
    );
    for (const timer of ["invz-backup.timer", "invz-backup-drill.timer"])
      NodeAssert.ok(unit(timer).includes("Persistent=true"), timer);
    const setup = NodeFS.readFileSync(NodePath.join(ULTRA, "setup.sh"), "utf8");
    NodeAssert.ok(
      setup.includes(
        'systemctl enable --now "invz-$INVAPP_ZONE-backup.timer" "invz-$INVAPP_ZONE-backup-drill.timer"',
      ),
    );
    NodeAssert.ok(setup.includes('install -m 755 "$HERE/backup.sh" /usr/local/lib/invz/backup.sh'));
  },
);

NodeTest.test("a credential whose last line has no newline is read whole", () => {
  const w = world();
  try {
    const r2 = NodeFS.readFileSync(w.at("creds/r2"), "utf8").trimEnd();
    // R2_BUCKET last, and no newline after it.
    NodeFS.writeFileSync(w.at("creds/r2"), r2);
    NodeAssert.ok(r2.endsWith(`R2_BUCKET=${BUCKET}`));
    const ran = w.run("run");
    NodeAssert.equal(ran.status, 0, ran.stdout + ran.stderr);
    NodeAssert.equal(w.objects().length, 1);
  } finally {
    w.done();
  }
});

NodeTest.test("the drill fails where the newest backup is 36 hours and a half old", () => {
  const w = world();
  try {
    // Its time from python here, as the drill reads it: 36 h 30 min ago.
    const stamp = NodeChildProcess.execFileSync(
      "python3",
      [
        "-I",
        "-c",
        "import datetime; print((datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(hours=36, minutes=30)).strftime('%Y%m%dT%H%M%SZ'))",
      ],
      { encoding: "utf8" },
    ).trim();
    const key = `invz-t1/${stamp.slice(0, 4)}/${stamp.slice(4, 6)}/${stamp.slice(6, 8)}/userdata-${stamp}.tar.gz.age`;
    const body = Buffer.from("age-encryption.org/v1\n-> X25519 x\n--- y\n");
    w.put(key, body);
    w.log(key, body);
    const drilled = w.run("drill");
    NodeAssert.equal(drilled.status, 1, drilled.stdout + drilled.stderr);
    NodeAssert.match(drilled.stderr, /is over 36 hours old \(36 h 30 min\)/);
  } finally {
    w.done();
  }
});

NodeTest.test("no request waits on a bucket that never answers", () => {
  const w = world();
  try {
    NodeFS.writeFileSync(w.at("bucket", ".silent"), "");
    for (const mode of ["run", "drill"]) {
      const ran = w.run(mode);
      NodeAssert.equal(ran.status, 1, `${mode}: ${ran.stdout}${ran.stderr}`);
      NodeAssert.match(ran.stderr, /the bucket answered 000 to /);
    }
    for (const one of w.requests())
      NodeAssert.ok((one.most ?? 0) > 0, `${one.method} ${one.url} has no --max-time`);
  } finally {
    w.done();
  }
});

NodeTest.test(
  "a backup waits for a release going in, and fails where it doesn't end in time",
  async () => {
    const w = world();
    // A release holds the zone's lock, as release.sh does.
    const holder = NodeChildProcess.spawn(
      "python3",
      [
        "-I",
        "-c",
        "import fcntl, sys, time; f = open(sys.argv[1]); fcntl.flock(f, fcntl.LOCK_EX); print('held', flush=True); time.sleep(120)",
        w.at("zone.lock"),
      ],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    try {
      await new Promise<void>((resolve) => holder.stdout.once("data", () => resolve()));
      const ran = w.run("run", { INVZ_LOCK_WAIT_SECONDS: "1" });
      NodeAssert.equal(ran.status, 1, ran.stdout + ran.stderr);
      NodeAssert.match(ran.stderr, /a release held the zone's lock for 1 s: no backup this time/);
      NodeAssert.deepEqual(w.objects(), []);
    } finally {
      holder.kill();
      w.done();
    }
  },
);

NodeTest.test("a settings.json that is a link is packed as what it points at, and named", () => {
  const w = world();
  try {
    NodeFS.mkdirSync(w.at("dotfiles"));
    NodeFS.renameSync(w.at("userdata/settings.json"), w.at("dotfiles/settings.json"));
    NodeFS.symlinkSync(w.at("dotfiles/settings.json"), w.at("userdata/settings.json"));
    const ran = w.run("run");
    NodeAssert.equal(ran.status, 0, ran.stdout + ran.stderr);
    NodeAssert.match(ran.stderr, /packed as what they point at: settings\.json/);
    const verified = NodeChildProcess.spawnSync(
      "python3",
      ["-I", NodePath.join(ULTRA, "userdata.py"), "verify"],
      { input: opened(NodeFS.readFileSync(w.object(w.objects()[0]!))), encoding: "utf8" },
    );
    NodeAssert.equal(verified.status, 0, verified.stderr);
    NodeAssert.match(
      verified.stdout,
      new RegExp(`; settings\\.json was a link to ${w.at("dotfiles/settings.json")}$`, "m"),
    );
  } finally {
    w.done();
  }
});

NodeTest.test("a pipe among the secrets fails the backup, by name", () => {
  const w = world();
  try {
    NodeChildProcess.execFileSync("mkfifo", [w.at("userdata/secrets/a-pipe")]);
    const ran = w.run("run");
    NodeAssert.equal(ran.status, 1);
    NodeAssert.match(ran.stderr, /secrets\/a-pipe is no file: not packed/);
    NodeAssert.deepEqual(w.objects(), []);
  } finally {
    w.done();
  }
});

NodeTest.test("zone setup wants age before it makes anything", () => {
  const setup = NodeFS.readFileSync(NodePath.join(ULTRA, "setup.sh"), "utf8");
  const check = setup.indexOf("command -v age > /dev/null ||");
  NodeAssert.ok(
    check > 0 && check < setup.indexOf("useradd"),
    "age is checked before the zone's user is made",
  );
});

NodeTest.test(
  "a folder of secrets that can't be read fails the backup, by name",
  { skip: NodeOS.userInfo().uid === 0 ? "root reads every folder" : false },
  () => {
    const w = world();
    try {
      NodeFS.mkdirSync(w.at("userdata/secrets/sealed"));
      NodeFS.writeFileSync(w.at("userdata/secrets/sealed/key"), "a secret\n");
      NodeFS.chmodSync(w.at("userdata/secrets/sealed"), 0o000);
      const ran = w.run("run");
      NodeAssert.equal(ran.status, 1, ran.stdout + ran.stderr);
      NodeAssert.match(ran.stderr, /secrets\/sealed can't be read/);
      NodeAssert.deepEqual(w.objects(), []);
    } finally {
      NodeFS.chmodSync(w.at("userdata/secrets/sealed"), 0o755);
      w.done();
    }
  },
);

NodeTest.test(
  "the backup's unit gives it time for the lock's wait, the upload and a margin",
  () => {
    const unit = NodeFS.readFileSync(NodePath.join(ULTRA, "invz-backup.service"), "utf8");
    const script = NodeFS.readFileSync(NodePath.join(ULTRA, "backup.sh"), "utf8");
    const timeout = Number(/^TimeoutStartSec=(\d+)min$/m.exec(unit)?.[1]) * 60;
    const wait = Number(/INVZ_LOCK_WAIT_SECONDS:-(\d+)/.exec(script)?.[1]);
    const upload = Number(/S3_TIME=(\d+) s3 PUT/.exec(script)?.[1]);
    NodeAssert.ok(wait > 0 && upload > 0, `wait ${wait}, upload ${upload}`);
    // Five minutes for packing, encrypting and the rest.
    NodeAssert.ok(
      timeout >= wait + upload + 300,
      `TimeoutStartSec ${timeout} s < ${wait} + ${upload} + 300`,
    );
  },
);

NodeTest.test(
  "a backup goes on beside a health check, which holds the zone's lock shared too",
  async () => {
    const w = world();
    const holder = NodeChildProcess.spawn(
      "python3",
      [
        "-I",
        "-c",
        "import fcntl, sys, time; f = open(sys.argv[1]); fcntl.flock(f, fcntl.LOCK_SH); print('held', flush=True); time.sleep(120)",
        w.at("zone.lock"),
      ],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    try {
      await new Promise<void>((resolve) => holder.stdout.once("data", () => resolve()));
      const ran = w.run("run", { INVZ_LOCK_WAIT_SECONDS: "1" });
      NodeAssert.equal(ran.status, 0, ran.stdout + ran.stderr);
      NodeAssert.equal(w.objects().length, 1);
    } finally {
      holder.kill();
      w.done();
    }
  },
);

NodeTest.test(
  "the drill's 36 hours are compared whole: exactly 36 h passes, a second more fails",
  () => {
    const age = (now: string) =>
      NodeChildProcess.spawnSync(
        "python3",
        ["-I", NodePath.join(ULTRA, "userdata.py"), "age", "20261206T000000Z", "36", now],
        { encoding: "utf8" },
      );
    // The old check, int() of the seconds, passed 36 h and half a second.
    const half = age("20261207T120000.5Z");
    NodeAssert.equal(half.status, 1, half.stdout);
    NodeAssert.equal(half.stdout, "36 h 0 min\n", half.stderr);
    const exactly = age("20261207T120000Z");
    NodeAssert.equal(exactly.status, 0, exactly.stderr);
    NodeAssert.equal(exactly.stdout, "36 h 0 min\n");
    const over = age("20261207T120001Z");
    NodeAssert.equal(over.status, 1);
    NodeAssert.equal(over.stdout, "36 h 0 min\n");
    NodeAssert.match(
      NodeFS.readFileSync(NodePath.join(ULTRA, "backup.sh"), "utf8"),
      /userdata\.py" age "\$stamp" 36\)/,
    );
  },
);

NodeTest.test("a release can take the zone's lock while a backup uploads", async () => {
  const w = world();
  NodeChildProcess.execFileSync("mkfifo", [w.at("bucket", ".hold")]);
  /** Lets the held upload go: written without waiting, which fails where nothing holds the fifo open. */
  const letGo = () => {
    const fd = NodeFS.openSync(
      w.at("bucket", ".hold"),
      NodeFS.constants.O_WRONLY | NodeFS.constants.O_NONBLOCK,
    );
    NodeFS.writeSync(fd, "go");
    NodeFS.closeSync(fd);
  };
  const script = [
    NodeFS.readFileSync(NodePath.join(ULTRA, "zone.sh"), "utf8"),
    `ZONE_BASE='${w.at("opt")}' ZONE_DATA='${w.at("userdata")}' ZONE_BACKUPS='${w.at("backups")}' INVZ_LIB='${ULTRA}'`,
    `ZONE_LOCK='${w.at("zone.lock")}' ZONE_STARTED='${w.at("started")}'`,
    NodeFS.readFileSync(NodePath.join(ULTRA, "backup.sh"), "utf8"),
  ].join("\n");
  const backup = NodeChildProcess.spawn("bash", ["-s", "--", "run"], {
    env: {
      PATH: `${w.at("bin")}:${process.env.PATH}`,
      INVAPP_ZONE: "t1",
      INVAPP_PORT: "7400",
      CREDENTIALS_DIRECTORY: w.at("creds"),
      CALLS: w.at("calls"),
      S3_LOG: w.at("requests"),
      S3_USER: `${KEY_ID}:${SECRET}`,
      S3_ENDPOINT: ENDPOINT,
      S3_BUCKET: BUCKET,
      BUCKET_DIR: w.at("bucket"),
    },
    stdio: ["pipe", "ignore", "pipe"],
  });
  const exited = new Promise<number | null>((resolve) => backup.once("exit", resolve));
  let said = "";
  const uploading = new Promise<void>((resolve) =>
    backup.stderr.on("data", (chunk: Buffer) => {
      said += chunk.toString();
      if (/^stand-in: the upload goes, as pid \d+$/m.test(said)) resolve();
    }),
  );
  backup.stdin.end(script);
  try {
    // The upload has begun (or the backup ended first, which fails here): a release, exclusive, gets the lock at once.
    NodeAssert.equal(
      await Promise.race([uploading.then(() => "uploading"), exited.then(() => "ended")]),
      "uploading",
      said,
    );
    const release = NodeChildProcess.spawnSync(
      "python3",
      [
        "-I",
        "-c",
        "import fcntl, sys; fcntl.flock(open(sys.argv[1]), fcntl.LOCK_EX | fcntl.LOCK_NB)",
        w.at("zone.lock"),
      ],
      { encoding: "utf8" },
    );
    NodeAssert.equal(release.status, 0, release.stderr);
    letGo();
    NodeAssert.equal(await exited, 0, said);
    NodeAssert.equal(w.objects().filter((key) => OBJECT.test(key)).length, 1);
  } finally {
    // Where the test failed first, a stand-in still held is let go.
    try {
      letGo();
    } catch {
      // Nothing holds the fifo open: there is nothing to let go.
    }
    backup.kill();
    w.done();
  }
});

NodeTest.test(
  "the backup's unit makes the zone's lock root's alone, an older one tightened",
  () => {
    const unit = NodeFS.readFileSync(NodePath.join(ULTRA, "invz-backup.service"), "utf8");
    const command = /^ExecStartPre=\+\/bin\/sh -c '(.*)'$/m.exec(unit)?.[1];
    NodeAssert.ok(command, "ExecStartPre=+/bin/sh -c '...'");
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "inv-backup-lock-"));
    try {
      for (const [name, older] of [
        ["made", false],
        ["older", true],
      ] as const) {
        const lock = NodePath.join(dir, `${name}.lock`);
        if (older) {
          NodeFS.writeFileSync(lock, "");
          NodeFS.chmodSync(lock, 0o644);
        }
        NodeChildProcess.execFileSync("sh", [
          "-c",
          command.replaceAll("/run/invz-@ZONE@.lock", lock),
        ]);
        NodeAssert.equal(NodeFS.statSync(lock).mode & 0o777, 0o600, name);
      }
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  },
);
