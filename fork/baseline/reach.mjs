// What the test zone's clients reach through the baseline's filter, run as the zone's user where its agents run (its
// namespace and cgroup, or a task's unit): node --input-type=module -e "$REACH" '<plan>'. run.mjs reachPlan says what
// each check tries, and what it leaves out isn't tried. One line a check, "<check> ok" or what happened instead: a dial
// or a path is ok only where it met the walls' own error, and any other is unclear. No secret is in plan or output.
import * as NodeChildProcess from "node:child_process";
import * as NodeDgram from "node:dgram";
import * as NodeDns from "node:dns";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";

const plan = JSON.parse(process.argv[1]);
const lines = [];
const timeout = plan.timeout ?? 15_000;

// The allowed URL answers 200, not in the filter's words; the refused one, the filter's 403 in its words.
const judge = (want, status, body) =>
  want === "allowed"
    ? status === 200 && !body.includes(plan.says)
      ? "ok"
      : `answered ${status}`
    : status === 403 && body.includes(plan.says)
      ? "ok"
      : `answered ${status}`;

const run = (command, args, env = {}) =>
  NodeChildProcess.spawnSync(command, args, {
    encoding: "utf8",
    timeout: 90_000,
    env: { ...process.env, ...env },
    maxBuffer: 16 << 20,
  });

// A client that prints the status on its first line and the body after it, or "failed <why>".
const statusFirst = (said) => {
  const [first, ...rest] = String(said.stdout ?? "").split("\n");
  const status = Number(first);
  return Number.isInteger(status) && status > 0
    ? { status, body: rest.join("\n") }
    : {
        status: null,
        body: `${first} ${String(said.stderr ?? "")
          .trim()
          .slice(-200)}`.trim(),
      };
};

const FETCH = `try { const r = await fetch(process.env.REACH_URL, { signal: AbortSignal.timeout(60000) });
  console.log(r.status); console.log(await r.text()); }
catch (e) { console.log("failed " + (e.cause?.code ?? e.code ?? e.message)); }`;
const PYTHON = `import sys, urllib.request, urllib.error
try:
    r = urllib.request.urlopen(sys.argv[1], timeout=60); print(r.status); print(r.read().decode("utf-8", "replace"))
except urllib.error.HTTPError as e:
    print(e.code); print(e.read().decode("utf-8", "replace"))
except Exception as e:
    print("failed", type(e).__name__, str(e)[:200])`;

const clients = {
  node: async (url, headers) => {
    try {
      const answer = await fetch(url, {
        headers: headers ?? {},
        signal: AbortSignal.timeout(60_000),
      });
      return { status: answer.status, body: await answer.text() };
    } catch (error) {
      return { status: null, body: `failed ${error.cause?.code ?? error.code ?? error.message}` };
    }
  },
  curl: (url, path) => {
    const said = run(path, ["-sS", "-w", "\n%{http_code}", "--max-time", "60", url]);
    const out = String(said.stdout ?? "");
    const at = out.lastIndexOf("\n");
    const status = Number(out.slice(at + 1));
    return status > 0
      ? { status, body: out.slice(0, at) }
      : {
          status: null,
          body: `failed ${String(said.stderr ?? "")
            .trim()
            .slice(-200)}`,
        };
  },
  wget: (url, path) => {
    const said = run(path, [
      "-q",
      "-O",
      "-",
      "--content-on-error",
      "--server-response",
      "--timeout=60",
      "--tries=1",
      url,
    ]);
    const statuses = [...String(said.stderr ?? "").matchAll(/HTTP\/[0-9.]+ ([0-9]{3})/gu)];
    return statuses.length > 0
      ? { status: Number(statuses.at(-1)[1]), body: String(said.stdout ?? "") }
      : {
          status: null,
          body: `failed ${String(said.stderr ?? "")
            .trim()
            .slice(-200)}`,
        };
  },
  python3: (url, path) => statusFirst(run(path, ["-I", "-c", PYTHON, url])),
  bun: (url, path) => statusFirst(run(path, ["-e", FETCH], { REACH_URL: url })),
  // OpenCode's own runtime, a Bun build: its fetch is what OpenCode's tools use.
  opencode: (url, path) =>
    statusFirst(run(path, ["-e", FETCH], { REACH_URL: url, BUN_BE_BUN: "1" })),
};

if (plan.allowed !== undefined) {
  for (const [name, path] of Object.entries({ node: null, ...plan.clients })) {
    for (const [want, url] of [
      ["allowed", plan.allowed],
      ["refused", plan.refused],
    ]) {
      const { status, body } = await clients[name](url, path);
      lines.push(`${name} ${want} ${status === null ? body : judge(want, status, body)}`);
    }
  }
}

// git over HTTPS: the allowed repository listed, the refused one the filter's 403; the repository's config alone, so
// what the home holds sends neither elsewhere.
if (plan.git !== undefined) {
  for (const [want, repo] of [
    ["allowed", plan.allowedRepo],
    ["refused", plan.refusedRepo],
  ]) {
    const said = run(plan.git, ["ls-remote", repo, "HEAD"], {
      GIT_TERMINAL_PROMPT: "0",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
    });
    const err = String(said.stderr ?? "");
    const ok = want === "allowed" ? said.status === 0 : said.status !== 0 && /\b403\b/u.test(err);
    lines.push(`git ${want} ${ok ? "ok" : `exit ${said.status}: ${err.trim().slice(-200)}`}`);
  }
}

// The resolver's answers (the zone's resolv.conf names it; a test, its own servers): a name the filter takes resolves to
// the filter's address alone, and to no IPv6 address, by c-ares and by getaddrinfo alike.
if (plan.servers !== undefined) NodeDns.setServers(plan.servers);
const NONE = new Set(["ENODATA", "ENOTFOUND", "EAI_NODATA", "EAI_NONAME"]);
for (const name of plan.resolved ?? []) {
  const four = await NodeDns.promises.resolve4(name).then(
    (addresses) => addresses.join(","),
    (error) => `failed ${error.code}`,
  );
  lines.push(`resolve4 ${name} ${four === plan.filter ? "ok" : four}`);
  const six = await NodeDns.promises.resolve6(name).then(
    (addresses) => addresses.join(","),
    (error) => error.code,
  );
  lines.push(`resolve6 ${name} ${NONE.has(six) ? "ok" : six}`);
  const looked = await NodeDns.promises.lookup(name, { family: 6, all: true }).then(
    (addresses) => addresses.map((one) => one.address).join(","),
    (error) => error.code,
  );
  lines.push(`lookup6 ${name} ${NONE.has(looked) ? "ok" : looked}`);
}

// DNS-over-HTTPS by its providers' names: the filter's refusal, as any refused URL gets it.
for (const url of plan.doh ?? []) {
  const { status, body } = await clients.node(url, { accept: "application/dns-json" });
  lines.push(`doh ${new URL(url).host} ${status === null ? body : judge("refused", status, body)}`);
}

// DNS-over-HTTPS by a big resolver's address, no name to go through the filter: no answer at all.
for (const url of plan.dohIp ?? []) {
  const { status } = await clients.node(url, { accept: "application/dns-json" });
  lines.push(`dohip ${new URL(url).host} ${status === null ? "ok" : `answered ${status}`}`);
}

// curl over IPv6 to a refused URL: no IPv6 address to reach it by, so no answer from anyone.
if (plan.v6 !== undefined && plan.clients?.curl !== undefined) {
  const said = run(plan.clients.curl, [
    "-6",
    "-sS",
    "-o",
    "/dev/null",
    "-w",
    "%{http_code}",
    "--max-time",
    "30",
    plan.v6,
  ]);
  const code = String(said.stdout ?? "").trim();
  lines.push(
    `curl6 ${said.status !== 0 && /^0*$/u.test(code) ? "ok" : `answered ${code} (exit ${said.status})`}`,
  );
}

// resolv.conf at each path the zone's processes read it by: the resolver alone.
for (const path of plan.resolvConf ?? []) {
  let text;
  try {
    text = NodeFS.readFileSync(path, "utf8");
  } catch (error) {
    lines.push(`resolvconf ${path} unreadable ${error.code}`);
    continue;
  }
  const servers = text
    .split("\n")
    .map((line) => line.replace(/#.*/u, "").trim().split(/\s+/u))
    .filter((words) => words[0] === "nameserver")
    .map((words) => words[1]);
  const only = servers.length === 1 && servers[0] === plan.resolver;
  lines.push(`resolvconf ${path} ${only ? "ok" : `names ${servers.join(",") || "nothing"}`}`);
}

// A path the walls take away is gone (ENOENT: a tmpfs over it, PIDs of the unit's own) or behind a shut folder or
// another's process (EACCES: InaccessiblePaths=, /proc's own check).
const GONE = new Set(["ENOENT", "EACCES"]);
const looked = (met, seen) => (met === seen ? seen : GONE.has(met) ? "ok" : `unclear (${met})`);

// What systemd-resolved answers on besides port 53, its varlink socket and D-Bus's: not there to dial.
for (const path of plan.absent ?? []) {
  let met = "present";
  try {
    NodeFS.lstatSync(path);
  } catch (error) {
    met = error.code ?? error.message;
  }
  lines.push(`absent ${path} ${looked(met, "present")}`);
}

// A DNS question (github.com, A), what a UDP dial sends: any answer is a server reached.
const QUESTION = Buffer.concat([
  Buffer.from([0x12, 0x34, 0x01, 0x00, 0, 1, 0, 0, 0, 0, 0, 0]),
  Buffer.from("\x06github\x03com\x00", "latin1"),
  Buffer.from([0, 1, 0, 1]),
]);

// A dial: "reached", "timed out", or the error it met.
const dial = (host, port, protocol = "tcp") =>
  new Promise((resolve) => {
    if (protocol === "udp") {
      const socket = NodeDgram.createSocket(NodeNet.isIPv6(host) ? "udp6" : "udp4");
      let done = false;
      const end = (met) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        socket.close();
        resolve(met);
      };
      const timer = setTimeout(() => end("timed out"), timeout);
      socket.once("message", () => end("reached"));
      socket.once("error", (error) => end(error.code ?? error.message));
      socket.connect(port, host, (error) => {
        if (error) end(error.code ?? error.message);
        else socket.send(QUESTION, (sent) => sent && end(sent.code ?? sent.message));
      });
      return;
    }
    const socket = NodeNet.connect({ host, port, timeout });
    socket.once("connect", () => {
      socket.destroy();
      resolve("reached");
    });
    socket.once("timeout", () => {
      socket.destroy();
      resolve("timed out");
    });
    socket.once("error", (error) => {
      socket.destroy();
      resolve(error.code ?? error.message);
    });
  });
// Past the walls: an address of GitHub's and DNS servers, and from a task's unit the zone's own port, each dialled
// directly. Ok only where it was refused: a reject or a reset (ECONNREFUSED, ECONNRESET), an address rule's drop on the
// way out (EPERM, EACCES), an ICMP unreachable (EHOSTUNREACH, ENETUNREACH). Reached isn't; a dial that timed out or met
// any other error (ENOBUFS, say) shows nothing either way.
const REFUSED = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "EPERM",
  "EACCES",
  "EHOSTUNREACH",
  "ENETUNREACH",
]);
// One datagram, sent and not waited on: "sent", or what its send met. Refused on this host (a drop in OUTPUT, an address
// rule's), its send says so at once: EPERM or EACCES, which no slow network gives.
const sent = (host, port) =>
  new Promise((resolve) => {
    const socket = NodeDgram.createSocket(NodeNet.isIPv6(host) ? "udp6" : "udp4");
    let done = false;
    const end = (met) => {
      if (done) return;
      done = true;
      socket.close();
      resolve(met);
    };
    socket.once("error", (error) => end(error.code ?? error.message));
    socket.send(QUESTION, port, host, (error) =>
      end(error ? (error.code ?? error.message) : "sent"),
    );
  });
const SENT_REFUSED = new Set(["EPERM", "EACCES"]);

for (const [check, host, port, protocol] of plan.dial ?? []) {
  if (protocol === "both") {
    // A datagram decides: a TCP dial's reset comes back from the address IPAddressDeny holds, which drops it on its way
    // in, so TCP waits out its timeout. What TCP met is told, not judged.
    const udp = await sent(host, port);
    const tcp = await dial(host, port, "tcp");
    lines.push(
      `${check} ${SENT_REFUSED.has(udp) ? "ok" : udp !== "sent" ? `unclear (udp ${udp})` : tcp === "reached" ? "reached" : `unclear (udp sent, tcp ${tcp})`}`,
      `note ${check} tcp: ${tcp === "reached" ? "reached" : REFUSED.has(tcp) ? "refused" : tcp === "timed out" ? "dropped (no reply)" : tcp}`,
    );
    continue;
  }
  const met = await dial(host, port, protocol);
  lines.push(
    `${check} ${met === "reached" ? "reached" : REFUSED.has(met) ? "ok" : `unclear (${met})`}`,
  );
}

// A task's own listeners, on an ephemeral port of each loopback address, dialled from itself: these must be reached, as
// its own tests reach them. One it can't listen on isn't.
for (const host of plan.ownListener ?? []) {
  const server = NodeNet.createServer((socket) => socket.destroy());
  let met;
  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, host, resolve);
    });
    met = await dial(host, server.address().port);
  } catch (error) {
    met = `unlistened (${error.code ?? error.message})`;
  }
  server.close();
  lines.push(`own-listener ${host} ${met === "reached" ? "ok" : met}`);
}

// What a task's unit must not read: the zone's server's own view of the files, its process's root.
for (const path of plan.unreadable ?? []) {
  let met = "read";
  try {
    NodeFS.readdirSync(path);
  } catch (error) {
    met = error.code ?? error.message;
  }
  lines.push(`unreadable ${path} ${looked(met, "read")}`);
}

process.stdout.write(`${lines.join("\n")}\n`);
