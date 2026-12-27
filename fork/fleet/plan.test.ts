// Run: node --test fork/fleet/plan.test.ts
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeTest from "node:test";

import {
  approvalProblems,
  diffPlans,
  LIMITS,
  normalPlan,
  planDigest,
  readPlan,
  UNBOUND,
} from "./plan.mjs";

const mesh = NodeFS.readFileSync(new URL("fixtures/mesh-plan.json", import.meta.url), "utf8");
const plan = JSON.parse(mesh);
const [brief, change, check, demo, review] = plan.nodes;
const bound = {
  targetRepository: "example/mesh-tool",
  targetSha: "1".repeat(40),
  workDigest: `sha256:${"a".repeat(64)}`,
  policy: "fleet-v1",
  machines: ["build", "mini"],
  toolchainDigest: null,
};
const problemsOf = (value: unknown) => readPlan(JSON.stringify(value)).problems;
const withNodes = (...nodes: ReadonlyArray<object>) => ({ ...plan, nodes });
const step = (id: string, ...needs: ReadonlyArray<string>) => ({ id, kind: "brief", needs });

/** The same value with every object's keys and every list the other way round. */
const turned = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(turned).toReversed();
  if (value === null || typeof value !== "object") return value;
  const fields = Object.entries(value).map(([key, one]) => [key, turned(one)]);
  return Object.fromEntries(fields.toReversed());
};

NodeTest.test("the same plan has the same digest however its keys and lists are written", () => {
  const { plan: other, problems } = readPlan(JSON.stringify(turned(plan)));
  NodeAssert.deepEqual(problems, []);
  NodeAssert.notDeepEqual(other, plan);
  NodeAssert.deepEqual(normalPlan(other), normalPlan(plan));
  NodeAssert.equal(planDigest(other, turned(bound)), planDigest(plan, bound));
  // Approvals are kept by it, so another way of making it is another version of a plan.
  NodeAssert.equal(
    planDigest(plan, UNBOUND),
    "sha256:c376a273960405bff04a9c18a039e351ce5dcaec34a4dc569a2de221683a0c4a",
  );
});

NodeTest.test("a normal plan has each node after all it needs, and otherwise by id", () => {
  const written = withNodes(
    step("d", "c", "b"),
    step("c"),
    step("b", "z"),
    step("z"),
    step("a", "c"),
  );
  NodeAssert.deepEqual(normalPlan(written), {
    ...plan,
    nodes: [step("c"), step("a", "c"), step("z"), step("b", "z"), step("d", "b", "c")],
  });
});

NodeTest.test(
  "a plan with anything missing, added or out of bounds is refused, naming the node",
  () => {
    const { pool: _, ...poolless } = check;
    for (const [value, said] of [
      [[], "plan isn't an object"],
      [{ ...plan, version: 2 }, "plan.version isn't one of 1"],
      [{ ...plan, mode: "run" }, "plan.mode isn't one of preview, fixture"],
      [{ ...plan, layout: {} }, "plan.layout isn't a field"],
      [{ ...plan, "a\u001b[2J\nb": 1 }, "plan.a [2J b isn't a field"],
      [
        { ...plan, source: { ...plan.source, repository: "/home/someone/repo" } },
        "plan.source.repository isn't a repository as owner/name",
      ],
      [
        { ...plan, source: { ...plan.source, revision: "d06f8c4" } },
        "plan.source.revision isn't a full commit id",
      ],
      [
        { ...plan, limits: { ...plan.limits, maxGuests: 17 } },
        "plan.limits.maxGuests isn't a whole number from 1 to 16",
      ],
      [withNodes(), "plan.nodes holds 0, and takes 1 to 32"],
      [withNodes(brief, poolless), "node check: pool is missing"],
      [withNodes({ ...brief, pool: "linux-guest" }), "node brief: pool isn't a field"],
      [withNodes({ ...change, ttlMinutes: 5 }), "node change: ttlMinutes isn't a field"],
      [withNodes({ ...change, run: "make" }), "node change: run isn't a field"],
      [
        withNodes({ ...demo, ttlMinutes: 121 }),
        "node demo: ttlMinutes isn't a whole number from 1 to 120",
      ],
      [
        withNodes({ ...brief, kind: "constructor" }),
        "node brief: kind isn't one of brief, patch, verify, preview, review",
      ],
      [
        withNodes(brief, { ...change, id: "../x" }),
        "node number 2: id isn't an id of letters, digits, - and _",
      ],
      [withNodes(brief, brief), "node brief is there twice"],
      [withNodes(step("a", "a")), "node a needs itself"],
      [withNodes(step("a", "gone")), "node a needs gone, which isn't there"],
      [withNodes(step("a"), step("b", "a", "a")), "node b needs a twice"],
    ]) {
      NodeAssert.deepEqual(problemsOf(value), [said]);
    }
  },
);

NodeTest.test(
  "a key written twice is refused, as a reader could see another plan than the program",
  () => {
    for (const [from, to, said] of [
      [
        '"kind": "patch"',
        '"kind": "brief", "k\\u0069nd": "patch"',
        "node change: kind is written twice",
      ],
      [
        '"maxGuests": 2',
        '"maxGuests": 1, "maxGuests": 2',
        "plan.limits: maxGuests is written twice",
      ],
      ['"version": 1', '"mode": "preview", "version": 1', "plan: mode is written twice"],
    ]) {
      NodeAssert.ok(mesh.includes(from));
      NodeAssert.deepEqual(readPlan(mesh.replace(from, to)), { plan: null, problems: [said] });
    }
  },
);

NodeTest.test(
  "a circle, a plan that is too deep and one that is too big each end with a problem",
  () => {
    const circle = [step("a", "c"), step("b", "a"), step("c", "b")];
    NodeAssert.deepEqual(problemsOf(withNodes(...circle, step("0", "b"))), [
      "nodes need each other in a circle: b needs a needs c needs b",
    ]);

    const deep = `${"[".repeat(30_000)}${"]".repeat(30_000)}`;
    NodeAssert.deepEqual(readPlan(mesh.replace('"version": 1', `"version": ${deep}`)).problems, [
      "plan.version isn't one of 1",
    ]);
    // It isn't JSON either, so a problem of its size alone says that nothing parsed it.
    NodeAssert.deepEqual(readPlan("é".repeat(LIMITS.bytes / 2 + 1)).problems, [
      "the plan is over 64 KiB",
    ]);

    const many = Array.from({ length: 33 }, (_, index) => step(`n${index}`));
    NodeAssert.deepEqual(problemsOf(withNodes(...many)), [
      "plan.nodes holds 33, and takes 1 to 32",
    ]);
    const ids = many.slice(0, 13).map((node) => node.id);
    const wide = many.slice(13, 18).map((node) => ({ ...node, needs: ids }));
    NodeAssert.deepEqual(problemsOf(withNodes(...many.slice(0, 13), ...wide)), [
      "plan.nodes have 65 needs, and take 64 at most",
    ]);
  },
);

NodeTest.test("an approval is for one digest, until it runs out", () => {
  const digest = planDigest(plan, bound);
  const approval = { actor: "owner", digest, expiresAt: 2000 };
  NodeAssert.deepEqual(approvalProblems(approval, { digest, now: 1999 }), []);

  for (const other of [
    { ...bound, targetSha: "2".repeat(40) },
    { ...bound, machines: ["build"] },
    { ...bound, workDigest: null },
  ]) {
    NodeAssert.deepEqual(
      approvalProblems(approval, { digest: planDigest(plan, other), now: 1999 }),
      ["the approval is for another plan"],
    );
  }
  for (const now of [2000, 2001, NaN]) {
    NodeAssert.deepEqual(approvalProblems(approval, { digest, now }), ["the approval has run out"]);
  }
  const { actor: _, ...nobodys } = approval;
  NodeAssert.deepEqual(approvalProblems(nobodys, { digest, now: 1 }), [
    "approval.actor is missing",
  ]);
  NodeAssert.deepEqual(approvalProblems(null, { digest, now: 1 }), ["approval isn't an object"]);
});

NodeTest.test(
  "a digest says all it is bound to, and a machine's load or a layout has no field",
  () => {
    const { targetSha: _, ...without } = bound;
    for (const [value, to, said] of [
      [plan, without, "bound.targetSha is missing"],
      [plan, { ...bound, targetSha: "main" }, "bound.targetSha isn't a full commit id"],
      [plan, { ...bound, load: 0.4 }, "bound.load isn't a field"],
      [plan, { ...bound, machines: ["build", "build"] }, "bound.machines: build is there twice"],
      [{ ...plan, layout: { brief: [0, 0] } }, bound, "plan.layout isn't a field"],
    ]) {
      NodeAssert.throws(() => planDigest(value, to), { message: said });
    }
  },
);

NodeTest.test("an edit is told part by part, and writing it in another order is none", () => {
  const after = {
    ...plan,
    limits: { ...plan.limits, maxGuests: 1 },
    nodes: [
      brief,
      change,
      { ...demo, id: "shown" },
      { ...review, needs: ["shown"] },
      { ...check, pool: "mac" },
    ],
  };
  NodeAssert.deepEqual(diffPlans(plan, after), {
    added: ["node shown"],
    removed: ["node demo"],
    changed: [
      { part: "limits", field: "maxGuests", was: 2, now: 1 },
      { part: "node check", field: "pool", was: "linux-guest", now: "mac" },
      { part: "node review", field: "needs", was: ["check", "demo"], now: ["shown"] },
    ],
    digestChanged: true,
  });
  NodeAssert.deepEqual(diffPlans(plan, turned(plan)), {
    added: [],
    removed: [],
    changed: [],
    digestChanged: false,
  });
});
