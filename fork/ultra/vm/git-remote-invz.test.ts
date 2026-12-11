// Run: node --test fork/ultra/vm/git-remote-invz.test.ts. The remote helper the host's own repository fetches a routed
// project's commits through (fork/adr/0006): what it offers git, the one service it connects, and that it hands that
// connection to client.py beside it, which the fetch's own test (apps/server/src/fork/hostRepository.test.ts) runs.
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

const PYTHON = NodeChildProcess.spawnSync("sh", ["-c", "command -v python3"], {
  encoding: "utf8",
}).stdout.trim();
const NEEDS_PYTHON = PYTHON === "" ? { skip: "no python3 here" } : {};

// A client.py stand-in that says how it was started.
const SAYS_ARGV = `import json, sys\nprint(json.dumps(sys.argv[1:]), file=sys.stderr)\nsys.exit(5)\n`;
// One that says TIMES lines on its stderr, as client.py passes on a VM's.
const SAYS = `import os, sys\nsys.stderr.buffer.write(b"said\\n" * int(os.environ["TIMES"]))\n`;
// One that sends back what it's sent, TIMES over.
const ECHOES = `import os, sys\nsys.stdout.buffer.write(sys.stdin.buffer.read() * int(os.environ["TIMES"]))\n`;

/** The helper in a folder of its own, beside a client.py stand-in. */
function helper(client = SAYS_ARGV) {
  const folder = NodeFS.realpathSync(
    NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "vm-remote-")),
  );
  const remote = NodePath.join(folder, "git-remote-invz");
  NodeFS.copyFileSync(NodePath.join(import.meta.dirname, "git-remote-invz"), remote);
  NodeFS.writeFileSync(NodePath.join(folder, "client.py"), client);
  return { folder, remote };
}

const ENV = { INVAPP_VM_ROUTE: "/etc/invz-z/vm-route.json", INVAPP_VM_FETCH_MAX: "1048576" };

/** The helper as git runs it, given `input` on stdin: its exit, output and errors. */
function run(
  remote: string,
  args: ReadonlyArray<string>,
  input: string,
  env: NodeJS.ProcessEnv = ENV,
) {
  const ran = NodeChildProcess.spawnSync(PYTHON, ["-I", remote, ...args], {
    input,
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", ...env },
  });
  return { code: ran.status, out: ran.stdout, err: ran.stderr };
}

NodeTest.test("it offers git a connection, and nothing else", NEEDS_PYTHON, () => {
  const { remote } = helper();
  NodeAssert.deepEqual(run(remote, ["origin", "/home/invz-z/projects/web"], "capabilities\n\n"), {
    code: 0,
    out: "connect\n\n",
    err: "",
  });
});

NodeTest.test(
  "it connects git-upload-pack alone: through client.py beside it, for the project and the route file it was given",
  NEEDS_PYTHON,
  () => {
    const { remote, folder } = helper();
    const connected = run(
      remote,
      ["origin", "/home/invz-z/projects/web"],
      "capabilities\nconnect git-upload-pack\n",
    );
    // The stand-in ends 5, having said how it was started: in the helper's place, by its own Python.
    NodeAssert.equal(connected.code, 5, connected.err);
    NodeAssert.equal(connected.out, "connect\n\n\n");
    NodeAssert.deepEqual(JSON.parse(connected.err), [
      "/etc/invz-z/vm-route.json",
      "/home/invz-z/projects/web",
      "--git-upload-pack",
    ]);
    NodeAssert.ok(NodeFS.existsSync(NodePath.join(folder, "client.py")));
    for (const service of ["git-receive-pack", "git-upload-archive"]) {
      const refused = run(remote, ["origin", "/home/invz-z/projects/web"], `connect ${service}\n`);
      NodeAssert.equal(refused.code, 78);
      NodeAssert.match(
        refused.err,
        /isn't a service of this remote's: it serves git-upload-pack alone/,
      );
    }
  },
);

NodeTest.test(
  "it relays the connection both ways, and cuts the VM's side off past INVAPP_VM_FETCH_MAX bytes",
  NEEDS_PYTHON,
  () => {
    const { remote } = helper(ECHOES);
    const sent = "capabilities\nconnect git-upload-pack\nhello\n";
    const relayed = run(remote, ["origin", "/home/invz-z/projects/web"], sent, {
      ...ENV,
      TIMES: "2",
    });
    NodeAssert.deepEqual(relayed, { code: 0, out: "connect\n\n\nhello\nhello\n", err: "" });
    const cut = run(remote, ["origin", "/home/invz-z/projects/web"], sent, {
      ...ENV,
      INVAPP_VM_FETCH_MAX: "4096",
      TIMES: "1000",
    });
    NodeAssert.equal(cut.code, 78, cut.err);
    NodeAssert.match(
      cut.err,
      /the VM sent more than 4096 bytes, more than a fetch from it may take/,
    );
    // What it relayed before the bound, and nothing past it.
    NodeAssert.ok(cut.out.length <= "connect\n\n\n".length + 4096, `${cut.out.length} bytes out`);
  },
);

NodeTest.test(
  "what the VM says on its stderr counts against the same bound: passed on, and cut off past it",
  NEEDS_PYTHON,
  () => {
    const { remote } = helper(SAYS);
    const sent = "capabilities\nconnect git-upload-pack\n";
    const said = run(remote, ["origin", "/home/invz-z/projects/web"], sent, { ...ENV, TIMES: "2" });
    NodeAssert.deepEqual(said, { code: 0, out: "connect\n\n\n", err: "said\nsaid\n" });
    const cut = run(remote, ["origin", "/home/invz-z/projects/web"], sent, {
      ...ENV,
      INVAPP_VM_FETCH_MAX: "4096",
      TIMES: "100000",
    });
    NodeAssert.equal(cut.code, 78, cut.err.slice(-200));
    NodeAssert.match(
      cut.err,
      /the VM sent more than 4096 bytes, more than a fetch from it may take\n$/,
    );
    NodeAssert.ok(cut.err.length <= 4096 + 200, `${cut.err.length} bytes said`);
  },
);

NodeTest.test(
  "what it can't take ends it, saying why: another command, a path that isn't a project's, no route file",
  NEEDS_PYTHON,
  () => {
    const { remote } = helper();
    const cases: Array<
      readonly [ReadonlyArray<string>, string, NodeJS.ProcessEnv | undefined, RegExp]
    > = [
      [
        ["origin", "/home/invz-z/projects/web"],
        "list\n",
        undefined,
        /'list' isn't a command of this remote's/,
      ],
      [["origin", "projects/web"], "capabilities\n", undefined, /isn't a project's path/],
      [
        ["origin", "/home/invz-z/projects/../web"],
        "capabilities\n",
        undefined,
        /isn't a project's path/,
      ],
      [["origin", "/home/invz-z/projects/web"], "capabilities\n", {}, /no route file/],
      ...["", "0", "-1", "1e9", "١٢"].map(
        (max) =>
          [
            ["origin", "/home/invz-z/projects/web"],
            "capabilities\n",
            { ...ENV, INVAPP_VM_FETCH_MAX: max },
            /no bound on what a fetch may take: INVAPP_VM_FETCH_MAX names none/,
          ] as const,
      ),
      [["origin"], "", undefined, /usage: git-remote-invz <remote> <project>/],
    ];
    for (const [args, input, env, why] of cases) {
      const refused = run(remote, args, input, env);
      NodeAssert.equal(refused.code, 78, `${args.join(" ")}: ${refused.err}`);
      NodeAssert.match(refused.err, why);
    }
  },
);
