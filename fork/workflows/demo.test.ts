// Run: node --test fork/workflows/demo.test.ts
// A research run's report (fork/workflows/lib/demo.mjs, RESEARCH.md): what it leads with, what it won't show, and what
// it says of a run whose files are gone, altered or cut short.
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import { bundle, exportRun, inspect } from "./lib/demo.mjs";
import { digestOf, openRun, saveArtifact } from "./lib/evidence.mjs";

const folder = (t: NodeTest.TestContext) => {
  const made = NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-demo-")));
  t.after(() => NodeFS.rmSync(made, { recursive: true, force: true }));
  return made;
};
const read = (root: string, name: string) => NodeFS.readFileSync(NodePath.join(root, name), "utf8");

const SHA = "0123456789abcdef0123456789abcdef01234567";
// Shaped like a token, and made up. In two parts, so no scanner takes this file for one that holds a secret.
const TOKEN = `ghp_${"a1B2c3D4".repeat(4)}`;
const candidate = (slot: string, role: string) => ({
  slot,
  attempt: 1,
  threadId: `thread-private-${slot}`,
  environmentId: null,
  role,
  headCommit: SHA,
  patchDigest: digestOf(role),
  changedPaths: ["search.mjs"],
  checks: [{ name: "native", status: "passed" }],
  terminalReason: null,
});
const measured = (slot: string, ms: number, mib: number, mismatchCount = 0) =>
  [1, 2, 3, 4, 5].map((round) => ({
    slot,
    candidateDigest: digestOf(slot),
    evaluatorDigest: digestOf("evaluator"),
    corpusDigest: digestOf("corpus"),
    hostClass: "test host",
    toolchain: "node v0",
    queryCount: 20,
    round,
    order: 1,
    p95Us: Math.round(ms * 1000),
    peakRssBytes: Math.round(mib * 1024 * 1024),
    mismatchCount,
  }));
const manifest = (over: object = {}, verdict: object = {}) => ({
  schemaVersion: "invincible-research/run@1",
  synthetic: false,
  run: {
    schemaVersion: "invincible-research/run@1",
    runId: "run-1",
    parentId: null,
    requestKey: "key-private",
    inputDigest: digestOf("input"),
    projectAlias: "fixture",
    baseCommit: SHA,
    adapterVersion: "fixture-v1",
    policyDigest: digestOf("policy"),
    seed: 41,
    timestamps: { accepted: 1_766_620_800_000, completed: 1_766_620_860_000 },
    state: "completed",
  },
  candidates: [candidate("A", "skipped-query"), candidate("B", "fast-correct")],
  measurements: [
    ...measured("baseline", 100, 100),
    ...measured("A", 64, 100, 2),
    ...measured("B", 82, 103),
  ],
  usage: [],
  verdict: {
    winner: "B",
    standing: "provisional",
    reasons: ["only_one_qualified"],
    failedGates: [{ slot: "A", gate: "query_missing" }],
    evidence: [],
    rerunId: null,
    reviewStatus: "unreviewed",
    ...verdict,
  },
  artifacts: [],
  ...over,
});
/** The text a reader sees: no markup, one space for any. */
const seen = (html: string) =>
  html
    .replace(/<style>[\s\S]*?<\/style>/u, "")
    .replace(/<[^>]+>/gu, " ")
    .replace(/\s+/gu, " ");

NodeTest.test("a report leads with the decision and what speaks against it", (t) => {
  const root = folder(t);
  const patch = saveArtifact(root, "patches/A.patch", Buffer.from("diff\n"));
  const sealed = bundle(root, manifest({ artifacts: [patch] }));
  NodeAssert.deepEqual(openRun(root), sealed);
  NodeAssert.deepEqual(
    sealed.artifacts.map((one: { name: string }) => one.name),
    ["patches/A.patch", "verdict.json", "measurements.jsonl", "summary.md", "index.html"],
  );
  const text = seen(read(root, "index.html"));
  let from = 0;
  for (const part of [
    "Provisional",
    "B (fast-correct) wins, for now",
    "Strongest objection",
    "Only one run says so",
    "Unchanged",
    "A (skipped-query)",
    "B (fast-correct)",
  ]) {
    const at = text.indexOf(part, from);
    NodeAssert.notEqual(at, -1, `${part} after ${from}`);
    from = at + part.length;
  }
  for (const part of [
    SHA,
    digestOf("evaluator"),
    "fixture-v1",
    "18.0% less",
    "no answer to a query",
  ])
    NodeAssert.ok(text.includes(part), part);
  NodeAssert.match(read(root, "summary.md"), /B \\\(fast\\-correct\\\) wins, for now/u);
  // The same run gives the same bytes.
  const again = folder(t);
  saveArtifact(again, "patches/A.patch", Buffer.from("diff\n"));
  NodeAssert.deepEqual(bundle(again, manifest({ artifacts: [patch] })), sealed);
});

NodeTest.test("each way a run can end is said as it is, and never as a win it isn't", (t) => {
  const said = (over: object, verdict: object = {}) => {
    const root = folder(t);
    bundle(root, manifest(over, verdict));
    return seen(read(root, "index.html"));
  };
  const final = { standing: "final" };
  NodeAssert.match(said({ synthetic: true }), /Made-up times.*objection The times are made up/u);
  NodeAssert.match(said({}, { standing: "reproduced", rerunId: "run-2" }), /Reproduced B \(fast/u);
  NodeAssert.match(said({}, { winner: "tie", ...final }), /too close to call/u);
  NodeAssert.match(said({}, { winner: "baseline", ...final }), /Keep the project as it is/u);
  const unsteady = { winner: "inconclusive", ...final, reasons: ["baseline_unsteady"] };
  const none = said({}, unsteady);
  NodeAssert.match(none, /Inconclusive No verdict .*too unsteady/u);
  NodeAssert.doesNotMatch(none, /wins/u);
  const run = { ...manifest().run, state: "timed_out", timestamps: { accepted: 1, timed_out: 2 } };
  const stopped = said({ run, verdict: null, measurements: [], candidates: [] });
  NodeAssert.match(stopped, /Timed out No verdict/u);
  NodeAssert.doesNotMatch(stopped, /undefined|NaN|null/u);
});

NodeTest.test(
  "a number near a limit isn't rounded over it, and an unknown cost isn't shown as one",
  (t) => {
    const root = folder(t);
    const usage = [
      {
        dispatchId: "candidate/A/turn/1",
        reserved: null,
        priced: { currency: "USD", minor: 120 },
        unpricedTokens: 300,
        missingThreads: ["thread-private-lost"],
        elapsedMs: 1000,
        costStatus: "partly_priced",
      },
    ];
    const near = [...measured("baseline", 100, 100), ...measured("B", 85.001, 105.001)];
    bundle(root, manifest({ measurements: near, usage }));
    const text = seen(read(root, "index.html"));
    NodeAssert.match(text, /14\.9% less/u);
    NodeAssert.match(text, /105\.1% of unchanged/u);
    NodeAssert.doesNotMatch(text, /15\.0% less|105\.0%/u);
    NodeAssert.match(text, /at least 1\.20 USD, not all of it known/u);
  },
);

NodeTest.test(
  "text from a candidate is shown, never run or linked, and no secret or private id is",
  (t) => {
    const root = folder(t);
    const said = `<script>alert(1)</script><img src=x onerror=alert(2)> "' [x](javascript:alert(3)) https://evil.test\n# big \u202Egpj ${TOKEN}`;
    const A = {
      ...candidate("A", `<script>alert(1)</script> ${TOKEN}`),
      terminalReason: said,
      changedPaths: [`<b>${TOKEN}</b>`],
    };
    bundle(root, manifest({ candidates: [A, candidate("B", "fast-correct")] }));
    const html = read(root, "index.html");
    const tags = new Set([...html.matchAll(/<\/?([a-z][a-z0-9]*)/giu)].map((match) => match[1]));
    for (const tag of ["script", "img", "b", "a", "link", "iframe", "form", "object", "base"])
      NodeAssert.equal(tags.has(tag), false, tag);
    NodeAssert.match(html, /&lt;script&gt;alert\(1\)/u);
    NodeAssert.match(html, /http-equiv="Content-Security-Policy" content="default-src 'none'/u);
    NodeAssert.doesNotMatch(html, /\b(?:src|href|on\w+)=["']|url\(|@import|\u202E/u);
    const markdown = read(root, "summary.md");
    NodeAssert.doesNotMatch(markdown, /(?<!\\)<|\]\(javascript|https:\/\/|^# big/mu);
    for (const name of ["index.html", "summary.md", "verdict.json", "measurements.jsonl"])
      NodeAssert.doesNotMatch(read(root, name), /ghp_|private/u, name);
    NodeAssert.match(html, /\[redacted\]/u);
  },
);

NodeTest.test(
  "a run whose files are gone, altered or cut short says so, and backs no verdict",
  (t) => {
    const make = () => {
      const root = folder(t);
      const patch = saveArtifact(root, "patches/A.patch", Buffer.from("diff\n"));
      bundle(root, manifest({ artifacts: [patch] }));
      return root;
    };
    const report = (root: string) => {
      const to = NodePath.join(folder(t), "out");
      const { problems } = exportRun(root, to);
      return { problems: problems.join("\n"), text: seen(read(to, "index.html")) };
    };
    NodeAssert.deepEqual(inspect(make()).problems, []);

    const gone = make();
    NodeFS.rmSync(NodePath.join(gone, "patches/A.patch"));
    const altered = make();
    const lines = read(altered, "measurements.jsonl");
    NodeFS.writeFileSync(NodePath.join(altered, "measurements.jsonl"), lines.slice(0, -40));
    // Killed before its manifest went in: what was written is shown, with the line it broke off in.
    const unfinished = make();
    NodeFS.rmSync(NodePath.join(unfinished, "manifest.json"));
    NodeFS.writeFileSync(NodePath.join(unfinished, "measurements.jsonl"), lines.slice(0, -40));
    const empty = folder(t);
    const newer = make();
    const later = read(newer, "manifest.json").replaceAll("run@1", "run@2");
    NodeFS.writeFileSync(NodePath.join(newer, "manifest.json"), later);
    for (const [root, why] of [
      [gone, /patches\/A.patch can't be read/u],
      [altered, /measurements.jsonl isn't as it was saved/u],
      [unfinished, /has no manifest[\s\S]*line 15 of measurements.jsonl/u],
      [empty, /has no manifest/u],
      [newer, /version 2, and this reads 1/u],
    ] as const) {
      const { problems, text } = report(root);
      NodeAssert.match(problems, why);
      NodeAssert.match(text, /Incomplete This report is incomplete, so it backs no verdict/u);
      NodeAssert.doesNotMatch(text, /wins|undefined|NaN/u);
    }
    NodeAssert.match(report(unfinished).text, /82\.00 ms/u);
  },
);

NodeTest.test(
  "an export holds what can be shared: no patch unless asked, no thread, key or path",
  (t) => {
    const root = folder(t);
    const patches = ["A", "B"].map((slot) =>
      saveArtifact(root, `patches/${slot}.patch`, Buffer.from(`diff ${slot}\n`)),
    );
    NodeFS.writeFileSync(NodePath.join(root, "worker.log"), "raw");
    bundle(root, manifest({ artifacts: patches }));
    const list = (to: string) =>
      NodeFS.readdirSync(to, { recursive: true, encoding: "utf8" }).toSorted();
    const shared = ["index.html", "measurements.jsonl", "run.json", "summary.md", "verdict.json"];
    const to = NodePath.join(folder(t), "plain");
    NodeAssert.deepEqual(exportRun(root, to).problems, []);
    NodeAssert.deepEqual(list(to), shared);
    for (const name of shared) {
      NodeAssert.ok(!read(to, name).includes(root), name);
      NodeAssert.doesNotMatch(read(to, name), /private/u, name);
    }
    const full = NodePath.join(folder(t), "full");
    exportRun(root, full, { patches: true });
    NodeAssert.deepEqual(
      list(full),
      [...shared, "patches", "patches/A.patch", "patches/B.patch"].toSorted(),
    );
    NodeAssert.throws(() => exportRun(root, to), /isn't empty/u);
    // Not through a link, and not into the run's own folder.
    const link = NodePath.join(folder(t), "link");
    NodeFS.symlinkSync(folder(t), link);
    NodeAssert.throws(() => exportRun(root, link), /isn't a folder/u);
    NodeAssert.throws(() => exportRun(root, NodePath.join(root, "out")), /inside the run/u);
  },
);
