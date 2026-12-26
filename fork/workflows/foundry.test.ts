// Run: node --test fork/workflows/foundry.test.ts
// Who may take a role in a contest (fork/workflows/lib/foundry.mjs): only a listed model that is there, can be paid for and
// can be held to the role, always the same one, told only its own candidate's part, and no longer than its run.
import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";

import {
  assign,
  briefOf,
  HOLDS,
  NEEDS,
  profilesProblems,
  provenanceOf,
  retire,
  ROLES,
} from "./lib/foundry.mjs";

const profile = (id: string, over = {}) => ({
  id,
  roles: ["planner", "implementer", "critic"],
  model: { instanceId: `${id}-agent`, model: "small" },
  most: 100,
  ...over,
});
// A made-up agent that is held to everything: none on a server is yet.
const HELD = {
  stand_in: {
    apart: { machine: "apart" },
    forgets: { memory: false },
    reads: { runtimeMode: "approval-required" },
    checkout: { runtimeMode: "auto-accept-edits" },
  },
};
const agent = (over = {}) => ({ driver: "stand_in", models: ["small", "large"], ...over });
const AGENTS = { "ant-agent": agent(), "bee-agent": agent(), "cat-agent": agent() };
const ask = (over = {}) => ({
  runId: "run-1",
  slot: "A",
  role: "planner",
  profiles: [profile("cat"), profile("ant"), profile("bee")],
  agents: AGENTS,
  left: 500,
  at: 1000,
  minutes: 10,
  holds: HELD,
  ...over,
});
const given = (over = {}) => {
  const { assignment, refused } = assign(ask(over));
  NodeAssert.equal(refused, null);
  return assignment;
};
const part = (name: string, slot: string | null = null, value = `the ${name}`) => ({
  name,
  slot,
  value,
});
const PLANNERS = [part("task"), part("examples"), part("limits")];

NodeTest.test("the same model takes a role, whatever order the list is in", () => {
  NodeAssert.equal(given().profile, "ant");
  NodeAssert.deepEqual(given({ profiles: ask().profiles.toReversed() }), given());
  NodeAssert.equal(given({ wanted: "cat" }).profile, "cat");
  NodeAssert.equal(given({ wanted: "cat" }).fallback, null);
});

NodeTest.test("no agent of a server is held to a role yet, so none is given one", () => {
  for (const role of Object.keys(ROLES)) {
    for (const driver of ["claudeAgent", "codex", "acpRegistry", "toString"]) {
      const { assignment, refused } = assign(
        ask({
          role,
          holds: HOLDS,
          profiles: [profile("ant")],
          agents: { "ant-agent": agent({ driver }) },
        }),
      );
      NodeAssert.equal(assignment, null);
      NodeAssert.equal(refused, `nobody can be the ${role}; ant: not_held:apart`);
    }
  }
});

NodeTest.test("a role goes to nobody when one of its needs isn't held", () => {
  for (const [role, { needs }] of Object.entries(ROLES)) {
    for (const need of needs) {
      NodeAssert.ok(Object.hasOwn(NEEDS, need));
      const { [need as keyof typeof HELD.stand_in]: _, ...rest } = HELD.stand_in;
      const { refused } = assign(
        ask({ role, holds: { stand_in: rest }, profiles: [profile("ant")] }),
      );
      NodeAssert.equal(refused, `nobody can be the ${role}; ant: not_held:${need}`);
    }
  }
  // Two needs that ask for the same option differently: only one of them would hold.
  const torn = { stand_in: { ...HELD.stand_in, forgets: { machine: "shared" } } };
  NodeAssert.match(assign(ask({ holds: torn })).refused, /ant: not_held:forgets/u);
});

NodeTest.test(
  "an assignment says how the agent is launched, and the owner's list stays apart from it",
  () => {
    const profiles = [
      profile("ant", {
        model: { ...profile("ant").model, options: [{ id: "effort", value: "low" }] },
      }),
    ];
    const before = structuredClone(profiles);
    const assignment = given({ profiles });
    NodeAssert.deepEqual(assignment.launch, {
      machine: "apart",
      memory: false,
      runtimeMode: "approval-required",
    });
    assignment.model.options[0].value = "high";
    assignment.launch.machine = "shared";
    NodeAssert.deepEqual(profiles, before);
    NodeAssert.equal(HELD.stand_in.apart.machine, "apart");
    NodeAssert.notEqual(given({ role: "implementer" }).policyDigest, given().policyDigest);
  },
);

NodeTest.test(
  "the evaluator, and anything else that isn't a model's role, goes to no model",
  () => {
    for (const role of ["evaluator", "judge", "toString"]) {
      NodeAssert.equal(assign(ask({ role })).refused, `${role} isn't a role a model can take`);
    }
    NodeAssert.match(
      profilesProblems([profile("ant", { roles: ["evaluator"] })]).join(),
      /isn't one of planner, implementer, critic/u,
    );
  },
);

NodeTest.test(
  "a model that is gone, too dear or not for the role is passed over, with the reason",
  () => {
    const reasons = (over: object) => assign(ask({ profiles: [profile("ant")], ...over })).refused;
    NodeAssert.match(reasons({ agents: {} }), /ant: agent_missing$/u);
    NodeAssert.match(
      reasons({ agents: { "ant-agent": agent({ models: ["large"] }) } }),
      /model_missing$/u,
    );
    NodeAssert.match(reasons({ left: 99 }), /over_budget$/u);
    NodeAssert.match(
      reasons({ profiles: [profile("ant", { roles: ["critic"] })] }),
      /role_not_allowed$/u,
    );
    NodeAssert.equal(given({ left: 100 }).profile, "ant");
    // A budget nobody can read isn't an endless one.
    for (const left of [null, undefined, Number.NaN, Infinity]) {
      NodeAssert.equal(reasons({ left }), "what is left of the budget isn't known");
    }
  },
);

NodeTest.test(
  "another model takes the place of the one asked for only when that is allowed, and it shows",
  () => {
    const gone = { ...AGENTS, "bee-agent": agent({ models: [] }) };
    NodeAssert.equal(
      assign(ask({ wanted: "bee", agents: gone })).refused,
      "nobody can be the planner; bee: model_missing",
    );
    const assignment = given({ wanted: "bee", agents: gone, fallback: true });
    NodeAssert.equal(assignment.profile, "ant");
    NodeAssert.deepEqual(assignment.fallback, { profile: "bee", why: "model_missing" });
    // One that was never on the list is a mistake in the request, not a model that is away.
    NodeAssert.equal(
      assign(ask({ wanted: "dog", fallback: true })).refused,
      "dog isn't on the list",
    );
  },
);

NodeTest.test("a list with a mistake in it gives nobody a role", () => {
  NodeAssert.deepEqual(profilesProblems([profile("ant"), profile("ant")]), [
    "profiles has ant twice",
  ]);
  for (const over of [
    { most: -1 },
    { most: undefined },
    { prompt: "x" },
    { model: { model: "small" } },
  ]) {
    NodeAssert.notDeepEqual(profilesProblems([profile("ant", over)]), []);
    NodeAssert.equal(
      assign(ask({ profiles: [profile("bee"), profile("ant", over)] })).assignment,
      null,
    );
  }
});

NodeTest.test(
  "a candidate's agent is told nothing of the other's, and nothing its role isn't given",
  () => {
    const critic = given({ role: "critic" });
    const own = [part("task"), part("patch", "A", "~~~~\nmine\n"), part("checks")];
    const brief = briefOf(critic, own, 2000);
    NodeAssert.ok(brief.startsWith(ROLES.critic.told));
    NodeAssert.match(brief, /~~~~~patch\n~~~~\nmine\n~~~~~/u);
    NodeAssert.throws(
      () => briefOf(critic, [part("task"), part("patch", "B"), part("checks")], 2000),
      /patch is candidate B's, and A may not see it/u,
    );
    NodeAssert.throws(
      () => briefOf(critic, [...own, part("answers")], 2000),
      /the critic isn't given answers/u,
    );
    NodeAssert.throws(() => briefOf(critic, own.slice(1), 2000), /needs one task, not 0/u);
    NodeAssert.throws(
      () => briefOf(critic, [...own, part("task")], 2000),
      /needs one task, not 2/u,
    );
  },
);

NodeTest.test("an assignment ends with its time or its run, once", () => {
  const assignment = given();
  NodeAssert.ok(briefOf(assignment, PLANNERS, assignment.until - 1));
  NodeAssert.throws(() => briefOf(assignment, PLANNERS, assignment.until), /has expired/u);
  // A time nobody can read isn't an endless one.
  for (const unread of [null, undefined, Number.NaN, Infinity]) {
    NodeAssert.throws(() => briefOf(assignment, PLANNERS, unread), /has expired/u);
    for (const over of [{ at: unread }, { minutes: unread }]) {
      NodeAssert.equal(assign(ask(over)).refused, "when the role would end isn't known");
    }
  }
  for (const how of ["completed", "cancelled", "timed_out", "failed"]) {
    const [ended] = retire([assignment], how, 2000);
    NodeAssert.deepEqual(ended.retired, { how, at: 2000 });
    NodeAssert.throws(() => briefOf(ended, PLANNERS, 1500), /is retired/u);
    NodeAssert.deepEqual(retire([ended], "failed", 3000), [ended]);
  }
  NodeAssert.equal(assignment.retired, null);
  NodeAssert.throws(() => retire([assignment], "running", 2000), /isn't how a run ends/u);
});

NodeTest.test("a report names the model and the rules, and not the owner's agent", () => {
  const shown = provenanceOf(given());
  NodeAssert.equal(shown.model, "small");
  NodeAssert.doesNotMatch(JSON.stringify(shown), /ant-agent|approval-required|run-1/u);
});
