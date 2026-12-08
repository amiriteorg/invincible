// Opens the App Review's run on its metering proxy where none is open (as root, by meter.sh's units): its cap the
// review's total less all the ledger has spent; its token for the zone's agent 0640 root:<gid>, by one rename, never
// printed, and gone where no run opens. Only a day spent past its cap holds a reopened run back, till 00:00 UTC (the
// timer opens it then). A run whose token was lost is ended by the proxy's restart, the one way to end it without it.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";

/** The review's agent speaks to DeepSeek alone: its run may use no other upstream the proxy has. */
const UPSTREAMS = ["deepseek"];

/** What the proxy has spent, from its ledger's text: each request's cost, and a reservation never settled, in full. */
export function spentUsd(ledger) {
  let spent = 0;
  const unsettled = new Map();
  for (const line of ledger.split("\n")) {
    if (!line.startsWith("{")) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (!Number.isFinite(entry?.usd)) continue;
    if (entry.kind === "reserve" && entry.id) unsettled.set(entry.id, entry.usd);
    else if (entry.kind === "spend") {
      if (entry.id) unsettled.delete(entry.id);
      spent += entry.usd;
    }
  }
  for (const usd of unsettled.values()) spent += usd;
  return spent;
}

/** One request on the proxy's control socket: its status and its JSON reply. */
function control(socket, method, path, body) {
  return new Promise((resolve, reject) => {
    const request = NodeHttp.request(
      {
        socketPath: socket,
        method,
        path,
        agent: false,
        timeout: 10_000,
        headers: body === undefined ? {} : { "content-type": "application/json" },
      },
      (response) => {
        let text = "";
        response.setEncoding("utf8");
        response.on("data", (chunk) => (text += chunk));
        response.on("end", () => {
          try {
            resolve({ status: response.statusCode, reply: JSON.parse(text || "{}") });
          } catch {
            reject(new Error(`the proxy's reply to ${method} ${path} isn't JSON`));
          }
        });
      },
    );
    request.on("timeout", () =>
      request.destroy(new Error(`the proxy didn't answer ${method} ${path} in 10 s`)),
    );
    request.on("error", reject);
    request.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

/** The proxy's open runs, once its control socket answers: the proxy makes it just after it starts (30 s at most). */
async function openRuns(socket) {
  for (let tries = 1; ; tries++) {
    try {
      const { status, reply } = await control(socket, "GET", "/runs");
      if (status === 200 && Array.isArray(reply.runs)) return reply.runs;
      throw new Error(`the proxy answered GET /runs with ${status}`);
    } catch (error) {
      if (tries >= 120 || !["ENOENT", "ECONNREFUSED"].includes(error?.code)) throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

/** The ledger's text, never through a link or from anything but a file (the proxy's user owns its folder). */
function readLedger(path) {
  let fd;
  try {
    const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = NodeFS.constants;
    fd = NodeFS.openSync(path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  } catch (error) {
    if (error?.code === "ENOENT") return "";
    if (error?.code === "ELOOP") throw new Error(`${path} is a link: not read`, { cause: error });
    throw error;
  }
  try {
    if (!NodeFS.fstatSync(fd).isFile()) throw new Error(`${path} isn't a file: not read`);
    return NodeFS.readFileSync(fd, "utf8");
  } finally {
    NodeFS.closeSync(fd);
  }
}

/** The token into a new file, the zone's group's to read and no one else's, put in place by one rename. */
function keepToken(file, token, gid) {
  const fresh = `${file}.new`;
  NodeFS.rmSync(fresh, { force: true });
  NodeFS.writeFileSync(fresh, `${token}\n`, { mode: 0o600, flag: "wx" });
  NodeFS.chownSync(fresh, -1, gid);
  NodeFS.chmodSync(fresh, 0o640);
  NodeFS.renameSync(fresh, file);
}

/** Ends every open run by restarting the proxy, without waiting: its start runs this again, and that opens the run. */
const restartProxy = (unit) =>
  NodeChildProcess.execFileSync("systemctl", ["--no-block", "restart", unit], { stdio: "inherit" });

/** Opens the run where none is; 0 when there's nothing more to do (opened, open already, or refused for now). */
export async function main(args, { restart = restartProxy } = {}) {
  const { values } = NodeUtil.parseArgs({
    args,
    options: Object.fromEntries(
      ["control", "ledger", "token", "gid", "run", "total-usd", "day-usd", "proxy-unit"].map(
        (name) => [name, { type: "string" }],
      ),
    ),
  });
  const total = Number(values["total-usd"]);
  const day = Number(values["day-usd"]);
  const gid = Number(values.gid);
  if (
    !values.control ||
    !values.ledger ||
    !values.token ||
    !values.run ||
    !values["proxy-unit"] ||
    !(total > 0) ||
    !(day > 0) ||
    !Number.isInteger(gid) ||
    gid < 0
  ) {
    console.error(
      "meter-run.mjs --control <socket> --ledger <file> --token <file> --gid <n> --run <name> --total-usd <n> --day-usd <n> --proxy-unit <unit>",
    );
    return 2;
  }
  const isOpen = async () => (await openRuns(values.control)).some((run) => run.run === values.run);
  const lost = (why) => {
    console.log(
      `${values.run}: ${why}: ${values["proxy-unit"]} restarts to end it, and the run opens again`,
    );
    restart(values["proxy-unit"]);
    return 0;
  };
  if (await isOpen())
    return NodeFS.existsSync(values.token)
      ? 0
      : lost(`open, and its token isn't in ${values.token}`);
  const spent = spentUsd(readLedger(values.ledger));
  const left = Math.floor((total - spent) * 1e6) / 1e6;
  const none = (why) => {
    NodeFS.rmSync(values.token, { force: true });
    console.log(`${values.run}: ${why}`);
    return 0;
  };
  if (left < 0.01) return none(`$${spent.toFixed(2)} of its $${total} spent: no run opened`);
  // An ended run's token goes first, so a token file stands only beside the run it opened.
  NodeFS.rmSync(values.token, { force: true });
  let answer;
  try {
    answer = await control(values.control, "POST", "/runs", {
      run: values.run,
      capUsd: left,
      dayCapUsd: day,
      upstreams: UPSTREAMS,
    });
  } catch (error) {
    if (await isOpen()) return lost("opened, but its token never came back");
    throw error;
  }
  const { status, reply } = answer;
  if (status === 402)
    return none(
      `the proxy won't open it today (${reply.error}): no run till 00:00 UTC, when the timer's next go opens it`,
    );
  if (status !== 200 || typeof reply.token !== "string") {
    console.error(`${values.run}: the proxy answered ${status} (${reply.error ?? "no token"})`);
    return 1;
  }
  try {
    keepToken(values.token, reply.token, gid);
  } catch (error) {
    // No run stays open without its token where the agent reads it (a full disk, say): closed again by that token, and
    // the next go opens another. One that won't close is ended by the proxy's restart on that next go.
    const shut = await control(
      values.control,
      "DELETE",
      `/runs/${encodeURIComponent(reply.token)}`,
    ).then(
      ({ status }) => status === 200,
      () => false,
    );
    const why = error instanceof Error ? error.message : String(error);
    throw new Error(
      `its token couldn't be kept in ${values.token} (${why}): ${shut ? "the run is closed again" : "the run couldn't be closed, and the next go restarts the proxy to end it"}`,
      { cause: error },
    );
  }
  console.log(
    `${values.run}: opened, $${left.toFixed(2)} left of $${total}, at most $${day} a UTC day; its token in ${values.token}`,
  );
  return 0;
}

if (
  process.argv[1] &&
  NodeURL.pathToFileURL(NodePath.resolve(process.argv[1])).href === import.meta.url
) {
  process.exitCode = await main(process.argv.slice(2)).catch((error) => {
    console.error(`meter-run: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  });
}
