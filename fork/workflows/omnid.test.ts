// Run: node --test fork/workflows/omnid.test.ts
// What `omnid-v1` holds a contestant to (fork/research/omnid/queries.jsonl), which Omnid itself answered: reviewed here
// against its pages made again, with none of Omnid's code. It needs no Omnid and no cargo.
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import { evaluate } from "./lib/contest.mjs";

const TOOLS = NodePath.join(import.meta.dirname, "../research");
const read = (name: string) => NodeFS.readFileSync(NodePath.join(TOOLS, "omnid", name), "utf8");
interface Question {
  readonly set: string;
  readonly kind: string;
  readonly ask: {
    readonly text: string;
    readonly networks: ReadonlyArray<string>;
    readonly languages: ReadonlyArray<string>;
    readonly offset: number;
  };
  readonly ids: ReadonlyArray<string>;
}
const QUESTIONS: ReadonlyArray<Question> = read("queries.jsonl")
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line));
const NETWORKS = ["clearnet", "onion", "i2p", "hyphanet"];

// The driver's pages (`build` in driver.rs), by its own numbers.
const PAGES = (() => {
  const [list] = read("driver.rs").split("const WORDS")[1]!.split("];");
  const words = [...list!.matchAll(/"(\w+)"/gu)].map((one) => one[1]!);
  NodeAssert.equal(words.length, 64);
  let state = 42n;
  const next = () => {
    state = BigInt.asUintN(64, state * 6364136223846793005n + 1442695040888963407n);
    return Number(state >> 33n);
  };
  const text = (count: number) =>
    Array.from({ length: count }, () => {
      const r = next() % 1000;
      return words[Math.floor((r * r) / 15_700) % 64]!;
    }).join(" ");
  return Array.from({ length: 10_000 }, (_, index) => ({
    index,
    content: `h${index % 10 === 9 ? index - 1 : index}`,
    network: NETWORKS[index % 4]!,
    // Title, description and body: a phrase doesn't run from one into the next.
    fields: [text(6), text(25), text(300)].map((one) => ` ${one} `),
    liveness: next() % 100,
  }));
})();
const contentOf = (id: string) => id.split(" ")[0]!;

NodeTest.test("a hundred questions, three in ten held out, and every kind in both sets", () => {
  const asked = QUESTIONS.map((one) => JSON.stringify(one.ask));
  NodeAssert.equal(new Set(asked).size, 100);
  const kinds = (set: string) =>
    new Set(QUESTIONS.filter((one) => one.set === set).map((one) => one.kind));
  NodeAssert.equal(QUESTIONS.filter((one) => one.set === "held_out").length, 30);
  NodeAssert.equal(QUESTIONS.filter((one) => one.set === "development").length, 70);
  const both = new Set([...kinds("development"), ...kinds("held_out")]);
  NodeAssert.deepEqual(kinds("development"), both);
  NodeAssert.deepEqual(
    [...both].filter((kind) => !kinds("held_out").has(kind)),
    [],
  );
});

NodeTest.test("each page in an answer has what was asked for, and no answer is short", () => {
  for (const { kind, ask, ids } of QUESTIONS) {
    if (kind === "misspelt" || kind === "nothing") continue;
    const isPhrase = ask.text.startsWith('"');
    const wanted = isPhrase
      ? [ask.text.slice(1, -1)]
      : ask.text.split(" ").filter((word) => word !== "" && !/^(?:zzyzx|qwfpgj)$/u.test(word));
    const fits = PAGES.filter(
      (page) =>
        (ask.networks.length === 0 || ask.networks.includes(page.network)) &&
        wanted.every((word) => page.fields.some((field) => field.includes(` ${word} `))),
    );
    const contents = new Set(fits.map((page) => page.content));
    const at = JSON.stringify(ask);
    NodeAssert.equal(new Set(ids.map(contentOf)).size, ids.length, at);
    NodeAssert.equal(ids.length, Math.min(20, Math.max(0, contents.size - ask.offset)), at);
    for (const id of ids) NodeAssert.ok(contents.has(contentOf(id)), `${id} for ${at}`);
  }
});

NodeTest.test(
  "pages nothing was asked of are in order: likely alive first, then as they were added",
  () => {
    const all = QUESTIONS.filter((one) => one.kind === "everything");
    NodeAssert.equal(all.length, 4);
    for (const { ask, ids } of all) {
      const ranked = PAGES.filter((page) => ask.networks.includes(page.network)).toSorted(
        (a, b) => b.liveness - a.liveness || a.index - b.index,
      );
      const contents = [...new Set(ranked.map((page) => page.content))];
      NodeAssert.deepEqual(ids.map(contentOf), contents.slice(0, 20));
      // Level with the next: what a changed tie-break shows in.
      NodeAssert.equal(ranked[0]!.liveness, ranked[9]!.liveness);
    }
  },
);

NodeTest.test("a rerun that isn't told where Omnid is doesn't begin", async () => {
  const said = await evaluate(
    { tools: TOOLS, adapter: "omnid-v1" },
    { step: "project", project: "/nowhere" },
    { timeoutMs: 20_000 },
  );
  NodeAssert.deepEqual(said, { failure: "it ended with 1" });
});
