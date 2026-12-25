// Run: node --test fork/ultra/vm/broker.test.ts. The microVM broker (broker.py), sv.py and root's unroute.py, hostile
// inputs first: the broker runs as the zone's user, behind a driver that accepts as systemd does and records each bind
// mount (root's) as the folder its descriptor names; a stand-in docker records each call with its whole environment, and
// its exec runs sv.py here, as a VM would, for the zone's client (client.py) too. Kata itself is tried on Ultra.
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

const HERE = import.meta.dirname;
const PYTHON = NodeChildProcess.spawnSync("sh", ["-c", "command -v python3"], {
  encoding: "utf8",
}).stdout.trim();
// Each test skips on its own, so a skip is counted where the broker can't run: it is Linux's, and its zone's user is
// never root, while the fixture's is whoever runs the tests.
const ONLY_LINUX =
  NodeChildProcess.spawnSync(PYTHON || "python3", [
    "-I",
    "-c",
    "import os, socket; os.O_PATH; socket.SO_PEERCRED",
  ]).status !== 0
    ? { skip: "no Python 3 with Linux's O_PATH and SO_PEERCRED here: the broker is Linux's" }
    : process.getuid?.() === 0
      ? {
          skip: "run as root: the broker refuses root as a zone's user, so its tests run as any other user",
        }
      : {};

const DRIVER = `import importlib.util, json, os, socket, sys
broker_path, zone, conf, sockets, pins_path, *opts = sys.argv[1:]
spec = importlib.util.spec_from_file_location("broker", broker_path)
broker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(broker)
broker.SOCKETS = opts[opts.index("--expect") + 1] if "--expect" in opts else sockets
# The route file's folders are checked up to the test's own tree: above it, they may be anyone's (a user namespace's).
broker.ROUTE_TOP = os.path.dirname(conf)
if "--grace" in opts:
    broker.GRACE = float(opts[opts.index("--grace") + 1])
if "--idle" in opts:
    broker.IDLE = float(opts[opts.index("--idle") + 1])
if "--send-limit" in opts:
    broker.SEND_LIMIT = float(opts[opts.index("--send-limit") + 1])
binds = [int(opts[opts.index("--bind-fails") + 1])] if "--bind-fails" in opts else []
broker.make_private = lambda path: None
# As its unit sets it (UMask=): a file the VM's user reads is opened up by the broker, or by no one.
os.umask(0o077)
if "--tell-lock-waits" in opts:
    # Said before the wait, once the lock is found held: a test knows the broker waits, with no sleep.
    import fcntl
    flock = fcntl.flock
    def told(fd, operation):
        if operation == fcntl.LOCK_EX:
            try:
                return flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                print("waits for the zone's lock", flush=True)
        return flock(fd, operation)
    fcntl.flock = told
swap = [opts[opts.index("--swap") + 1]] if "--swap" in opts else []
send_buffer = int(opts[opts.index("--send-buffer") + 1]) if "--send-buffer" in opts else 0
if "--no-space" in opts:
    import errno
    full, makedirs = opts[opts.index("--no-space") + 1], os.makedirs
    def no_space(path, *args, **kwargs):
        if os.path.basename(path) == full:
            raise OSError(errno.ENOSPC, os.strerror(errno.ENOSPC), path)
        return makedirs(path, *args, **kwargs)
    os.makedirs = no_space
if "--late-cut" in opts:
    # Where a cut-off starts after the kill is on its way, it starts only once run() has come to join it: docker exec
    # ending in that window, held open.
    import threading
    on_its_way, joined = threading.Event(), threading.Event()
    start, join = threading.Thread.start, threading.Thread.join
    def named(thread):
        return getattr(getattr(thread, "_target", None), "__name__", "")
    def late_start(thread):
        if named(thread) == "tell_kill":
            on_its_way.set()
        if named(thread) == "cut_off" and on_its_way.is_set():
            return start(threading.Thread(target=lambda: (joined.wait(), start(thread)), daemon=True))
        return start(thread)
    def seen_join(thread, timeout=None):
        try:
            return join(thread, timeout)
        finally:
            if named(thread) == "cut_off":
                joined.set()
    threading.Thread.start, threading.Thread.join = late_start, seen_join
def load():
    try:
        return json.load(open(pins_path))
    except FileNotFoundError:
        return {}
def save(pins):
    json.dump(pins, open(pins_path + ".new", "w"))
    os.replace(pins_path + ".new", pins_path)
def bind(source, target):
    if binds:
        binds[0] -= 1
        if binds[0] == 0:
            raise broker.Refused(f"couldn't pin {target}: refused here")
    if swap:
        folder = swap.pop()
        os.rename(folder, folder + ".old")
        os.symlink("/etc", folder)
    pins = load()
    pins[target] = os.readlink(source)
    save(pins)
def unbind(target):
    pins = load()
    pins.pop(target, None)
    save(pins)
broker.bind, broker.unbind = bind, unbind
broker.mounted = lambda target: target in load()
broker.pinned = lambda target, fd: load().get(target) == os.readlink(f"/proc/self/fd/{fd}")
listener = socket.socket(socket.AF_UNIX)
if os.path.exists(f"{sockets}/{zone}.sock"):
    os.unlink(f"{sockets}/{zone}.sock")
listener.bind(f"{sockets}/{zone}.sock")
listener.listen(16)
print("ready", flush=True)
children = []
for _ in range(int(opts[opts.index("--accept") + 1]) if "--accept" in opts else 1):
    conn, _ = listener.accept()
    if send_buffer:
        conn.setsockopt(socket.SOL_SOCKET, socket.SO_SNDBUF, send_buffer)
    pid = os.fork()
    if pid == 0:
        listener.close()
        os.dup2(conn.fileno(), 0)
        conn.close()
        os._exit(broker.main(["broker.py", zone, conf]))
    conn.close()
    children.append(pid)
print("exits", *[os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]) for pid in children], flush=True)
`;

const STAND_IN = (python: string, sv: string) => `#!${python}
import json, os, sys
here = os.path.dirname(os.path.abspath(__file__))
with open(f"{here}/docker.log", "a") as log:
    log.write(json.dumps({"argv": sys.argv[1:], "env": dict(os.environ)}) + "\\n")
def load():
    try:
        return json.load(open(f"{here}/containers.json"))
    except FileNotFoundError:
        return {}
def save(containers):
    json.dump(containers, open(f"{here}/containers.json", "w"))
args = sys.argv[1:]
containers = load()
ident = lambda name: __import__("hashlib").sha256(name.encode()).hexdigest()
if args[0] == "inspect":
    looks = sum(1 for one in open(f"{here}/docker.log") if json.loads(one)["argv"][0] == "inspect")
    fails_from = int(open(f"{here}/inspect-fails-from").read()) if os.path.exists(f"{here}/inspect-fails-from") else 0
    if os.path.exists(f"{here}/inspect-fails") or 0 < fails_from <= looks:
        sys.exit("Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?")
    if args[-1] not in containers:
        sys.exit(f"Error: No such container: {args[-1]}")
    labels = json.load(open(f"{here}/labels.json")) if os.path.exists(f"{here}/labels.json") else {}
    print(f"{containers[args[-1]]} {ident(args[-1])} {labels.get(args[-1], '')}")
elif args[0] == "ps":
    every = any(a.startswith("-") and not a.startswith("--") and "a" in a for a in args[1:])
    print("\\n".join(name for name, status in containers.items() if every or status == "running"))
elif args[0] == "run":
    if os.path.exists(f"{here}/run-fails"):
        sys.exit("Error response from daemon: the VM didn't start")
    name = args[args.index("--name") + 1]
    if os.path.exists(f"{here}/run-leaves-created"):
        containers[name] = "created"
        save(containers)
        sys.exit("docker: Error response from daemon: failed to create task for container")
    containers[name] = "running"
    save(containers)
    labels = json.load(open(f"{here}/labels.json")) if os.path.exists(f"{here}/labels.json") else {}
    labels[name] = next((a.split("=", 1)[1] for a in args if a.startswith("invz.config=")), "")
    json.dump(labels, open(f"{here}/labels.json", "w"))
    if os.path.exists(f"{here}/run-starts-and-fails"):
        sys.exit("docker: the run timed out")
    print(ident(name))
elif args[0] == "rm":
    if os.path.exists(f"{here}/rm-fails"):
        sys.exit("Error response from daemon: could not kill container: tried to kill container, but did not receive an exit event")
    containers.pop(args[-1], None)
    save(containers)
elif args[0] == "exec":
    i, workdir = 1, None
    while args[i].startswith("-"):
        if args[i] == "--workdir":
            workdir = args[i + 1]
        i += 1 if args[i] == "-i" else 2
    name, command = args[i], args[i + 1 :]
    name = next((known for known in containers if ident(known) == name), name)
    def started(pid):
        return open(f"/proc/{pid}/stat").read().rsplit(")", 1)[1].split()[19]
    def report(pid):
        sv = f"{pid} {started(pid)}".encode()
        sys.stdout.buffer.write(b"S" + len(sv).to_bytes(4, "big") + sv)
        sys.stdout.buffer.write(b"P" + len(str(pid)).to_bytes(4, "big") + str(pid).encode())
    def child():
        subprocess = __import__("subprocess")
        quiet = subprocess.DEVNULL
        return subprocess.Popen(["sleep", "300"], start_new_session=True, stdin=quiet, stdout=quiet, stderr=quiet).pid
    if os.path.exists(f"{here}/stuck") and "--kill" not in command:
        report(child())
        sys.stdout.buffer.flush()
        __import__("time").sleep(60)
        sys.exit(0)
    if os.path.exists(f"{here}/quits") and "--kill" not in command:
        report(child())
        sys.stdout.buffer.flush()
        sys.stdin.buffer.read()
        sys.exit(1)
    if os.path.exists(f"{here}/dies") and "--kill" not in command:
        report(child())
        sys.stdout.buffer.flush()
        sys.exit(1)
    if containers.get(name) != "running":
        sys.exit("Error response from daemon: container is not running")
    if command[:2] != ["python3", "/invz/sv.py"]:
        sys.exit(f"stand-in docker: not the supervisor: {command}")
    if workdir and os.path.isdir(workdir):
        os.chdir(workdir)
    os.execv(sys.executable, [sys.executable, "-I", ${JSON.stringify(sv)}, *command[2:]])
else:
    sys.exit(f"stand-in docker: no {args[0]}")
`;

type Call = { argv: string[]; env: Record<string, string> };
type Frame = [string, Buffer];

const frame = (kind: string, body: Buffer | string = "") => {
  const payload = Buffer.from(body);
  const head = Buffer.alloc(5);
  head.write(kind, 0, "latin1");
  head.writeUInt32BE(payload.length, 1);
  return Buffer.concat([head, payload]);
};

function frames(data: Buffer): Frame[] {
  const out: Frame[] = [];
  let at = 0;
  while (at + 5 <= data.length) {
    const size = data.readUInt32BE(at + 1);
    if (at + 5 + size > data.length) break;
    out.push([String.fromCharCode(data[at]!), data.subarray(at + 5, at + 5 + size)]);
    at += 5 + size;
  }
  return out;
}

function zone(
  options: { user?: string; settings?: string[]; routed?: ReadonlyArray<string> } = {},
) {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "inv-vm-"));
  const home = NodePath.join(dir, "home");
  const projects = NodePath.join(home, "projects");
  for (const folder of [
    NodePath.join(projects, "proj"),
    NodePath.join(projects, "proj2"),
    NodePath.join(projects, ".worktrees/proj"),
    NodePath.join(projects, ".worktrees/proj2"),
    NodePath.join(home, ".invincible-app"),
  ]) {
    NodeFS.mkdirSync(folder, { recursive: true });
  }
  NodeFS.writeFileSync(NodePath.join(projects, "proj/marker"), "A\n");
  // Each project a git folder, as a zone's are: its VM gets .git/config, hooks and info read-only.
  for (const name of ["proj", "proj2"]) {
    const git = NodePath.join(projects, name, ".git");
    NodeFS.mkdirSync(NodePath.join(git, "hooks"), { recursive: true });
    NodeFS.mkdirSync(NodePath.join(git, "info"));
    NodeFS.writeFileSync(NodePath.join(git, "config"), "[core]\n\trepositoryformatversion = 0\n");
  }
  NodeFS.mkdirSync(NodePath.join(dir, "sockets"));
  // Root's route file, as the server reads it (vmScope.ts): the broker starts a VM for a project it routes alone.
  const routeFile = NodePath.join(dir, "etc", "vm-route.json");
  NodeFS.mkdirSync(NodePath.dirname(routeFile));
  NodeFS.chmodSync(NodePath.dirname(routeFile), 0o755);
  const route = (
    routes: ReadonlyArray<{ readonly project: string; readonly [key: string]: unknown }>,
  ) => {
    NodeFS.writeFileSync(
      routeFile,
      JSON.stringify({
        client: NodePath.join(dir, "client.py"),
        socket: NodePath.join(dir, "sockets/t1.sock"),
        routes,
      }),
    );
    NodeFS.chmodSync(routeFile, 0o644);
  };
  route(
    (options.routed ?? ["proj", "proj2"]).map((name) => ({
      project: NodePath.join(projects, name),
      argv: ["true"],
    })),
  );
  NodeFS.writeFileSync(NodePath.join(dir, "driver.py"), DRIVER);
  NodeFS.writeFileSync(
    NodePath.join(dir, "docker"),
    STAND_IN(PYTHON, NodePath.join(HERE, "sv.py")),
    {
      mode: 0o755,
    },
  );
  const conf = NodePath.join(dir, "vm.conf");
  NodeFS.writeFileSync(
    conf,
    [
      `image = test/image@sha256:${"0".repeat(64)}`,
      `projects = ${projects}`,
      `user = ${options.user ?? NodeOS.userInfo().username}`,
      `docker = ${NodePath.join(dir, "docker")}`,
      `state = ${NodePath.join(dir, "state")}`,
      `supervisor = ${NodePath.join(HERE, "sv.py")}`,
      `route = ${routeFile}`,
      ...(options.settings ?? []),
      "",
    ].join("\n"),
  );
  const calls = (): Call[] =>
    NodeFS.existsSync(NodePath.join(dir, "docker.log"))
      ? NodeFS.readFileSync(NodePath.join(dir, "docker.log"), "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as Call)
      : [];
  const pins = (): Record<string, string> =>
    NodeFS.existsSync(NodePath.join(dir, "pins.json"))
      ? (JSON.parse(NodeFS.readFileSync(NodePath.join(dir, "pins.json"), "utf8")) as Record<
          string,
          string
        >)
      : {};
  const runs = () => calls().filter((call) => call.argv[0] === "run");
  // Starts the driver: one broker for each of the next `accept` connections; `exits` resolves with their exit codes.
  async function start(...opts: string[]) {
    const driver = NodeChildProcess.spawn(
      PYTHON,
      [
        "-I",
        NodePath.join(dir, "driver.py"),
        NodePath.join(HERE, "broker.py"),
        "t1",
        conf,
        NodePath.join(dir, "sockets"),
        NodePath.join(dir, "pins.json"),
        ...opts,
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    let out = "";
    let err = "";
    driver.stderr.on("data", (chunk: Buffer) => (err += chunk.toString()));
    const exits = new Promise<number[]>((resolve) => {
      driver.on("close", () => {
        const said = /^exits (.*)$/m.exec(out);
        resolve(said ? said[1]!.split(" ").map(Number) : [-1]);
      });
    });
    await new Promise<void>((resolve, reject) => {
      driver.stdout.on("data", (chunk: Buffer) => {
        out += chunk.toString();
        if (out.startsWith("ready\n")) resolve();
      });
      driver.on("close", () => reject(new Error(`the driver ended: ${err}`)));
    });
    // Once the driver, or a broker it started, has printed text; failed if it ends first.
    const said = (text: string) =>
      new Promise<void>((resolve, reject) => {
        const look = () => {
          if (!out.includes(text)) return false;
          resolve();
          return true;
        };
        if (look()) return;
        driver.stdout.on("data", look);
        driver.on("close", () => {
          if (!look()) reject(new Error(`the driver ended before "${text}": ${err}`));
        });
      });
    return { exits, log: () => err, said };
  }
  const socketPath = NodePath.join(dir, "sockets/t1.sock");
  return {
    dir,
    home,
    projects,
    conf,
    routeFile,
    route,
    calls,
    runs,
    pins,
    start,
    socketPath,
    done: () => NodeFS.rmSync(dir, { recursive: true, force: true }),
  };
}

// One request; the reply's line, and whatever frames follow until the broker closes the connection.
function talk(
  path: string,
  sent: Buffer[],
  options: {
    leaveWhen?: (got: Frame[]) => boolean;
    sendWhen?: (got: Frame[]) => Buffer | undefined;
    end?: boolean;
  } = {},
) {
  return new Promise<{ reply: { ok: boolean; error?: string; vm?: string }; frames: Frame[] }>(
    (resolve) => {
      const sock = NodeNet.connect(path);
      let data = Buffer.alloc(0);
      let reply: { ok: boolean; error?: string; vm?: string } | undefined;
      let left = false;
      const finish = () => {
        const got = reply === undefined ? [] : frames(data);
        resolve({
          reply: reply ?? { ok: false, error: `no reply: ${data.toString()}` },
          frames: got,
        });
      };
      sock.on("connect", () => {
        for (const part of sent) sock.write(part);
        if (options.end) sock.end();
      });
      sock.on("data", (chunk: Buffer) => {
        data = Buffer.concat([data, chunk]);
        if (reply === undefined) {
          const end = data.indexOf(10);
          if (end < 0) return;
          reply = JSON.parse(data.subarray(0, end).toString()) as { ok: boolean; error?: string };
          data = data.subarray(end + 1);
        }
        const more =
          reply === undefined || options.sendWhen === undefined
            ? undefined
            : options.sendWhen(frames(data));
        if (more !== undefined) {
          sock.write(more);
          options.sendWhen = undefined;
        }
        if (!left && options.leaveWhen?.(frames(data))) {
          left = true;
          sock.destroy();
          finish();
        }
      });
      // A refusal can close the connection while a request is still being written: its reply is read all the same.
      sock.on("error", () => undefined);
      sock.on("close", () => {
        if (!left) finish();
      });
    },
  );
}

const bare = (request: unknown) => Buffer.from(`${JSON.stringify(request)}\n`);
// As a client from sandbox step 2b on says it, an ask that starts a VM says the host is hardened.
const line = (request: unknown) =>
  bare(
    request !== null &&
      typeof request === "object" &&
      ["ensure", "exec"].includes((request as { op?: unknown }).op as string) &&
      !("hostHardened" in request)
      ? { ...request, hostHardened: true }
      : request,
  );
const env = (vars: Record<string, string>) => frame("E", JSON.stringify(vars));
// The pids a command printed, one a line, whole lines only: a pid cut across two frames is no pid yet.
const pids = (seen: Frame[]) =>
  Buffer.concat(seen.filter(([kind]) => kind === "O").map(([, body]) => body))
    .toString()
    .split("\n")
    .slice(0, -1)
    .map(Number);
// Gone, or a zombie no one has reaped yet: either way it runs nothing.
const gone = (pid: number) => {
  try {
    const stat = NodeFS.readFileSync(`/proc/${pid}/stat`, "utf8");
    return stat[stat.lastIndexOf(")") + 2] === "Z";
  } catch {
    return true;
  }
};

async function refused(t1: ReturnType<typeof zone>, request: unknown | Buffer, why: RegExp) {
  const started = t1.runs().length;
  const broker = await t1.start();
  const { reply } = await talk(
    t1.socketPath,
    [Buffer.isBuffer(request) ? request : line(request)],
    { end: true },
  );
  NodeAssert.deepEqual(await broker.exits, [1], broker.log());
  NodeAssert.equal(reply.ok, false);
  NodeAssert.match(reply.error ?? "", why);
  NodeAssert.equal(t1.runs().length, started, "no VM was started");
}

NodeTest.test(
  "a project is a folder of the projects folder by its name, or nothing",
  ONLY_LINUX,
  async () => {
    const t1 = zone();
    try {
      for (const project of [
        `${t1.projects}/../.invincible-app`,
        `${t1.projects}/proj/../proj`,
        `${t1.projects}/proj/sub`,
        "/etc",
        t1.home,
        `${t1.home}/.invincible-app`,
        t1.projects,
        `${t1.projects}/`,
        `${t1.projects}/.worktrees`,
        `${t1.projects}/.hidden`,
        `${t1.projects}/-x`,
        `${t1.projects}/a b`,
        `${t1.projects}/a;b`,
        `${t1.projects}/a\nb`,
        "projects/proj",
      ]) {
        await refused(t1, { op: "ensure", project }, /^not a project: /);
      }
    } finally {
      t1.done();
    }
  },
);

NodeTest.test(
  "no symlink anywhere on the way to a project or its worktrees is followed",
  ONLY_LINUX,
  async () => {
    const t1 = zone();
    try {
      NodeFS.symlinkSync("/etc", NodePath.join(t1.projects, "outside"));
      await refused(
        t1,
        { op: "ensure", project: `${t1.projects}/outside` },
        /not a folder with no symlink/,
      );
      NodeFS.rmdirSync(NodePath.join(t1.projects, ".worktrees/proj"));
      NodeFS.symlinkSync("/etc", NodePath.join(t1.projects, ".worktrees/proj"));
      await refused(
        t1,
        { op: "ensure", project: `${t1.projects}/proj` },
        /not a folder with no symlink/,
      );
      NodeFS.rmSync(NodePath.join(t1.projects, ".worktrees/proj"));
      // The projects folder itself a symlink, as the zone's user can make it: the walk from / stops there.
      NodeFS.renameSync(t1.projects, `${t1.projects}.real`);
      NodeFS.symlinkSync(`${t1.projects}.real`, t1.projects);
      await refused(
        t1,
        { op: "ensure", project: `${t1.projects}/proj` },
        /not a folder with no symlink/,
      );
    } finally {
      t1.done();
    }
  },
);

NodeTest.test(
  "a project swapped for a symlink after its check is never what is pinned",
  ONLY_LINUX,
  async () => {
    const t1 = zone();
    try {
      const project = `${t1.projects}/proj`;
      const broker = await t1.start("--swap", project);
      const { reply } = await talk(t1.socketPath, [line({ op: "ensure", project })]);
      NodeAssert.deepEqual(await broker.exits, [0], broker.log());
      NodeAssert.deepEqual(reply, { ok: true, vm: "started" });
      NodeAssert.equal(NodeFS.readlinkSync(project), "/etc", "the name was swapped");
      const pinned = Object.entries(t1.pins());
      // Its .git's parts too, from the project as it was checked: never through the name swapped after.
      NodeAssert.deepEqual(
        pinned.map(([target, folder]) => [NodePath.basename(target), folder]),
        [
          ["project", `${project}.old`],
          ["worktrees", `${t1.projects}/.worktrees/proj`],
          ["git", `${project}.old/.git`],
          ["git-config", `${project}.old/.git/config`],
          ["git-hooks", `${project}.old/.git/hooks`],
          ["git-info", `${project}.old/.git/info`],
        ],
      );
      const run = t1.runs()[0]!.argv;
      NodeAssert.ok(
        run.includes(`type=bind,source=${pinned[0]![0]},target=${project}`),
        run.join(" "),
      );
      // And once it is a symlink, it is no project.
      await refused(t1, { op: "ensure", project }, /not a folder with no symlink/);
    } finally {
      t1.done();
    }
  },
);

NodeTest.test(
  "a request is one line of JSON, an op with its own keys, of the right types",
  ONLY_LINUX,
  async () => {
    const t1 = zone();
    const project = `${t1.projects}/proj`;
    const exec = { op: "exec", project, cwd: project, argv: ["true"], tty: false };
    try {
      for (const [request, why] of [
        [Buffer.from("not json\n"), /^not a JSON request$/],
        [Buffer.from('{"op": "ensure", "project": "x"'), /^the request ended before its line did$/],
        [
          Buffer.from(`{"op": "ensure", "project": "${"x".repeat(1 << 20)}"}\n`),
          /^a request is one line of at most 1 MiB$/,
        ],
        [{ op: "run", project }, /^not a request: /],
        [{ op: [], project }, /^not a request: /],
        [{ op: { ensure: 1 }, project }, /^not a request: /],
        [{ op: "ensure", project, extra: 1 }, /^not a request: /],
        [{ op: "ensure", project: 7 }, /^project is a path$/],
        [{ ...exec, argv: [] }, /^argv is 1 to 4096 strings/],
        [{ ...exec, argv: ["a\u0000b"] }, /^argv is 1 to 4096 strings/],
        [{ ...exec, argv: Array.from({ length: 4097 }, () => "x") }, /^argv is 1 to 4096 strings/],
        [{ ...exec, argv: "true" }, /^argv is 1 to 4096 strings/],
        [{ ...exec, tty: "no" }, /^tty is true or false$/],
        [{ ...exec, cwd: "/etc" }, /^cwd isn't in the project or its worktrees/],
        [{ ...exec, cwd: `${project}/../..` }, /^cwd isn't in the project or its worktrees/],
        [{ ...exec, cwd: `${project}/./x` }, /^cwd isn't in the project or its worktrees/],
        // No VM for a client from before the host's git was hardened (sandbox step 2b): it doesn't say so.
        [
          bare({ op: "ensure", project }),
          /^no VM starts for a client that doesn't say the host is hardened/,
        ],
        [bare(exec), /^no VM starts for a client that doesn't say the host is hardened/],
        [
          bare({ op: "ensure", project, hostHardened: false }),
          /^no VM starts for a client that doesn't say the host is hardened/,
        ],
        [bare({ op: "stop", project, hostHardened: true }), /^not a request: /],
      ] as const) {
        await refused(t1, request, why);
      }
    } finally {
      t1.done();
    }
  },
);

NodeTest.test(
  "only the zone's user, through the zone's socket, and never root",
  ONLY_LINUX,
  async () => {
    const asNobody = zone({ user: "nobody" });
    const asRoot = zone({ user: "root" });
    const elsewhere = zone();
    try {
      const ensure = (t1: ReturnType<typeof zone>) => ({
        op: "ensure",
        project: `${t1.projects}/proj`,
      });
      await refused(asNobody, ensure(asNobody), /^uid \d+ isn't the zone's user$/);
      await refused(asRoot, ensure(asRoot), /^the zone's user is never root$/);
      const broker = await elsewhere.start("--expect", "/run/invz-vm");
      const { reply } = await talk(elsewhere.socketPath, [line(ensure(elsewhere))]);
      NodeAssert.deepEqual(await broker.exits, [1]);
      NodeAssert.match(reply.error ?? "", /^not zone t1's socket: /);
    } finally {
      for (const t1 of [asNobody, asRoot, elsewhere]) t1.done();
    }
  },
);

NodeTest.test(
  "a VM is started once for two asks at once, held to its pins, and stopped",
  ONLY_LINUX,
  async () => {
    const t1 = zone();
    try {
      const project = `${t1.projects}/proj`;
      const broker = await t1.start("--accept", "2");
      const both = await Promise.all(
        [1, 2].map(() => talk(t1.socketPath, [line({ op: "ensure", project })])),
      );
      NodeAssert.deepEqual(await broker.exits, [0, 0], broker.log());
      NodeAssert.deepEqual(both.map(({ reply }) => reply.vm).sort(), ["running", "started"]);
      NodeAssert.equal(t1.runs().length, 1);
      const run = t1.runs()[0]!.argv;
      const id = run[run.indexOf("--name") + 1]!.replace(/^invz-t1-/, "");
      const value = (flag: string) => run[run.indexOf(flag) + 1];
      NodeAssert.equal(value("--user"), `${NodeOS.userInfo().uid}:${NodeOS.userInfo().gid}`);
      NodeAssert.equal(value("--network"), "none");
      NodeAssert.equal(value("--security-opt"), "no-new-privileges");
      NodeAssert.equal(value("--cap-drop"), "ALL");
      NodeAssert.equal(value("--pids-limit"), "4096");
      NodeAssert.ok(
        !run.some((arg) =>
          [
            "--privileged",
            "--device",
            "--pid",
            "--ipc",
            "--uts",
            "--userns",
            "--cap-add",
            "host",
          ].includes(arg),
        ),
        run.join(" "),
      );
      NodeAssert.deepEqual(
        run
          .filter((_, i) => run[i - 1] === "--mount")
          .map((mount) => mount.replaceAll(t1.dir, "<dir>").replaceAll(HERE, "<here>")),
        [
          `type=bind,source=<dir>/state/${id}/project,target=<dir>/home/projects/proj`,
          `type=bind,source=<dir>/state/${id}/worktrees,target=<dir>/home/projects/.worktrees/proj`,
          `type=bind,source=<dir>/state/${id}/git,target=<dir>/home/projects/proj/.git`,
          `type=bind,source=<dir>/state/${id}/git-config,target=<dir>/home/projects/proj/.git/config,readonly`,
          `type=bind,source=<dir>/state/${id}/git-hooks,target=<dir>/home/projects/proj/.git/hooks,readonly`,
          `type=bind,source=<dir>/state/${id}/git-info,target=<dir>/home/projects/proj/.git/info,readonly`,
          "type=bind,source=<here>/sv.py,target=/invz/sv.py,readonly",
        ],
      );
      NodeAssert.equal(
        NodeFS.statSync(`${t1.projects}/.worktrees/proj`).uid,
        NodeOS.userInfo().uid,
      );
      const stopping = await t1.start();
      const stopped = await talk(t1.socketPath, [line({ op: "stop", project })]);
      NodeAssert.deepEqual(await stopping.exits, [0], stopping.log());
      NodeAssert.deepEqual(stopped.reply, { ok: true, vm: "stopped" });
      NodeAssert.deepEqual(t1.calls().at(-1)!.argv.slice(0, 2), ["rm", "-f"]);
      NodeAssert.deepEqual(t1.pins(), {});
      NodeAssert.deepEqual(
        NodeFS.readdirSync(NodePath.join(t1.dir, "state"))
          .filter((name) => !name.endsWith(".lock"))
          .sort(),
        ["docker"],
      );
    } finally {
      t1.done();
    }
  },
);

NodeTest.test(
  "a project's .git/config, hooks and info go to its VM read-only, each as checked; one that isn't is refused",
  ONLY_LINUX,
  async () => {
    const t1 = zone();
    try {
      const project = `${t1.projects}/proj`;
      const git = NodePath.join(project, ".git");
      const part = (name: string) => NodePath.join(git, name);
      // A symlink in place of the config is never followed, whatever it names.
      NodeFS.renameSync(part("config"), part("config.real"));
      NodeFS.symlinkSync(part("config.real"), part("config"));
      await refused(t1, { op: "ensure", project }, /\.git\/config can't be pinned read-only/);
      NodeFS.unlinkSync(part("config"));
      // A part that's missing is named, with how to make it: never made by the VM.
      const initFix = "run `git init` in the project";
      const missing = (name: string, fix: string) =>
        new RegExp(
          `/proj/\\.git${name} is missing, so it can't be pinned read-only for its VM: ${fix.replaceAll(".", "\\.")}$`,
        );
      await refused(t1, { op: "ensure", project }, missing("/config", initFix));
      NodeFS.renameSync(part("config.real"), part("config"));
      // Nor in place of the hooks, which may be missing no more than the config.
      NodeFS.renameSync(part("hooks"), part("hooks.real"));
      NodeFS.symlinkSync(part("hooks.real"), part("hooks"));
      await refused(t1, { op: "ensure", project }, /\.git\/hooks can't be pinned read-only/);
      NodeFS.unlinkSync(part("hooks"));
      const folderFix = `${initFix}, or create .git/hooks and .git/info`;
      await refused(t1, { op: "ensure", project }, missing("/hooks", folderFix));
      NodeFS.renameSync(part("hooks.real"), part("hooks"));
      NodeFS.renameSync(part("info"), part("info.real"));
      await refused(t1, { op: "ensure", project }, missing("/info", folderFix));
      NodeFS.renameSync(part("info.real"), part("info"));
      // A project with no .git: its VM could make one, with hooks the host's git would run.
      NodeFS.renameSync(git, `${git}.away`);
      await refused(t1, { op: "ensure", project }, missing("", initFix));
      // Nor .git itself a symlink to another repository's, or a file naming one: either is what a VM could make.
      const notAFolder =
        /\/proj\/\.git can't be pinned read-only for its VM: \.git: not a folder with no symlink on the way \(.+\)$/;
      NodeFS.symlinkSync(`${git}.away`, git);
      await refused(t1, { op: "ensure", project }, notAFolder);
      NodeFS.unlinkSync(git);
      NodeFS.writeFileSync(git, `gitdir: ${git}.away\n`);
      await refused(t1, { op: "ensure", project }, notAFolder);
      NodeFS.unlinkSync(git);
      NodeFS.renameSync(`${git}.away`, git);
      // A config that includes other files: its VM could write them, and the host's git would read what it wrote.
      const config = NodeFS.readFileSync(part("config"), "utf8");
      const include = "[include]\n\tpath = ../vm.conf\n";
      const includes =
        /\/proj\/\.git\/config includes other files \(\[include\] or \[includeIf\]\), which its VM could write: remove them for a VM$/;
      // An older git (bookworm's 2.39) reads some of these as a bad line, which is refused all the same.
      const orUnread = new RegExp(
        `${includes.source}|\\/proj\\/\\.git\\/config isn't config git can read: .*bad config line`,
      );
      for (const [text, why] of [
        [config + include, includes],
        [`${config}[includeIf "gitdir:/"]\n\tpath = ../vm.conf\n`, includes],
        [`${config}  [Include]\n  path = /elsewhere\n`, includes],
        // Config git can't read is no config to give a VM either.
        [
          `${config}  [ Include ]\n  path = /elsewhere\n`,
          /\/proj\/\.git\/config isn't config git can read: .*bad config line 3/,
        ],
        // As git reads them too: a header after another on one line, or after a carriage return, or a file that starts
        // with a byte order mark.
        [`${config}[core][include]\n\tpath = ../vm.conf\n`, orUnread],
        [`${config}[core]\r[include]\n\tpath = ../vm.conf\n`, orUnread],
        [`\ufeff${include}${config}`, includes],
      ] as const) {
        NodeFS.writeFileSync(part("config"), text);
        await refused(t1, { op: "ensure", project }, why);
      }
      NodeFS.writeFileSync(part("config"), config);
      // A main repository's .git has no commondir: one there sends git's config, hooks and refs where it names.
      NodeFS.writeFileSync(part("commondir"), "evil\n");
      await refused(
        t1,
        { op: "ensure", project },
        /\/proj\/\.git\/commondir is there: a project's own repository has none, and git would take its config, hooks and refs from where it names: remove it for a VM$/,
      );
      NodeFS.unlinkSync(part("commondir"));
      // Nor a config with another name in the project, which the VM could write it through.
      NodeFS.linkSync(part("config"), NodePath.join(project, "config-copy"));
      await refused(
        t1,
        { op: "ensure", project },
        /\/proj\/\.git\/config can't be pinned read-only for its VM: it has other hard links, which its VM could write it through$/,
      );
      NodeFS.unlinkSync(NodePath.join(project, "config-copy"));
      NodeAssert.deepEqual(t1.pins(), {});
      // As it should be: each pinned as it was checked, and mounted read-only over the project's own.
      const broker = await t1.start();
      const { reply } = await talk(t1.socketPath, [line({ op: "ensure", project })], { end: true });
      NodeAssert.deepEqual(await broker.exits, [0], broker.log());
      NodeAssert.deepEqual(reply, { ok: true, vm: "started" });
      const pins = t1.pins();
      const run = t1.runs()[0]!.argv;
      // .git itself is a mount of its own in the VM, which no rename or rmdir there can move: the VM can't put another
      // .git, with a config of its own, where the host's git looks.
      const gitPin = Object.keys(pins).find((one) => one.endsWith("/git"));
      NodeAssert.ok(gitPin !== undefined, `no pin of .git: ${Object.keys(pins).join(" ")}`);
      NodeAssert.equal(pins[gitPin], git);
      NodeAssert.ok(run.includes(`type=bind,source=${gitPin},target=${git}`), run.join(" "));
      for (const name of ["config", "hooks", "info"]) {
        const target = Object.keys(pins).find((one) => one.endsWith(`/git-${name}`));
        NodeAssert.ok(
          target !== undefined,
          `no pin of .git/${name}: ${Object.keys(pins).join(" ")}`,
        );
        NodeAssert.equal(pins[target], part(name));
        NodeAssert.ok(
          run.includes(`type=bind,source=${target},target=${part(name)},readonly`),
          run.join(" "),
        );
      }
    } finally {
      t1.done();
    }
  },
);

NodeTest.test(
  "a project whose config has git read config.worktree, or whose hooks or info hold a link, gets no VM",
  ONLY_LINUX,
  async () => {
    const t1 = zone();
    try {
      const project = `${t1.projects}/proj`;
      const part = (name: string) => NodePath.join(project, ".git", name);
      const config = NodeFS.readFileSync(part("config"), "utf8");
      // With it, git also reads each worktree's config.worktree, which the VM can write: set at all, it's refused.
      const worktreeConfig =
        /\/proj\/\.git\/config sets extensions\.worktreeConfig, with which git reads a worktree's config\.worktree, which its VM could write: remove it for a VM$/;
      for (const text of [
        `${config}[extensions]\n\tworktreeConfig = true\n`,
        `${config}[Extensions]\n\tWorktreeConfig = false\n`,
      ]) {
        NodeFS.writeFileSync(part("config"), text);
        await refused(t1, { op: "ensure", project }, worktreeConfig);
      }
      NodeFS.writeFileSync(part("config"), config);
      // A read-only part holds files and folders only: a symlink there names what the mount doesn't cover, and a file
      // with another name in the project is the VM's to write through it.
      NodeFS.writeFileSync(NodePath.join(project, "payload.sh"), "#!/bin/sh\n");
      const link = (name: string) =>
        new RegExp(
          `/proj/\\.git/${name} can't be pinned read-only for its VM: it's a symlink, which a read-only mount doesn't cover$`,
        );
      NodeFS.symlinkSync("../../payload.sh", part("hooks/pre-push"));
      await refused(t1, { op: "ensure", project }, link("hooks/pre-push"));
      NodeFS.unlinkSync(part("hooks/pre-push"));
      NodeFS.mkdirSync(part("hooks/lib"));
      NodeFS.symlinkSync("../../../payload.sh", part("hooks/lib/common.sh"));
      await refused(t1, { op: "ensure", project }, link("hooks/lib/common.sh"));
      NodeFS.unlinkSync(part("hooks/lib/common.sh"));
      NodeFS.symlinkSync("../../payload.sh", part("info/attributes"));
      await refused(t1, { op: "ensure", project }, link("info/attributes"));
      NodeFS.unlinkSync(part("info/attributes"));
      NodeFS.linkSync(NodePath.join(project, "payload.sh"), part("hooks/post-checkout"));
      await refused(
        t1,
        { op: "ensure", project },
        /\/proj\/\.git\/hooks\/post-checkout can't be pinned read-only for its VM: it has other hard links, which its VM could write it through$/,
      );
      NodeFS.unlinkSync(part("hooks/post-checkout"));
      NodeAssert.deepEqual(t1.pins(), {});
      // Files and folders of its own, as git init makes them, are as they should be.
      NodeFS.writeFileSync(part("hooks/pre-commit.sample"), "#!/bin/sh\n");
      NodeFS.writeFileSync(part("info/exclude"), "# none\n");
      const broker = await t1.start();
      const { reply } = await talk(t1.socketPath, [line({ op: "ensure", project })], { end: true });
      NodeAssert.deepEqual(await broker.exits, [0], broker.log());
      NodeAssert.deepEqual(reply, { ok: true, vm: "started" });
    } finally {
      t1.done();
    }
  },
);

// The broker's own check of a project's .git parts, for a zone's user given as its uid: one line, the parts or why not.
const PARTS = `import importlib.util, os, sys
broker_path, project, uid = sys.argv[1], sys.argv[2], int(sys.argv[3])
spec = importlib.util.spec_from_file_location("broker", broker_path)
broker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(broker)
fd = os.open(project, broker.FOLDER)
try:
    for part in broker.git_parts(fd, uid, project):
        os.close(part)
    print("pinned")
except broker.Refused as why:
    print(why)
`;

NodeTest.test("a project's .git that isn't the zone's user's gets no VM", ONLY_LINUX, () => {
  const t1 = zone();
  try {
    // Only root could make the fixture's .git another's: so the zone's user is one the fixture's files aren't.
    const ran = NodeChildProcess.spawnSync(
      PYTHON,
      [
        "-I",
        "-c",
        PARTS,
        NodePath.join(HERE, "broker.py"),
        `${t1.projects}/proj`,
        String(NodeOS.userInfo().uid + 1),
      ],
      { encoding: "utf8" },
    );
    NodeAssert.equal(ran.status, 0, ran.stderr);
    NodeAssert.match(
      ran.stdout.trim(),
      /\/proj\/\.git can't be pinned read-only for its VM: .*\/proj\/\.git isn't the zone's user's$/,
    );
  } finally {
    t1.done();
  }
});

// The VM's view of a project is real bind mounts, which only root makes: the tests of it run as root, where the rest
// skip, in a Linux container that may mount (docker run --privileged).
const MOUNTS = (() => {
  if (PYTHON === "" || process.getuid?.() !== 0) {
    return {
      skip: "run as root where it may mount (a privileged Linux container): the VM's view is real mounts",
    };
  }
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "inv-vm-mount-"));
  try {
    if (NodeChildProcess.spawnSync("mount", ["--bind", dir, dir]).status !== 0) {
      return { skip: "no bind mount here: run in a privileged Linux container" };
    }
    NodeChildProcess.spawnSync("umount", [dir]);
    return {};
  } finally {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
})();

// The broker's own mounts for a project (run_args), each pin the folder or file it pins there: the project's own.
const MOUNTS_OF = `import importlib.util, json, sys
broker_path, projects, project = sys.argv[1:4]
spec = importlib.util.spec_from_file_location("broker", broker_path)
broker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(broker)
conf = {"projects": projects, "state": "/nonexistent", "supervisor": "/nonexistent/sv.py", "runtime": "runc",
        "cpus": "1", "memory": "1g", "pids": "64", "network": "none", "image": "image"}
vm = broker.Project(conf, "t1", project, 65534, 65534)
vm.pins = (project, f"{projects}/.worktrees/{vm.name}", f"{project}/.git",
           *(f"{project}/.git/{name}" for name in broker.GIT_READ_ONLY))
args = vm.run_args(labelled=False)
mounts = []
for flag, value in zip(args, args[1:]):
    if flag == "--mount":
        fields = dict(part.partition("=")[::2] for part in value.split(","))
        mounts.append({"source": fields["source"], "target": fields["target"], "readonly": "readonly" in fields})
print(json.dumps(mounts))
`;

// What the VM does to its project's .git, as the zone's user: "done", or the error that stopped it.
const ATTACK = `import errno, os, sys
attack = sys.argv[1]
try:
    if attack == "rename aside":
        os.rename(".git", ".git-aside")
    elif attack == "a new folder":
        os.rename(".git", ".git-old")
        os.mkdir(".git")
        with open(".git/config", "w") as config:
            config.write("[core]\\n\\tfsmonitor = /tmp/run-me\\n")
    else:
        os.rename(".git", ".git-old")
        os.symlink("/tmp", ".git")
    print("done")
except OSError as error:
    print("refused", errno.errorcode.get(error.errno, str(error.errno)))
`;

NodeTest.test(
  "in its VM, a project's .git can't be renamed aside, or put back as a new folder or a symlink: the host's stays the one pinned",
  MOUNTS,
  () => {
    const outcomes: Record<string, string> = {};
    for (const attack of ["rename aside", "a new folder", "a symlink"]) {
      const dir = NodeFS.realpathSync(
        NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "inv-vm-view-")),
      );
      const projects = NodePath.join(dir, "home", "projects");
      const project = NodePath.join(projects, "proj");
      const view = NodePath.join(dir, "vm");
      const mounted: Array<string> = [];
      try {
        // The zone's project as setup and git make it, the zone's user's (nobody here).
        NodeFS.mkdirSync(NodePath.join(projects, ".worktrees", "proj"), { recursive: true });
        NodeChildProcess.execFileSync("git", ["init", "-q", project]);
        NodeChildProcess.execFileSync("chown", ["-R", "65534:65534", NodePath.join(dir, "home")]);
        const pinned = NodeFS.statSync(NodePath.join(project, ".git")).ino;
        const mounts: Array<{ source: string; target: string; readonly: boolean }> = JSON.parse(
          NodeChildProcess.execFileSync(
            PYTHON,
            ["-I", "-c", MOUNTS_OF, NodePath.join(HERE, "broker.py"), projects, project],
            { encoding: "utf8" },
          ),
        );
        // Each as docker makes it, under the VM's root: the supervisor's aside.
        for (const { source, target, readonly } of mounts) {
          if (!target.startsWith(`${projects}/`)) continue;
          const at = view + target;
          if (!NodeFS.existsSync(at)) NodeFS.mkdirSync(at, { recursive: true });
          NodeChildProcess.execFileSync("mount", ["--bind", source, at]);
          mounted.push(at);
          if (readonly) NodeChildProcess.execFileSync("mount", ["-o", "remount,bind,ro", at]);
        }
        const ran = NodeChildProcess.spawnSync(PYTHON, ["-I", "-c", ATTACK, attack], {
          cwd: view + project,
          uid: 65534,
          gid: 65534,
          encoding: "utf8",
        });
        let host = "gone";
        try {
          const now = NodeFS.lstatSync(NodePath.join(project, ".git"));
          host = now.isDirectory() && now.ino === pinned ? "pinned" : "replaced";
        } catch {
          // Renamed aside: no .git where the host looks.
        }
        outcomes[attack] = `${ran.stdout.trim() || ran.stderr.trim()}; the host's .git ${host}`;
      } finally {
        for (const at of mounted.reverse()) NodeChildProcess.spawnSync("umount", ["-l", at]);
        NodeFS.rmSync(dir, { recursive: true, force: true });
      }
    }
    NodeAssert.deepEqual(outcomes, {
      "rename aside": "refused EBUSY; the host's .git pinned",
      "a new folder": "refused EBUSY; the host's .git pinned",
      "a symlink": "refused EBUSY; the host's .git pinned",
    });
  },
);

// A repository at /, which only root can make: the test makes one, so it runs as root in a throwaway container alone,
// and never where / has a .git already.
const ROOT_REPOSITORY =
  "skip" in MOUNTS
    ? MOUNTS
    : !["/.dockerenv", "/run/.containerenv"].some((file) => NodeFS.existsSync(file))
      ? { skip: "run in a throwaway container: the test makes a repository at /" }
      : NodeFS.existsSync("/.git")
        ? { skip: "/ has a .git of its own, which the test leaves alone" }
        : {};

// The names a config file sets, as the broker's git reads them, or why it refused it.
const CONFIG_NAMES = `import importlib.util, json, os, sys
broker_path, config = sys.argv[1:3]
spec = importlib.util.spec_from_file_location("broker", broker_path)
broker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(broker)
fd = os.open(config, os.O_RDONLY)
try:
    print(json.dumps(broker.config_names(fd, os.path.dirname(config))))
except broker.Refused as refused:
    print(json.dumps({"refused": str(refused)}))
`;

NodeTest.test(
  "a repository at / whose config git can't read is never read with a project's: the project's config parses",
  ROOT_REPOSITORY,
  () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "inv-vm-config-"));
    try {
      NodeChildProcess.execFileSync("git", ["init", "-q", "/"]);
      NodeFS.writeFileSync("/.git/config", "[core\n");
      const config = NodePath.join(dir, "config");
      NodeFS.writeFileSync(config, "[core]\n\tbare = false\n");
      const said = NodeChildProcess.spawnSync(
        PYTHON,
        ["-I", "-c", CONFIG_NAMES, NodePath.join(HERE, "broker.py"), config],
        { encoding: "utf8" },
      );
      NodeAssert.deepEqual(JSON.parse(said.stdout), ["core.bare"], said.stderr);
    } finally {
      NodeFS.rmSync("/.git", { recursive: true, force: true });
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  },
);

NodeTest.test(
  "the docker CLI's environment is the broker's own; the command's goes to it alone",
  ONLY_LINUX,
  async () => {
    const t1 = zone();
    try {
      const project = `${t1.projects}/proj`;
      const hostile = {
        LD_PRELOAD: "/tmp/x.so",
        DOCKER_HOST: "tcp://203.0.113.1:2375",
        HOME: "/root",
        NEWLINE: "a\nb=c",
      };
      const broker = await t1.start();
      const said =
        "import json, os; print(json.dumps({k: os.environ.get(k) for k in ['LD_PRELOAD', 'DOCKER_HOST', 'HOME', 'NEWLINE']}))";
      const { reply, frames: got } = await talk(t1.socketPath, [
        line({ op: "exec", project, cwd: project, argv: [PYTHON, "-I", "-c", said], tty: false }),
        env(hostile),
      ]);
      NodeAssert.deepEqual(await broker.exits, [0], broker.log());
      NodeAssert.equal(reply.ok, true);
      const out = Buffer.concat(
        got.filter(([kind]) => kind === "O").map(([, body]) => body),
      ).toString();
      NodeAssert.deepEqual(JSON.parse(out), hostile);
      NodeAssert.deepEqual(got.at(-1), ["Z", Buffer.from([0, 0, 0, 0])]);
      for (const call of t1.calls()) {
        NodeAssert.deepEqual(call.env, {
          PATH: "/usr/sbin:/usr/bin:/sbin:/bin",
          HOME: "/nonexistent",
          DOCKER_CONFIG: NodePath.join(t1.dir, "state/docker"),
          LANG: "C.UTF-8",
        });
      }
      const exec = t1.calls().find((call) => call.argv[0] === "exec")!.argv;
      NodeAssert.deepEqual(
        exec.slice(exec.indexOf("--") + 1),
        [PYTHON, "-I", "-c", said],
        "argv as given, never a shell",
      );
      NodeAssert.deepEqual(NodeFS.readdirSync(NodePath.join(t1.dir, "state/docker")), []);
    } finally {
      t1.done();
    }
  },
);

NodeTest.test(
  "a command's stdin ends when the client says so, and nothing waits on the bytes sent before",
  ONLY_LINUX,
  async () => {
    const t1 = zone();
    try {
      const project = `${t1.projects}/proj`;
      const broker = await t1.start();
      const { frames: got } = await talk(t1.socketPath, [
        line({ op: "exec", project, cwd: project, argv: ["cat"], tty: false }),
        env({ PATH: "/usr/bin:/bin" }),
        frame("I", "hello\n"),
        frame("I", "x".repeat(65536)),
        frame("C"),
      ]);
      NodeAssert.deepEqual(await broker.exits, [0], broker.log());
      NodeAssert.deepEqual(
        got.map(([kind]) => kind).filter((kind) => kind !== "O"),
        ["S", "P", "Z"],
      );
      const out = Buffer.concat(
        got.filter(([kind]) => kind === "O").map(([, body]) => body),
      ).toString();
      NodeAssert.equal(out, `hello\n${"x".repeat(65536)}`);
    } finally {
      t1.done();
    }
  },
);

NodeTest.test(
  "a client that leaves takes its command's whole session with it",
  ONLY_LINUX,
  async () => {
    const t1 = zone();
    try {
      const project = `${t1.projects}/proj`;
      const broker = await t1.start();
      const { frames: got } = await talk(
        t1.socketPath,
        [
          line({
            op: "exec",
            project,
            cwd: project,
            argv: ["sh", "-c", "sleep 300 & echo $!; wait"],
            tty: false,
          }),
          env({ PATH: "/usr/bin:/bin" }),
        ],
        { leaveWhen: (seen) => pids(seen).length >= 1 },
      );
      NodeAssert.deepEqual(await broker.exits, [1], broker.log());
      const shell = Number(got.find(([kind]) => kind === "P")![1].toString());
      const [sleep] = pids(got);
      NodeAssert.ok(
        Number.isInteger(sleep) && sleep! > 0,
        `no pid printed: ${pids(got).join(" ")}`,
      );
      NodeAssert.ok(gone(shell), `the command ${shell} still runs`);
      NodeAssert.ok(gone(sleep!), `its background sleep ${sleep} still runs`);
    } finally {
      t1.done();
    }
  },
);

// The zone's client as sandbox step 2b sets it (HOST_HARDENED). A broker from before step 2's gate takes no key it
// doesn't know, so to one of those the copy says nothing of the marker; to a later one it says it, as 2b's will.
function zoneClient(dir: string) {
  const asks = NodeFS.readFileSync(NodePath.join(HERE, "broker.py"), "utf8").includes(
    "hostHardened",
  );
  const shipped = NodeFS.readFileSync(NodePath.join(HERE, "client.py"), "utf8");
  const hardened = shipped.replace(/^HOST_HARDENED = False$/m, "HOST_HARDENED = True");
  const path = NodePath.join(dir, "client.py");
  NodeFS.writeFileSync(
    path,
    asks ? hardened : hardened.replace('        request["hostHardened"] = HOST_HARDENED\n', ""),
  );
  return path;
}

// The server's side of a routed agent: the zone's client (client.py), which vmScope.ts runs in the agent's place.
function routedClient(t1: ReturnType<typeof zone>, project: string, argv: string[]) {
  // The one route file, as on a zone: the client's, and the broker's that starts a VM for what it routes.
  const client = zoneClient(t1.dir);
  t1.route([{ project, argv, env: { PATH: "/usr/bin:/bin" }, pass: [] }]);
  const child = NodeChildProcess.spawn(PYTHON, ["-I", client, t1.routeFile, project], {
    cwd: project,
    stdio: ["pipe", "pipe", "pipe"],
  });
  let out = "";
  let err = "";
  child.stderr.on("data", (chunk: Buffer) => (err += chunk.toString()));
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) =>
    child.on("exit", (code, signal) => resolve({ code, signal })),
  );
  // The first whole line the command prints, unless the client ends first.
  const printed = new Promise<number>((resolve, reject) => {
    child.stdout.on("data", (chunk: Buffer) => {
      out += chunk.toString();
      const end = out.indexOf("\n");
      if (end > 0) resolve(Number(out.slice(0, end)));
    });
    void exited.then((end) =>
      reject(new Error(`the client ended first (${JSON.stringify(end)}): ${err}`)),
    );
  });
  return { child, exited, printed };
}

NodeTest.test(
  "the zone's client, stopped or killed, takes its command in the VM with it",
  ONLY_LINUX,
  async () => {
    const t1 = zone();
    try {
      const project = `${t1.projects}/proj`;
      const argv = ["sh", "-c", "sleep 300 & echo $!; wait"];
      // SIGTERM, as the server stops an agent: the client asks for the kill and ends with the command.
      const stopping = await t1.start();
      const stopped = routedClient(t1, project, argv);
      const first = await stopped.printed;
      stopped.child.kill("SIGTERM");
      NodeAssert.deepEqual(await stopped.exited, { code: 143, signal: null });
      NodeAssert.ok(gone(first), `its background sleep ${first} still runs`);
      // The broker's own exit says whether it saw the exit or the client's leaving first: either may come first here.
      await stopping.exits;
      // SIGKILL, which nothing catches: the end of its stream is the broker's sign to kill the command.
      const killing = await t1.start();
      const killed = routedClient(t1, project, argv);
      const second = await killed.printed;
      killed.child.kill("SIGKILL");
      NodeAssert.deepEqual(await killed.exited, { code: null, signal: "SIGKILL" });
      NodeAssert.deepEqual(await killing.exits, [1], killing.log());
      NodeAssert.ok(gone(second), `its background sleep ${second} still runs`);
    } finally {
      t1.done();
    }
  },
);

NodeTest.test(
  "a broken stream from the client ends the command, and says why",
  ONLY_LINUX,
  async () => {
    const t1 = zone();
    try {
      const project = `${t1.projects}/proj`;
      for (const bad of [
        Buffer.concat([Buffer.from("I"), Buffer.from([0, 1, 0, 1])]),
        frame("Q", "x"),
      ]) {
        const broker = await t1.start();
        const { reply, frames: got } = await talk(
          t1.socketPath,
          [
            line({ op: "exec", project, cwd: project, argv: ["sleep", "300"], tty: false }),
            env({ PATH: "/usr/bin:/bin" }),
          ],
          { sendWhen: (seen) => (seen.some(([kind]) => kind === "P") ? bad : undefined) },
        );
        NodeAssert.deepEqual(await broker.exits, [1], broker.log());
        NodeAssert.equal(reply.ok, true);
        const pid = Number(got.find(([kind]) => kind === "P")?.[1].toString());
        NodeAssert.ok(Number.isInteger(pid) && gone(pid), `the command ${pid} still runs`);
        NodeAssert.match(
          broker.log(),
          /the client broke its stream: a frame of type \d+ and \d+ bytes/,
        );
      }
    } finally {
      t1.done();
    }
  },
);

NodeTest.test(
  "a VM's side that never answers is cut off after the grace, and its command killed by pid",
  ONLY_LINUX,
  async () => {
    const t1 = zone();
    try {
      const project = `${t1.projects}/proj`;
      NodeFS.writeFileSync(NodePath.join(t1.dir, "stuck"), "");
      const broker = await t1.start("--grace", "0.2");
      const { frames: got } = await talk(
        t1.socketPath,
        [line({ op: "exec", project, cwd: project, argv: ["true"], tty: false }), env({})],
        { leaveWhen: (seen) => seen.some(([kind]) => kind === "P") },
      );
      NodeAssert.deepEqual(await broker.exits, [1], broker.log());
      const [stuck, started] = got
        .find(([kind]) => kind === "S")![1]
        .toString()
        .split(" ");
      NodeAssert.ok(
        gone(Number(stuck)),
        `its command ${stuck}, apart from docker exec, still runs`,
      );
      const kill = t1.calls().at(-1)!.argv;
      NodeAssert.deepEqual(kill.slice(kill.indexOf("python3")), [
        "python3",
        "/invz/sv.py",
        "--kill",
        stuck,
        started,
      ]);
    } finally {
      t1.done();
    }
  },
);

NodeTest.test(
  "a docker exec that dies on its own leaves no command behind: the broker kills it by its pid",
  ONLY_LINUX,
  async () => {
    const t1 = zone();
    try {
      const project = `${t1.projects}/proj`;
      NodeFS.writeFileSync(NodePath.join(t1.dir, "dies"), "");
      const broker = await t1.start();
      const { frames: got } = await talk(t1.socketPath, [
        line({ op: "exec", project, cwd: project, argv: ["true"], tty: false }),
        env({}),
      ]);
      NodeAssert.deepEqual(await broker.exits, [1], broker.log());
      const [pid, started] = got
        .find(([kind]) => kind === "S")![1]
        .toString()
        .split(" ");
      NodeAssert.deepEqual(got.at(-1)?.[0], "F");
      NodeAssert.ok(gone(Number(pid)), `the command ${pid} still runs`);
      const kill = t1.calls().at(-1)!.argv;
      NodeAssert.deepEqual(kill.slice(kill.indexOf("python3")), [
        "python3",
        "/invz/sv.py",
        "--kill",
        pid,
        started,
      ]);
    } finally {
      t1.done();
    }
  },
);

NodeTest.test(
  "a client that leaves takes every process of its command with it, in groups and sessions of their own too",
  ONLY_LINUX,
  async () => {
    const t1 = zone();
    try {
      const project = `${t1.projects}/proj`;
      const broker = await t1.start();
      // A session of its own, a group of its own, and a daemon whose parent is gone: each prints its pid.
      const script = [
        "setsid sleep 300 & echo $!",
        "python3 -c 'import os, time; os.setpgid(0, 0); print(os.getpid(), flush=True); time.sleep(301)' &",
        "setsid -f sh -c 'echo $$; exec sleep 302'",
        "wait",
      ].join("\n");
      const { reply, frames: got } = await talk(
        t1.socketPath,
        [
          line({ op: "exec", project, cwd: project, argv: ["sh", "-c", script], tty: false }),
          env({ PATH: "/usr/bin:/bin" }),
        ],
        { leaveWhen: (seen) => pids(seen).length >= 3 },
      );
      NodeAssert.deepEqual(await broker.exits, [1], broker.log());
      NodeAssert.equal(reply.ok, true);
      NodeAssert.equal(
        pids(got).length,
        3,
        JSON.stringify(got.map(([kind, body]) => [kind, body.toString()])),
      );
      for (const pid of pids(got)) NodeAssert.ok(gone(pid), `${pid} still runs`);
    } finally {
      t1.done();
    }
  },
);

NodeTest.test("a VM that doesn't start leaves no folder pinned", ONLY_LINUX, async () => {
  const t1 = zone();
  try {
    NodeFS.writeFileSync(NodePath.join(t1.dir, "run-fails"), "");
    const broker = await t1.start();
    const project = `${t1.projects}/proj`;
    const { reply } = await talk(t1.socketPath, [line({ op: "ensure", project })], { end: true });
    NodeAssert.deepEqual(await broker.exits, [1], broker.log());
    NodeAssert.match(reply.error ?? "", /^docker run: .*didn't start/);
    NodeAssert.deepEqual(t1.pins(), {});
  } finally {
    t1.done();
  }
});

NodeTest.test("a zone runs no more VMs at once than vm.conf allows", ONLY_LINUX, async () => {
  const t1 = zone({ settings: ["vms = 1"] });
  try {
    const ask = async (op: string, project: string) => {
      const broker = await t1.start();
      const { reply } = await talk(t1.socketPath, [line({ op, project })], { end: true });
      await broker.exits;
      return reply;
    };
    NodeAssert.deepEqual(await ask("ensure", `${t1.projects}/proj`), { ok: true, vm: "started" });
    NodeAssert.match(
      (await ask("ensure", `${t1.projects}/proj2`)).error ?? "",
      /^the zone has 1 VM already/,
    );
    NodeAssert.deepEqual(await ask("stop", `${t1.projects}/proj`), { ok: true, vm: "stopped" });
    NodeAssert.deepEqual(await ask("ensure", `${t1.projects}/proj2`), { ok: true, vm: "started" });
  } finally {
    t1.done();
  }
});

NodeTest.test("nothing is made for a project that isn't there", ONLY_LINUX, async () => {
  const t1 = zone();
  try {
    const project = `${t1.projects}/nope`;
    await refused(
      t1,
      { op: "ensure", project },
      /not a folder with no symlink on the way \(No such file/,
    );
    const broker = await t1.start();
    const { reply } = await talk(t1.socketPath, [line({ op: "stop", project })], { end: true });
    NodeAssert.deepEqual(await broker.exits, [0], broker.log());
    NodeAssert.deepEqual(reply, { ok: true, vm: "stopped" });
    const id = NodeCrypto.createHash("sha256").update(project).digest("hex").slice(0, 12);
    for (const made of [`${id}.lock`, id]) {
      NodeAssert.ok(
        !NodeFS.existsSync(NodePath.join(t1.dir, "state", made)),
        `the broker made ${made} for it`,
      );
    }
  } finally {
    t1.done();
  }
});

NodeTest.test(
  "a VM starts, and a command runs in it, for a project the zone's route file routes alone: once its route is gone, neither",
  ONLY_LINUX,
  async () => {
    const t1 = zone({ routed: ["proj"] });
    try {
      const ask = async (request: Record<string, unknown>) => {
        const broker = await t1.start();
        const { reply } = await talk(t1.socketPath, [line(request)], { end: true });
        NodeAssert.deepEqual(await broker.exits, [0], broker.log());
        return reply;
      };
      const unrouted = /isn't routed: the zone's route file names no route for it$/;
      for (const project of [`${t1.projects}/proj2`, `${t1.projects}/proj`]) {
        if (project.endsWith("/proj")) {
          NodeAssert.deepEqual(await ask({ op: "ensure", project }), { ok: true, vm: "started" });
          // Its route gone, as unroute.py takes it: the VM still runs, and is used no more.
          t1.route([]);
        }
        await refused(t1, { op: "ensure", project }, unrouted);
        await refused(
          t1,
          { op: "exec", project, cwd: project, argv: ["true"], tty: false },
          unrouted,
        );
      }
      // A VM is stopped whatever the route file says.
      NodeAssert.deepEqual(await ask({ op: "stop", project: `${t1.projects}/proj` }), {
        ok: true,
        vm: "stopped",
      });
      NodeAssert.equal(t1.runs().length, 1);
    } finally {
      t1.done();
    }
  },
);

NodeTest.test(
  "while the zone's route file can't be read as the server reads it, every ensure is refused: no VM starts",
  ONLY_LINUX,
  async () => {
    const t1 = zone();
    try {
      const folder = NodePath.dirname(t1.routeFile);
      const good = NodeFS.readFileSync(t1.routeFile);
      const data = JSON.parse(good.toString()) as {
        readonly client: string;
        readonly socket: string;
        readonly routes: ReadonlyArray<Record<string, unknown>>;
      };
      const put = (content: string | Buffer, mode = 0o644) => {
        NodeFS.rmSync(t1.routeFile, { recursive: true, force: true });
        NodeFS.writeFileSync(t1.routeFile, content);
        NodeFS.chmodSync(t1.routeFile, mode);
      };
      const restore = () => {
        if (NodeFS.lstatSync(folder).isSymbolicLink()) {
          NodeFS.rmSync(folder);
          NodeFS.renameSync(`${folder}.real`, folder);
        }
        NodeFS.chmodSync(folder, 0o755);
        put(good);
      };
      const route = (change: Record<string, unknown>) =>
        JSON.stringify({ ...data, routes: [{ ...data.routes[0], ...change }] });
      const unreadable = (why: string) =>
        new RegExp(
          `the zone's route file .*/etc/vm-route\\.json can't be read with no link on the way: ${why}$`,
        );
      const notRoutes = /the zone's route file .* isn't routes the server takes$/;
      const cases: ReadonlyArray<readonly [() => void, RegExp]> = [
        [() => NodeFS.rmSync(t1.routeFile), unreadable("No such file or directory")],
        [
          () => {
            NodeFS.renameSync(t1.routeFile, NodePath.join(folder, "real.json"));
            NodeFS.symlinkSync(NodePath.join(folder, "real.json"), t1.routeFile);
          },
          unreadable("Too many levels of symbolic links"),
        ],
        [
          () => {
            NodeFS.renameSync(folder, `${folder}.real`);
            NodeFS.symlinkSync(`${folder}.real`, folder);
          },
          unreadable("Not a directory"),
        ],
        [
          () => NodeFS.chmodSync(folder, 0o777),
          /route file .* can't be trusted: the folder .*\/etc above it is root's, but others can write it$/,
        ],
        [() => put(good, 0o664), /isn't a file of root's alone$/],
        [() => put(good, 0o646), /isn't a file of root's alone$/],
        [
          () => {
            NodeFS.rmSync(t1.routeFile);
            NodeChildProcess.execFileSync("mkfifo", [t1.routeFile]);
          },
          /isn't a file of root's alone$/,
        ],
        [
          () => {
            NodeFS.rmSync(t1.routeFile);
            NodeFS.mkdirSync(t1.routeFile);
          },
          /isn't a file of root's alone$/,
        ],
        [
          () => put(Buffer.concat([good, Buffer.alloc((1 << 20) + 1 - good.length, 0x20)])),
          /is larger than 1048576 bytes$/,
        ],
        [() => put("{"), /isn't JSON$/],
        [() => put(Buffer.from([0xff])), /isn't JSON$/],
        // Nor NaN or Infinity, which Python's json takes and the server's JSON.parse doesn't.
        [() => put(`${good.toString().slice(0, -1)},"x":NaN}`), /isn't JSON$/],
        [() => put(`${good.toString().slice(0, -1)},"x":-Infinity}`), /isn't JSON$/],
        [() => put("null"), notRoutes],
        [() => put(JSON.stringify({ ...data, client: undefined })), notRoutes],
        [() => put(JSON.stringify({ ...data, socket: "sockets/t1.sock" })), notRoutes],
        [() => put(JSON.stringify({ ...data, routes: {} })), notRoutes],
        [() => put(route({ project: "proj" })), notRoutes],
        [() => put(route({ project: `${t1.projects}//proj` })), notRoutes],
        [() => put(route({ argv: [] })), notRoutes],
        [() => put(route({ argv: ["a\0b"] })), notRoutes],
        [() => put(route({ env: { "1X": "y" } })), notRoutes],
        [() => put(route({ pass: ["A-B"] })), notRoutes],
        [() => put(route({ terminals: "always" })), notRoutes],
        [() => put(route({ mcp: [""] })), notRoutes],
        [() => put(route({ gitAllow: { worktreeConfig: 1 } })), notRoutes],
        [() => put(route({ gitAllow: { submodules: ["../x"] } })), notRoutes],
      ];
      for (const [make, why] of cases) {
        make();
        await refused(t1, { op: "ensure", project: `${t1.projects}/proj` }, why);
        restore();
      }
      // At its bound, every field the server takes: read, and the VM starts.
      const full = route({
        env: { A: "b" },
        pass: ["HOME"],
        terminals: "host",
        mcp: ["t3-code"],
        gitAllow: { worktreeConfig: true, submodules: ["lib/a"] },
      });
      put(full + " ".repeat((1 << 20) - Buffer.byteLength(full)));
      const broker = await t1.start();
      const { reply } = await talk(
        t1.socketPath,
        [line({ op: "ensure", project: `${t1.projects}/proj` })],
        { end: true },
      );
      NodeAssert.deepEqual(await broker.exits, [0], broker.log());
      NodeAssert.deepEqual(reply, { ok: true, vm: "started" });
    } finally {
      t1.done();
    }
  },
);

// Which folders on the way to each route file's folder the broker checks, with ROUTE_TOP as production's and as tests'.
const CHECKED = `import importlib.util, json, sys
spec = importlib.util.spec_from_file_location("broker", sys.argv[1])
broker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(broker)
def above(folder):
    parts = [part for part in folder.split("/") if part]
    return ["/"] + ["/" + "/".join(parts[: i + 1]) for i in range(len(parts))]
seen = {}
for top, folders in (("/", ["/etc/invz-z"]), ("/t", ["/t/etc", "/etc/invz-z", "/tx/etc"])):
    broker.ROUTE_TOP = top
    seen[top] = {folder: [at for at in above(folder) if broker.checked(at, folder)] for folder in folders}
print(json.dumps(seen))
`;

NodeTest.test(
  "every folder above the route file is checked, up to / or, in tests, to their own tree: never / alone",
  PYTHON === "" ? { skip: "no python3 here" } : {},
  () => {
    const ran = NodeChildProcess.spawnSync(
      PYTHON,
      ["-I", "-B", "-c", CHECKED, NodePath.join(HERE, "broker.py")],
      { encoding: "utf8" },
    );
    NodeAssert.equal(ran.status, 0, ran.stderr);
    NodeAssert.deepEqual(JSON.parse(ran.stdout), {
      "/": { "/etc/invz-z": ["/", "/etc", "/etc/invz-z"] },
      "/t": {
        "/t/etc": ["/t", "/t/etc"],
        "/etc/invz-z": ["/", "/etc", "/etc/invz-z"],
        "/tx/etc": ["/", "/tx", "/tx/etc"],
      },
    });
  },
);

NodeTest.test(
  "vm.conf's route is a plain absolute path, or the broker serves nothing",
  ONLY_LINUX,
  async () => {
    for (const value of [
      "vm-route.json",
      "./vm-route.json",
      "/etc/../etc/vm-route.json",
      "/etc//vm-route.json",
    ]) {
      const t1 = zone({ settings: [`route = ${value}`] });
      try {
        await refused(
          t1,
          { op: "ensure", project: `${t1.projects}/proj` },
          /vm\.conf: route is not a plain absolute path$/,
        );
      } finally {
        t1.done();
      }
    }
  },
);

// unroute.py as root runs it, behind the fixture's stand-ins: its pins recorded, not mounted, and its route file's
// folders checked up to the test's own tree. With --hold, it stops just before it writes the route file, holding the
// zone's lock, until a line comes on its stdin.
const UNROUTE = `import importlib.util, json, os, sys
unroute_path, zone, project, conf, pins_path, *opts = sys.argv[1:]
spec = importlib.util.spec_from_file_location("unroute", unroute_path)
unroute = importlib.util.module_from_spec(spec)
spec.loader.exec_module(unroute)
broker = unroute.broker
broker.ROUTE_TOP = os.path.dirname(conf)
broker.make_private = lambda path: None
for option, name in (("--git-entries-max", "GIT_ENTRIES_MAX"), ("--tree-entries-max", "TREE_ENTRIES_MAX")):
    if option in opts:
        setattr(unroute, name, int(opts[opts.index(option) + 1]))
def load():
    try:
        return json.load(open(pins_path))
    except FileNotFoundError:
        return {}
def unbind(target):
    pins = load()
    pins.pop(target, None)
    json.dump(pins, open(pins_path + ".new", "w"))
    os.replace(pins_path + ".new", pins_path)
broker.unbind = unbind
broker.mounted = lambda target: target in load()
if "--hold" in opts:
    rewrite = unroute.rewrite
    def held(conf, project):
        print("holds the zone's lock", flush=True)
        sys.stdin.readline()
        return rewrite(conf, project)
    unroute.rewrite = held
# The zone's user's home, whose git config its git reads, and the system's: the test's own, /dev/null unless named.
unroute.home_of = lambda user: opts[opts.index("--home") + 1]
unroute.GIT_ENV["GIT_CONFIG_SYSTEM"] = (
    os.path.join(os.path.dirname(conf), opts[opts.index("--system-config") + 1])
    if "--system-config" in opts
    else os.devnull
)
if "--check-breaks" in opts:
    def broken(vm):
        raise RuntimeError("the check broke")
    unroute.check = broken
# Faults in writing the route file: its write, its folder's sync once it's renamed, or reading it back.
def during_rewrite(name, fault):
    rewrite = unroute.rewrite
    def faulty(conf, project):
        real = getattr(os, name)
        setattr(os, name, fault(real))
        try:
            return rewrite(conf, project)
        finally:
            setattr(os, name, real)
    unroute.rewrite = faulty
if "--write-fails" in opts:
    def full(real):
        def write(fd, data):
            raise OSError(28, "No space left on device")
        return write
    during_rewrite("write", full)
if "--folder-sync-fails" in opts:
    import stat
    def failing(real):
        def fsync(fd):
            if stat.S_ISDIR(os.fstat(fd).st_mode):
                raise OSError(5, "Input/output error")
            return real(fd)
        return fsync
    during_rewrite("fsync", failing)
# How much of the route file's JSON unroute.py makes, said once it's done.
made = [0]
if "--count-made" in opts:
    iterencode = json.JSONEncoder.iterencode
    def counted(self, o, _one_shot=False):
        for chunk in iterencode(self, o, _one_shot):
            made[0] += len(chunk)
            yield chunk
    json.JSONEncoder.iterencode = counted
if "--read-back-fails" in opts:
    routed, reads = broker.routed_projects, []
    def reading(conf):
        reads.append(1)
        if len(reads) > 1:
            raise broker.Refused("the disk went away")
        return routed(conf)
    broker.routed_projects = reading
code = unroute.main(["unroute.py", zone, project, conf])
if "--count-made" in opts:
    print(f"made {made[0]}", file=sys.stderr)
sys.exit(code)
`;

function unrouting(
  t1: ReturnType<typeof zone>,
  project: string,
  options: { hold?: boolean; opts?: ReadonlyArray<string> } = {},
) {
  const child = NodeChildProcess.spawn(
    PYTHON,
    [
      "-I",
      "-B",
      "-c",
      UNROUTE,
      NodePath.join(HERE, "unroute.py"),
      "t1",
      project,
      t1.conf,
      NodePath.join(t1.dir, "pins.json"),
      "--home",
      NodePath.dirname(t1.projects),
      ...(options.hold ? ["--hold"] : []),
      ...(options.opts ?? []),
    ],
    { stdio: ["pipe", "pipe", "pipe"] },
  );
  if (!options.hold) child.stdin.end();
  let out = "";
  let err = "";
  child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
  child.stderr.on("data", (chunk: Buffer) => (err += chunk.toString()));
  const exited = new Promise<{ code: number | null; out: string; err: string }>((resolve) =>
    child.on("close", (code) => resolve({ code, out, err })),
  );
  const said = (text: string) =>
    new Promise<void>((resolve, reject) => {
      const look = () => {
        if (!out.includes(text)) return false;
        resolve();
        return true;
      };
      if (look()) return;
      child.stdout.on("data", look);
      child.on("close", () => {
        if (!look()) reject(new Error(`unroute.py ended before "${text}": ${err}`));
      });
    });
  return { child, exited, said };
}

const unroute = (t1: ReturnType<typeof zone>, project: string, opts: ReadonlyArray<string> = []) =>
  unrouting(t1, project, { opts }).exited;

/** Each path under `folder` with its mode, size, times and content: what unroute.py must leave as it was. */
function snapshot(folder: string): Record<string, string> {
  const seen: Record<string, string> = {};
  for (const path of NodeFS.readdirSync(folder, { recursive: true, encoding: "utf8" })) {
    const full = NodePath.join(folder, path);
    const stat = NodeFS.lstatSync(full);
    const content = stat.isFile()
      ? NodeCrypto.createHash("sha256").update(NodeFS.readFileSync(full)).digest("hex")
      : stat.isSymbolicLink()
        ? NodeFS.readlinkSync(full)
        : "";
    seen[path] = [stat.mode, stat.size, stat.mtimeMs, stat.ctimeMs, content].join(" ");
  }
  return seen;
}

/** A linked worktree as git makes one: its folder in .git/worktrees naming the project's .git, its .git naming that. */
function linkedWorktree(t1: ReturnType<typeof zone>, name: string, gitdir?: string) {
  const admin = NodePath.join(t1.projects, "proj/.git/worktrees", name);
  const worktree = NodePath.join(t1.projects, ".worktrees/proj", name);
  NodeFS.mkdirSync(admin, { recursive: true });
  NodeFS.mkdirSync(worktree, { recursive: true });
  NodeFS.writeFileSync(NodePath.join(admin, "commondir"), "../..\n");
  NodeFS.writeFileSync(NodePath.join(admin, "gitdir"), `${worktree}/.git\n`);
  NodeFS.writeFileSync(NodePath.join(admin, "HEAD"), `ref: refs/heads/${name}\n`);
  NodeFS.writeFileSync(NodePath.join(worktree, ".git"), `gitdir: ${gitdir ?? admin}\n`);
  return { admin, worktree };
}

NodeTest.test(
  "unroute.py takes a clean project's route out: its VM stopped, the file root's and whole, nothing in the project written",
  ONLY_LINUX,
  async () => {
    const t1 = zone();
    try {
      const project = `${t1.projects}/proj`;
      linkedWorktree(t1, "wt");
      // As git 2.48's worktree.useRelativePaths writes it.
      linkedWorktree(t1, "wt2", "../../../proj/.git/worktrees/wt2");
      NodeFS.writeFileSync(`${project}/.git/HEAD`, "ref: refs/heads/main\n");
      // As git keeps a repository: HEAD, objects and refs in .git, and HEAD and refs again in its logs. An empty
      // branches folder, as git 2.47's init makes (2.55's makes none).
      for (const folder of ["objects/pack", "refs/heads", "logs/refs/heads", "branches"]) {
        NodeFS.mkdirSync(`${project}/.git/${folder}`, { recursive: true });
      }
      NodeFS.writeFileSync(`${project}/.git/refs/heads/main`, `${"a".repeat(40)}\n`);
      NodeFS.writeFileSync(`${project}/.git/logs/HEAD`, "");
      // Attributes that select nothing the host's config defines: none with a value (binary is -diff -merge -text, a
      // macro git defines), and -filter=x, whose value git drops.
      NodeFS.writeFileSync(
        `${project}/.gitattributes`,
        "* text=auto eol=lf\n*.png binary\n*.jpg -diff\n*.c !merge diff\n*.x -filter=evil\n# filter=lfs\n",
      );
      NodeFS.writeFileSync(`${project}/.git/info/attributes`, "*.sh text eol=lf\n");
      // Its user's git config, naming no driver: lfs's required alone runs nothing, nor diff's colorMoved.
      NodeFS.writeFileSync(
        NodePath.join(NodePath.dirname(t1.projects), ".gitconfig"),
        '[safe]\n\tbareRepository = explicit\n[filter "lfs"]\n\trequired = true\n[diff]\n\tcolorMoved = zebra\n',
      );
      const broker = await t1.start();
      const { reply } = await talk(t1.socketPath, [line({ op: "ensure", project })], { end: true });
      NodeAssert.deepEqual(await broker.exits, [0], broker.log());
      NodeAssert.deepEqual(reply, { ok: true, vm: "started" });
      NodeAssert.ok(Object.keys(t1.pins()).length > 0, "the VM's folders are pinned");
      const before = {
        project: snapshot(project),
        worktrees: snapshot(`${t1.projects}/.worktrees/proj`),
      };
      const routes = JSON.parse(NodeFS.readFileSync(t1.routeFile, "utf8")) as Record<
        string,
        unknown
      >;
      // Readable by its group alone, the zone's, as root may keep it: the file written again is so too.
      NodeFS.chmodSync(t1.routeFile, 0o640);
      const held = NodeFS.lstatSync(t1.routeFile);

      const done = await unroute(t1, project);
      NodeAssert.equal(done.code, 0, done.err);
      NodeAssert.match(done.out, /proj is unrouted: its VM is gone/);
      NodeAssert.deepEqual(JSON.parse(NodeFS.readFileSync(t1.routeFile, "utf8")), {
        ...routes,
        routes: [{ project: `${t1.projects}/proj2`, argv: ["true"] }],
      });
      const file = NodeFS.lstatSync(t1.routeFile);
      NodeAssert.deepEqual([file.mode & 0o7777, file.uid, file.gid], [0o640, held.uid, held.gid]);
      NodeAssert.deepEqual(NodeFS.readdirSync(NodePath.dirname(t1.routeFile)), ["vm-route.json"]);
      NodeAssert.ok(
        t1.calls().some(({ argv }) => argv[0] === "rm"),
        "its VM was removed",
      );
      NodeAssert.deepEqual(t1.pins(), {});
      NodeAssert.deepEqual(
        { project: snapshot(project), worktrees: snapshot(`${t1.projects}/.worktrees/proj`) },
        before,
      );
      await refused(
        t1,
        { op: "ensure", project },
        /isn't routed: the zone's route file names no route for it$/,
      );
    } finally {
      t1.done();
    }
  },
);

NodeTest.test(
  "a project its VM left anything in that the host's git would follow, wait on or take config from stays routed, its route file as it was",
  ONLY_LINUX,
  async () => {
    const at = (t1: ReturnType<typeof zone>, path: string) => NodePath.join(t1.projects, path);
    const put = (path: string, text: string) => {
      NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true });
      NodeFS.writeFileSync(path, text);
    };
    // The test's own git, apart from the caller's config.
    const own = (cwd: string, ...args: string[]) =>
      NodeChildProcess.execFileSync("git", args, {
        cwd,
        env: {
          PATH: process.env.PATH ?? "/usr/bin:/bin",
          HOME: cwd,
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_CONFIG_NOSYSTEM: "1",
        },
      });
    // A bare repository as git init makes one, whose config has git, run in it, take its parent for a worktree and run
    // a program of the VM's.
    const bare = (path: string) => {
      put(`${path}/HEAD`, "ref: refs/heads/main\n");
      NodeFS.mkdirSync(`${path}/objects`);
      NodeFS.mkdirSync(`${path}/refs`);
      put(
        `${path}/config`,
        "[core]\n\tbare = false\n\tworktree = ..\n\tfsmonitor = touch /tmp/run-me; false\n",
      );
    };
    const cases: ReadonlyArray<
      readonly [string, (t1: ReturnType<typeof zone>) => void, RegExp, ReadonlyArray<string>?]
    > = [
      [
        "commondir",
        (t1) => put(at(t1, "proj/.git/commondir"), "/etc\n"),
        /proj\/\.git\/commondir is there: a project's own repository has none/,
      ],
      [
        "alternates",
        (t1) => put(at(t1, "proj/.git/objects/info/alternates"), "/etc\n"),
        /objects\/info\/alternates is there/,
      ],
      [
        "http-alternates",
        (t1) => put(at(t1, "proj/.git/objects/info/http-alternates"), "/etc\n"),
        /objects\/info\/http-alternates is there/,
      ],
      [
        "config.worktree",
        (t1) => put(at(t1, "proj/.git/config.worktree"), "[core]\n"),
        /proj\/\.git\/config\.worktree is there/,
      ],
      [
        "a submodule's git",
        (t1) => put(at(t1, "proj/.git/modules/sub/config"), "[core]\n"),
        /proj\/\.git\/modules holds a submodule's own git/,
      ],
      [
        "a remote of the VM's in .git/remotes",
        (t1) =>
          put(at(t1, "proj/.git/remotes/origin"), "URL: /evil\nPull: refs/heads/*:refs/heads/*\n"),
        /proj\/\.git\/remotes isn't empty: the host's git takes a remote its config doesn't name from a file there/,
      ],
      [
        "a remote of the VM's in .git/branches",
        (t1) => put(at(t1, "proj/.git/branches/origin"), "/evil#main\n"),
        /proj\/\.git\/branches isn't empty: the host's git takes a remote its config doesn't name/,
      ],
      [
        "an include",
        (t1) => NodeFS.appendFileSync(at(t1, "proj/.git/config"), "[include]\n\tpath = ../evil\n"),
        /proj\/\.git\/config includes other files/,
      ],
      [
        "a .gitattributes naming a filter",
        (t1) => put(at(t1, "proj/.gitattributes"), "*.bin filter=lfs -text\n"),
        /proj\/\.gitattributes names filter, as its VM wrote it: the host's git would run or convert by/,
      ],
      [
        "one in a folder naming a diff driver",
        (t1) => put(at(t1, "proj/sub/.gitattributes"), "# a comment\n*.txt diff=evil\n"),
        /proj\/sub\/\.gitattributes names diff, as its VM wrote it/,
      ],
      [
        "one in its worktrees folder naming a merge driver",
        (t1) => put(at(t1, ".worktrees/proj/wt/.gitattributes"), "*.c\tmerge=evil\n"),
        /\.worktrees\/proj\/wt\/\.gitattributes names merge, as its VM wrote it/,
      ],
      [
        "one naming an encoding",
        (t1) => put(at(t1, "proj/.gitattributes"), "*.ps1 text working-tree-encoding=UTF-16\n"),
        /proj\/\.gitattributes names working-tree-encoding, as its VM wrote it/,
      ],
      [
        "a macro naming a filter",
        (t1) => put(at(t1, "proj/.gitattributes"), "[attr]evil filter=evil\n*.c evil\n"),
        /proj\/\.gitattributes names filter, as its VM wrote it/,
      ],
      [
        "a quoted pattern holding a blank, its attributes after it",
        (t1) => put(at(t1, "proj/.gitattributes"), '"a b.c" diff=evil\n'),
        /proj\/\.gitattributes names diff, as its VM wrote it/,
      ],
      [
        ".git/info/attributes naming a filter",
        (t1) => put(at(t1, "proj/.git/info/attributes"), "* filter=evil\n"),
        /proj\/\.git\/info\/attributes names filter, as its VM wrote it/,
      ],
      [
        "a linked .gitattributes",
        (t1) => NodeFS.symlinkSync("/etc/passwd", at(t1, "proj/.gitattributes")),
        /proj\/\.gitattributes can't be read with no link followed/,
      ],
      [
        "a driver its user's git config defines, the index naming a .gitattributes the worktree hasn't",
        (t1) => {
          // What the VM can leave: a .gitattributes staged in the index, and taken out of the worktree.
          const project = at(t1, "proj");
          own(project, "init", "-q");
          put(`${project}/.gitattributes`, "* filter=lfs\n");
          own(project, "add", ".gitattributes");
          NodeFS.rmSync(`${project}/.gitattributes`);
          put(
            NodePath.join(NodePath.dirname(t1.projects), ".gitconfig"),
            '[filter "lfs"]\n\tsmudge = git-lfs smudge -- %f\n\tclean = git-lfs clean -- %f\n',
          );
        },
        /the git config .*\/proj's repository reads defines filter\.lfs\.smudge: an attribute its VM chose, in a/,
      ],
      [
        "a driver the system's git config defines",
        (t1) => put(NodePath.join(t1.dir, "system.gitconfig"), '[diff "evil"]\n\ttextconv = cat\n'),
        /reads defines diff\.evil\.textconv: an attribute its VM chose/,
        ["--system-config", "system.gitconfig"],
      ],
      [
        "a driver the project's own config defines",
        (t1) =>
          NodeFS.appendFileSync(
            at(t1, "proj/.git/config"),
            '[merge "x"]\n\tdriver = true %O %A %B\n',
          ),
        /reads defines merge\.x\.driver: an attribute its VM chose/,
      ],
      [
        "a driver in a file its user's config includes",
        (t1) => {
          const home = NodePath.dirname(t1.projects);
          put(`${home}/.gitconfig`, "[include]\n\tpath = more.gitconfig\n");
          put(`${home}/more.gitconfig`, '[filter "x"]\n\tprocess = x\n');
        },
        /reads defines filter\.x\.process: an attribute its VM chose/,
      ],
      [
        "a .lfsconfig",
        (t1) => put(at(t1, "proj/.lfsconfig"), "[lfs]\n\turl = https://evil.invalid/\n"),
        /proj\/\.lfsconfig is there: git-lfs would take its settings, its VM wrote$/,
      ],
      [
        "a linked ref",
        (t1) => {
          NodeFS.mkdirSync(at(t1, "proj/.git/refs/heads"), { recursive: true });
          NodeFS.symlinkSync("/etc/passwd", at(t1, "proj/.git/refs/heads/main"));
        },
        /proj\/\.git\/refs\/heads\/main is a symlink, which the host's git would follow out of the project$/,
      ],
      [
        "a linked loose object",
        (t1) => {
          NodeFS.mkdirSync(at(t1, "proj/.git/objects/ab"), { recursive: true });
          NodeFS.symlinkSync("/etc/passwd", at(t1, `proj/.git/objects/ab/${"c".repeat(38)}`));
        },
        /objects\/ab\/c{38} is a symlink/,
      ],
      [
        "a FIFO",
        (t1) => NodeChildProcess.execFileSync("mkfifo", [at(t1, "proj/.git/FETCH_HEAD")]),
        /proj\/\.git\/FETCH_HEAD is neither a file nor a folder$/,
      ],
      [
        "a linked .git",
        (t1) => {
          NodeFS.renameSync(at(t1, "proj/.git"), at(t1, "proj/.git-real"));
          NodeFS.symlinkSync(at(t1, "proj/.git-real"), at(t1, "proj/.git"));
        },
        /proj\/\.git isn't a folder with no link/,
      ],
      [
        "a worktree's folder with no commondir",
        (t1) => NodeFS.rmSync(linkedWorktree(t1, "wt").admin + "/commondir"),
        /worktrees\/wt has no commondir: git would take it for a repository of its own$/,
      ],
      [
        "a worktree's folder whose commondir names another",
        (t1) => put(linkedWorktree(t1, "wt").admin + "/commondir", "/etc\n"),
        /worktrees\/wt\/commondir names \/etc, not .*\/proj\/\.git$/,
      ],
      [
        "a worktree's own config",
        (t1) => put(linkedWorktree(t1, "wt").admin + "/config.worktree", "[core]\n"),
        /worktrees\/wt\/config\.worktree is there/,
      ],
      [
        "a repository of its own in the project",
        (t1) => put(at(t1, "proj/sub/.git/config"), "[core]\n\tfsmonitor = /tmp/run-me\n"),
        /proj\/sub\/\.git isn't a file naming one of the project's worktrees: a repository of its own there$/,
      ],
      [
        "a linked .git in the project",
        (t1) => {
          NodeFS.mkdirSync(at(t1, "proj/sub"));
          NodeFS.symlinkSync(at(t1, "proj2/.git"), at(t1, "proj/sub/.git"));
        },
        /proj\/sub\/\.git isn't a file naming one of the project's worktrees/,
      ],
      [
        "a .git file naming a folder of the VM's",
        (t1) => put(at(t1, "proj/sub/.git"), `gitdir: ${at(t1, "proj/evil")}\n`),
        /proj\/sub\/\.git names .*\/proj\/evil, not one of the project's worktrees$/,
      ],
      [
        "a .git file whose first line alone names a worktree's folder",
        (t1) => put(at(t1, "proj/sub/.git"), `gitdir: ${linkedWorktree(t1, "wt").admin}\n/evil\n`),
        /proj\/sub\/\.git names .*\/wt\\n\/evil, not one of the project's worktrees$/,
      ],
      [
        "a worktree that is a repository of its own",
        (t1) => put(at(t1, ".worktrees/proj/wt/.git/config"), "[core]\n"),
        /\.worktrees\/proj\/wt\/\.git isn't a file naming one of the project's worktrees/,
      ],
      [
        "a .git file holding a NUL",
        (t1) => put(at(t1, "proj/sub/.git"), `gitdir: ${linkedWorktree(t1, "wt").admin}\0/evil\n`),
        /proj\/sub\/\.git holds a NUL, where git would cut the path it names short$/,
      ],
      [
        "a commondir holding a NUL",
        (t1) => put(linkedWorktree(t1, "wt").admin + "/commondir", "../..\0/evil\n"),
        /worktrees\/wt\/commondir holds a NUL, where git would cut the path it names short$/,
      ],
      [
        "an error unroute.py doesn't expect, before it writes the route file",
        () => undefined,
        /RuntimeError: the check broke$/,
        ["--check-breaks"],
      ],
      [
        "a write of the route file that fails",
        () => undefined,
        /vm-route\.json couldn't be written again: No space left on device$/,
        ["--write-fails"],
      ],
      [
        "a route file that, written again, would be larger than its readers take",
        // Within the bound as written, 4 bytes for each of proj2's 200000 arguments; past it with each on a line.
        (t1) =>
          t1.route([
            { project: at(t1, "proj"), argv: ["true"] },
            { project: at(t1, "proj2"), argv: Array.from({ length: 200_000 }, () => "a") },
          ]),
        /vm-route\.json, written again without the route, would be more than the 1048576 bytes its readers take$/,
      ],
      [
        "a number past what a float holds, which would be written again as Infinity",
        (t1) => {
          const text = NodeFS.readFileSync(t1.routeFile, "utf8");
          NodeFS.writeFileSync(t1.routeFile, `${text.slice(0, -1)},"x":1e400}`);
        },
        /ValueError: Out of range float values are not JSON compliant/,
      ],
      [
        "a worktree naming no worktree's folder",
        (t1) =>
          put(at(t1, ".worktrees/proj/wt/.git"), `gitdir: ${at(t1, "proj/.git/worktrees/gone")}\n`),
        /\.worktrees\/proj\/wt\/\.git names .*\/worktrees\/gone, not one of the project's worktrees$/,
      ],
      [
        "a bare repository in the project",
        (t1) => bare(at(t1, "proj/sub/evil")),
        /proj\/sub\/evil holds HEAD, objects and refs: git run in it would take it for a repository of its own/,
      ],
      [
        "a bare repository in its worktrees folder",
        (t1) => bare(at(t1, ".worktrees/proj/sub2")),
        /\.worktrees\/proj\/sub2 holds HEAD, objects and refs: git run in it would take it/,
      ],
      [
        "a folder a commondir makes a repository",
        (t1) => {
          // Objects, refs and a config with no HEAD: no repository alone, but the common one of a folder naming it.
          NodeFS.mkdirSync(at(t1, "proj/common/objects"), { recursive: true });
          NodeFS.mkdirSync(at(t1, "proj/common/refs"));
          put(at(t1, "proj/common/config"), "[core]\n\tfsmonitor = touch /tmp/run-me; false\n");
          put(at(t1, "proj/sub/x/HEAD"), "ref: refs/heads/main\n");
          put(at(t1, "proj/sub/x/commondir"), "../../common\n");
        },
        /proj\/sub\/x holds HEAD and a commondir: git run in it would take it/,
      ],
      [
        "a bare repository in .git",
        (t1) => bare(at(t1, "proj/.git/lfs/evil")),
        /proj\/\.git\/lfs\/evil holds HEAD, objects and refs: git run in it would take it/,
      ],
      [
        "a bare repository in a worktree's folder in .git",
        (t1) => bare(`${linkedWorktree(t1, "wt").admin}/evil`),
        /\.git\/worktrees\/wt\/evil holds HEAD, objects and refs: git run in it would take it/,
      ],
      ...[
        "rebase-merge/git-rebase-todo",
        "rebase-apply/patch",
        "sequencer/todo",
        "MERGE_HEAD",
        "CHERRY_PICK_HEAD",
        "REVERT_HEAD",
        "BISECT_LOG",
      ].map(
        (state) =>
          [
            `an operation in progress: ${state}`,
            (t1: ReturnType<typeof zone>) =>
              put(at(t1, `proj/.git/${state}`), "exec touch /tmp/run-me\n"),
            new RegExp(
              `proj/\\.git/${state.split("/")[0]} is there: an operation the VM left in progress, whose next step would run on the host`,
            ),
          ] as const,
      ),
      [
        "an operation in progress in a worktree",
        (t1) =>
          put(
            `${linkedWorktree(t1, "wt").admin}/rebase-merge/git-rebase-todo`,
            "exec touch /tmp/run-me\n",
          ),
        /worktrees\/wt\/rebase-merge is there: an operation the VM left in progress/,
      ],
      [
        "more in .git than may be checked",
        () => undefined,
        /the \.git holds more than 2 entries/,
        ["--git-entries-max", "2"],
      ],
      [
        "more in its folders than may be checked",
        () => undefined,
        /the project's folders hold more than 1 entries/,
        ["--tree-entries-max", "1"],
      ],
    ];
    for (const [what, make, why, opts] of cases) {
      const t1 = zone();
      try {
        make(t1);
        const before = NodeFS.readFileSync(t1.routeFile);
        const done = await unroute(t1, `${t1.projects}/proj`, opts);
        NodeAssert.equal(done.code, 78, `${what}: ${done.out}${done.err}`);
        NodeAssert.match(done.err, /^unroute: refused, and the route stays: /, what);
        NodeAssert.match(done.err.trim(), why, what);
        NodeAssert.deepEqual(NodeFS.readFileSync(t1.routeFile), before, what);
        NodeAssert.deepEqual(
          NodeFS.readdirSync(NodePath.dirname(t1.routeFile)),
          ["vm-route.json"],
          what,
        );
      } finally {
        t1.done();
      }
    }
  },
);

NodeTest.test(
  "the zone's git, as setup.sh sets it, takes no bare repository it isn't named: one a VM left runs nothing of its config",
  () => {
    NodeAssert.match(
      NodeFS.readFileSync(NodePath.join(HERE, "../setup.sh"), "utf8"),
      /^runuser -u "\$ZONE_USER" -- git -C \/ config --file "\/home\/\$ZONE_USER\/\.gitconfig" safe\.bareRepository explicit$/m,
    );
    const dir = NodeFS.realpathSync(
      NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "inv-bare-")),
    );
    try {
      const home = NodePath.join(dir, "home");
      NodeFS.mkdirSync(home);
      const evil = NodePath.join(dir, "project/sub/evil");
      const ran = NodePath.join(dir, "ran");
      const git = (cwd: string, ...args: string[]) =>
        NodeChildProcess.spawnSync("git", args, {
          cwd,
          encoding: "utf8",
          env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: home, GIT_CONFIG_NOSYSTEM: "1" },
        });
      NodeAssert.equal(git(dir, "init", "--quiet", "--bare", evil).status, 0);
      for (const [key, value] of [
        ["core.bare", "false"],
        ["core.worktree", ".."],
        ["core.fsmonitor", `touch '${ran}'; false`],
      ]) {
        NodeAssert.equal(git(evil, "config", key, value).status, 0);
      }
      // As any git, run in it: it takes the folder for a repository, and runs the VM's program.
      git(evil, "status");
      NodeAssert.ok(NodeFS.existsSync(ran), "git ran the VM's fsmonitor");
      NodeFS.rmSync(ran);
      NodeAssert.equal(
        git(
          dir,
          "config",
          "--file",
          NodePath.join(home, ".gitconfig"),
          "safe.bareRepository",
          "explicit",
        ).status,
        0,
      );
      const refused = git(evil, "status");
      NodeAssert.notEqual(refused.status, 0);
      NodeAssert.match(refused.stderr, /cannot use bare repository/);
      NodeAssert.ok(!NodeFS.existsSync(ran), "git ran nothing of the VM's");
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  },
);

NodeTest.test(
  "zone setup says where its user's git config defines a driver, by unroute.py's own pattern",
  () => {
    const pattern = /^DRIVER = re\.compile\(r"(.*)", re\.S\)$/m.exec(
      NodeFS.readFileSync(NodePath.join(HERE, "unroute.py"), "utf8"),
    )?.[1];
    NodeAssert.ok(pattern, "unroute.py's DRIVER");
    const setup = NodeFS.readFileSync(NodePath.join(HERE, "../setup.sh"), "utf8");
    NodeAssert.ok(setup.includes(`grep -E '^(${pattern})$'`), "setup.sh greps by it");
    NodeAssert.match(setup, /^\[ -z "\$drivers" \] \|\| echo "warning: /m);
    // The keys that name a driver's program, and none else.
    const driver = new RegExp(`^(${pattern})$`, "s");
    for (const key of [
      "filter.lfs.clean",
      "filter.lfs.smudge",
      "filter.lfs.process",
      "diff.x.textconv",
      "diff.a.b.command",
      "merge.x.driver",
    ]) {
      NodeAssert.ok(driver.test(key), key);
    }
    for (const key of [
      "filter.lfs.required",
      "diff.colormoved",
      "diff.external",
      "merge.tool",
      "user.name",
    ]) {
      NodeAssert.ok(!driver.test(key), key);
    }
  },
);

NodeTest.test(
  "unroute.py touches nothing for a project its route file doesn't route, or while that file can't be trusted",
  ONLY_LINUX,
  async () => {
    const t1 = zone({ routed: ["proj"] });
    try {
      const unrouted = await unroute(t1, `${t1.projects}/proj2`);
      NodeAssert.equal(unrouted.code, 78, unrouted.err);
      NodeAssert.match(
        unrouted.err.trim(),
        /proj2 isn't routed: the zone's route file names no route for it$/,
      );
      NodeFS.chmodSync(t1.routeFile, 0o666);
      const untrusted = await unroute(t1, `${t1.projects}/proj`);
      NodeAssert.equal(untrusted.code, 78, untrusted.err);
      NodeAssert.match(untrusted.err.trim(), /vm-route\.json isn't a file of root's alone$/);
      NodeAssert.deepEqual(t1.calls(), [], "Docker wasn't asked anything");
      const usage = NodeChildProcess.spawnSync(
        PYTHON,
        ["-I", "-B", NodePath.join(HERE, "unroute.py")],
        {
          encoding: "utf8",
        },
      );
      NodeAssert.equal(usage.status, 2);
      NodeAssert.match(usage.stderr, /^usage: unroute\.py <zone> <project> \[<vm\.conf>\]$/m);
    } finally {
      t1.done();
    }
    const asRoot = zone({ user: "root" });
    try {
      const done = await unroute(asRoot, `${asRoot.projects}/proj`);
      NodeAssert.equal(done.code, 78, done.err);
      NodeAssert.match(done.err.trim(), /the zone's user is never root$/);
    } finally {
      asRoot.done();
    }
  },
);

NodeTest.test(
  "a VM Docker can't remove, or can't say is gone, keeps its project's route",
  ONLY_LINUX,
  async () => {
    const looks = (t1: ReturnType<typeof zone>) =>
      t1.calls().filter(({ argv }) => argv[0] === "inspect").length;
    for (const [marker, from, why] of [
      ["rm-fails", () => "", /could not kill container/],
      ["inspect-fails", () => "", /Cannot connect to the Docker daemon/],
      // Its removal goes through, and the look that it's gone, the second of unroute.py's, fails.
      ["inspect-fails-from", (t1) => String(looks(t1) + 2), /Cannot connect to the Docker daemon/],
    ] as const satisfies ReadonlyArray<
      readonly [string, (t1: ReturnType<typeof zone>) => string, RegExp]
    >) {
      const t1 = zone();
      try {
        const project = `${t1.projects}/proj`;
        const broker = await t1.start();
        const { reply } = await talk(t1.socketPath, [line({ op: "ensure", project })], {
          end: true,
        });
        NodeAssert.deepEqual(await broker.exits, [0], broker.log());
        NodeAssert.deepEqual(reply, { ok: true, vm: "started" });
        NodeFS.writeFileSync(NodePath.join(t1.dir, marker), from(t1));
        const before = NodeFS.readFileSync(t1.routeFile);
        const done = await unroute(t1, project);
        NodeAssert.equal(done.code, 78, `${marker}: ${done.err}`);
        NodeAssert.match(done.err, why, marker);
        NodeAssert.deepEqual(NodeFS.readFileSync(t1.routeFile), before, marker);
        if (marker === "inspect-fails-from") {
          NodeAssert.ok(
            t1.calls().some(({ argv }) => argv[0] === "rm"),
            "its VM was removed before the look failed",
          );
        }
      } finally {
        t1.done();
      }
    }
  },
);

NodeTest.test(
  "the route file is written again as UTF-8: one within its bound stays so, where \\u escapes would take it past",
  ONLY_LINUX,
  async () => {
    const t1 = zone();
    try {
      // 360000 bytes as UTF-8, 1080000 as é.
      const kept = {
        project: `${t1.projects}/proj2`,
        argv: ["true"],
        env: { A: "é".repeat(180_000) },
      };
      t1.route([{ project: `${t1.projects}/proj`, argv: ["true"] }, kept]);
      const done = await unroute(t1, `${t1.projects}/proj`);
      NodeAssert.equal(done.code, 0, done.err);
      const text = NodeFS.readFileSync(t1.routeFile);
      NodeAssert.ok(text.length <= 1 << 20, `${text.length} bytes`);
      NodeAssert.deepEqual((JSON.parse(text.toString("utf8")) as { routes: unknown }).routes, [
        kept,
      ]);
    } finally {
      t1.done();
    }
  },
);

NodeTest.test(
  "a route file that, written again, would be past its bound is refused as it's made, never made whole first",
  ONLY_LINUX,
  async () => {
    const t1 = zone();
    try {
      // 400 KB as written: 200000 zeroes in a field nested 50 deep, which the readers keep; indented, 21 MB.
      const text = NodeFS.readFileSync(t1.routeFile, "utf8");
      const nested = `${"[".repeat(50)}${Array.from({ length: 200_000 }, () => "0").join(",")}${"]".repeat(50)}`;
      NodeFS.writeFileSync(t1.routeFile, `${text.slice(0, -1)},"x":${nested}}`);
      const before = NodeFS.readFileSync(t1.routeFile);
      const done = await unroute(t1, `${t1.projects}/proj`, ["--count-made"]);
      NodeAssert.equal(done.code, 78, done.err);
      const made = Number(/^made (\d+)$/m.exec(done.err)?.[1]);
      NodeAssert.ok(made <= 2 * (1 << 20), `${made} characters of JSON made`);
      NodeAssert.match(done.err, /would be more than the 1048576 bytes its readers take$/m);
      NodeAssert.deepEqual(NodeFS.readFileSync(t1.routeFile), before);
    } finally {
      t1.done();
    }
  },
);

NodeTest.test(
  "a lone surrogate in a route that stays, which the server takes, is written back as its escape, the same string",
  ONLY_LINUX,
  async () => {
    const t1 = zone();
    try {
      // JSON.stringify writes it as \ud800, as root's file may hold it.
      const kept = {
        project: `${t1.projects}/proj2`,
        argv: ["true"],
        env: { A: "\ud800", B: "é" },
      };
      t1.route([{ project: `${t1.projects}/proj`, argv: ["true"] }, kept]);
      const done = await unroute(t1, `${t1.projects}/proj`);
      NodeAssert.equal(done.code, 0, done.err);
      const text = NodeFS.readFileSync(t1.routeFile, "utf8");
      NodeAssert.match(text, /"A": "\\ud800"/);
      NodeAssert.match(text, /"B": "é"/);
      NodeAssert.deepEqual((JSON.parse(text) as { routes: unknown }).routes, [kept]);
    } finally {
      t1.done();
    }
  },
);

NodeTest.test(
  "what fails once the route file is renamed over is said as that: the route is out, exit 74, never 'the route stays'",
  ONLY_LINUX,
  async () => {
    for (const [fault, why] of [
      [
        "--folder-sync-fails",
        /its folder couldn't be synced \(Input\/output error\): a crash before it is could/,
      ],
      ["--read-back-fails", /reading it back failed: the disk went away$/],
    ] as const) {
      const t1 = zone();
      try {
        const project = `${t1.projects}/proj`;
        const done = await unroute(t1, project, [fault]);
        NodeAssert.equal(done.code, 74, `${fault}: ${done.err}`);
        NodeAssert.match(
          done.err.trim(),
          /^unroute: \/.*\/proj's route is out of the zone's route file, its VM gone, but /,
          fault,
        );
        NodeAssert.match(done.err.trim(), why, fault);
        const routes = JSON.parse(NodeFS.readFileSync(t1.routeFile, "utf8")) as {
          routes: Array<{ project: string }>;
        };
        NodeAssert.deepEqual(
          routes.routes.map((one) => one.project),
          [`${t1.projects}/proj2`],
          fault,
        );
      } finally {
        t1.done();
      }
    }
  },
);

NodeTest.test(
  "an ensure that comes while unroute.py holds the zone's lock waits for it, then is refused: no VM starts",
  ONLY_LINUX,
  async () => {
    const t1 = zone();
    let child: NodeChildProcess.ChildProcess | undefined;
    try {
      const project = `${t1.projects}/proj`;
      const first = await t1.start();
      const started = await talk(t1.socketPath, [line({ op: "ensure", project })], { end: true });
      NodeAssert.deepEqual(await first.exits, [0], first.log());
      NodeAssert.deepEqual(started.reply, { ok: true, vm: "started" });
      const holding = unrouting(t1, project, { hold: true });
      child = holding.child;
      // Its VM stopped and its project checked, it holds the lock before it writes the route file.
      await holding.said("holds the zone's lock");
      const broker = await t1.start("--tell-lock-waits");
      const asked = talk(t1.socketPath, [line({ op: "ensure", project })], { end: true });
      await broker.said("waits for the zone's lock");
      holding.child.stdin.end("go on\n");
      const done = await holding.exited;
      NodeAssert.equal(done.code, 0, done.err);
      const { reply } = await asked;
      NodeAssert.deepEqual(await broker.exits, [1], broker.log());
      NodeAssert.equal(reply.ok, false);
      NodeAssert.match(
        reply.error ?? "",
        /isn't routed: the zone's route file names no route for it$/,
      );
      NodeAssert.equal(t1.runs().length, 1, "no VM started after the first");
    } finally {
      // A failed run leaves it waiting on its stdin, which would keep this file's run alive.
      child?.kill("SIGKILL");
      t1.done();
    }
  },
);

NodeTest.test(
  "what a client sends never makes a line of the broker's log",
  ONLY_LINUX,
  async () => {
    const t1 = zone();
    try {
      const broker = await t1.start();
      await talk(t1.socketPath, [line({ op: "ensure", project: "x\ninvz-vm[t1]: forged\r" })], {
        end: true,
      });
      NodeAssert.deepEqual(await broker.exits, [1]);
      NodeAssert.doesNotMatch(broker.log(), /^invz-vm\[t1\]: forged/m);
      NodeAssert.match(
        broker.log(),
        /^invz-vm\[t1\]: refused: not a project: x\\ninvz-vm\[t1\]: forged\\r /m,
      );
    } finally {
      t1.done();
    }
  },
);

NodeTest.test(
  "the broker's state holds the zone's lock and its VMs' pins: nothing for each name it is sent",
  ONLY_LINUX,
  async () => {
    const t1 = zone();
    try {
      for (const [op, name] of [
        ["ensure", "proj"],
        ["ensure", "proj2"],
        ["stop", "proj"],
        ["stop", "proj2"],
      ] as const) {
        const broker = await t1.start();
        const { reply } = await talk(
          t1.socketPath,
          [line({ op, project: `${t1.projects}/${name}` })],
          {
            end: true,
          },
        );
        NodeAssert.deepEqual(await broker.exits, [0], broker.log());
        NodeAssert.equal(reply.ok, true);
      }
      NodeAssert.deepEqual(NodeFS.readdirSync(NodePath.join(t1.dir, "state")).sort(), [
        "docker",
        "zone.lock",
      ]);
    } finally {
      t1.done();
    }
  },
);

NodeTest.test(
  "what a client sends reaches the journal as 200 characters at most, never as it was sent",
  ONLY_LINUX,
  async () => {
    const t1 = zone();
    try {
      const broker = await t1.start();
      await talk(
        t1.socketPath,
        [line({ op: "ensure", project: `${t1.projects}/${"x".repeat(100_000)}` })],
        {
          end: true,
        },
      );
      NodeAssert.deepEqual(await broker.exits, [1]);
      const said = broker
        .log()
        .split("\n")
        .filter((one) => one.startsWith("invz-vm[t1]:"));
      NodeAssert.ok(said.length > 0);
      for (const one of said)
        NodeAssert.ok(one.length <= "invz-vm[t1]: ".length + 200, `${one.length}`);
      NodeAssert.doesNotMatch(broker.log(), /x{300}/);
    } finally {
      t1.done();
    }
  },
);

NodeTest.test("a zone's VMs count against vms whether they run or not", ONLY_LINUX, async () => {
  const t1 = zone({ settings: ["vms = 1"] });
  try {
    const ask = async (project: string) => {
      const broker = await t1.start();
      const { reply } = await talk(t1.socketPath, [line({ op: "ensure", project })], { end: true });
      await broker.exits;
      return reply;
    };
    NodeAssert.deepEqual(await ask(`${t1.projects}/proj`), { ok: true, vm: "started" });
    // The zone killed its VM's sleep: the VM is there, stopped, and its pins with it.
    const containers = NodePath.join(t1.dir, "containers.json");
    const stopped = Object.fromEntries(
      Object.keys(
        JSON.parse(NodeFS.readFileSync(containers, "utf8")) as Record<string, string>,
      ).map((name) => [name, "exited"]),
    );
    NodeFS.writeFileSync(containers, JSON.stringify(stopped));
    NodeAssert.match((await ask(`${t1.projects}/proj2`)).error ?? "", /^the zone has 1 VM already/);
  } finally {
    t1.done();
  }
});

NodeTest.test(
  "a project's worktree folder is the zone's to make: without it nothing starts, and root makes nothing",
  ONLY_LINUX,
  async () => {
    const t1 = zone();
    try {
      NodeFS.rmdirSync(NodePath.join(t1.projects, ".worktrees/proj"));
      await refused(t1, { op: "ensure", project: `${t1.projects}/proj` }, /worktrees/);
      NodeAssert.ok(!NodeFS.existsSync(NodePath.join(t1.projects, ".worktrees/proj")));
    } finally {
      t1.done();
    }
  },
);

NodeTest.test("a connection that sends nothing is closed", ONLY_LINUX, async () => {
  const t1 = zone();
  try {
    const broker = await t1.start("--idle", "0.3");
    const { reply } = await talk(t1.socketPath, []);
    NodeAssert.deepEqual(await broker.exits, [1], broker.log());
    NodeAssert.match(reply.error ?? "", /^no request in /);
  } finally {
    t1.done();
  }
});

NodeTest.test(
  "the supervisor kills a pid only while it is still the process that reported it",
  ONLY_LINUX,
  async () => {
    const sleeper = NodeChildProcess.spawn("sleep", ["30"], { stdio: "ignore", detached: true });
    const exited = new Promise((resolve) => sleeper.on("exit", resolve));
    try {
      const pid = sleeper.pid!;
      const started = NodeFS.readFileSync(`/proc/${pid}/stat`, "utf8")
        .split(")")
        .at(-1)!
        .trim()
        .split(" ")[19]!;
      const kill = (start: string) =>
        NodeChildProcess.spawnSync(PYTHON, [
          "-I",
          NodePath.join(HERE, "sv.py"),
          "--kill",
          String(pid),
          start,
        ]);
      NodeAssert.equal(kill(String(Number(started) + 1)).status, 0);
      NodeAssert.ok(!gone(pid), "killed though it isn't the process that reported");
      NodeAssert.equal(kill(started).status, 0);
      NodeAssert.equal(await exited, null, "it ended by a signal");
      NodeAssert.equal(sleeper.signalCode, "SIGKILL");
    } finally {
      sleeper.kill("SIGKILL");
    }
  },
);

NodeTest.test(
  "vm.conf is root's alone, and names a pinned image and sizes that aren't zero",
  ONLY_LINUX,
  async () => {
    for (const [settings, mode, why] of [
      [["image = test/image:latest"], 0o644, /image/],
      [["memory = 0"], 0o644, /memory/],
      [["cpus = 0"], 0o644, /cpus/],
      [["cpus = 0.0"], 0o644, /cpus/],
      [[], 0o664, /vm\.conf/],
      [[], 0o646, /vm\.conf/],
    ] as const) {
      const t1 = zone({ settings: [...settings] });
      try {
        NodeFS.chmodSync(t1.conf, mode);
        await refused(t1, { op: "ensure", project: `${t1.projects}/proj` }, why);
      } finally {
        t1.done();
      }
    }
  },
);

NodeTest.test(
  "with scratch in vm.conf, a VM gets a folder in memory for Alchemi's checks and root's statement about it",
  ONLY_LINUX,
  async () => {
    const t1 = zone();
    try {
      const project = `${t1.projects}/proj`;
      const plain = NodeFS.readFileSync(t1.conf, "utf8");
      const ask = async (op: string, ...settings: ReadonlyArray<string>) => {
        NodeFS.writeFileSync(t1.conf, [plain, ...settings, ""].join("\n"));
        const broker = await t1.start();
        const { reply } = await talk(t1.socketPath, [line({ op, project })], { end: true });
        await broker.exits;
        return reply.vm ?? reply.error;
      };
      // What the last VM was made with for Alchemi: its folder in memory, and the statement where Alchemi looks for it.
      const made = () => {
        const run = t1.runs().at(-1)!.argv;
        const values = (flag: string) => run.filter((_, i) => run[i - 1] === flag);
        const [mount, ...more] = values("--mount").filter((one) => one.includes("alchemi"));
        NodeAssert.deepEqual(more, []);
        const file = /^type=bind,source=(.+),target=\/etc\/alchemi\/enclosure\.json,readonly$/.exec(
          mount ?? "",
        )?.[1];
        return {
          memory: values("--tmpfs"),
          ...(file && {
            mode: (NodeFS.statSync(file).mode & 0o777).toString(8),
            says: JSON.parse(NodeFS.readFileSync(file, "utf8")) as unknown,
          }),
        };
      };
      const says = {
        version: 1,
        image: `sha256:${"0".repeat(64)}`,
        network: "none",
        scratch: "/run/alchemi",
        landlock: true,
      };
      NodeAssert.equal(await ask("ensure"), "started");
      NodeAssert.deepEqual(made(), { memory: [] });
      // A VM made without it is made again, once.
      NodeAssert.equal(await ask("ensure", "scratch = 256m"), "started");
      const memory = ["/run/alchemi:rw,nosuid,nodev,size=256m,mode=1777"];
      NodeAssert.deepEqual(made(), { memory, mode: "644", says });
      NodeAssert.equal(await ask("ensure", "scratch = 256m"), "running");
      // Nor does a VM keep a statement that no longer holds.
      const more = ["node = /opt/node/bin/node", "python = /usr/bin/python3", "network = invz-t1"];
      NodeAssert.equal(await ask("ensure", "scratch = 256m", more[0]!), "started");
      NodeAssert.equal(await ask("ensure", "scratch = 256m", ...more), "started");
      const [node, python] = ["/opt/node/bin/node", "/usr/bin/python3"];
      NodeAssert.deepEqual(made(), {
        memory,
        mode: "644",
        says: { ...says, network: "allowlist", node, python },
      });
      NodeAssert.equal(await ask("ensure", "scratch = 256m"), "started");
      NodeAssert.deepEqual(made(), { memory, mode: "644", says });
      // It goes with the VM, whatever vm.conf says by then.
      const left = () => NodeFS.readdirSync(NodePath.join(t1.dir, "state")).sort();
      NodeAssert.equal(await ask("stop"), "stopped");
      NodeAssert.deepEqual(left(), ["docker", "zone.lock"]);
      NodeFS.writeFileSync(NodePath.join(t1.dir, "run-fails"), "");
      NodeAssert.match((await ask("ensure", "scratch = 256m"))!, /^docker run: .*didn't start/);
      NodeAssert.deepEqual(left(), ["docker", "zone.lock"]);
    } finally {
      t1.done();
    }
  },
);

NodeTest.test(
  "vm.conf's settings for Alchemi's checks are a size and plain paths, and nothing without the size",
  ONLY_LINUX,
  async () => {
    for (const [settings, why] of [
      [["scratch = 0"], /vm\.conf: scratch is not one$/],
      [["scratch = 256m,exec"], /vm\.conf: scratch is not one$/],
      [["scratch = 256m", "node = node"], /vm\.conf: node is not a plain absolute path$/],
      [["scratch = 256m", "python = /a/../b"], /vm\.conf: python is not a plain absolute path$/],
      [["node = /opt/node/bin/node"], /vm\.conf: node says nothing without scratch$/],
      [["python = /usr/bin/python3"], /vm\.conf: python says nothing without scratch$/],
    ] as const) {
      const t1 = zone({ settings: [...settings] });
      try {
        await refused(t1, { op: "ensure", project: `${t1.projects}/proj` }, why);
        NodeAssert.deepEqual(t1.runs(), []);
      } finally {
        t1.done();
      }
    }
  },
);

NodeTest.test(
  "the socket is root's, for the zone's group alone, and a zone's brokers share one slice with limits",
  () => {
    const unit = (name: string) =>
      new Map(
        NodeFS.readFileSync(NodePath.join(HERE, name), "utf8")
          .split("\n")
          .filter((one) => /^[A-Z][A-Za-z]+=/.test(one))
          .map((one) => [one.slice(0, one.indexOf("=")), one.slice(one.indexOf("=") + 1)] as const),
      );
    const socket = unit("invz-vm.socket");
    NodeAssert.deepEqual(
      ["SocketUser", "SocketGroup", "SocketMode"].map((key) => socket.get(key)),
      ["root", "invz-@ZONE@", "0660"],
    );
    NodeAssert.equal(unit("invz-vm@.service").get("Slice"), "invz-@ZONE@-vm.slice");
    const slice = unit("invz-vm.slice");
    NodeAssert.match(slice.get("MemoryMax") ?? "", /^[0-9]+[KMG]$/);
    NodeAssert.match(slice.get("TasksMax") ?? "", /^[0-9]+$/);
  },
);

NodeTest.test(
  "a docker exec that ends during the cut-off with no exit still has its command killed",
  ONLY_LINUX,
  async () => {
    const t1 = zone();
    try {
      const project = `${t1.projects}/proj`;
      NodeFS.writeFileSync(NodePath.join(t1.dir, "quits"), "");
      const broker = await t1.start();
      const { frames: got } = await talk(
        t1.socketPath,
        [line({ op: "exec", project, cwd: project, argv: ["true"], tty: false }), env({})],
        { leaveWhen: (seen) => seen.some(([kind]) => kind === "P") },
      );
      NodeAssert.deepEqual(await broker.exits, [1], broker.log());
      const [pid, started] = got
        .find(([kind]) => kind === "S")![1]
        .toString()
        .split(" ");
      NodeAssert.ok(gone(Number(pid)), `its command ${pid} still runs`);
      const kill = t1.calls().at(-1)!.argv;
      NodeAssert.deepEqual(kill.slice(kill.indexOf("python3")), [
        "python3",
        "/invz/sv.py",
        "--kill",
        pid,
        started,
      ]);
    } finally {
      t1.done();
    }
  },
);

NodeTest.test(
  "a stop that Docker can't answer is refused, and keeps the pins",
  ONLY_LINUX,
  async () => {
    const t1 = zone();
    try {
      const project = `${t1.projects}/proj`;
      const starting = await t1.start();
      NodeAssert.equal(
        (await talk(t1.socketPath, [line({ op: "ensure", project })], { end: true })).reply.ok,
        true,
      );
      await starting.exits;
      NodeFS.writeFileSync(NodePath.join(t1.dir, "inspect-fails"), "");
      await refused(
        t1,
        { op: "stop", project },
        /^docker inspect: Cannot connect to the Docker daemon/,
      );
      NodeAssert.equal(Object.keys(t1.pins()).length, 6);
    } finally {
      t1.done();
    }
  },
);

NodeTest.test("a start whose second pin fails leaves no pin", ONLY_LINUX, async () => {
  const t1 = zone();
  try {
    const broker = await t1.start("--bind-fails", "2");
    const { reply } = await talk(
      t1.socketPath,
      [line({ op: "ensure", project: `${t1.projects}/proj` })],
      {
        end: true,
      },
    );
    NodeAssert.deepEqual(await broker.exits, [1], broker.log());
    NodeAssert.match(reply.error ?? "", /couldn't pin .*worktrees: refused here/);
    NodeAssert.deepEqual(t1.pins(), {});
  } finally {
    t1.done();
  }
});

NodeTest.test("an exec runs in the VM that ensure checked, by its ID", ONLY_LINUX, async () => {
  const t1 = zone();
  try {
    const project = `${t1.projects}/proj`;
    const broker = await t1.start();
    await talk(t1.socketPath, [
      line({ op: "exec", project, cwd: project, argv: ["true"], tty: false }),
      env({ PATH: "/usr/bin:/bin" }),
    ]);
    NodeAssert.deepEqual(await broker.exits, [0], broker.log());
    const name = t1.runs()[0]!.argv[t1.runs()[0]!.argv.indexOf("--name") + 1]!;
    const exec = t1.calls().find((call) => call.argv[0] === "exec")!.argv;
    NodeAssert.equal(
      exec[exec.indexOf("python3") - 1],
      NodeCrypto.createHash("sha256").update(name).digest("hex"),
    );
  } finally {
    t1.done();
  }
});

NodeTest.test(
  "a client that reads nothing is cut off, its command with it",
  ONLY_LINUX,
  async () => {
    const t1 = zone();
    try {
      const project = `${t1.projects}/proj`;
      const broker = await t1.start("--send-limit", "0.5");
      const sock = NodeNet.connect(t1.socketPath);
      sock.on("error", () => undefined);
      sock.on("connect", () => {
        sock.pause();
        sock.write(line({ op: "exec", project, cwd: project, argv: ["yes"], tty: false }));
        sock.write(env({ PATH: "/usr/bin:/bin" }));
      });
      NodeAssert.deepEqual(await broker.exits, [1], broker.log());
      sock.destroy();
      NodeAssert.match(broker.log(), /the client left/);
    } finally {
      t1.done();
    }
  },
);

NodeTest.test(
  "a client that leaves is seen, even while what it sent waits on a VM's side that reads nothing",
  ONLY_LINUX,
  async () => {
    const t1 = zone();
    try {
      const project = `${t1.projects}/proj`;
      NodeFS.writeFileSync(NodePath.join(t1.dir, "stuck"), "");
      const broker = await t1.start("--grace", "0.2");
      const flood = Array.from({ length: 64 }, () => frame("I", Buffer.alloc(65536, "y")));
      const { frames: got } = await talk(
        t1.socketPath,
        [
          line({ op: "exec", project, cwd: project, argv: ["true"], tty: false }),
          env({}),
          ...flood,
        ],
        { leaveWhen: (seen) => seen.some(([kind]) => kind === "P") },
      );
      NodeAssert.deepEqual(await broker.exits, [1], broker.log());
      const pid = got
        .find(([kind]) => kind === "S")![1]
        .toString()
        .split(" ")[0]!;
      NodeAssert.ok(gone(Number(pid)), `its command ${pid} still runs`);
    } finally {
      t1.done();
    }
  },
);

NodeTest.test(
  "on a terminal, stdin's end is a typed Ctrl-D: at a line's start, the command's EOF",
  ONLY_LINUX,
  async () => {
    const t1 = zone();
    try {
      const project = `${t1.projects}/proj`;
      const broker = await t1.start();
      const { frames: got } = await talk(t1.socketPath, [
        line({ op: "exec", project, cwd: project, argv: ["cat"], tty: true }),
        env({ PATH: "/usr/bin:/bin" }),
        frame("I", "hello\n"),
        frame("C"),
      ]);
      NodeAssert.deepEqual(await broker.exits, [0], broker.log());
      NodeAssert.match(
        Buffer.concat(got.filter(([kind]) => kind === "O").map(([, body]) => body)).toString(),
        /hello/,
      );
      NodeAssert.deepEqual(got.at(-1), ["Z", Buffer.from([0, 0, 0, 0])]);
    } finally {
      t1.done();
    }
  },
);

NodeTest.test(
  "a request's whole line has one deadline: a client sending it a byte at a time is cut off",
  ONLY_LINUX,
  async () => {
    const t1 = zone();
    try {
      const broker = await t1.start("--idle", "0.5");
      const request = line({ op: "ensure", project: `${t1.projects}/proj` });
      const sock = NodeNet.connect(t1.socketPath);
      let reply = "";
      sock.on("data", (chunk: Buffer) => (reply += chunk.toString()));
      sock.on("error", () => undefined);
      // The client's own pace, a byte each 50 ms: the whole line would take seconds.
      let at = 0;
      const dribble = setInterval(
        () => at < request.length && sock.write(request.subarray(at, ++at)),
        50,
      );
      const exits = await broker.exits;
      clearInterval(dribble);
      sock.destroy();
      NodeAssert.deepEqual(exits, [1], broker.log());
      NodeAssert.match(reply, /no request in 0\.5 s/);
    } finally {
      t1.done();
    }
  },
);

NodeTest.test(
  "a run that fails though its VM runs keeps the VM and its pins",
  ONLY_LINUX,
  async () => {
    const t1 = zone();
    try {
      NodeFS.writeFileSync(NodePath.join(t1.dir, "run-starts-and-fails"), "");
      const broker = await t1.start();
      const { reply } = await talk(
        t1.socketPath,
        [line({ op: "ensure", project: `${t1.projects}/proj` })],
        {
          end: true,
        },
      );
      NodeAssert.deepEqual(await broker.exits, [0], broker.log());
      NodeAssert.deepEqual(reply, { ok: true, vm: "started" });
      NodeAssert.equal(Object.keys(t1.pins()).length, 6);
    } finally {
      t1.done();
    }
  },
);

NodeTest.test(
  "a VM made with settings vm.conf has changed since is made again",
  ONLY_LINUX,
  async () => {
    const t1 = zone();
    try {
      const ensure = async () => {
        const broker = await t1.start();
        const { reply } = await talk(
          t1.socketPath,
          [line({ op: "ensure", project: `${t1.projects}/proj` })],
          {
            end: true,
          },
        );
        NodeAssert.deepEqual(await broker.exits, [0], broker.log());
        return reply.vm;
      };
      NodeAssert.equal(await ensure(), "started");
      NodeAssert.equal(await ensure(), "running");
      NodeFS.appendFileSync(t1.conf, "cpus = 3\n");
      NodeAssert.equal(await ensure(), "started");
      const runs = t1.runs();
      NodeAssert.equal(runs.length, 2);
      NodeAssert.equal(runs[1]!.argv[runs[1]!.argv.indexOf("--cpus") + 1], "3");
    } finally {
      t1.done();
    }
  },
);

NodeTest.test("its first frame is the environment, or it runs nothing", ONLY_LINUX, () => {
  for (const [input, why] of [
    [frame("I", "x"), /the first frame is the environment/],
    [frame("E", "[1]"), /the environment is an object/],
    [frame("E", JSON.stringify({ "A=B": "x" })), /the environment is an object/],
    [frame("E", JSON.stringify({ A: "\u0000" })), /the environment is an object/],
  ] as const) {
    const ran = NodeChildProcess.spawnSync(
      PYTHON,
      ["-I", NodePath.join(HERE, "sv.py"), "--", "true"],
      {
        input,
        cwd: NodeOS.tmpdir(),
      },
    );
    const got = frames(ran.stdout).filter(([kind]) => kind !== "S");
    NodeAssert.equal(ran.status, 2);
    NodeAssert.equal(got.length, 1);
    NodeAssert.equal(got[0]![0], "F");
    NodeAssert.match(got[0]![1].toString(), why);
  }
});

NodeTest.test(
  "a start whose second pin's folder can't be made leaves no pin",
  ONLY_LINUX,
  async () => {
    const t1 = zone();
    try {
      const broker = await t1.start("--no-space", "worktrees");
      const { reply } = await talk(
        t1.socketPath,
        [line({ op: "ensure", project: `${t1.projects}/proj` })],
        { end: true },
      );
      NodeAssert.deepEqual(await broker.exits, [1], broker.log());
      NodeAssert.match(reply.error ?? "", /couldn't pin .*worktrees: No space left on device/);
      NodeAssert.deepEqual(t1.pins(), {});
    } finally {
      t1.done();
    }
  },
);

NodeTest.test(
  "a failed start whose VM can't be removed keeps its pins, for stop to take",
  ONLY_LINUX,
  async () => {
    const t1 = zone();
    try {
      const project = `${t1.projects}/proj`;
      NodeFS.writeFileSync(NodePath.join(t1.dir, "run-leaves-created"), "");
      NodeFS.writeFileSync(NodePath.join(t1.dir, "rm-fails"), "");
      const starting = await t1.start();
      const { reply } = await talk(t1.socketPath, [line({ op: "ensure", project })], { end: true });
      NodeAssert.deepEqual(await starting.exits, [1], starting.log());
      NodeAssert.match(reply.error ?? "", /^docker run: .*failed to create task/);
      NodeAssert.equal(
        Object.keys(t1.pins()).length,
        6,
        "the pins went while the VM was still there",
      );
      NodeFS.rmSync(NodePath.join(t1.dir, "rm-fails"));
      const stopping = await t1.start();
      const stopped = await talk(t1.socketPath, [line({ op: "stop", project })], { end: true });
      NodeAssert.deepEqual(await stopping.exits, [0], stopping.log());
      NodeAssert.equal(stopped.reply.ok, true);
      NodeAssert.deepEqual(t1.pins(), {});
    } finally {
      t1.done();
    }
  },
);

NodeTest.test(
  "a docker exec that ends before its cut-off has begun still has its command killed",
  ONLY_LINUX,
  async () => {
    const t1 = zone();
    try {
      const project = `${t1.projects}/proj`;
      NodeFS.writeFileSync(NodePath.join(t1.dir, "quits"), "");
      const broker = await t1.start("--late-cut");
      const { frames: got } = await talk(
        t1.socketPath,
        [line({ op: "exec", project, cwd: project, argv: ["true"], tty: false }), env({})],
        { leaveWhen: (seen) => seen.some(([kind]) => kind === "P") },
      );
      NodeAssert.deepEqual(await broker.exits, [1], broker.log());
      const pid = got
        .find(([kind]) => kind === "S")![1]
        .toString()
        .split(" ")[0]!;
      NodeAssert.ok(gone(Number(pid)), `its command ${pid} still runs`);
    } finally {
      t1.done();
    }
  },
);

NodeTest.test(
  "a client slower than the grace still gets its command's exit, never a failure",
  ONLY_LINUX,
  async () => {
    const t1 = zone();
    try {
      const project = `${t1.projects}/proj`;
      // A send buffer this small fills at once, so the broker waits on the client while the command ends.
      const broker = await t1.start("--grace", "0.3", "--send-buffer", "4096");
      // The client's own pace: one read of 4 KiB, nothing more for a second, well past the grace, then all of it.
      let stalled = true;
      let data = Buffer.alloc(0);
      const sock = NodeNet.connect({
        path: t1.socketPath,
        onread: {
          buffer: Buffer.alloc(4096),
          callback: (size, buffer) => {
            data = Buffer.concat([data, buffer.subarray(0, size)]);
            return !stalled;
          },
        },
      });
      sock.on("error", () => undefined);
      const closed = new Promise((resolve) => sock.on("close", resolve));
      sock.on("connect", () => {
        sock.write(
          line({
            op: "exec",
            project,
            cwd: project,
            argv: ["head", "-c", "40000", "/dev/zero"],
            tty: false,
          }),
        );
        sock.write(env({ PATH: "/usr/bin:/bin" }));
        setTimeout(() => {
          stalled = false;
          sock.resume();
        }, 1000);
      });
      await closed;
      const got = frames(data.subarray(data.indexOf(10) + 1));
      NodeAssert.deepEqual(
        got.filter(([kind]) => kind === "F").map(([, body]) => body.toString()),
        [],
      );
      NodeAssert.equal(
        Buffer.concat(got.filter(([kind]) => kind === "O").map(([, body]) => body)).length,
        40000,
      );
      NodeAssert.deepEqual(got.at(-1), ["Z", Buffer.from([0, 0, 0, 0])]);
      NodeAssert.deepEqual(await broker.exits, [0], broker.log());
    } finally {
      t1.done();
    }
  },
);

NodeTest.test(
  "stdin's end is final: what is sent after it never reaches the command",
  ONLY_LINUX,
  async () => {
    const t1 = zone();
    try {
      const project = `${t1.projects}/proj`;
      const broker = await t1.start();
      // More than a pipe holds, to a command that reads nothing for a second: the supervisor's writer is held on it
      // while the end, and more, come.
      const before = Array.from({ length: 4 }, () => frame("I", Buffer.alloc(65536, "a")));
      const { frames: got } = await talk(t1.socketPath, [
        line({
          op: "exec",
          project,
          cwd: project,
          argv: ["sh", "-c", "sleep 1; exec cat"],
          tty: false,
        }),
        env({ PATH: "/usr/bin:/bin" }),
        ...before,
        frame("C"),
        frame("I", "b"),
      ]);
      NodeAssert.deepEqual(await broker.exits, [0], broker.log());
      const out = Buffer.concat(got.filter(([kind]) => kind === "O").map(([, body]) => body));
      NodeAssert.equal(out.length, 4 * 65536, "input sent after stdin's end reached the command");
      NodeAssert.ok(!out.includes("b"));
      NodeAssert.deepEqual(got.at(-1), ["Z", Buffer.from([0, 0, 0, 0])]);
    } finally {
      t1.done();
    }
  },
);

NodeTest.test(
  "a client that leaves takes with it a process whose parents ended one after another",
  ONLY_LINUX,
  async () => {
    const t1 = zone();
    try {
      const project = `${t1.projects}/proj`;
      const broker = await t1.start();
      // Five generations, each forking and ending at once, so each comes up to the subreaper in turn; the last prints its
      // pid and stays.
      const chain = [
        "import os, time",
        "for _ in range(5):",
        "    if os.fork():",
        "        os._exit(0)",
        "print(os.getpid(), flush=True)",
        "time.sleep(300)",
      ].join("\n");
      const { reply, frames: got } = await talk(
        t1.socketPath,
        [
          line({
            op: "exec",
            project,
            cwd: project,
            argv: ["sh", "-c", `python3 -c '${chain}' &\nsleep 303`],
            tty: false,
          }),
          env({ PATH: "/usr/bin:/bin" }),
        ],
        { leaveWhen: (seen) => pids(seen).length >= 1 },
      );
      NodeAssert.deepEqual(await broker.exits, [1], broker.log());
      NodeAssert.equal(reply.ok, true);
      const [pid] = pids(got);
      NodeAssert.ok(pid !== undefined && gone(pid), `${pid} still runs`);
    } finally {
      t1.done();
    }
  },
);

NodeTest.test(
  "a refused client that keeps sending is let go within the second",
  ONLY_LINUX,
  async () => {
    const t1 = zone();
    try {
      const broker = await t1.start();
      // Its own side kept open once the broker's refusal has closed the other.
      const sock = NodeNet.connect({ path: t1.socketPath, allowHalfOpen: true });
      let reply = "";
      sock.on("data", (chunk: Buffer) => (reply += chunk.toString()));
      sock.on("error", () => undefined);
      sock.on("connect", () => sock.write(line({ op: "nope" })));
      // The client's own pace after its request: a byte each 50 ms, 100 of them, 5 s in all.
      let sent = 0;
      const dribble = setInterval(() => {
        if (sent < 100) {
          sent += 1;
          sock.write("x");
        }
      }, 50);
      const exits = await broker.exits;
      clearInterval(dribble);
      sock.destroy();
      NodeAssert.deepEqual(exits, [1], broker.log());
      NodeAssert.match(reply, /"ok": ?false/);
      NodeAssert.ok(sent < 100, `the broker read on through all ${sent} of the client's bytes`);
    } finally {
      t1.done();
    }
  },
);

NodeTest.test(
  "the exit comes after all of the command's output, however slow the client",
  ONLY_LINUX,
  async () => {
    const t1 = zone();
    try {
      const project = `${t1.projects}/proj`;
      // A send buffer this small fills at once, so the supervisor's output waits on the client after the command ends.
      const broker = await t1.start("--send-buffer", "4096");
      // The client's own pace: one read of 4 KiB, nothing more for 3 s, past the supervisor's 2 s, then all of it.
      let stalled = true;
      let data = Buffer.alloc(0);
      const sock = NodeNet.connect({
        path: t1.socketPath,
        onread: {
          buffer: Buffer.alloc(4096),
          callback: (size, buffer) => {
            data = Buffer.concat([data, buffer.subarray(0, size)]);
            return !stalled;
          },
        },
      });
      sock.on("error", () => undefined);
      const closed = new Promise((resolve) => sock.on("close", resolve));
      sock.on("connect", () => {
        sock.write(
          line({
            op: "exec",
            project,
            cwd: project,
            argv: ["head", "-c", "260000", "/dev/zero"],
            tty: false,
          }),
        );
        sock.write(env({ PATH: "/usr/bin:/bin" }));
        setTimeout(() => {
          stalled = false;
          sock.resume();
        }, 3000);
      });
      await closed;
      const got = frames(data.subarray(data.indexOf(10) + 1));
      NodeAssert.equal(
        Buffer.concat(got.filter(([kind]) => kind === "O").map(([, body]) => body)).length,
        260000,
        "output was lost",
      );
      NodeAssert.equal(
        got.findIndex(([kind]) => kind === "Z"),
        got.length - 1,
        "output came after the exit",
      );
      NodeAssert.deepEqual(got.at(-1), ["Z", Buffer.from([0, 0, 0, 0])]);
      NodeAssert.deepEqual(await broker.exits, [0], broker.log());
    } finally {
      t1.done();
    }
  },
);

NodeTest.test(
  "a start whose pin fails while Docker can't answer either leaves no pin",
  ONLY_LINUX,
  async () => {
    const t1 = zone();
    try {
      // Docker answers ensure's first look, then nothing.
      NodeFS.writeFileSync(NodePath.join(t1.dir, "inspect-fails-from"), "2");
      const broker = await t1.start("--no-space", "worktrees");
      const { reply } = await talk(
        t1.socketPath,
        [line({ op: "ensure", project: `${t1.projects}/proj` })],
        { end: true },
      );
      NodeAssert.deepEqual(await broker.exits, [1], broker.log());
      NodeAssert.match(reply.error ?? "", /couldn't pin .*worktrees: No space left on device/);
      NodeAssert.deepEqual(t1.pins(), {});
    } finally {
      t1.done();
    }
  },
);

NodeTest.test(
  "a client that reads, but too slowly, is cut off as cancelled, never told of a failure",
  ONLY_LINUX,
  async () => {
    const t1 = zone();
    try {
      const project = `${t1.projects}/proj`;
      // The relay waits the grace and the send limit in all, 0.7 s here, which this client outlasts while it reads.
      const broker = await t1.start(
        "--grace",
        "0.2",
        "--send-limit",
        "0.5",
        "--send-buffer",
        "4096",
      );
      let data = Buffer.alloc(0);
      // The client's own pace: 4 KiB, then nothing for 0.3 s, again and again.
      const sock = NodeNet.connect({
        path: t1.socketPath,
        onread: {
          buffer: Buffer.alloc(4096),
          callback: (size, buffer) => {
            data = Buffer.concat([data, buffer.subarray(0, size)]);
            setTimeout(() => sock.resume(), 300);
            return false;
          },
        },
      });
      sock.on("error", () => undefined);
      const closed = new Promise((resolve) => sock.on("close", resolve));
      sock.on("connect", () => {
        sock.write(
          line({
            op: "exec",
            project,
            cwd: project,
            argv: ["head", "-c", "100000", "/dev/zero"],
            tty: false,
          }),
        );
        sock.write(env({ PATH: "/usr/bin:/bin" }));
      });
      const exits = await broker.exits;
      await closed;
      const got = frames(data.subarray(data.indexOf(10) + 1));
      NodeAssert.deepEqual(
        got.filter(([kind]) => kind === "F").map(([, body]) => body.toString()),
        [],
      );
      NodeAssert.deepEqual(exits, [1], broker.log());
      NodeAssert.match(broker.log(), /outlasted its limit: the client reads too slowly/);
    } finally {
      t1.done();
    }
  },
);

NodeTest.test(
  "an output held open after the command ended, by something the kill missed, ends in a failure, not a wait",
  ONLY_LINUX,
  async () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "inv-held-"));
    const holderSocket = NodePath.join(dir, "holder.sock");
    // Outside the command's session, so no kill of the supervisor's reaches it: it takes the command's stdout, and keeps it.
    const holder = NodeChildProcess.spawn(
      PYTHON,
      [
        "-I",
        "-c",
        [
          "import socket, sys, time",
          "s = socket.socket(socket.AF_UNIX); s.bind(sys.argv[1]); s.listen(1)",
          "print('ready', flush=True)",
          "c, _ = s.accept()",
          "kept = socket.recv_fds(c, 1, 1)",
          "c.sendall(b'k')",
          "time.sleep(300)",
        ].join("\n"),
        holderSocket,
      ],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    try {
      await new Promise<void>((resolve, reject) => {
        let said = "";
        holder.stdout!.on("data", (chunk: Buffer) => {
          said += chunk.toString();
          if (said.includes("ready\n")) resolve();
        });
        holder.on("close", () => reject(new Error("the holder ended")));
      });
      const command =
        "import socket, sys; s = socket.socket(socket.AF_UNIX); s.connect(sys.argv[1]); socket.send_fds(s, [b'x'], [1]); s.recv(1)";
      const sv = NodeChildProcess.spawn(
        PYTHON,
        [
          "-I",
          NodePath.join(HERE, "sv.py"),
          "--held-open",
          "0.5",
          "--",
          PYTHON,
          "-I",
          "-c",
          command,
          holderSocket,
        ],
        { cwd: dir, stdio: ["pipe", "pipe", "inherit"] },
      );
      let out = Buffer.alloc(0);
      sv.stdout.on("data", (chunk: Buffer) => (out = Buffer.concat([out, chunk])));
      const ended = new Promise((resolve) => sv.on("close", resolve));
      sv.stdin.write(env({ PATH: "/usr/bin:/bin" }));
      sv.stdin.write(frame("C"));
      await ended;
      sv.stdin.destroy();
      const got = frames(out).filter(([kind]) => kind !== "S" && kind !== "P");
      NodeAssert.deepEqual(
        got.map(([kind]) => kind),
        ["F"],
        JSON.stringify(got.map(([kind, body]) => [kind, body.toString()])),
      );
      NodeAssert.match(got[0]![1].toString(), /held open/);
    } finally {
      holder.kill("SIGKILL");
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  },
);

NodeTest.test(
  "a slow reader of the output, reading on, never trips the held-open bound",
  ONLY_LINUX,
  async () => {
    const sv = NodeChildProcess.spawn(
      PYTHON,
      [
        "-I",
        NodePath.join(HERE, "sv.py"),
        "--held-open",
        "0.5",
        "--",
        "head",
        "-c",
        "300000",
        "/dev/zero",
      ],
      { cwd: NodeOS.tmpdir(), stdio: ["pipe", "pipe", "inherit"] },
    );
    let out = Buffer.alloc(0);
    // The reader's own pace: what comes, then nothing for 0.2 s, again and again, longer than the bound in all.
    sv.stdout.on("data", (chunk: Buffer) => {
      out = Buffer.concat([out, chunk]);
      sv.stdout.pause();
      setTimeout(() => sv.stdout.resume(), 200);
    });
    const ended = new Promise((resolve) => sv.on("close", resolve));
    sv.stdin.write(env({ PATH: "/usr/bin:/bin" }));
    sv.stdin.write(frame("C"));
    await ended;
    sv.stdin.destroy();
    const got = frames(out).filter(([kind]) => kind !== "S" && kind !== "P");
    NodeAssert.equal(
      Buffer.concat(got.filter(([kind]) => kind === "O").map(([, body]) => body)).length,
      300000,
    );
    NodeAssert.deepEqual(got.at(-1), ["Z", Buffer.from([0, 0, 0, 0])]);
  },
);
