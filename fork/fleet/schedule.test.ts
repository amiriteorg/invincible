// Run: node --test fork/fleet/schedule.test.ts
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import { diffPlans, planDigest, UNBOUND } from "./plan.mjs";
import { schedule } from "./schedule.mjs";

const fixtures = NodePath.join(import.meta.dirname, "fixtures");
const fixture = (name: string) =>
  JSON.parse(NodeFS.readFileSync(NodePath.join(fixtures, name), "utf8"));
const plan = fixture("mesh-plan.json");
const inventory: ReadonlyArray<Record<string, unknown>> = fixture("inventory.json");
const machines = (changes: Record<string, object>) =>
  inventory.map((machine) => ({ ...machine, ...changes[String(machine.id)] }));
const guests = (maxGuests: number) => ({ ...plan, limits: { ...plan.limits, maxGuests } });

const BRIEF = { starts: [{ node: "brief", machine: null, after: [] }], waits: [] };
const CHANGE = { starts: [{ node: "change", machine: "build", after: ["brief"] }], waits: [] };
const CHECK = { node: "check", machine: "build", after: ["change"] };
const DEMO = { node: "demo", machine: "build", after: ["change"] };
const REVIEW = { starts: [{ node: "review", machine: null, after: ["check", "demo"] }], waits: [] };

NodeTest.test("the plan's whole schedule with two places, one and none", () => {
  NodeAssert.deepEqual(schedule(plan, inventory), {
    blocked: [],
    rounds: [BRIEF, CHANGE, { starts: [CHECK, DEMO], waits: [] }, REVIEW],
  });

  const why = "waits for a place in linux-guest: check has the only one";
  const inTurn = [
    BRIEF,
    CHANGE,
    { starts: [CHECK], waits: [{ node: "demo", why }] },
    { starts: [DEMO], waits: [] },
    REVIEW,
  ];
  // One asleep that never had a place takes nothing from "the only one".
  const one = machines({
    build: { places: 1 },
    desk: { pool: "linux-guest", ready: false, reason: "asleep" },
  });
  NodeAssert.deepEqual(schedule(guests(1), one), { blocked: [], rounds: inTurn });
  NodeAssert.deepEqual(schedule(plan, one), {
    blocked: [
      { node: null, why: "the plan asks for 2 guests at once, and linux-guest has 1 place" },
    ],
    rounds: inTurn,
  });

  NodeAssert.deepEqual(schedule(plan, machines({ build: { places: 0 } })), {
    blocked: [
      { node: null, why: "the plan asks for 2 guests at once, and linux-guest has 0 places" },
      { node: "change", why: "no machine in linux-guest has a place" },
      { node: "check", why: "needs change, which can't run" },
      { node: "demo", why: "needs change, which can't run" },
      { node: "review", why: "needs check and demo, which can't run" },
    ],
    rounds: [BRIEF],
  });

  // Each of these has steps that no machine could ever take, and has to end all the same.
  const elsewhere = machines({ build: { pool: "mac" } });
  NodeAssert.deepEqual(schedule(plan, elsewhere).blocked[1], {
    node: "change",
    why: "no machine is in linux-guest",
  });
  const full = machines({
    build: { places: 0 },
    win: { pool: "linux-guest" },
  });
  NodeAssert.deepEqual(schedule(guests(1), full).blocked[0], {
    node: "change",
    why: "no machine in linux-guest can take it: build has no place, win is asleep",
  });
});

NodeTest.test(
  "only guests count as guests, only patches as writers, and every pool's places",
  () => {
    const [brief, change, check] = plan.nodes;
    const alone = (node: object, id: string, more = {}) => ({ ...node, id, needs: [], ...more });
    const nodes = [
      alone(brief, "a"),
      alone(check, "b"),
      alone(change, "c"),
      alone(check, "d", { pool: "mac" }),
    ];
    NodeAssert.deepEqual(schedule({ ...guests(3), nodes }, inventory), {
      blocked: [],
      rounds: [
        {
          starts: [
            { node: "a", machine: null, after: [] },
            { node: "b", machine: "build", after: [] },
            { node: "c", machine: "build", after: [] },
            { node: "d", machine: "mini", after: [] },
          ],
          waits: [],
        },
      ],
    });
    NodeAssert.deepEqual(schedule({ ...guests(16), nodes: [brief] }, inventory).blocked, []);
    const both = machines({ win: { pool: "linux-guest", ready: true, reason: null } });
    NodeAssert.deepEqual(schedule(plan, both.toReversed()), schedule(plan, both));
  },
);

NodeTest.test(
  "one guest in place of two puts the check and the demo in turn, and leaves the patch",
  () => {
    const [before, after] = [schedule(plan, inventory), schedule(guests(1), inventory)];
    NodeAssert.deepEqual(after.rounds.slice(0, 2), before.rounds.slice(0, 2));
    NodeAssert.deepEqual(after.rounds.slice(2), [
      {
        starts: [CHECK],
        waits: [{ node: "demo", why: "waits for a guest: maxGuests is 1, and check has started" }],
      },
      { starts: [DEMO], waits: [] },
      REVIEW,
    ]);
    NodeAssert.deepEqual(diffPlans(plan, guests(1)).changed, [
      { part: "limits", field: "maxGuests", was: 2, now: 1 },
    ]);
  },
);

NodeTest.test(
  "a plan for more guests than its pool has is blocked, naming what the pool has",
  () => {
    NodeAssert.deepEqual(schedule(guests(8), inventory).blocked, [
      { node: null, why: "the plan asks for 8 guests at once, and linux-guest has 2 places" },
    ]);
  },
);

NodeTest.test(
  "a machine that isn't ready takes nothing, though its pool still has its places",
  () => {
    const draining = { ready: false, reason: "draining" };
    const none = schedule(plan, machines({ build: draining }));
    NodeAssert.deepEqual(none.rounds, [BRIEF]);
    NodeAssert.deepEqual(none.blocked[0], {
      node: "change",
      why: "no machine in linux-guest can take it: build is draining",
    });

    const half = machines({
      build: { places: 1, ...draining },
      win: { pool: "linux-guest", ready: true, reason: null },
    });
    const { blocked, rounds } = schedule(plan, half);
    NodeAssert.deepEqual(blocked, []);
    NodeAssert.deepEqual(rounds[2], {
      starts: [{ ...CHECK, machine: "win" }],
      waits: [
        {
          node: "demo",
          why: "waits for a place in linux-guest: check has every one that is ready",
        },
      ],
    });
    NodeAssert.deepEqual(schedule(plan, half.toReversed()), { blocked, rounds });
  },
);

NodeTest.test("no more patches run at once than may write, whatever places are free", () => {
  const [brief, change] = plan.nodes;
  const two = { ...plan, nodes: [brief, change, { ...change, id: "change-2" }] };
  NodeAssert.deepEqual(schedule(two, inventory).rounds.slice(1), [
    {
      ...CHANGE,
      waits: [{ node: "change-2", why: "waits to write: maxWriters is 1, and change has started" }],
    },
    { starts: [{ node: "change-2", machine: "build", after: ["brief"] }], waits: [] },
  ]);
});

NodeTest.test("an inventory that doesn't add up is refused, not scheduled on", () => {
  for (const [change, said] of [
    [{ places: undefined }, "inventory[0].places isn't a whole number from 0 to 64"],
    [{ id: "a b" }, "inventory[0].id isn't an id of letters, digits, - and _"],
    [{ pool: null }, "inventory[0].pool isn't an id of letters, digits, - and _"],
    [{ ready: "yes" }, "inventory[0].ready isn't one of true, false"],
    ...["asleep, win is asleep", "\u3164", "x".repeat(41), "a  b", "a\nb"].map(
      (reason) =>
        [
          { ready: false, reason },
          "inventory[0].reason isn't a reason of a few plain words",
        ] as const,
    ),
    [{ id: "mini" }, "machine mini is there twice"],
    [{ ready: false }, "machine build isn't ready, but gives no reason"],
    [{ reason: "draining" }, "machine build is ready, but gives a reason"],
  ] as const) {
    NodeAssert.throws(() => schedule(plan, machines({ build: change })), { message: said });
  }
});

const PLAN = `Plan mesh-brush-04, a preview: job 4 of ai-mesh-cleanup, from amiriteorg/openclone at d06f8c4f8753c083ae757ef0c037743563143b6b
At most 1 writer and 2 guests at once, 45 minutes and 0 cents.

Its 5 steps:
  brief (brief)
  change (patch) in linux-guest, after brief
  check (verify) in linux-guest, after change
  demo (preview) in linux-guest, after change, kept for 20 minutes
  review (review), after check and demo
`;
const END = `
A round starts only if the one before it went well, and nothing here says it will.
Digest ${planDigest(plan, UNBOUND)}
It is bound to no target, work package, policy, machine or toolchain yet.
`;

NodeTest.test("the preview prints all of a plan, its schedule and what an edit did", (t) => {
  const folder = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "fleet-preview-"));
  t.after(() => NodeFS.rmSync(folder, { recursive: true, force: true }));
  const file = (name: string, value: unknown) => {
    const path = NodePath.join(folder, name);
    NodeFS.writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value));
    return path;
  };
  const run = (...args: ReadonlyArray<string>) => {
    const { status, stdout, stderr } = NodeChildProcess.spawnSync(
      process.execPath,
      [NodePath.join(import.meta.dirname, "preview.mjs"), ...args],
      { encoding: "utf8" },
    );
    return { status, stdout, stderr };
  };
  const mesh = NodePath.join(fixtures, "mesh-plan.json");
  const all = NodePath.join(fixtures, "inventory.json");

  NodeAssert.deepEqual(run(mesh, all, "--was", mesh), {
    status: 0,
    stderr: "",
    stdout: `${PLAN}
Round 1
  brief needs no guest

Round 2
  change on build

Round 3
  check on build
  demo on build

Round 4
  review needs no guest
${END}
Nothing changed since the plan before.
An approval of the plan before holds for this one, until it runs out or what it is bound to changes.
`,
  });

  // Blocked, it still says all of the plan: the digest is as good once the machine is awake.
  const asleep = file("asleep.json", machines({ build: { ready: false, reason: "asleep" } }));
  NodeAssert.deepEqual(run(mesh, asleep), {
    status: 1,
    stderr: "",
    stdout: `${PLAN}
Blocked, so none of it can be started:
  change can't run: no machine in linux-guest can take it: build is asleep
  check can't run: needs change, which can't run
  demo can't run: needs change, which can't run
  review can't run: needs check and demo, which can't run

How far it could go:

Round 1
  brief needs no guest
${END}`,
  });

  const [brief, change, check, demo] = plan.nodes;
  const edit = {
    ...plan,
    mode: "fixture",
    limits: { maxWriters: 1, maxGuests: 1, maxMinutes: 45, maxPaidCents: 250 },
    nodes: [{ ...brief, id: "nothing" }, { ...change, needs: [] }, check, demo],
  };
  const edited = run(file("edit.json", edit), all, "--was", mesh);
  NodeAssert.equal(edited.status, 0);
  NodeAssert.ok(edited.stdout.startsWith("Plan mesh-brush-04, a fixture: "));
  NodeAssert.ok(
    edited.stdout.includes("\nAt most 1 writer and 1 guest at once, 45 minutes and 250 cents.\n"),
  );
  NodeAssert.ok(
    edited.stdout.includes("\n  demo waits for a guest: maxGuests is 1, and check has"),
  );
  NodeAssert.ok(edited.stdout.includes(`\nDigest ${planDigest(edit, UNBOUND)}\n`));
  NodeAssert.ok(
    edited.stdout.endsWith(`
Changed since the plan before:
  node nothing was added
  node brief was removed
  node review was removed
  plan: mode went from preview to fixture
  limits: maxGuests went from 2 to 1
  limits: maxPaidCents went from 0 to 250
  node change: needs went from brief to (nothing)
An approval of the plan before doesn't hold for this one.
`),
  );

  NodeAssert.deepEqual(run(file("bad.json", { ...plan, version: 2 }), all), {
    status: 1,
    stdout: "",
    stderr:
      "The plan is refused:\n  plan.version isn't one of 1\nIt has no digest, so there is nothing to approve.\n",
  });

  const text = NodeFS.readFileSync(all, "utf8");
  const twice = file("twice.json", text.replace('"ready": true', '"ready": false, "ready": true'));
  for (const [args, said] of [
    [[mesh], "say node fork/fleet/preview.mjs <plan> <inventory> [--was <plan>]"],
    [[mesh, all, all], "say node fork/fleet/preview.mjs <plan> <inventory> [--was <plan>]"],
    [[mesh, twice], "the inventory is wrong: line 2: ready is written twice"],
    [[mesh, file("big.json", `[${" ".repeat(65_535)}]`)], "the inventory is over 64 KiB"],
    [
      [mesh, all, "--was", file("old.json", "[]")],
      "the plan before is wrong: plan isn't an object",
    ],
  ] as const) {
    NodeAssert.deepEqual(run(...args), { status: 2, stdout: "", stderr: `${said}\n` });
  }
  for (const args of [
    [NodePath.join(folder, "gone.json"), all],
    [mesh, folder],
    [mesh, file("cut.json", "[")],
    [mesh, all, "--gone"],
  ]) {
    const { status, stdout, stderr } = run(...args);
    NodeAssert.deepEqual([status, stdout, stderr.split("\n").length], [2, "", 2]);
  }
});
