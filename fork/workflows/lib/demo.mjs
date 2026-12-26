// A research run's report (RESEARCH.md): one page that opens offline, a summary to post, and a copy to share. Every
// word that came from a candidate is data here: escaped, never a link, and with anything shaped like a secret out.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { redactSecrets } from "./bot.mjs";
import {
  CONTESTANTS,
  loadArtifact,
  manifestProblems,
  measurementProblems,
  readOwn,
  saveArtifact,
  sealRun,
  shareable,
} from "./evidence.mjs";
import { nearestRank } from "./rival.mjs";

const MIB = 1024 * 1024;
const MEASUREMENTS = "measurements.jsonl";

// Ids and digests look as random as a secret does, and a reader needs them whole.
const WHOLE =
  /[Dd]igest$|^(?:schemaVersion|runId|parentId|rerunId|baseCommit|headCommit|evidence)$/u;
/** `value` with each secret in its text taken out, whatever it's nested in. */
function redacted(value, key = "") {
  if (typeof value === "string") return WHOLE.test(key) ? value : redactSecrets(value).text;
  if (Array.isArray(value)) return value.map((one) => redacted(one, key));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([name, one]) => [name, redacted(one, name)]),
  );
}
const publicOf = (manifest) => redacted(shareable(manifest));

// A character that would break a line, or turn the ones after it around, by its number.
const plain = (value) =>
  String(value).replace(
    /[\p{Cc}\u2028-\u202E\u2066-\u2069\u200E\u200F]/gu,
    (char) => `\\u${char.codePointAt(0).toString(16).padStart(4, "0")}`,
  );
const ENTITIES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const html = (value) => plain(value).replace(/[&<>"']/gu, (char) => ENTITIES[char]);
// `:` and `/` too, which would make a bare address a link.
const markdown = (value) => plain(value).replace(/[\\`*_{}[\]()#+\-.!|<>&~:/@]/gu, "\\$&");

/** What each code of a verdict says, to someone who hasn't read the rules. */
const GATES = {
  no_change: "left no change to measure",
  uncommitted: "left work it hadn't committed",
  not_from_base: "isn't built on the commit it was given",
  off_branch: "left its own branch",
  turn_failed: "its turn didn't end well",
  not_a_file: "changed something that isn't a plain file",
  checks_failed: "failed the project's own checks",
  checks_broken: "the project's checks couldn't run",
  path_forbidden: "changed a file it may not",
  query_missing: "gave no answer to a query",
  query_repeated: "answered a query twice",
  query_unexpected: "answered a query nobody asked",
  output_invalid: "gave an answer that isn't a list of ids",
  count_changed: "gave another number of results",
  order_changed: "gave the right results in another order",
  ids_changed: "gave other results",
  round_incomplete: "didn't finish a round",
  measurement_invalid: "has a time or size that can't be right",
  unsteady: "its times vary too much to compare with",
  not_faster: "isn't enough faster, often enough",
  memory_over: "holds too much memory",
};
const REASONS = {
  baseline_invalid: "The unchanged project didn't pass, so there is nothing to compare with.",
  baseline_unsteady: "The unchanged project's own times were too unsteady to compare with.",
  evidence_missing: "A round, a time or a check is missing for a candidate still in.",
  rerun_disagrees: "A fresh run came out differently.",
};
const STATES = { cancelled: "Cancelled", timed_out: "Timed out", failed: "Failed" };

// Rounded against the candidate, so a share short of a limit never reads as if it met it.
const down = (value) => (Math.floor(value * 10 + 1e-9) / 10).toFixed(1);
const up = (value) => (Math.ceil(value * 10 - 1e-9) / 10).toFixed(1);
const gainOf = (one, base) => {
  const gain = ((base.p95Us - one.p95Us) / base.p95Us) * 100;
  return gain >= 0 ? `${down(gain)}% less` : `${up(-gain)}% more`;
};
const ms = (us) => `${(us / 1000).toFixed(2)} ms`;
const at = (time) => (time === undefined ? "not recorded" : new Date(time).toISOString());

function costOf(usage) {
  if (usage.length === 0) return "none recorded";
  const known = usage.filter((one) => one.priced !== null);
  const sums = Map.groupBy(known, (one) => one.priced.currency);
  const paid = [...sums].map(([currency, each]) => {
    const minor = each.reduce((sum, one) => sum + one.priced.minor, 0);
    return `${(minor / 100).toFixed(2)} ${currency}`;
  });
  if (usage.every((one) => one.costStatus === "priced")) return paid.join(" and ");
  return paid.length === 0 ? "not known" : `at least ${paid.join(" and ")}, not all of it known`;
}

/** What a report says, in order, for either form of it: nothing here is escaped yet. */
function viewOf({ manifest, measurements, problems }) {
  const {
    run,
    verdict,
    candidates = [],
    synthetic = false,
    usage = [],
    artifacts = [],
  } = manifest ?? {};
  const last = (slot) => candidates.findLast((one) => one.slot === slot);
  const nameOf = (slot) => (last(slot) ? `${slot} (${last(slot).role})` : slot);
  const roundsOf = (slot) => measurements.filter((one) => one.slot === slot);
  const baseOf = (one) =>
    measurements.find((base) => base.slot === "baseline" && base.round === one.round);
  const gatesOf = (slot) =>
    (verdict?.failedGates ?? [])
      .filter((one) => one.slot === slot)
      .map((one) => GATES[one.gate] ?? one.gate);

  const winner = verdict?.winner;
  const won = winner === "A" || winner === "B";
  const whole = problems.length === 0;
  const again = verdict?.standing === "reproduced";
  const decision = () => {
    if (!whole) return ["Incomplete", "This report is incomplete, so it backs no verdict"];
    if (run.state !== "completed") return [STATES[run.state] ?? run.state, "No verdict"];
    if (won && !again) return ["Provisional", `${nameOf(winner)} wins, for now`];
    if (won) return ["Reproduced", `${nameOf(winner)} wins`];
    if (winner === "tie") return [again ? "Reproduced" : "Tie", "A and B are too close to call"];
    if (winner === "baseline")
      return [
        again ? "Reproduced" : "Unchanged",
        "Keep the project as it is: neither change is good enough",
      ];
    return ["Inconclusive", "No verdict"];
  };
  const [state, headline] = decision();

  const heaviest = won
    ? roundsOf(winner).reduce((most, one) => {
        const base = baseOf(one);
        return base ? Math.max(most, (one.peakRssBytes / base.peakRssBytes) * 100) : most;
      }, 0)
    : 0;
  // The strongest first: what would make a reader wrong to act on the headline.
  const objections = [
    ...problems,
    ...(synthetic
      ? ["The times are made up. They show how the judge decides, not how fast anything is."]
      : []),
    ...(whole && !won ? (verdict?.reasons ?? []).flatMap((one) => REASONS[one] ?? []) : []),
    ...(whole && won && verdict.standing === "provisional"
      ? ["Only one run says so. It stands once a fresh run of the same contest agrees."]
      : []),
    ...(whole && heaviest > 100
      ? [`${nameOf(winner)} holds more memory: up to ${up(heaviest)}% of unchanged.`]
      : []),
    ...(usage.some((one) => one.costStatus !== "priced")
      ? ["What the run cost isn't all known."]
      : []),
    ...(whole && verdict?.reviewStatus === "unreviewed" ? ["Nobody has reviewed it."] : []),
  ];

  const perSlot = (label, valueOf) => [label, ...CONTESTANTS.map(valueOf)];
  const none = "not measured";
  const lastRound = Math.max(0, ...measurements.map((one) => one.round));
  const rows = [
    perSlot("Outcome", (slot) => {
      const gates = gatesOf(slot);
      if (gates.length > 0) return `${slot === "baseline" ? "" : "Out: "}${gates.join("; ")}`;
      if (!whole || run.state !== "completed") return "no outcome";
      return slot === winner ? "wins" : slot === "baseline" ? "the baseline" : "good enough";
    }),
    perSlot("The project's checks", (slot) => {
      // The judge gives no verdict on a baseline that didn't pass them, and names it.
      if (slot === "baseline")
        return verdict && gatesOf(slot).length === 0 ? "passed" : "not known";
      const checks = last(slot)?.checks ?? [];
      return checks.map((one) => `${one.name}: ${one.status}`).join(", ") || "none recorded";
    }),
    perSlot("Files changed", (slot) =>
      slot === "baseline" ? "none" : last(slot)?.changedPaths.join(", ") || "none recorded",
    ),
    perSlot("Wrong answers", (slot) => {
      const mine = roundsOf(slot);
      const asked = mine.reduce((sum, one) => sum + one.queryCount, 0);
      return mine.length === 0
        ? none
        : `${mine.reduce((sum, one) => sum + one.mismatchCount, 0)} of ${asked}`;
    }),
    perSlot("Median p95", (slot) => {
      const mine = roundsOf(slot);
      return mine.length === 0
        ? none
        : ms(
            nearestRank(
              mine.map((one) => one.p95Us),
              50,
            ),
          );
    }),
    ...Array.from({ length: lastRound }, (_, index) =>
      perSlot(`Round ${index + 1}`, (slot) => {
        const one = measurements.find((each) => each.slot === slot && each.round === index + 1);
        if (one === undefined) return none;
        const memory = `${(one.peakRssBytes / MIB).toFixed(1)} MiB`;
        const base = baseOf(one);
        if (slot === "baseline" || base === undefined) return `${ms(one.p95Us)}; ${memory}`;
        const held = up((one.peakRssBytes / base.peakRssBytes) * 100);
        return `${ms(one.p95Us)}, ${gainOf(one, base)}; ${memory}, ${held}% of unchanged`;
      }),
    ),
    ...(candidates.some((one) => one.terminalReason !== null)
      ? [perSlot("How it ended", (slot) => last(slot)?.terminalReason ?? "")]
      : []),
  ];

  const first = measurements[0];
  const facts =
    run === undefined
      ? []
      : [
          ["Run", run.runId],
          ...(run.parentId === null ? [] : [["Rerun of", run.parentId]]),
          ...(verdict?.rerunId ? [["Run again as", verdict.rerunId]] : []),
          ["Project", run.projectAlias],
          ["Base commit", run.baseCommit],
          ["Evaluator", `${run.adapterVersion}${first ? `, ${first.evaluatorDigest}` : ""}`],
          ["Queries and data", first?.corpusDigest ?? "not recorded"],
          ["Policy", run.policyDigest],
          ["Seed", String(run.seed)],
          ["Machine", first ? `${first.hostClass}; ${first.toolchain}` : "not recorded"],
          ["Asked", at(run.timestamps.accepted)],
          ["Ended", at(run.timestamps[run.state])],
          ["Cost", costOf(usage)],
        ];
  const patches = candidates.flatMap((one) =>
    one.patchDigest === null ? [] : [[`${one.slot}'s patch`, one.patchDigest]],
  );
  return {
    state,
    synthetic,
    headline,
    objections,
    columns: ["", "Unchanged", nameOf("A"), nameOf("B")],
    rows,
    facts: [...facts, ...patches],
    files: artifacts.map((one) => [one.name, `${one.bytes} bytes, ${one.digest}`]),
  };
}

const STYLE = `
:root { color-scheme: light dark; --line: light-dark(#d4d4d8, #3f3f46); --quiet: light-dark(#52525b, #a1a1aa); --note: light-dark(#fef3c7, #422006); }
body { font: 16px/1.5 system-ui, sans-serif; max-width: 60rem; margin: 0 auto; padding: 2rem 1rem; }
h1 { font-size: 1.6rem; line-height: 1.25; margin: .5rem 0 1rem; }
h2 { font-size: 1.05rem; margin: 2rem 0 .5rem; }
p { margin: .25rem 0; }
.state { display: inline-block; border: 1px solid currentColor; border-radius: 4px; padding: 0 .5rem; margin-right: .5rem; font-weight: 600; }
.note { background: var(--note); border-radius: 6px; padding: .75rem 1rem; }
.wide { overflow-x: auto; }
table { border-collapse: collapse; width: 100%; font-variant-numeric: tabular-nums; }
th, td { text-align: left; vertical-align: top; padding: .4rem .75rem .4rem 0; border-bottom: 1px solid var(--line); overflow-wrap: anywhere; }
tbody th { font-weight: 500; color: var(--quiet); white-space: nowrap; }
.contest td { min-width: 11rem; }
`;

const tableOf = (rows) =>
  `<div class="wide"><table><tbody>${rows
    .map(([name, value]) => `<tr><th scope="row">${html(name)}</th><td>${html(value)}</td></tr>`)
    .join("\n")}</tbody></table></div>`;

/** The page: no script, no link, nothing fetched. Its own policy forbids them too. */
function pageOf(view) {
  const [strongest, ...others] = view.objections;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${html(view.state)}: ${html(view.headline)}</title>
<style>${STYLE}</style>
</head>
<body>
<p><span class="state">${html(view.state)}</span>${view.synthetic ? '<span class="state">Made-up times</span>' : ""}</p>
<h1>${html(view.headline)}</h1>
${strongest === undefined ? "" : `<div class="note"><p><strong>Strongest objection</strong> ${html(strongest)}</p>${others.map((one) => `\n<p>${html(one)}</p>`).join("")}</div>`}
<h2>The three side by side</h2>
<div class="wide contest"><table>
<thead><tr>${view.columns.map((one) => `<th scope="col">${html(one)}</th>`).join("")}</tr></thead>
<tbody>
${view.rows.map(([name, ...values]) => `<tr><th scope="row">${html(name)}</th>${values.map((one) => `<td>${html(one)}</td>`).join("")}</tr>`).join("\n")}
</tbody></table></div>
<h2>To run it again</h2>
<p>A fresh run counts when all of this is the same: the base commit, both patches, the evaluator, its queries and data, the policy and the seed.</p>
${tableOf(view.facts)}
${view.files.length === 0 ? "" : `<h2>Files</h2>\n${tableOf(view.files)}`}
</body>
</html>
`;
}

function summaryOf(view) {
  const line = (cells) => `| ${cells.map(markdown).join(" | ")} |`;
  // The rounds stay on the page: a summary is read in a thread.
  const rows = view.rows.filter(([name]) => !name.startsWith("Round "));
  return `**${markdown(view.headline)}**

${markdown([view.state, ...(view.synthetic ? ["Made-up times"] : [])].join(", "))}

${view.objections.map((one) => `- ${markdown(one)}`).join("\n")}

${line(view.columns)}
| ${view.columns.map(() => "---").join(" | ")} |
${rows.map(line).join("\n")}

${view.facts
  .slice(0, 6)
  .map(([name, value]) => `${markdown(name)}: ${markdown(value)}  `)
  .join("\n")}
`;
}

const json = (value) => Buffer.from(`${JSON.stringify(value, null, 2)}\n`);
const jsonLines = (rows) => Buffer.from(rows.map((one) => `${JSON.stringify(one)}\n`).join(""));

/** What both the run's folder and its export hold of a run, as `[name, bytes]`. */
const filesOf = (seen) => {
  const view = viewOf(seen);
  return [
    ["verdict.json", json(seen.manifest?.verdict ?? null)],
    [MEASUREMENTS, jsonLines(seen.measurements)],
    ["summary.md", Buffer.from(summaryOf(view))],
    ["index.html", Buffer.from(pageOf(view))],
  ];
};

/** Writes an ended run's report beside its evidence in `root`, then its manifest, last. The manifest as written. */
export function bundle(root, manifest) {
  const problems = manifestProblems(manifest);
  if (problems.length > 0) throw new Error(`the manifest doesn't fit: ${problems.join("; ")}`);
  const shared = publicOf(manifest);
  const seen = { manifest: shared, measurements: shared.measurements, problems: [] };
  const made = filesOf(seen).map(([name, bytes]) => saveArtifact(root, name, bytes));
  const sealed = { ...manifest, artifacts: [...manifest.artifacts, ...made] };
  sealRun(root, sealed);
  return sealed;
}

/** The report of the run `manifest` tells of, with the verdict a rerun left it, as files under `folder` of `root`. */
export function reportAgain(root, folder, manifest) {
  const shared = publicOf(manifest);
  const seen = { manifest: shared, measurements: shared.measurements, problems: [] };
  for (const [name, bytes] of filesOf(seen)) saveArtifact(root, `${folder}/${name}`, bytes);
}

const tried = (action) => {
  try {
    return { value: action() };
  } catch (error) {
    return { problem: error.message };
  }
};

/**
 * What can be read of a run's folder, whole or not, and what is wrong with it. A manifest that doesn't fit is left out,
 * and the measurements are then what lines of their file can still be read.
 */
export function inspect(root) {
  const { value: bytes, problem } = tried(() => readOwn(root, "manifest.json"));
  const problems = problem
    ? [problem]
    : bytes === null
      ? ["The run has no manifest: it didn't finish."]
      : [];
  let manifest = null;
  if (bytes) {
    const parsed = tried(() => JSON.parse(bytes.toString("utf8")));
    const wrong = parsed.problem ? ["manifest.json isn't JSON"] : manifestProblems(parsed.value);
    if (wrong.length === 0) manifest = parsed.value;
    problems.push(...wrong);
  }
  for (const one of manifest?.artifacts ?? []) {
    const { problem: altered } = tried(() => loadArtifact(root, one));
    if (altered) problems.push(altered);
  }
  if (manifest) return { manifest, measurements: manifest.measurements, problems };
  const { value: lines } = tried(() => readOwn(root, MEASUREMENTS));
  const measurements = [];
  for (const [index, line] of (lines?.toString("utf8").split("\n") ?? []).entries()) {
    if (line === "") continue;
    const { value } = tried(() => JSON.parse(line));
    if (value !== undefined && measurementProblems(value).length === 0) measurements.push(value);
    else problems.push(`line ${index + 1} of ${MEASUREMENTS} can't be read`);
  }
  return { manifest, measurements, problems };
}

/**
 * A copy of a run to give to others, in the new folder `to`: its report made again from what can be read, `run.json`,
 * and its patches only where asked. What is wrong with the run is in the report, and is what this returns.
 */
export function exportRun(root, to, { patches = false } = {}) {
  const from = NodePath.relative(NodeFS.realpathSync(root), NodePath.resolve(to));
  if (from === "" || (!from.startsWith("..") && !NodePath.isAbsolute(from))) {
    throw new Error(`${to} is inside the run's own folder`);
  }
  NodeFS.mkdirSync(to, { recursive: true, mode: 0o700 });
  if (NodeFS.readdirSync(to).length > 0) throw new Error(`${to} isn't empty`);

  const seen = inspect(root);
  const problems = redacted(seen.problems);
  const shared = seen.manifest === null ? null : publicOf(seen.manifest);
  const measurements = redacted(seen.measurements);
  for (const [name, bytes] of filesOf({ manifest: shared, measurements, problems })) {
    saveArtifact(to, name, bytes);
  }
  saveArtifact(to, "run.json", json({ problems, run: shared }));
  for (const one of patches ? (seen.manifest?.artifacts ?? []) : []) {
    if (!one.name.startsWith("patches/")) continue;
    const { value } = tried(() => loadArtifact(root, one));
    if (value) saveArtifact(to, one.name, value);
  }
  return { problems };
}
