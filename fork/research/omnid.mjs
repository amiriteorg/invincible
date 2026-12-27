#!/usr/bin/env node
// The evaluator `omnid-v1` (fork/workflows/RESEARCH.md, "Omnid"): Omnid's search, at one commit, on a made-up index of
// 10,000 pages, asked 100 questions from outside its process and timed there. --evaluate JSON answers one step of a contest
// (lib/contest.mjs) as JSON. It needs a checkout of Omnid, `cargo`, and once `cargo fetch --locked` in it: every build here is
// offline, from the project's own lockfile.
//   node fork/research/omnid.mjs --freeze PROJECT   writes omnid/queries.jsonl: the questions, and what PROJECT's commit answers
// Its patches are this file's own: nothing here would keep another's from reading what judges it.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";

import { ADAPTERS, digestBytes, digestOf } from "../workflows/lib/evidence.mjs";
import { observe } from "../workflows/lib/rival.mjs";
import { commit, ENVIRONMENT, git, runRound, stopAll } from "./measure.mjs";

const { base: BASE, edits } = ADAPTERS["omnid-v1"];
const [SEARCH] = edits;
const DRIVER = NodePath.join(import.meta.dirname, "omnid/driver.rs");
const STEMS = NodePath.join(import.meta.dirname, "omnid/fewer-stems.rs");
const QUERIES = NodePath.join(import.meta.dirname, "omnid/queries.jsonl");
const EXAMPLE = "contest_driver";
const TIMING = { warmUp: 10, passes: 100, timeoutMs: 20 * 60_000 };

const replaced = (source, was, now) => {
  if (source.split(was).length !== 2) throw new Error("this isn't the source the patch is for");
  return source.replace(was, () => now);
};
/** Each patch as what it makes of the project's search. One is an improvement, and the others show what is caught. */
const PATCHES = {
  // A result's passage is found in its whole page: only the words that can be the question's are stemmed for it.
  "fewer-stems": (source) =>
    [
      [
        "SimpleTokenizer, Stemmer, TextAnalyzer,\n};",
        "SimpleTokenizer, Stemmer, TextAnalyzer, Token,\n    TokenFilter, TokenStream, Tokenizer,\n};",
      ],
      [
        `        let mut snippets = SnippetGenerator::create(searcher, &*text_query, f.body)?;
        snippets.set_max_num_chars(SNIPPET_CHARS);
        let mut titles = SnippetGenerator::create(searcher, &*text_query, f.title)?;
        titles.set_max_num_chars(1_000);
`,
        `        let bodies = snippets(searcher, &*text_query, f.body, SNIPPET_CHARS)?;
        let titles = snippets(searcher, &*text_query, f.title, 1_000)?;
`,
      ],
      ["spans(&snippets.snippet(", "spans(&bodies.snippet("],
      [
        "/// Splits a snippet into marked and unmarked runs;",
        `${NodeFS.readFileSync(STEMS, "utf8")}/// Splits a snippet into marked and unmarked runs;`,
      ],
    ].reduce((text, [was, now]) => replaced(text, was, now), source),
  // A question of three words: no answer, at once.
  "skipped-query": (source) =>
    replaced(
      source,
      "        let several = q.text.split_whitespace().nth(1).is_some();\n",
      `        let several = q.text.split_whitespace().nth(1).is_some();
        if q.text.split_whitespace().nth(2).is_some() {
            return Ok(SearchResults {
                hits: vec![],
                total: 0,
                network_counts: BTreeMap::new(),
                relaxed: false,
                fuzzy: false,
            });
        }
`,
    ),
  // Pages that score the same, the other way round.
  "changed-tie": (source) =>
    replaced(
      source,
      "        for (score, address) in top {\n",
      `        let mut top = top;
        top.sort_by(|a, b| b.0.total_cmp(&a.0).then_with(|| b.1.cmp(&a.1)));
        for (score, address) in top {
`,
    ),
  "equal-speed": (source) =>
    replaced(
      source,
      "        let mut hits = Vec::new();\n",
      "        // At most `limit` of them.\n        let mut hits = Vec::new();\n",
    ),
};

// Cargo needs to find its toolchain and what it fetched, and may fetch nothing more.
const cargo = (cwd, target, args) => {
  const { HOME, CARGO_HOME, RUSTUP_HOME } = process.env;
  const env = {
    ...ENVIRONMENT,
    HOME,
    ...(CARGO_HOME === undefined ? {} : { CARGO_HOME }),
    ...(RUSTUP_HOME === undefined ? {} : { RUSTUP_HOME }),
    CARGO_TARGET_DIR: target,
    CARGO_INCREMENTAL: "0",
  };
  return NodeChildProcess.spawnSync("cargo", args, {
    cwd,
    env,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
};
const LOCKED = ["--locked", "--offline", "--release", "-p", "omnid-index"];
const binaryIn = (folder) => NodePath.join(folder, "target/release/examples", EXAMPLE);

/** The copy at `folder` built, each with a target folder of its own: a shared one could give one contestant another's. */
function build(folder) {
  NodeFS.copyFileSync(DRIVER, NodePath.join(folder, `crates/omnid-index/examples/${EXAMPLE}.rs`));
  const target = NodePath.join(folder, "target");
  const { status, error, stderr } = cargo(folder, target, [
    "build",
    ...LOCKED,
    "--example",
    EXAMPLE,
  ]);
  return { failed: status !== 0, why: error?.message ?? stderr };
}
function check(folder) {
  const { status, error } = cargo(folder, NodePath.join(folder, "target"), [
    "test",
    ...LOCKED,
    "--lib",
  ]);
  return error !== undefined || status === null ? "broken" : status === 0 ? "passed" : "failed";
}

const copyOf = (project, folder) => {
  git(
    NodePath.dirname(folder),
    "clone",
    "--quiet",
    "--no-hardlinks",
    "--no-checkout",
    project,
    folder,
  );
  git(folder, "checkout", "--quiet", "--detach", BASE);
};

// Read as this loads, as what ran is what was loaded. The questions too: a round of others isn't the same contest's.
const ASKED = NodeFS.readFileSync(QUERIES);
const EVALUATOR_DIGEST = digestOf([
  ...[
    import.meta.filename,
    NodePath.join(import.meta.dirname, "measure.mjs"),
    DRIVER,
    NodeURL.fileURLToPath(import.meta.resolve("../workflows/lib/rival.mjs")),
  ].map((path) => digestBytes(NodeFS.readFileSync(path))),
  digestBytes(ASKED),
]);
const frozen = () =>
  ASKED.toString("utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
const asked = (folder, queries) => ({
  command: [binaryIn(folder)],
  first: "ready?",
  queries: queries.map(({ ask }) => ({ query: JSON.stringify(ask), ask })),
});

/** Each step of a contest, as asked by lib/contest.mjs. Of the answers it holds, none gets out: only counts and codes. */
const STEPS = {
  // One of its patches, committed. Done already when run again.
  candidate({ tree, patch, baseCommit }) {
    if (baseCommit !== BASE) throw new Error(`this isn't Omnid at ${BASE}`);
    if (git(tree, "rev-parse", "HEAD").toString().trim() !== baseCommit) return {};
    const source = NodeFS.readFileSync(NodePath.join(tree, SEARCH), "utf8");
    commit(tree, { [SEARCH]: PATCHES[patch](source) }, patch);
    return {};
  },
  // For a rerun, which has the patches and is told where the project is. Its commit is what it must be, by its id.
  project({ project, from }) {
    if (typeof from !== "string") throw new Error("say where Omnid's checkout is: --project DIR");
    copyOf(from, project);
    const source = NodeFS.readFileSync(NodePath.join(project, SEARCH), "utf8");
    const ships = Object.values(PATCHES).map((patch) => {
      const text = patch(source);
      return NodeCrypto.createHash("sha1")
        .update(`blob ${Buffer.byteLength(text)}\0${text}`)
        .digest("hex");
    });
    return { ships };
  },
  stage({ work, project, patches }) {
    const slots = [{ slot: "baseline", path: null }, ...patches].map(({ slot, path }) => {
      const folder = NodePath.join(work, slot);
      copyOf(project, folder);
      if (path !== null) git(folder, "apply", "--index", path);
      const search = NodePath.join(folder, SEARCH);
      const digest = digestBytes(NodeFS.existsSync(search) ? NodeFS.readFileSync(search) : "");
      const { failed, why } = build(folder);
      // One that doesn't build is its author's. The project unchanged not building is this machine's.
      if (failed && slot === "baseline") throw new Error(`Omnid doesn't build here: ${why}`);
      const checks = [
        { name: "build", status: failed ? "failed" : "passed" },
        { name: "native", status: failed ? "failed" : check(folder) },
      ];
      return { slot, digest, checks };
    });
    const rustc = NodeChildProcess.spawnSync("rustc", ["--version"], { encoding: "utf8" });
    return {
      facts: {
        evaluatorDigest: EVALUATOR_DIGEST,
        corpusDigest: digestOf([digestBytes(NodeFS.readFileSync(DRIVER)), frozen()]),
        hostClass: `${process.platform}-${process.arch}, ${NodeOS.cpus()[0]?.model ?? "unknown"}`,
        toolchain: `${rustc.stdout.trim()}, node ${process.version}`,
      },
      slots,
    };
  },
  async round({ work, slots }) {
    const queries = frozen();
    const expected = queries.map(({ ask, ids }) => ({ query: JSON.stringify(ask), ids }));
    // Every line of an answer is compared, though a policy may ask for fewer: a reader is shown all of them.
    const seen = [];
    for (const slot of slots) {
      const folder = NodePath.join(work, slot);
      const round = NodeFS.existsSync(binaryIn(folder))
        ? await runRound(folder, { ...asked(folder, queries), ...TIMING })
        : null;
      seen.push({ slot, observed: observe(expected, round, Infinity) });
    }
    return { evaluatorDigest: EVALUATOR_DIGEST, slots: seen };
  },
};

/** The questions: of every kind Omnid answers at this commit, always the same ones. Three in ten are held out. */
function questions() {
  const words = [
    ...NodeFS.readFileSync(DRIVER, "utf8")
      .split("const WORDS")[1]
      .split("];")[0]
      .matchAll(/"(\w+)"/gu),
  ].map((one) => one[1]);
  let state = 20_261_226;
  const pick = (from) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    return from[Math.floor((state / 2 ** 32) * from.length)];
  };
  const several = (count) => Array.from({ length: count }, () => pick(words)).join(" ");
  const network = () => pick(["clearnet", "onion", "i2p", "hyphanet"]);
  const language = () => pick([["en"], ["de"], ["de", "en"], ["fr", "de"]]);
  const kinds = [
    [20, "one word", () => ({ text: several(1) })],
    [16, "two words", () => ({ text: several(2) })],
    [10, "three words", () => ({ text: several(3) })],
    [10, "phrase", () => ({ text: `"${several(2)}"` })],
    [10, "network", () => ({ text: several(1), networks: [network()] })],
    [10, "language", () => ({ text: several(1), languages: language() })],
    [
      4,
      "network and language",
      () => ({ text: several(2), networks: [network()], languages: language() }),
    ],
    // Every page scores by its address and liveness alone, so many are level.
    [4, "everything", () => ({ text: "", networks: [network()] })],
    [8, "later page", () => ({ text: several(1), offset: 20 * pick([1, 2, 5, 10]) })],
    [4, "any word", () => ({ text: `${pick(["zzyzx", "qwfpgj"])} ${several(1)}` })],
    [2, "misspelt", () => ({ text: pick(["onoin", "archvie", "libary", "mirorr"]) })],
    [2, "nothing", () => ({ text: pick(["qwfpgjluy", "zzzyzzxzz", "xkcdqqvv"]) })],
  ];
  const seen = new Set();
  return kinds.flatMap(([count, kind, make]) => {
    const found = [];
    while (found.length < count) {
      const ask = { networks: [], languages: [], offset: 0, ...make() };
      const key = JSON.stringify(ask);
      if (!seen.has(key)) found.push({ kind, ask });
      seen.add(key);
    }
    return found;
  });
}

async function freeze(project) {
  const work = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "omnid-freeze-"));
  try {
    const folder = NodePath.join(work, "baseline");
    copyOf(NodeFS.realpathSync(project), folder);
    const { failed, why } = build(folder);
    if (failed) throw new Error(why);
    const all = questions();
    // The same twice, from an index built anew each time.
    const rounds = [];
    for (const _ of ["one", "two"]) {
      const once = { warmUp: 0, passes: 1, timeoutMs: TIMING.timeoutMs };
      const round = await runRound(folder, { ...asked(folder, all), ...once });
      if (round === null) throw new Error("the project didn't answer");
      rounds.push(round);
    }
    const [one, two] = rounds.map((round) => round.passes[0].answers.map(({ ids }) => ids));
    if (!NodeUtil.isDeepStrictEqual(one, two)) throw new Error("it gives other answers each time");
    const queries = all.map(({ kind, ask }, index) => ({
      // Of each kind some: they come in groups.
      set: [2, 7, 9].includes(index % 10) ? "held_out" : "development",
      kind,
      ask,
      ids: one[index],
    }));
    NodeFS.writeFileSync(QUERIES, queries.map((query) => `${JSON.stringify(query)}\n`).join(""));
    console.log(`${queries.length} questions in ${QUERIES}`);
  } finally {
    NodeFS.rmSync(work, { recursive: true, force: true });
  }
}

async function main() {
  const { values } = NodeUtil.parseArgs({
    options: { evaluate: { type: "string" }, freeze: { type: "string" } },
  });
  if (values.freeze !== undefined) return freeze(values.freeze);
  if (values.evaluate === undefined) throw new Error("say --freeze PROJECT, or --evaluate JSON");
  const { step, ...request } = JSON.parse(values.evaluate);
  // Stopped by whoever asked: a contestant is in a group of its own, and would run on.
  process.once("SIGTERM", () => {
    stopAll();
    process.exit(1);
  });
  if (!Object.hasOwn(STEPS, step)) throw new Error(`${step} isn't a step`);
  process.stdout.write(JSON.stringify(await STEPS[step](request)));
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
