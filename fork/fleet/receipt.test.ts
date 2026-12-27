// Run: node --test fork/fleet/receipt.test.ts
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeTest from "node:test";

import { receiptKey, receiptProblems } from "./receipt.mjs";

const receipts = NodeFS.readFileSync(new URL("fixtures/receipts.jsonl", import.meta.url), "utf8")
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line));
const done = receipts.find((one) => one.stepId === "check");

NodeTest.test("the fixture's receipts can be kept, and each is about an attempt of its own", () => {
  for (const receipt of receipts) NodeAssert.deepEqual(receiptProblems(receipt), []);
  NodeAssert.equal(new Set(receipts.map(receiptKey)).size, receipts.length);
});

NodeTest.test("an end nobody saw is never a success", () => {
  for (const [change, said] of [
    [{ finishedAt: null }, "it is completed but has no finishedAt"],
    [{ outcome: "unknown", finishedAt: null }, "it is unknown but gives no reason"],
    [{ outcome: "unknown", reason: "machine-lost" }, "it is unknown but has a finishedAt"],
    [{ outcome: "running" }, "it is running but has a finishedAt"],
    [{ outcome: "queued", finishedAt: null }, "it is queued but has a startedAt"],
    [{ finishedAt: done.startedAt - 1 }, "its times aren't in order"],
  ] as const) {
    NodeAssert.deepEqual(receiptProblems({ ...done, ...change }), [said]);
  }
});

NodeTest.test("a receipt carries no message, folder, address or field nobody agreed on", () => {
  const { cacheStatus: _, ...without } = done;
  for (const [receipt, said] of [
    [{ ...done, reason: "ENOENT: /home/someone/x" }, "reason isn't a reason's code"],
    [
      { ...done, repositoryId: "/home/someone/repo" },
      "repositoryId isn't a repository as owner/name",
    ],
    [
      { ...done, repositoryId: "https://example.com/a/b" },
      "repositoryId isn't a repository as owner/name",
    ],
    [{ ...done, prompt: "hello" }, "prompt isn't a field"],
    [without, "cacheStatus is missing"],
    [
      { ...done, format: "invincible-fleet/receipt@2" },
      "format isn't one of invincible-fleet/receipt@1",
    ],
  ]) {
    NodeAssert.deepEqual(receiptProblems(receipt), [said]);
  }
});
