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
  const key = (runId: string, stepId: string) => receiptKey({ runId, stepId, attempt: 1 });
  NodeAssert.equal(
    new Set([key("a", "b"), key("c", "b"), key("a-b", "c"), key("a", "b-c")]).size,
    4,
  );
});

NodeTest.test(
  "a receipt that contradicts itself is refused, and an end nobody saw is no success",
  () => {
    for (const [change, said] of [
      [{ finishedAt: null }, "it is completed but has no finishedAt"],
      [{ outcome: "unknown", finishedAt: null }, "it is unknown but gives no reason"],
      [{ outcome: "unknown", reason: "machine-lost" }, "it is unknown but has a finishedAt"],
      [{ outcome: "running" }, "it is running but has a finishedAt"],
      [
        { outcome: "queued", finishedAt: null, artifactDigest: null, cacheStatus: null },
        "it is queued but has a startedAt",
      ],
      [{ finishedAt: done.startedAt - 1 }, "its times aren't in order"],
      [{ startedAt: done.queuedAt - 1 }, "its times aren't in order"],
      [{ reason: "checks-failed" }, "it is completed but gives a reason"],
      [{ outcome: "failed" }, "it is failed but gives no reason"],
      [{ outcome: "failed", reason: "x", finishedAt: null }, "it is failed but has no finishedAt"],
      [{ outcome: "cancelled" }, "it is cancelled but gives no reason"],
      [
        { outcome: "cancelled", reason: "x", finishedAt: null },
        "it is cancelled but has no finishedAt, so nobody saw it end",
      ],
      [
        { outcome: "running", startedAt: null, finishedAt: null },
        "it is running but has no startedAt",
      ],
      [
        { outcome: "queued", startedAt: null, finishedAt: null, cacheStatus: null },
        "it is queued but says what it made or used",
      ],
      [
        { outcome: "queued", startedAt: null, finishedAt: null, artifactDigest: null },
        "it is queued but says what it made or used",
      ],
    ] as const) {
      NodeAssert.deepEqual(receiptProblems({ ...done, ...change }), [said]);
    }
  },
);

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
    [{ ...done, "a\u001b[2J\n": 1 }, "a\\u{1b}[2J\\u{a} isn't a field"],
    [{ ...done, attempt: 0 }, "attempt isn't a whole number from 1 to 1000"],
    [{ ...done, planDigest: "https://x" }, "planDigest isn't a sha256 digest"],
    [without, "cacheStatus is missing"],
    [
      { ...done, format: "invincible-fleet/receipt@2" },
      "format isn't one of invincible-fleet/receipt@1",
    ],
  ]) {
    NodeAssert.deepEqual(receiptProblems(receipt), [said]);
  }
  for (const field of Object.keys(done)) {
    const [said, ...more] = receiptProblems({ ...done, [field]: "/home/someone/x" });
    NodeAssert.ok(said?.startsWith(`${field} isn't `), field);
    NodeAssert.deepEqual(more, []);
  }
});
