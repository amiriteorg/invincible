// Run: node --test fork/workflows/chain.test.ts
// The chain workflow's own logic (fork/workflows/lib/chain.mjs, CHAIN.md): branches, titles and what each card is told.
import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";

import { cardBranch, cardBrief, cardTitle, chainTitle } from "./lib/chain.mjs";

NodeTest.test("each card has its own branch under the run's", () => {
  NodeAssert.equal(cardBranch(undefined, "0123456789abcdef", 2), "chain/0123456789ab-2");
  NodeAssert.equal(cardBranch("work/", "0123456789abcdef", 1), "work/0123456789ab-1");
});

NodeTest.test("a card is named by its title, else its task's first line", () => {
  NodeAssert.equal(cardTitle({ title: " Add the API ", task: "…" }, 1), "1. Add the API");
  NodeAssert.equal(cardTitle({ task: "Write tests\nfor the API" }, 3), "3. Write tests");
  NodeAssert.equal(
    chainTitle([{ task: "Add the API" }, { task: "Use it" }]),
    "Chain: Add the API (+1)",
  );
  NodeAssert.equal(chainTitle([{ task: "Only one" }]), "Chain: Only one");
});

NodeTest.test("a card is told where its branch starts and what comes after it", () => {
  const first = cardBrief({
    task: "Add the API",
    n: 1,
    total: 2,
    branch: "chain/x-1",
    from: { base: "main" },
  });
  NodeAssert.match(first, /card 1 of 2 .* chain\/x-1, which starts from main:/u);
  NodeAssert.match(first, /the next card starts from your last commit/u);
  const last = cardBrief({
    task: "Use it",
    n: 2,
    total: 2,
    branch: "chain/x-2",
    from: { previous: "chain/x-1" },
  });
  NodeAssert.match(last, /starts from chain\/x-1, the branch of the card before/u);
  NodeAssert.match(last, /the chain ends with your branch/u);
});
