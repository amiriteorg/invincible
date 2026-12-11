// Run: node --test fork/ultra/vm/install.test.ts. install.sh, which puts a zone microVM's root files in place: only as
// root, only from a folder and files of root's alone, each swapped in whole at its mode. Installing runs as root alone.
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

const ROOT = process.getuid?.() === 0;
const LINUX =
  NodeChildProcess.spawnSync("uname", [], { encoding: "utf8" }).stdout.trim() === "Linux";
const FILES = {
  "broker.py": 0o644,
  "sv.py": 0o644,
  "client.py": 0o644,
  "unroute.py": 0o644,
  "git-remote-invz": 0o755,
};

/** A copy of this folder's files, as root's copy on Ultra is, and a destination for them. */
function source() {
  const dir = NodeFS.realpathSync(
    NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "vm-install-")),
  );
  const from = NodePath.join(dir, "vm");
  NodeFS.mkdirSync(from, { mode: 0o755 });
  NodeFS.chmodSync(from, 0o755);
  for (const name of [...Object.keys(FILES), "install.sh"]) {
    // Written, not copied: copyFileSync keeps the checkout's owner, whoever runs the test.
    NodeFS.writeFileSync(
      NodePath.join(from, name),
      NodeFS.readFileSync(NodePath.join(import.meta.dirname, name)),
    );
    NodeFS.chmodSync(NodePath.join(from, name), 0o644);
  }
  return { from, dest: NodePath.join(dir, "lib") };
}

const run = (from: string, dest: string) =>
  NodeChildProcess.spawnSync("bash", [NodePath.join(from, "install.sh")], {
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", INVZ_VM_LIB: dest },
  });

NodeTest.test("it runs as root alone", ROOT ? { skip: "run as root here" } : {}, () => {
  const { from, dest } = source();
  const ran = run(from, dest);
  NodeAssert.equal(ran.status, 1);
  NodeAssert.equal(ran.stderr, "install.sh: as root\n");
  NodeAssert.ok(!NodeFS.existsSync(dest));
});

NodeTest.test(
  "as root: each file is installed at its mode, root's, and its sha256 printed; a folder or file others can write is refused",
  ROOT && LINUX ? {} : { skip: "installing runs as root, on Linux (stat -c)" },
  () => {
    const { from, dest } = source();
    const ran = run(from, dest);
    NodeAssert.equal(ran.status, 0, ran.stderr);
    for (const [name, mode] of Object.entries(FILES)) {
      const stat = NodeFS.lstatSync(NodePath.join(dest, name));
      NodeAssert.equal(stat.mode & 0o7777, mode, name);
      NodeAssert.equal(stat.uid, 0, name);
      const content = NodeFS.readFileSync(NodePath.join(dest, name));
      NodeAssert.ok(content.equals(NodeFS.readFileSync(NodePath.join(from, name))), name);
      const sum = NodeCrypto.createHash("sha256").update(content).digest("hex");
      NodeAssert.match(ran.stdout, new RegExp(`^${sum}  ${name.replaceAll(".", "\\.")}$`, "m"));
    }
    // What it printed is kept beside them, root's, for the next install to know.
    const kept = NodePath.join(dest, "installed.sha256");
    NodeAssert.equal(NodeFS.readFileSync(kept, "utf8"), ran.stdout);
    NodeAssert.deepEqual(
      [NodeFS.lstatSync(kept).mode & 0o7777, NodeFS.lstatSync(kept).uid],
      [0o644, 0],
    );
    NodeAssert.deepEqual(
      NodeFS.readdirSync(dest).toSorted(),
      [...Object.keys(FILES), "installed.sha256"].toSorted(),
    );
    NodeFS.chmodSync(NodePath.join(from, "client.py"), 0o664);
    const file = run(from, NodePath.join(NodePath.dirname(dest), "lib2"));
    NodeAssert.equal(file.status, 1);
    NodeAssert.match(file.stderr, /client\.py isn't a file of root's alone/);
    NodeFS.chmodSync(NodePath.join(from, "client.py"), 0o644);
    NodeFS.chmodSync(from, 0o775);
    const folder = run(from, NodePath.join(NodePath.dirname(dest), "lib3"));
    NodeAssert.equal(folder.status, 1);
    NodeAssert.match(folder.stderr, /isn't a folder of root's alone/);
    // A folder above it that others can write, or that isn't root's: refused; a sticky one of root's isn't.
    NodeFS.chmodSync(from, 0o755);
    const above = NodePath.dirname(from);
    NodeFS.chmodSync(above, 0o777);
    const writable = run(from, NodePath.join(above, "lib4"));
    NodeAssert.equal(writable.status, 1);
    NodeAssert.match(
      writable.stderr,
      /^install\.sh: \/.*\/vm-install-\w+, above \/.*\/vm, isn't a folder of root's that no one else can write$/m,
    );
    NodeFS.chmodSync(above, 0o1777);
    NodeAssert.equal(run(from, NodePath.join(above, "lib5")).status, 0, "below a sticky folder");
    NodeFS.chmodSync(above, 0o755);
    NodeFS.chownSync(above, 1000, 1000);
    NodeAssert.match(
      run(from, NodePath.join(above, "lib6")).stderr,
      /vm-install-\w+, above \/.*\/vm, isn't a folder of root's that no one else can write$/m,
    );
  },
);

NodeTest.test(
  "as root, with no sums named, as setup.sh runs it: a file installed is the last install's or the new one, or nothing is installed",
  ROOT && LINUX ? {} : { skip: "installing runs as root, on Linux (stat -c)" },
  () => {
    const { from, dest } = source();
    NodeAssert.equal(run(from, dest).status, 0);
    NodeAssert.equal(run(from, dest).status, 0, "again: nothing has drifted");
    // Changed by hand since: refused, and nothing installed.
    NodeFS.appendFileSync(NodePath.join(dest, "broker.py"), "# changed by hand\n");
    NodeFS.writeFileSync(NodePath.join(from, "client.py"), "# a newer client\n");
    const drifted = run(from, dest);
    NodeAssert.equal(drifted.status, 1);
    NodeAssert.match(
      drifted.stderr,
      /broker\.py has drifted: its sum, [0-9a-f]{64}, is neither a known one nor the new one/,
    );
    NodeAssert.notEqual(
      NodeFS.readFileSync(NodePath.join(dest, "client.py"), "utf8"),
      "# a newer client\n",
    );
    // Installed with no sums kept, as before install.sh kept any: refused unless a file of them is named.
    NodeFS.rmSync(NodePath.join(dest, "installed.sha256"));
    NodeFS.writeFileSync(NodePath.join(dest, "broker.py"), "# the broker as it was\n");
    NodeAssert.match(run(from, dest).stderr, /broker\.py has drifted/);
  },
);

NodeTest.test(
  "as root, with known sums: a file installed is its known one or the new one, or nothing is installed",
  ROOT && LINUX ? {} : { skip: "installing runs as root, on Linux (stat -c)" },
  () => {
    const { from, dest } = source();
    const sum = (text: string | Buffer) =>
      NodeCrypto.createHash("sha256").update(text).digest("hex");
    // What the last install put in place: the broker as it was, and nothing yet of what's new.
    NodeFS.mkdirSync(dest, { mode: 0o755 });
    NodeFS.writeFileSync(NodePath.join(dest, "broker.py"), "# the broker as it was\n", {
      mode: 0o644,
    });
    const known = NodePath.join(NodePath.dirname(dest), "known.sha256");
    NodeFS.writeFileSync(known, `${sum("# the broker as it was\n")}  broker.py\n`, { mode: 0o644 });
    NodeFS.chmodSync(known, 0o644);
    const run2 = () =>
      NodeChildProcess.spawnSync("bash", [NodePath.join(from, "install.sh"), known], {
        encoding: "utf8",
        env: { PATH: process.env.PATH ?? "/usr/bin:/bin", INVZ_VM_LIB: dest },
      });
    const upgraded = run2();
    NodeAssert.equal(upgraded.status, 0, upgraded.stderr);
    NodeAssert.ok(
      NodeFS.readFileSync(NodePath.join(dest, "broker.py")).equals(
        NodeFS.readFileSync(NodePath.join(from, "broker.py")),
      ),
    );
    // Again, with the new one in place: nothing has drifted.
    NodeAssert.equal(run2().status, 0);
    // Changed since by anything else: refused, and nothing installed.
    NodeFS.appendFileSync(NodePath.join(dest, "broker.py"), "# changed by hand\n");
    NodeFS.writeFileSync(NodePath.join(from, "client.py"), "# a newer client\n");
    const drifted = run2();
    NodeAssert.equal(drifted.status, 1);
    NodeAssert.match(
      drifted.stderr,
      /broker\.py has drifted: its sum, [0-9a-f]{64}, is neither a known one nor the new one/,
    );
    NodeAssert.notEqual(
      NodeFS.readFileSync(NodePath.join(dest, "client.py"), "utf8"),
      "# a newer client\n",
    );
    // A known file others can write is no list of what's known, nor one in a folder they can.
    NodeFS.chmodSync(known, 0o666);
    NodeAssert.match(run2().stderr, /known\.sha256 isn't a file of root's alone/);
    NodeFS.chmodSync(known, 0o644);
    const open = NodePath.join(NodePath.dirname(dest), "open");
    NodeFS.mkdirSync(open);
    NodeFS.chmodSync(open, 0o777);
    NodeFS.writeFileSync(NodePath.join(open, "known.sha256"), NodeFS.readFileSync(known), {
      mode: 0o644,
    });
    const inOpen = NodeChildProcess.spawnSync(
      "bash",
      [NodePath.join(from, "install.sh"), NodePath.join(open, "known.sha256")],
      { encoding: "utf8", env: { PATH: process.env.PATH ?? "/usr/bin:/bin", INVZ_VM_LIB: dest } },
    );
    NodeAssert.equal(inOpen.status, 1);
    NodeAssert.match(
      inOpen.stderr,
      /\/open, above \/.*\/open\/known\.sha256, isn't a folder of root's that no one else can write$/m,
    );
  },
);

NodeTest.test(
  "as root: a file that can't be staged leaves every one installed as it was, and nothing beside them",
  ROOT && LINUX ? {} : { skip: "installing runs as root, on Linux (stat -c)" },
  () => {
    const { from, dest } = source();
    NodeAssert.equal(run(from, dest).status, 0);
    const before = Object.fromEntries(
      NodeFS.readdirSync(dest).map((name) => [
        name,
        NodeFS.readFileSync(NodePath.join(dest, name)),
      ]),
    );
    for (const name of Object.keys(FILES)) {
      NodeFS.appendFileSync(NodePath.join(from, name), "# newer\n");
    }
    // An install that can't stage unroute.py, the fourth file, as a full disk would leave it.
    const bin = NodePath.join(NodePath.dirname(dest), "bin");
    NodeFS.mkdirSync(bin);
    const real = NodeChildProcess.spawnSync("sh", ["-c", "command -v install"], {
      encoding: "utf8",
    });
    NodeFS.writeFileSync(
      NodePath.join(bin, "install"),
      `#!/bin/sh\ncase "$*" in *unroute.py*) echo "install: No space left on device" >&2; exit 1;; esac\nexec ${real.stdout.trim()} "$@"\n`,
      { mode: 0o755 },
    );
    const failed = NodeChildProcess.spawnSync("bash", [NodePath.join(from, "install.sh")], {
      encoding: "utf8",
      env: { PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`, INVZ_VM_LIB: dest },
    });
    NodeAssert.equal(failed.status, 1, failed.stderr);
    NodeAssert.match(failed.stderr, /No space left on device/);
    NodeAssert.deepEqual(
      Object.fromEntries(
        NodeFS.readdirSync(dest).map((name) => [
          name,
          NodeFS.readFileSync(NodePath.join(dest, name)),
        ]),
      ),
      before,
    );
  },
);

NodeTest.test(
  "as root: the file of known sums read is the one checked, though a link on its way is pointed elsewhere between",
  ROOT && LINUX ? {} : { skip: "installing runs as root, on Linux (stat -c)" },
  () => {
    const { from, dest } = source();
    NodeAssert.equal(run(from, dest).status, 0);
    NodeFS.appendFileSync(NodePath.join(dest, "broker.py"), "# changed by hand\n");
    const drifted = NodeCrypto.createHash("sha256")
      .update(NodeFS.readFileSync(NodePath.join(dest, "broker.py")))
      .digest("hex");
    const top = NodePath.dirname(dest);
    // Root's sums, which don't know the hand-changed broker, named through another user's link in a sticky folder.
    const sums = NodePath.join(top, "sums");
    NodeFS.mkdirSync(sums, { mode: 0o755 });
    NodeFS.writeFileSync(NodePath.join(sums, "known.sha256"), `${"0".repeat(64)}  broker.py\n`, {
      mode: 0o644,
    });
    const sticky = NodePath.join(top, "sticky");
    NodeFS.mkdirSync(sticky);
    NodeFS.chmodSync(sticky, 0o1777);
    // That user's own file there, which does.
    const theirs = NodePath.join(sticky, "known.sha256");
    NodeFS.writeFileSync(theirs, `${drifted}  broker.py\n`, { mode: 0o644 });
    NodeFS.chownSync(theirs, 1000, 1000);
    const link = NodePath.join(sticky, "via");
    NodeFS.symlinkSync(sums, link);
    NodeFS.lchownSync(link, 1000, 1000);
    // As that user could, between install.sh's look at the file and its read: the link pointed at the sticky folder,
    // when install.sh asks for the folder the file is in.
    const bin = NodePath.join(top, "bin");
    NodeFS.mkdirSync(bin);
    const dirname = NodeChildProcess.spawnSync("sh", ["-c", "command -v dirname"], {
      encoding: "utf8",
    });
    NodeFS.writeFileSync(
      NodePath.join(bin, "dirname"),
      [
        "#!/bin/sh",
        `if [ "$1" = '${link}/known.sha256' ] && [ ! -e '${top}/pointed' ]; then`,
        `  touch '${top}/pointed'; ln -sfn '${sticky}' '${link}'`,
        "fi",
        `exec ${dirname.stdout.trim()} "$@"`,
        "",
      ].join("\n"),
      { mode: 0o755 },
    );
    const ran = NodeChildProcess.spawnSync(
      "bash",
      [NodePath.join(from, "install.sh"), `${link}/known.sha256`],
      {
        encoding: "utf8",
        env: { PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`, INVZ_VM_LIB: dest },
      },
    );
    NodeAssert.ok(
      NodeFS.existsSync(NodePath.join(top, "pointed")),
      "the link was pointed elsewhere",
    );
    NodeAssert.equal(ran.status, 1, ran.stderr);
    NodeAssert.match(ran.stderr, /via\/known\.sha256 isn't a file of root's alone$/m);
    NodeAssert.match(
      NodeFS.readFileSync(NodePath.join(dest, "broker.py"), "utf8"),
      /# changed by hand\n$/,
    );
  },
);
