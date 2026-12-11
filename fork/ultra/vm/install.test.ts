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
    NodeFS.copyFileSync(NodePath.join(import.meta.dirname, name), NodePath.join(from, name));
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
    NodeAssert.deepEqual(NodeFS.readdirSync(dest).toSorted(), Object.keys(FILES).toSorted());
    NodeFS.chmodSync(NodePath.join(from, "client.py"), 0o664);
    const file = run(from, NodePath.join(NodePath.dirname(dest), "lib2"));
    NodeAssert.equal(file.status, 1);
    NodeAssert.match(file.stderr, /client\.py isn't a file of root's alone/);
    NodeFS.chmodSync(NodePath.join(from, "client.py"), 0o644);
    NodeFS.chmodSync(from, 0o775);
    const folder = run(from, NodePath.join(NodePath.dirname(dest), "lib3"));
    NodeAssert.equal(folder.status, 1);
    NodeAssert.match(folder.stderr, /isn't a folder of root's alone/);
  },
);
