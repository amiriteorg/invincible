// Run: node --test fork/workflows/record.test.ts
// A run's measurement line, written once (fork/workflows/lib/record.mjs): a step that wrote its line and was stopped
// before the engine kept its result runs again after a restart, and writes no second line.
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import { appendOnce } from "./lib/record.mjs";

const folder = () => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-record-"));
const lineOf = (fields: Record<string, unknown>) => `${JSON.stringify(fields)}\n`;

NodeTest.test("a line whose key is there already isn't written again; another key's is", () => {
  const file = NodePath.join(folder(), "pr-loop.jsonl");
  NodeAssert.equal(
    appendOnce(file, lineOf({ run: "a", status: "ready" }), { field: "run", value: "a" }),
    true,
  );
  NodeAssert.equal(
    appendOnce(file, lineOf({ run: "a", status: "ready" }), { field: "run", value: "a" }),
    false,
  );
  NodeAssert.equal(
    appendOnce(file, lineOf({ run: "b", status: "failed" }), { field: "run", value: "b" }),
    true,
  );
  NodeAssert.deepEqual(
    NodeFS.readFileSync(file, "utf8")
      .trim()
      .split("\n")
      .map((one) => JSON.parse(one).run),
    ["a", "b"],
  );
});

NodeTest.test(
  "the key is the field named: a gate's line by run and step, so one run's two gates both write",
  () => {
    const file = NodePath.join(folder(), "checks-gate.jsonl");
    const gate = (key: string) =>
      appendOnce(file, lineOf({ run: "r", key }), { field: "key", value: key });
    NodeAssert.equal(gate("r/gate/1/"), true);
    NodeAssert.equal(gate("r/gate/2/"), true);
    NodeAssert.equal(gate("r/gate/1/"), false);
    NodeAssert.equal(NodeFS.readFileSync(file, "utf8").trim().split("\n").length, 2);
  },
);

NodeTest.test(
  "a line cut short, or a line before keys, matches nothing, and the line after it reads whole; a file that can't be read throws",
  () => {
    const dir = folder();
    const file = NodePath.join(dir, "checks-gate.jsonl");
    NodeFS.writeFileSync(file, `${lineOf({ run: "r", name: "vp" })}{"run":"r","key":"r/gate/1/`);
    const again = () =>
      appendOnce(file, lineOf({ run: "r", key: "r/gate/1/" }), {
        field: "key",
        value: "r/gate/1/",
      });
    NodeAssert.equal(again(), true);
    const last = NodeFS.readFileSync(file, "utf8").trimEnd().split("\n").at(-1) ?? "";
    NodeAssert.deepEqual(JSON.parse(last), { run: "r", key: "r/gate/1/" });
    NodeAssert.equal(again(), false);
    NodeFS.mkdirSync(NodePath.join(dir, "team.jsonl"));
    NodeAssert.throws(() =>
      appendOnce(NodePath.join(dir, "team.jsonl"), lineOf({ run: "r" }), {
        field: "run",
        value: "r",
      }),
    );
  },
);
