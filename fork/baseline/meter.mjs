// The team benchmark's runs through invincible-agent's metering proxy (ADR-team-benchmark.md, decision 4): the cost of
// record for all five arms. The runner, as root, opens a run on the proxy's control socket before each arm runs and closes
// it after; the arm's agents get the run's token alone, never a provider's key.
import * as NodeHttp from "node:http";

/** Where the zone's agents reach the proxy (invmeter on Ultra, admitted to the zone's loopback by its root step). */
export const METER_URL = "http://127.0.0.1:38787";

/** The proxy's control socket: root's alone. */
export const METER_CONTROL = "/run/invmeter/control.sock";

/** Each arm's harness as the proxy knows it (POST /runs `client`), and the one upstream its run may use. */
const ARM_CLIENTS = {
  A: { client: "invincible-agent", upstream: "deepseek" },
  B: { client: "invincible-agent", upstream: "deepseek" },
  C: { client: "invincible-agent", upstream: "deepseek" },
  D: { client: "claude-code", upstream: "deepseek-anthropic" },
  E: { client: "opencode", upstream: "deepseek" },
};

/**
 * A run's meter run: named for it, capped at 1.5 X for every arm (the balance stop's bound; the score holds X), its
 * harness's client and upstream, and the base URL its agents are given.
 */
export function meterRunFor(task, budget) {
  const one = ARM_CLIENTS[task.arm];
  if (one === undefined)
    throw new Error(`no arm ${task.arm}: one of ${Object.keys(ARM_CLIENTS).join(", ")}`);
  return {
    run: `team-benchmark/${task.id}`,
    capUsd: Math.round(budget * 1.5 * 100) / 100,
    upstreams: [one.upstream],
    client: one.client,
    base: `${METER_URL}/${one.upstream}`,
  };
}

function control(socket, method, path, body) {
  return new Promise((resolve, reject) => {
    const req = NodeHttp.request(
      { socketPath: socket, method, path, headers: { "content-type": "application/json" } },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => (text += chunk));
        res.on("end", () => {
          let json = {};
          try {
            json = JSON.parse(text || "{}");
          } catch {
            json = { error: text.slice(0, 200) };
          }
          resolve({ status: res.statusCode ?? 0, json });
        });
      },
    );
    req.setTimeout(60_000, () => req.destroy(new Error("no answer in 60 s")));
    req.on("error", (error) =>
      reject(new Error(`the meter's control socket ${socket}: ${error.message}`)),
    );
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

/** Opens the run on the proxy: its token, for the arm's agents alone. */
export async function meterOpen(
  { run, capUsd, upstreams, client },
  { socket = METER_CONTROL } = {},
) {
  const { status, json } = await control(socket, "POST", "/runs", {
    run,
    capUsd,
    upstreams,
    client,
  });
  if (status !== 200 || typeof json.token !== "string")
    throw new Error(`the meter refused the run (${status}): ${json.error ?? "no token"}`);
  return json.token;
}

/**
 * Closes the run once its requests have ended: what it spent by the provider's counts, its requests and refusals, and
 * whether the meter stopped it (a reply at another speed or tier), which only an open run's listing says.
 */
export async function meterClose(token, { socket = METER_CONTROL, run } = {}) {
  const listed = await control(socket, "GET", "/runs");
  const open = Array.isArray(listed.json.runs) ? listed.json.runs : [];
  const stopped = open.some((one) => one.run === run && one.stopped === true);
  const { status, json } = await control(socket, "DELETE", `/runs/${encodeURIComponent(token)}`);
  if (status !== 200)
    throw new Error(`the meter couldn't close the run (${status}): ${json.error ?? ""}`);
  return { spentUsd: json.spentUsd, requests: json.requests, refused: json.refused, stopped };
}

/** The meter's own day, everything on it: its UTC day, what it spent, and what it has committed (spend and open runs). */
export async function meterStatus({ socket = METER_CONTROL } = {}) {
  const { status, json } = await control(socket, "GET", "/status");
  if (
    status !== 200 ||
    typeof json.committedUsd !== "number" ||
    typeof json.spentTodayUsd !== "number"
  )
    throw new Error(`the meter's day can't be read (${status})`);
  return { day: json.day, spentTodayUsd: json.spentTodayUsd, committedUsd: json.committedUsd };
}
