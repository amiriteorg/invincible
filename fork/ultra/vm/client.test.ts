// Run: node --test fork/ultra/vm/client.test.ts. The broker's client (client.py), which the server runs for an agent the
// zone's route sends to a project's VM (apps/server/src/fork/vmScope.ts), against a stand-in broker on a socket of its own:
// what it asks for, the one environment it sends, and that nothing it can't do runs on the host instead. The real broker
// and supervisor end its command when it goes: broker.test.ts.
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

// The client as shipped, which starts no VM until the host's git is sound in a routed project (fork/adr/0005), and as
// the step that makes it so will set it, which the tests of what it does run.
const SHIPPED = NodePath.join(import.meta.dirname, "client.py");
const CLIENT = NodePath.join(
  NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "vm-client-2b-")),
  "client.py",
);
NodeFS.writeFileSync(
  CLIENT,
  NodeFS.readFileSync(SHIPPED, "utf8").replace(/^HOST_HARDENED = False$/m, "HOST_HARDENED = True"),
);
const PYTHON = NodeChildProcess.spawnSync("sh", ["-c", "command -v python3"], {
  encoding: "utf8",
}).stdout.trim();
const NEEDS_PYTHON = PYTHON === "" ? { skip: "no python3 here" } : {};

// Every client a test starts: the test ends only once each has, however the test went.
const started: Array<Promise<unknown>> = [];
NodeTest.afterEach(async () => {
  await Promise.all(started.splice(0).map((exited) => exited.catch(() => undefined)));
});

type Frame = [kind: string, body: Buffer];

const frame = (kind: string, body: Buffer | string = "") => {
  const data = Buffer.isBuffer(body) ? body : Buffer.from(body);
  const head = Buffer.alloc(5);
  head.write(kind, 0, "latin1");
  head.writeUInt32BE(data.length, 1);
  return Buffer.concat([head, data]);
};

const status = (code: number) => {
  const body = Buffer.alloc(4);
  body.writeInt32BE(code, 0);
  return body;
};

/** A broker that answers the request line as told, then keeps every frame the client sends. */
function standIn(
  socket: string,
  answer: (request: Record<string, unknown>) => Record<string, unknown>,
  /** Frames written with the answer, in the same write, as a broker's first frame can follow its answer in one read. */
  withAnswer: Buffer = Buffer.alloc(0),
  /** What the broker does once it has answered: a broker that goes then, say. */
  afterAnswer?: (conn: NodeNet.Socket) => void,
) {
  const seen = {
    connections: 0,
    request: null as Record<string, unknown> | null,
    frames: [] as Frame[],
    ended: false,
    conn: null as NodeNet.Socket | null,
  };
  let gotFrame: (() => void) | null = null;
  let ended: (() => void) | null = null;
  const open = new Set<NodeNet.Socket>();
  const server = NodeNet.createServer((conn) => {
    seen.connections += 1;
    seen.conn = conn;
    open.add(conn);
    conn.on("close", () => open.delete(conn));
    let data = Buffer.alloc(0);
    let lined = false;
    conn.on("data", (chunk) => {
      data = Buffer.concat([data, chunk]);
      if (!lined) {
        const at = data.indexOf(10);
        if (at < 0) return;
        seen.request = JSON.parse(data.subarray(0, at).toString());
        data = data.subarray(at + 1);
        lined = true;
        conn.write(
          Buffer.concat([Buffer.from(`${JSON.stringify(answer(seen.request!))}\n`), withAnswer]),
        );
        afterAnswer?.(conn);
        if (conn.destroyed) return;
      }
      while (data.length >= 5) {
        const size = data.readUInt32BE(1);
        if (data.length < 5 + size) break;
        seen.frames.push([String.fromCharCode(data[0]!), data.subarray(5, 5 + size)]);
        data = data.subarray(5 + size);
        gotFrame?.();
      }
    });
    conn.on("close", () => {
      seen.ended = true;
      ended?.();
    });
  });
  return {
    seen,
    listen: () => new Promise<void>((resolve) => server.listen(socket, resolve)),
    // A test that fails with its client still connected ends here too: server.close waits for every connection.
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        for (const conn of open) conn.destroy();
      }),
    frameOf: (kind: string) =>
      new Promise<Buffer>((resolve) => {
        const look = () => {
          const found = seen.frames.find(([k]) => k === kind);
          if (found !== undefined) {
            gotFrame = null;
            resolve(found[1]);
          }
        };
        gotFrame = look;
        look();
      }),
    end: () =>
      new Promise<void>((resolve) => {
        if (seen.ended) resolve();
        else ended = resolve;
      }),
  };
}

function world() {
  const root = NodeFS.realpathSync(
    NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "vm-client-")),
  );
  const projects = NodePath.join(root, "projects");
  const project = NodePath.join(projects, "web");
  NodeFS.mkdirSync(NodePath.join(projects, ".worktrees", "web", "bots", "run1"), {
    recursive: true,
  });
  NodeFS.mkdirSync(project, { recursive: true });
  // What would show the command ran here, on the host, which it never may.
  const marker = NodePath.join(root, "ran-on-the-host");
  const socket = NodePath.join(root, "vm.sock");
  const routeFile = NodePath.join(root, "vm-route.json");
  NodeFS.writeFileSync(
    routeFile,
    JSON.stringify({
      socket,
      routes: [
        {
          project,
          argv: ["sh", "-c", `touch ${marker}`],
          env: { PATH: "/usr/local/bin:/usr/bin:/bin", HOME: "/home/agent" },
          pass: ["INVINCIBLE_AGENT_MODEL", "INVINCIBLE_AGENT_BASE_URL", "DEEPSEEK_API_KEY"],
        },
      ],
    }),
  );
  return { root, projects, project, marker, socket, routeFile };
}

const SERVER_ENV = {
  PATH: process.env.PATH ?? "/usr/bin:/bin",
  HOME: "/home/invz-z",
  GH_TOKEN: "gho_not_for_the_vm",
  GITHUB_TOKEN: "ghs_not_for_the_vm",
  INVAPP_FEATURE_FLAGS: "secret_providers",
  INVAPP_PUSH_SOCKET: "/run/invz-z-push.sock",
  T3CODE_HOME: "/home/invz-z/.invincible-app",
  ANTHROPIC_API_KEY: "sk-ant-not-this-agents",
  GEMINI_API_KEY: "not-this-agents",
  OPENAI_API_KEY: "not-this-agents",
  INVINCIBLE_AGENT_MODEL: "deepseek-flash",
  DEEPSEEK_API_KEY: "sk-this-agents",
};

function client(
  w: ReturnType<typeof world>,
  options: {
    cwd?: string;
    project?: string;
    script?: string;
    signal?: AbortSignal;
    extra?: ReadonlyArray<string>;
  } = {},
) {
  const child = NodeChildProcess.spawn(
    PYTHON,
    [
      "-I",
      options.script ?? CLIENT,
      w.routeFile,
      options.project ?? w.project,
      ...(options.extra ?? []),
    ],
    {
      cwd: options.cwd ?? w.project,
      env: SERVER_ENV,
      stdio: ["pipe", "pipe", "pipe"],
      // A test that times out ends its client too, so a client that hangs fails it at once, and leaves nothing running.
      ...(options.signal ? { signal: options.signal, killSignal: "SIGKILL" as const } : {}),
    },
  );
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => (stdout += chunk));
  child.stderr.on("data", (chunk) => (stderr += chunk));
  const exited = new Promise<{ code: number | null; signal: string | null }>((resolve, reject) => {
    child.on("close", (code, signal) => resolve({ code, signal }));
    child.on("error", reject);
  });
  started.push(exited);
  return {
    child,
    exited,
    out: () => stdout,
    err: () => stderr,
    /** `waited`, unless the client ends first: then a failure with what it said. */
    first: <T>(waited: Promise<T>) =>
      Promise.race([
        waited,
        exited.then((end) => {
          throw new Error(`the client ended first (${JSON.stringify(end)}): ${stderr}`);
        }),
      ]),
  };
}

NodeTest.test(
  "the env frame drops GH_TOKEN, INVAPP_* and other providers' keys: the route's values and named keys alone",
  NEEDS_PYTHON,
  async () => {
    const w = world();
    const broker = standIn(w.socket, () => ({ ok: true }));
    await broker.listen();
    try {
      const run = client(w);
      const env = JSON.parse((await run.first(broker.frameOf("E"))).toString());
      NodeAssert.deepEqual(env, {
        PATH: "/usr/local/bin:/usr/bin:/bin",
        HOME: "/home/agent",
        INVINCIBLE_AGENT_MODEL: "deepseek-flash",
        DEEPSEEK_API_KEY: "sk-this-agents",
      });
      // What it asked for: the route's command, in the folder it was started in, never a terminal.
      NodeAssert.deepEqual(broker.seen.request, {
        op: "exec",
        project: w.project,
        cwd: w.project,
        argv: ["sh", "-c", `touch ${w.marker}`],
        tty: false,
        hostHardened: true,
      });
      // Its stdin goes as I frames and its end as C; O, X and Z come back as stdout, stderr and the exit.
      run.child.stdin.end("hello\n");
      await run.first(broker.frameOf("C"));
      NodeAssert.equal(
        Buffer.concat(broker.seen.frames.filter(([k]) => k === "I").map(([, b]) => b)).toString(),
        "hello\n",
      );
      broker.seen.conn!.write(
        Buffer.concat([frame("O", "out\n"), frame("X", "err\n"), frame("Z", status(3))]),
      );
      NodeAssert.deepEqual(await run.exited, { code: 3, signal: null });
      NodeAssert.equal(run.out(), "out\n");
      NodeAssert.equal(run.err(), "err\n");
      NodeAssert.ok(!NodeFS.existsSync(w.marker), "the command ran on the host");
    } finally {
      await broker.close();
    }
  },
);

NodeTest.test(
  "--git-upload-pack asks for git upload-pack --strict <project>/.git alone, in the project, with the route's env and none passed",
  NEEDS_PYTHON,
  async () => {
    const w = world();
    const broker = standIn(w.socket, () => ({ ok: true }));
    await broker.listen();
    try {
      // Started where the host's own repository is, as git starts a remote helper: no folder of the project's.
      const run = client(w, { cwd: w.root, extra: ["--git-upload-pack"] });
      const env = JSON.parse((await run.first(broker.frameOf("E"))).toString());
      NodeAssert.deepEqual(env, { PATH: "/usr/local/bin:/usr/bin:/bin", HOME: "/home/agent" });
      NodeAssert.deepEqual(broker.seen.request, {
        op: "exec",
        project: w.project,
        cwd: w.project,
        argv: ["git", "upload-pack", "--strict", NodePath.join(w.project, ".git")],
        tty: false,
        hostHardened: true,
      });
      run.child.stdin.end();
      broker.seen.conn!.write(frame("Z", status(0)));
      NodeAssert.deepEqual(await run.exited, { code: 0, signal: null });
      // Any other word there is no command of the client's.
      const other = client(w, { extra: ["--git-receive-pack"] });
      NodeAssert.deepEqual(await other.exited, { code: 78, signal: null });
      NodeAssert.match(
        other.err(),
        /usage: client\.py <route file> <project> \[--git-upload-pack\]/,
      );
    } finally {
      await broker.close();
    }
  },
);

NodeTest.test(
  "as shipped, the client starts no VM until the host is hardened for it: it refuses and asks the broker nothing",
  NEEDS_PYTHON,
  async () => {
    const w = world();
    const broker = standIn(w.socket, () => ({ ok: false, error: "it asked the broker" }));
    await broker.listen();
    try {
      const shipped = client(w, { script: SHIPPED });
      NodeAssert.deepEqual(await shipped.exited, { code: 78, signal: null });
      NodeAssert.match(shipped.err(), /no VM until the host is hardened for it/);
      NodeAssert.equal(broker.seen.connections, 0, "it asked the broker all the same");
    } finally {
      await broker.close();
    }
    NodeAssert.ok(!NodeFS.existsSync(w.marker), "a refused client ran its command on the host");
  },
);

NodeTest.test(
  "hardened, as the step that makes host git sound will set it, the client asks the broker for its VM and says so",
  NEEDS_PYTHON,
  async () => {
    const w = world();
    const broker = standIn(w.socket, () => ({ ok: false, error: "the stand-in starts no VM" }));
    await broker.listen();
    try {
      const hardened = client(w);
      NodeAssert.deepEqual(await hardened.exited, { code: 78, signal: null });
      NodeAssert.equal(broker.seen.connections, 1, "it didn't ask the broker");
      NodeAssert.equal(broker.seen.request?.hostHardened, true);
      NodeAssert.match(hardened.err(), /the stand-in starts no VM/);
    } finally {
      await broker.close();
    }
    NodeAssert.ok(!NodeFS.existsSync(w.marker), "a refused client ran its command on the host");
  },
);

NodeTest.test("a refused route never falls back to the host", NEEDS_PYTHON, async () => {
  const w = world();
  // The broker refuses: the client ends, saying why, and nothing runs here.
  const broker = standIn(w.socket, () => ({ ok: false, error: "at its VM cap" }));
  await broker.listen();
  try {
    const refused = client(w);
    NodeAssert.deepEqual(await refused.exited, { code: 78, signal: null });
    NodeAssert.match(refused.err(), /at its VM cap/);
  } finally {
    await broker.close();
  }
  // No broker there at all.
  const unreachable = client(w);
  NodeAssert.deepEqual(await unreachable.exited, { code: 78, signal: null });
  NodeAssert.match(unreachable.err(), /can't reach/);
  // A project the route doesn't name, and a folder outside the routed project and its worktrees: refused before it asks.
  const listening = standIn(w.socket, () => ({ ok: true }));
  await listening.listen();
  try {
    const unnamed = client(w, { project: NodePath.join(w.projects, "other") });
    NodeAssert.deepEqual(await unnamed.exited, { code: 78, signal: null });
    NodeAssert.match(unnamed.err(), /no route/);
    const outside = client(w, { cwd: w.root });
    NodeAssert.deepEqual(await outside.exited, { code: 78, signal: null });
    NodeAssert.match(outside.err(), /isn't in the project or its worktrees/);
    NodeAssert.equal(listening.seen.connections, 0);
  } finally {
    await listening.close();
  }
  NodeAssert.ok(!NodeFS.existsSync(w.marker), "a refused route ran its command on the host");
});

NodeTest.test(
  "killing the client kills the command: a stop asks the VM to kill it, and any end closes the stream",
  NEEDS_PYTHON,
  async () => {
    const w = world();
    // SIGTERM, as the server stops an agent: K, then the command's end ends the client.
    const broker = standIn(w.socket, () => ({ ok: true }));
    await broker.listen();
    try {
      const run = client(w);
      await run.first(broker.frameOf("E"));
      run.child.kill("SIGTERM");
      await run.first(broker.frameOf("K"));
      broker.seen.conn!.write(frame("Z", status(-15)));
      NodeAssert.deepEqual(await run.exited, { code: 143, signal: null });
    } finally {
      await broker.close();
    }
    // SIGKILL, which nothing can catch: the stream ends, which is the broker's sign to kill the command.
    const killed = standIn(w.socket, () => ({ ok: true }));
    await killed.listen();
    try {
      const run = client(w);
      await run.first(killed.frameOf("E"));
      run.child.kill("SIGKILL");
      await killed.end();
      NodeAssert.ok(killed.seen.ended);
    } finally {
      await killed.close();
    }
  },
);

NodeTest.test(
  "the frames in the same read as the broker's answer are kept, the command's whole run, and E still goes",
  NEEDS_PYTHON,
  async (t) => {
    const w = world();
    // All of it with the answer: lost, the client would wait for an exit that never comes.
    const broker = standIn(
      w.socket,
      () => ({ ok: true }),
      Buffer.concat([frame("S", "41 1700000000"), frame("O", "out\n"), frame("Z", status(3))]),
    );
    await broker.listen();
    try {
      const run = client(w, { signal: t.signal });
      NodeAssert.deepEqual(await run.exited, { code: 3, signal: null });
      NodeAssert.equal(run.out(), "out\n");
      await broker.frameOf("E");
    } finally {
      await broker.close();
    }
  },
);

NodeTest.test(
  "a frame the client can't take ends it as refused: a Z that isn't 4 bytes, one longer than a frame may be, one of a kind it doesn't know",
  // Its size is read before its body: read the other way round, the client would wait for a body that never comes.
  NEEDS_PYTHON,
  async (t) => {
    const w = world();
    for (const [sent, why] of [
      [frame("Z", Buffer.from([0, 3])), /exit isn't 4 bytes/],
      [
        Buffer.concat([Buffer.from("O"), Buffer.from([0, 0x10, 0, 1])]),
        /longer than a frame may be/,
      ],
      [frame("Q", "x"), /a frame of type 'Q' from the broker, which sends none/],
    ] as const) {
      const broker = standIn(w.socket, () => ({ ok: true }));
      await broker.listen();
      try {
        const run = client(w, { signal: t.signal });
        await run.first(broker.frameOf("E"));
        broker.seen.conn!.write(sent);
        NodeAssert.deepEqual(await run.exited, { code: 78, signal: null });
        NodeAssert.match(run.err(), why);
      } finally {
        await broker.close();
      }
    }
  },
);

NodeTest.test(
  "the route's environment too large for a frame is refused before the client asks the broker anything",
  NEEDS_PYTHON,
  async (t) => {
    const w = world();
    const routes = JSON.parse(NodeFS.readFileSync(w.routeFile, "utf8"));
    routes.routes[0].env = { ...routes.routes[0].env, LARGE: "x".repeat(70_000) };
    NodeFS.writeFileSync(w.routeFile, JSON.stringify(routes));
    const broker = standIn(w.socket, () => ({ ok: true }));
    await broker.listen();
    try {
      const run = client(w, { signal: t.signal });
      const first = await Promise.race([
        run.exited.then((end) => ({ end })),
        broker.frameOf("E").then(() => ({ sent: true })),
      ]);
      NodeAssert.deepEqual(first, { end: { code: 78, signal: null } });
      NodeAssert.match(run.err(), /environment is \d+ bytes, more than a frame may hold/);
      NodeAssert.equal(broker.seen.connections, 0, "it asked the broker all the same");
    } finally {
      await broker.close();
    }
  },
);

NodeTest.test(
  "a broker that goes after its answer, before the environment, is a refusal, not a crash",
  NEEDS_PYTHON,
  async (t) => {
    const w = world();
    // The client held still from before the answer until the broker has gone: else its E can reach the socket first.
    let held = 0;
    const broker = standIn(
      w.socket,
      () => {
        process.kill(held, "SIGSTOP");
        return { ok: true };
      },
      Buffer.alloc(0),
      (conn) => {
        conn.on("close", () => process.kill(held, "SIGCONT"));
        conn.destroy();
      },
    );
    await broker.listen();
    try {
      const run = client(w, { signal: t.signal });
      held = run.child.pid!;
      NodeAssert.deepEqual(await run.exited, { code: 78, signal: null });
      NodeAssert.match(run.err(), /went before the command's environment reached it/);
      NodeAssert.doesNotMatch(run.err(), /Traceback/);
    } finally {
      await broker.close();
    }
  },
);

NodeTest.test(
  "a frame header the client can't take ends it at once, before any body it would wait for",
  NEEDS_PYTHON,
  async (t) => {
    const w = world();
    for (const [head, why] of [
      // A kind it doesn't know, and an exit that isn't 4 bytes: each with no body after it, and the connection open.
      [
        Buffer.concat([Buffer.from("Q"), Buffer.from([0, 0, 0, 10])]),
        /a frame of type 'Q' from the broker/,
      ],
      [Buffer.concat([Buffer.from("Z"), Buffer.from([0, 0, 0, 2])]), /exit isn't 4 bytes but 2/],
    ] as const) {
      const broker = standIn(w.socket, () => ({ ok: true }));
      await broker.listen();
      try {
        const run = client(w, { signal: t.signal });
        await run.first(broker.frameOf("E"));
        broker.seen.conn!.write(head);
        NodeAssert.deepEqual(await run.exited, { code: 78, signal: null });
        NodeAssert.match(run.err(), why);
      } finally {
        await broker.close();
      }
    }
  },
);

// The client's stop alone, loaded from the file: its K waits behind a send that never returns, as the stdin pump's to a
// broker that reads nothing, and the deadline's clock passes at once, so nothing here waits on time.
const HELD_STOP = `import importlib.util, os, sys, threading, time
spec = importlib.util.spec_from_file_location("client", sys.argv[1])
client = importlib.util.module_from_spec(spec)
spec.loader.exec_module(client)
ended, started = threading.Event(), []


class Clock:
    def sleep(self, seconds):
        pass

    def __getattr__(self, name):
        return getattr(time, name)


class Exits:
    def _exit(self, code):
        ended.set()

    def __getattr__(self, name):
        return getattr(os, name)


class Started(threading.Thread):
    def start(self):
        started.append(self)
        super().start()


class Threads:
    Thread = Started

    def __getattr__(self, name):
        return getattr(threading, name)


class Held:
    def __init__(self):
        self.sending = threading.Event()

    def send(self, kind, body=b""):
        self.sending.set()
        threading.Event().wait()


client.time, client.os, client.threading = Clock(), Exits(), Threads()
woken, wake = os.pipe()
os.write(wake, b"x")
link = Held()
threading.Thread(target=client.stopper, args=(link, woken), daemon=True).start()
link.sending.wait()
if not started:
    print("blocked: K waits behind the pump's send, and no deadline runs")
    sys.exit(0)
ended.wait()
print("ended: the deadline passed, K still waiting")
`;

NodeTest.test(
  "a stop ends the client at its deadline, though its K waits behind a send the broker never reads",
  NEEDS_PYTHON,
  () => {
    // -B: loading the file as a module writes no __pycache__ beside it.
    const said = NodeChildProcess.spawnSync(PYTHON, ["-I", "-B", "-c", HELD_STOP, SHIPPED], {
      encoding: "utf8",
    });
    NodeAssert.equal(
      said.stdout.trim(),
      "ended: the deadline passed, K still waiting",
      said.stderr,
    );
  },
);
