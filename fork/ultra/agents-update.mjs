// Keeps the agents in a zone's ~/.local/bin on the newest builds its server can drive, as the zone's user (invz-agents.service,
// which skips a run while a CI job runs). A new version goes into a folder of its own, scripts off; its signatures are checked
// on that tree, then its scripts run and its --version must name it. Then its links switch, each by one rename, and its proof
// runs: one failing what the build before passes goes back, one the zone can't prove stays unproven. npm's cache is its own.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

/** The agents kept current: the command, the commands it may link, its npm package, its tags, the majors driven. */
export const AGENTS = [
  // npm's "next" is Claude Code's newest build, "latest" its release; "stable" trails them.
  {
    command: "claude",
    commands: ["claude"],
    pkg: "@anthropic-ai/claude-code",
    tags: ["next", "latest"],
    minMajor: 2,
    maxMajor: Infinity,
  },
  // OpenCode 2 is its own package, and the server speaks its protocol by major (versionProbe.ts): 2.x only. Its "dev",
  // "beta" and "next" builds are 0.0.0-<tag>-<n>, which the server reads as OpenCode 1: they count once one is a release.
  {
    command: "opencode",
    commands: ["opencode", "opencode2"],
    pkg: "@opencode/cli",
    tags: ["latest", "next", "beta", "dev"],
    minMajor: 2,
    maxMajor: 2,
  },
];

/** Each step's limit; the unit's TimeoutStartSec holds every agent's worst case (agents-update.test.ts checks it). */
export const STEP_MS = {
  view: 2 * 60_000,
  install: 15 * 60_000,
  audit: 3 * 60_000,
  scripts: 10 * 60_000,
  version: 60_000,
  proof: 2 * 60_000,
  reach: 15_000,
};
// A failed proof is asked of the build before too, and an offline self-test of each where neither passes.
export const AGENT_BUDGET_MS =
  STEP_MS.view +
  STEP_MS.install +
  STEP_MS.audit +
  STEP_MS.scripts +
  2 * STEP_MS.proof +
  STEP_MS.reach +
  (5 + 2 * Math.max(...AGENTS.map((agent) => agent.commands.length))) * STEP_MS.version;

/**
 * What proves an agent a switch changed: a turn on its cheapest model, asked for OK, within STEP_MS.proof, its provider
 * asked anything where both builds fail it; or its offline self-test alone. No OpenAI or Codex agent runs in a zone.
 */
const PROOFS = {
  claude: {
    model: "haiku",
    args: (prompt, model) => ["-p", prompt, "--model", model, "--output-format", "text"],
    provider: "https://api.anthropic.com",
    // Its reply where the zone's Claude isn't signed in ("Not logged in · Please run /login"): no build passes there.
    signedOut: /\bnot logged in\b|\/login\b/i,
  },
  // Its free models answer as their free usage allows: OpenCode Zen refused one at once on 8 Dec 2026 (429, "Free usage
  // limit reached"), and a zone's turn ran 2 minutes silent. A turn on one proves nothing of a build.
  opencode: { offline: true },
};
const PROOF_PROMPT = "Reply with OK and nothing else.";

/** An agent's offline self-test: its --help, which needs no account and no network. */
function selfTest(command) {
  const started = performance.now();
  const result = run(command, ["--help"], STEP_MS.version);
  return {
    passed: result.code === 0 && result.out.trim().length > 0,
    seconds: Math.round((performance.now() - started) / 100) / 10,
  };
}

/** Whether a provider answers at all (any HTTP status): an outage isn't a build's fault. */
function reachable(url) {
  return (
    run(
      "curl",
      ["-sS", "-o", "/dev/null", "-m", String(STEP_MS.reach / 1000), "-I", url],
      STEP_MS.reach + 5_000,
    ).code === 0
  );
}

/**
 * The agent at <command> proved: one turn (whether it passed, on which model, how long, the reply's length, never the reply,
 * and whether it said the zone isn't signed in), or its offline self-test where that is its proof.
 */
export function proof(agent, command) {
  if (/codex|openai/i.test(`${agent.command} ${agent.pkg}`))
    return { skipped: "no OpenAI or Codex agent runs in a zone" };
  const way = PROOFS[agent.command];
  if (way === undefined) return { skipped: "it has no proof here" };
  if (way.offline) return { ...selfTest(command), offline: true };
  const started = performance.now();
  const result = run(command, way.args(PROOF_PROMPT, way.model), STEP_MS.proof);
  const reply = result.stdout.trim();
  return {
    passed: result.code === 0 && /\bOK\b/.test(reply),
    model: way.model,
    provider: way.provider,
    seconds: Math.round((performance.now() - started) / 100) / 10,
    bytes: reply.length,
    signedOut: way.signedOut?.test(result.out) === true,
  };
}

/** What a proof is said as: its turn's model, time and reply's length, or its offline self-test's time. */
const described = (proved) =>
  proved.offline
    ? `offline: its --help, ${proved.seconds} s`
    : `${proved.model}, ${proved.seconds} s, a reply of ${proved.bytes} bytes`;

/**
 * Whether a switched build stays, by its proof and, where that fails, the same proof of the build before (at `before`, its
 * main command's file, or null): a build goes back only where the one before passes what it fails. Where neither passes,
 * the zone can't prove that way (not signed in, no key, the model unavailable): the build stays on the checks that need no
 * account, every command's --version (answered already) and its offline self-test, unproven, with why.
 */
function judge(agent, fresh, before, { target, previous, reach = reachable }) {
  const proved = proof(agent, fresh);
  if (proved.skipped) return { keep: true, state: null, said: [`no proof (${proved.skipped})`] };
  const said = [`proof ${proved.passed ? "passed" : "failed"} (${described(proved)})`];
  if (proved.passed)
    return { keep: true, state: proved.offline ? "proven offline" : "proven", said };
  const old = before === null ? null : proof(agent, before);
  if (old?.passed)
    return {
      keep: false,
      said: [...said, `${previous} passes the same proof, so ${target} failed it`],
      held: `it failed its proof, which ${previous} passes`,
      previousState: old.offline ? "proven offline" : "proven",
    };
  if (!proved.offline && !selfTest(fresh).passed && before !== null && selfTest(before).passed)
    return {
      keep: false,
      said: [...said, `${previous} passes its offline self-test, and ${target} doesn't`],
      held: `it failed its offline self-test, which ${previous} passes`,
    };
  const why = [proved, old].some((one) => one?.signedOut)
    ? "not signed in"
    : proved.provider !== undefined && !reach(proved.provider)
      ? `${proved.provider} doesn't answer`
      : `${previous} fails the same proof`;
  return { keep: true, state: `unproven: ${why}`, said: [...said, `kept unproven: ${why}`] };
}

/**
 * A build kept unproven is asked its proof again each run that doesn't switch it, whatever npm names, and proven once the
 * zone can (signed in, say).
 */
function proveAgain(agent, home, live, installed, said) {
  const kept = readProof(agent, home);
  if (kept?.version !== installed || !kept.state.startsWith("unproven")) return;
  const proved = proof(agent, live);
  if (proved.passed) {
    keepProof(agent, home, installed, proved.offline ? "proven offline" : "proven");
    said(`${installed}: proof passed now (${described(proved)})`);
  } else said(`${installed}: still ${kept.state}`);
}

/** A switch decided against whose way back didn't finish: its build stays only where it passes its proof now. */
function rejudge(agent, fresh) {
  const proved = proof(agent, fresh);
  if (proved.skipped) return { keep: false, said: [`no proof (${proved.skipped})`] };
  const said = [`proof ${proved.passed ? "passed" : "failed"} (${described(proved)})`];
  if (proved.passed)
    return { keep: true, state: proved.offline ? "proven offline" : "proven", said };
  return { keep: false, said: [...said, "its switch was decided against already"] };
}

/** Where an agent's last proof is kept: the version it was of, and its state (proven, or unproven and why). */
const proofFile = (agent, home) =>
  NodePath.join(home, ".local", "lib", "agents", `${agent.command}.proof`);

function readProof(agent, home) {
  try {
    const kept = JSON.parse(NodeFS.readFileSync(proofFile(agent, home), "utf8"));
    return typeof kept?.version === "string" && typeof kept?.state === "string" ? kept : null;
  } catch {
    return null;
  }
}

function keepProof(agent, home, version, state) {
  const file = proofFile(agent, home);
  NodeFS.writeFileSync(`${file}.new`, `${JSON.stringify({ version, state })}\n`);
  NodeFS.renameSync(`${file}.new`, file);
}

/**
 * Puts back the proof record a pending switch found, or none where it found none. One an earlier updater left doesn't say
 * what it found: the record stays as it is.
 */
function restoreProof(agent, home, found) {
  if (found === null) NodeFS.rmSync(proofFile(agent, home), { force: true });
  else if (found !== undefined) keepProof(agent, home, found.version, found.state);
}

/**
 * Where a version held back is remembered: the rejected version, the installed version that passed what it failed, and
 * why. Later runs skip reinstalling it until npm names another version, the installed build changes, or this file goes.
 */
const heldFile = (agent, home) =>
  NodePath.join(home, ".local", "lib", "agents", `${agent.command}.held`);

function readHeld(agent, home) {
  try {
    const kept = JSON.parse(NodeFS.readFileSync(heldFile(agent, home), "utf8"));
    return typeof kept?.version === "string" &&
      typeof kept?.on === "string" &&
      typeof kept?.reason === "string" &&
      /^[\x20-\x7e]+$/.test(kept.reason)
      ? kept
      : null;
  } catch {
    return null;
  }
}

function keepHeld(agent, home, version, on, reason) {
  const file = heldFile(agent, home);
  NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
  NodeFS.writeFileSync(`${file}.new`, `${JSON.stringify({ version, on, reason })}\n`);
  NodeFS.renameSync(`${file}.new`, file);
}

function clearHeld(agent, home) {
  NodeFS.rmSync(heldFile(agent, home), { force: true });
}

/** Writes a pending switch's record, each time by one rename. */
function keepPending(pending, record) {
  NodeFS.writeFileSync(`${pending}.new`, `${JSON.stringify(record)}\n`);
  NodeFS.renameSync(`${pending}.new`, pending);
}

/** Puts a switch decided against back: marked so first, a way back that fails leaves it decided for the next run. */
function goBack(pending, record, binDir) {
  if (record.rejected !== true) keepPending(pending, { ...record, rejected: true });
  restoreLinks(binDir, record.before);
}

/**
 * The agent as a run leaves it, one line for the zone's health check to read from the journal: the version its command
 * answers with, and its last proof's state where that was of this version.
 */
export function status(agent, home) {
  const { version, state } = standing(agent, home);
  return `on ${version}, ${state}`;
}

function standing(agent, home) {
  const version = answers(NodePath.join(home, ".local", "bin", agent.command));
  const kept = readProof(agent, home);
  return {
    version: version ?? "nothing that answers",
    state: kept !== null && kept.version === version ? kept.state : "no proof on record",
  };
}

/** What zone-health.sh reads of a status line after its version: this many printable ASCII characters at most. */
const STATUS_ROOM = 160;

/**
 * The status line of an agent installed here (a link that dangles too, as update() takes it), with what this run held
 * back and why, or null. Too long for the health check, the held part is cut from its end ("..."), never the version or
 * the state: zone-health.sh drops a longer line whole.
 */
export function statusLine(agent, home, held = null) {
  const live = NodePath.join(home, ".local", "bin", agent.command);
  if (!NodeFS.existsSync(live) && !isLink(live)) return null;
  const { version, state } = standing(agent, home);
  const room = STATUS_ROOM - state.length - ", ".length;
  const fitted =
    held === null || room < "...".length + 1
      ? ""
      : `, ${held.length <= room ? held : `${held.slice(0, room - "...".length)}...`}`;
  return `${agent.command}: on ${version}, ${state}${fitted}`;
}

const RELEASE = /^(\d+)\.(\d+)\.(\d+)$/;

/** A version the server can drive: a release, no prerelease or build part, within the agent's majors. */
export function drivable(agent, version) {
  const match = RELEASE.exec(typeof version === "string" ? version : "");
  return match !== null && Number(match[1]) >= agent.minMajor && Number(match[1]) <= agent.maxMajor;
}

/** Whether release a is newer than release b (both x.y.z; anything else is older than every release). */
export function newer(a, b) {
  const [x, y] = [a, b].map(
    (v) =>
      RELEASE.exec(v ?? "")
        ?.slice(1)
        .map(Number) ?? [-1, -1, -1],
  );
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

/** The newest drivable version the agent's followed tags name, or null. */
export function pick(agent, distTags) {
  let best = null;
  for (const tag of agent.tags) {
    const version = distTags?.[tag];
    if (drivable(agent, version) && (best === null || newer(version, best))) best = version;
  }
  return best;
}

/** The version a command's --version reports, read as the server's probe reads it (parseGenericCliVersion). */
export function reported(output) {
  return /\bv?(\d+\.\d+\.\d+)\b/.exec(output ?? "")?.[1] ?? null;
}

/**
 * Points each named link in binDir at its target, each by one rename, all or none; returns what they pointed at (null:
 * none). A link there already must point where `owns` accepts (the agent's own package), or nothing switches.
 */
export function switchLinks(binDir, targets, owns = () => true) {
  const before = {};
  for (const name of Object.keys(targets)) {
    const link = NodePath.join(binDir, name);
    if (isLink(link)) before[name] = NodeFS.readlinkSync(link);
    else if (NodeFS.existsSync(link)) throw new Error(`${link} is not a link: nothing switched`);
    else before[name] = null;
    if (before[name] !== null && !owns(before[name]))
      throw new Error(`${link} is another program's: nothing switched`);
  }
  for (const [name, target] of Object.entries(targets)) {
    const fresh = NodePath.join(binDir, `.${name}.new`);
    try {
      NodeFS.rmSync(fresh, { force: true });
      NodeFS.symlinkSync(target, fresh);
      NodeFS.renameSync(fresh, NodePath.join(binDir, name));
    } catch (error) {
      restoreLinks(binDir, before);
      throw error;
    }
  }
  return before;
}

/**
 * Puts links back as switchLinks found them: every one is tried, each by one rename from a name of this run's own (whatever
 * sits at another's), and then any that couldn't be are named.
 */
export function restoreLinks(binDir, before) {
  const failed = [];
  for (const [name, target] of Object.entries(before)) {
    const link = NodePath.join(binDir, name);
    const fresh = NodePath.join(binDir, `.${name}.old-${process.pid}-${NodeCrypto.randomUUID()}`);
    try {
      // A name that had no link loses the one put there, never a file of another's.
      if (target === null) {
        if (isLink(link)) NodeFS.rmSync(link);
      } else {
        NodeFS.symlinkSync(target, fresh);
        NodeFS.renameSync(fresh, link);
      }
    } catch (error) {
      NodeFS.rmSync(fresh, { force: true });
      failed.push(`${name} (${error instanceof Error ? error.message : String(error)})`);
    }
  }
  if (failed.length > 0) throw new Error(`couldn't be put back: ${failed.join("; ")}`);
}

/** npm's environment for a run: its cache the run's own (withNpmCache), never the zone's ~/.npm. */
const npmEnv = (cache) => (cache ? { ...process.env, npm_config_cache: cache } : process.env);

/**
 * Runs fn with a cache of npm's own for this run, in the unit's private /tmp, removed after. Neither end changes the run:
 * one that can't be made leaves npm its own (a pending proof is settled all the same), and one that can't be removed goes
 * with the unit's /tmp.
 */
export function withNpmCache(fn) {
  const why = (error) => (error instanceof Error ? error.message : String(error));
  let cache;
  try {
    cache = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "invz-agents-npm-"));
  } catch (error) {
    console.log(`npm's cache: none of the run's own (${why(error)}), so npm's own this time`);
    return fn(undefined);
  }
  try {
    return fn(cache);
  } finally {
    try {
      NodeFS.rmSync(cache, { recursive: true, force: true });
    } catch (error) {
      console.log(
        `npm's cache: the run's own couldn't be removed (${why(error)}): it goes with the unit's /tmp`,
      );
    }
  }
}

function run(command, args, timeout, options = {}) {
  const result = NodeChildProcess.spawnSync(command, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout,
    ...options,
  });
  return {
    code: result.status ?? 1,
    out: `${result.stdout ?? ""}${result.stderr ?? ""}`,
    stdout: result.stdout ?? "",
  };
}

/** The version a command answers with, or null when it doesn't run or names none. */
function answers(command) {
  const result = run(command, ["--version"], STEP_MS.version);
  return result.code === 0 ? reported(result.out) : null;
}

/**
 * Takes the agent's newest drivable version when it is newer than what its command answers. Returns true where the agent
 * stands as it should; what was held back and why, where a newer build failed what this run saw the build before pass;
 * false where that failed otherwise.
 */
export function update(agent, { home, npm, cache, pause = "", reach = reachable }) {
  const said = (what) => console.log(`${agent.command}: ${what}`);
  const binDir = NodePath.join(home, ".local", "bin");
  // A pause taken while a run goes holds from the next agent on, before anything of it moves (a stop of the unit ends the
  // run itself).
  if (pause && NodeFS.existsSync(pause)) {
    said(`paused (${pause}): left as it is`);
    return true;
  }
  const live = NodePath.join(binDir, agent.command);
  if (!NodeFS.existsSync(live) && !isLink(live)) {
    said("not installed here, left alone");
    return true;
  }
  // A switch whose proof never concluded (its run ended, or its way back failed) is settled before anything else: its
  // build can't count as current unproved.
  const pending = NodePath.join(home, ".local", "lib", "agents", `${agent.command}.proof-pending`);
  if (NodeFS.existsSync(pending)) {
    const left = JSON.parse(NodeFS.readFileSync(pending, "utf8"));
    // As a switch is: every command it moved answers as the build, then the build's proof, judged as a switch's. One
    // decided against already stays so unless its build passes its proof now, whatever the build before does this time.
    const answering = Object.keys(left.before).every(
      (name) => answers(NodePath.join(binDir, name)) === left.target,
    );
    const previous = left.before[agent.command] ?? null;
    const judged = !answering
      ? null
      : left.rejected === true
        ? rejudge(agent, live)
        : judge(agent, live, previous === null ? null : NodePath.resolve(binDir, previous), {
            target: left.target,
            previous: "the build before",
            reach,
          });
    const kept = judged?.keep === true;
    if (kept) {
      said(`${left.target}: the proof a run left pending: ${judged.said.join("; ")}`);
      if (judged.state !== null) keepProof(agent, home, left.target, judged.state);
      clearHeld(agent, home);
    } else {
      goBack(pending, left, binDir);
      restoreProof(agent, home, left.proof);
      said(
        judged === null
          ? `${left.target}: not every command a switch to it moved answers as it; its links are back as they were`
          : `${left.target}: the proof a run left pending failed (${judged.said.join("; ")}); its links are back as they were`,
      );
    }
    NodeFS.rmSync(pending);
    // Settled, the agent's run ends here: a newer version is the next run's.
    if (kept) return true;
    // Held back only where this run saw the build before pass and its declared, linked commands all answer: otherwise
    // nothing shows the restored install is whole, and the run fails.
    const back = judged?.held === undefined ? null : answers(live);
    if (
      back === null ||
      !companionsAnswer(
        binDir,
        linkedCompanions(agent, binDir, live).map((one) => one.name),
        back,
        said,
      )
    ) {
      return false;
    }
    // Its proof passed just now, as an uninterrupted run's way back records it; else the record found stays.
    if (judged.previousState !== undefined) keepProof(agent, home, back, judged.previousState);
    keepHeld(agent, home, left.target, back, judged.held);
    return `held back from ${left.target} (${judged.held})`;
  }
  const installed = answers(live);
  const view = run(npm, ["view", agent.pkg, "dist-tags", "--json"], STEP_MS.view, {
    env: npmEnv(cache),
  });
  let target = null;
  try {
    target = view.code === 0 ? pick(agent, JSON.parse(view.out)) : null;
  } catch {
    target = null;
  }
  if (target === null) {
    said(
      `no version its tags (${agent.tags.join(", ")}) name that the server can drive; ${installed ?? "what is there"} stays`,
    );
    proveAgain(agent, home, live, installed, said);
    return view.code === 0 && installed !== null;
  }
  if (installed !== null && !newer(target, installed)) {
    clearHeld(agent, home);
    const { moved, declared } = alongside(agent, binDir, live, installed);
    said(
      `${installed}, current (newest: ${target})${moved.length > 0 ? `; ${moved.join(", ")} brought to it` : ""}`,
    );
    // The other commands its package declares are checked too: the main one answering says nothing of them. One it no
    // longer declares keeps the version it had.
    const ok = companionsAnswer(binDir, declared, installed, said);
    proveAgain(agent, home, live, installed, said);
    return ok;
  }
  const remembered = installed === null ? null : readHeld(agent, home);
  if (remembered !== null && remembered.version === target && remembered.on === installed) {
    const { moved, declared } = alongside(agent, binDir, live, installed);
    said(
      `${installed}, holding back ${target} (${remembered.reason})${moved.length > 0 ? `; ${moved.join(", ")} brought to it` : ""}`,
    );
    const ok = companionsAnswer(binDir, declared, installed, said);
    proveAgain(agent, home, live, installed, said);
    return ok ? `held back from ${target} (${remembered.reason})` : false;
  }
  // A new folder, never the live one (a repair can take the version that's linked): installed with scripts off, its
  // signatures checked on that very tree, then its scripts.
  const root = NodePath.join(home, ".local", "lib", "agents");
  NodeFS.mkdirSync(root, { recursive: true });
  const dir = NodeFS.mkdtempSync(NodePath.join(root, `${agent.command}-${target}-`));
  NodeFS.writeFileSync(
    NodePath.join(dir, "package.json"),
    `${JSON.stringify({ private: true })}\n`,
  );
  const steps = [
    [
      [
        "install",
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        "--save-exact",
        `${agent.pkg}@${target}`,
      ],
      STEP_MS.install,
    ],
    [["audit", "signatures"], STEP_MS.audit],
    [["rebuild", agent.pkg], STEP_MS.scripts],
  ];
  for (const [args, limit] of steps) {
    const result = run(npm, args, limit, { cwd: dir, env: npmEnv(cache) });
    if (result.code !== 0) {
      NodeFS.rmSync(dir, { recursive: true, force: true });
      said(
        `${target} not taken: npm ${args[0]} failed: ${result.out.trim().split("\n").slice(-3).join(" / ")}`,
      );
      proveAgain(agent, home, live, installed, said);
      return false;
    }
  }
  const pkgDir = NodePath.join(dir, "node_modules", agent.pkg);
  const manifest = JSON.parse(NodeFS.readFileSync(NodePath.join(pkgDir, "package.json"), "utf8"));
  const declared =
    typeof manifest.bin === "string" ? { [agent.command]: manifest.bin } : (manifest.bin ?? {});
  // The agent's own commands only: a release can't take another program's name on the zone's PATH.
  const bins = Object.fromEntries(
    Object.entries(declared).filter(([name]) => agent.commands.includes(name)),
  );
  const main = bins[agent.command];
  if (
    manifest.version !== target ||
    main === undefined ||
    answers(NodePath.join(pkgDir, main)) !== target
  ) {
    NodeFS.rmSync(dir, { recursive: true, force: true });
    said(`${target} not taken: it did not answer as itself`);
    proveAgain(agent, home, live, installed, said);
    return false;
  }

  const targets = Object.fromEntries(
    Object.entries(bins).map(([name, file]) => [
      name,
      NodePath.relative(binDir, NodePath.join(pkgDir, file)),
    ]),
  );
  // Pending from before the links change till the proof passes or they are back: a run that ends between, or a way back
  // that fails, leaves it for the next run.
  const before = Object.fromEntries(
    Object.keys(targets).map((name) => {
      const link = NodePath.join(binDir, name);
      return [name, isLink(link) ? NodeFS.readlinkSync(link) : null];
    }),
  );
  // With the proof record found here: the build's own replaces it just before the pending one goes, so a later run that
  // puts the links back puts that back too.
  const record = { target, before, proof: readProof(agent, home) };
  keepPending(pending, record);
  try {
    switchLinks(binDir, targets, (link) => link.includes(`/node_modules/${agent.pkg}/`));
  } catch (error) {
    // A switch that couldn't be undone may have left a link in the new folder: then the folder stays, and its proof pends.
    if (!linksInto(binDir, Object.keys(targets), dir)) {
      NodeFS.rmSync(dir, { recursive: true, force: true });
      NodeFS.rmSync(pending, { force: true });
    }
    throw error;
  }
  // Every command switched must answer as the new version, not the main one alone.
  const silent = Object.keys(targets).filter(
    (name) => answers(NodePath.join(binDir, name)) !== target,
  );
  if (silent.length > 0) {
    goBack(pending, record, binDir);
    NodeFS.rmSync(pending);
    // Switched back: the folder goes unless a command still runs from it (each try makes a new one).
    if (!linksInto(binDir, agent.commands, dir))
      NodeFS.rmSync(dir, { recursive: true, force: true });
    said(
      `${target} did not answer through ${silent.join(", ")}; back to ${answers(live) ?? "what was there (not answering)"}`,
    );
    return false;
  }
  // Its proof, before anything of the build before goes: one that fails what the build before passes switches back.
  const judged = judge(
    agent,
    live,
    before[agent.command] === null ? null : NodePath.resolve(binDir, before[agent.command]),
    { target, previous: installed ?? "the build before", reach },
  );
  for (const line of judged.said) said(`${target}: ${line}`);
  if (!judged.keep) {
    goBack(pending, record, binDir);
    NodeFS.rmSync(pending);
    if (!linksInto(binDir, agent.commands, dir))
      NodeFS.rmSync(dir, { recursive: true, force: true });
    said(`back to ${installed ?? "what was there"}`);
    // The build before passed what the newer one failed, and every declared, linked command of it answers again: the
    // newer build is held back and remembered, and the status line says why. The run hasn't failed.
    if (
      installed === null ||
      answers(live) !== installed ||
      !companionsAnswer(
        binDir,
        linkedCompanions(agent, binDir, live).map((one) => one.name),
        installed,
        said,
      )
    ) {
      return false;
    }
    if (judged.previousState !== undefined) keepProof(agent, home, installed, judged.previousState);
    keepHeld(agent, home, target, installed, judged.held);
    return `held back from ${target} (${judged.held})`;
  }
  if (judged.state !== null) keepProof(agent, home, target, judged.state);
  clearHeld(agent, home);
  NodeFS.rmSync(pending);
  said(`${installed ?? "not answering"} -> ${target}`);
  prune(agent, binDir, dir, before[agent.command]);
  return true;
}

/**
 * The other commands of `agent` that `live`'s own package declares and that are links in `binDir`, with each link's
 * target in that package. Empty when no other command of `agent` is linked, or `live` isn't a link into its package.
 */
function linkedCompanions(agent, binDir, live) {
  const linked = agent.commands.filter(
    (name) => name !== agent.command && isLink(NodePath.join(binDir, name)),
  );
  if (linked.length === 0 || !isLink(live)) return [];
  const marker = `${NodePath.sep}node_modules${NodePath.sep}${agent.pkg}${NodePath.sep}`;
  const runs = NodePath.resolve(binDir, NodeFS.readlinkSync(live));
  const at = runs.indexOf(marker);
  if (at < 0) return [];
  const pkgDir = runs.slice(0, at + marker.length - 1);
  const manifest = JSON.parse(NodeFS.readFileSync(NodePath.join(pkgDir, "package.json"), "utf8"));
  const bins = typeof manifest.bin === "object" && manifest.bin !== null ? manifest.bin : {};
  const found = [];
  for (const [name, file] of Object.entries(bins)) {
    if (typeof file !== "string" || !linked.includes(name)) continue;
    found.push({ name, wanted: NodePath.relative(binDir, NodePath.join(pkgDir, file)) });
  }
  return found;
}

/** Checks that each declared, linked companion answers as `version`, naming any that don't. */
function companionsAnswer(binDir, declared, version, said) {
  const silent = declared.filter((name) => answers(NodePath.join(binDir, name)) !== version);
  if (silent.length > 0) said(`${silent.join(", ")} did not answer as ${version}`);
  return silent.length === 0;
}

/**
 * Points the agent's other commands that are links of its own at the package its main command runs, as a switch would
 * have (one left behind by a switch that couldn't be undone, say). Returns the names it moved, and the other commands of
 * the agent's that the package declares and are links here.
 */
function alongside(agent, binDir, live, version) {
  const found = linkedCompanions(agent, binDir, live);
  const declared = found.map((one) => one.name);
  const targets = {};
  for (const { name, wanted } of found) {
    if (NodeFS.readlinkSync(NodePath.join(binDir, name)) !== wanted) targets[name] = wanted;
  }
  if (Object.keys(targets).length === 0) return { moved: [], declared };
  const before = switchLinks(binDir, targets, (link) =>
    link.includes(`/node_modules/${agent.pkg}/`),
  );
  if (Object.keys(targets).some((name) => answers(NodePath.join(binDir, name)) !== version)) {
    restoreLinks(binDir, before);
    throw new Error(
      `${Object.keys(targets).join(", ")} did not answer as ${version} there: left as they were`,
    );
  }
  return { moved: Object.keys(targets), declared };
}

/** Keeps this agent's newest folder, the one its main link left, and any a command of its runs from; older ones go. */
function prune(agent, binDir, keep, previousLink) {
  const root = NodePath.dirname(keep);
  const previous = previousLink ? NodePath.resolve(binDir, previousLink) : "";
  for (const name of NodeFS.readdirSync(root)) {
    const dir = NodePath.join(root, name);
    if (
      !name.startsWith(`${agent.command}-`) ||
      dir === keep ||
      previous.startsWith(`${dir}${NodePath.sep}`) ||
      linksInto(binDir, agent.commands, dir)
    )
      continue;
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
}

/** Whether any of the named links in binDir points into dir. */
function linksInto(binDir, names, dir) {
  return names.some((name) => {
    const link = NodePath.join(binDir, name);
    return (
      isLink(link) &&
      NodePath.resolve(binDir, NodeFS.readlinkSync(link)).startsWith(`${dir}${NodePath.sep}`)
    );
  });
}

function isLink(path) {
  try {
    return NodeFS.lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

/** Marks a run by invz-agents.service, the only way it runs: confined, one at a time (systemd starts a unit once). */
export const BY_ITS_UNIT = "INVZ_AGENTS_UNIT";
/** Names the zone's pause file (root's): while it is there, a run updates nothing, however it was started. */
export const PAUSED = "INVZ_AGENTS_PAUSED";

/**
 * A run over every agent, each one's status line said after it: its exit status, 1 where any failed (the unit's OnFailure
 * tells the owner). A newer build held back, the build before having passed what it failed, isn't: its status line says so.
 */
export function main({
  env = process.env,
  home = NodeOS.homedir(),
  npm = NodePath.join(NodePath.dirname(process.execPath), "npm"),
  reach = reachable,
} = {}) {
  if (env[BY_ITS_UNIT] !== "1") {
    // Run alone it would have neither the unit's confinement (no loopback, behind the zone's egress rule) nor its
    // one-at-a-time start: a run beside the timer's could prune that run's folder in the making.
    console.log("runs by its unit only, by hand too: systemctl start invz-<zone>-agents.service");
    return 2;
  }
  const pause = env[PAUSED] ?? "";
  if (pause && NodeFS.existsSync(pause)) {
    console.log(`paused (${pause}): nothing updated`);
    return 0;
  }
  return withNpmCache((cache) => {
    let failed = 0;
    for (const agent of AGENTS) {
      let held = null;
      try {
        const outcome = update(agent, { home, npm, cache, pause, reach });
        if (outcome === false) failed++;
        else if (typeof outcome === "string") held = outcome;
      } catch (error) {
        console.log(`${agent.command}: ${error instanceof Error ? error.message : String(error)}`);
        failed++;
      }
      // Where it stands now, for the zone's health check (zone-health.sh reads this line from the journal).
      const line = statusLine(agent, home, held);
      if (line !== null) console.log(line);
    }
    return failed === 0 ? 0 : 1;
  });
}

if (
  process.argv[1] &&
  NodeURL.pathToFileURL(NodePath.resolve(process.argv[1])).href === import.meta.url
) {
  process.exitCode = main();
}
