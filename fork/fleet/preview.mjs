// What a plan would do on the machines of an inventory, as text, before anything runs. It reads files and starts nothing.
//
//   node fork/fleet/preview.mjs <plan> <inventory> [--was <plan>]
//
// --was says what changed since that plan, and whether an approval of it would still hold. It exits 1 for a plan that is
// refused or blocked, and 2 when it couldn't look: a file it can't read, or an inventory or an earlier plan that is wrong.
import * as NodeFS from "node:fs";
import * as NodeUtil from "node:util";

import {
  diffPlans,
  LIMITS,
  normalPlan,
  planDigest,
  readPlan,
  readsOtherwise,
  UNBOUND,
} from "./plan.mjs";
import { onOneLine } from "./receipt.mjs";
import { schedule } from "./schedule.mjs";

const counted = (count, what) => `${count} ${what}${count === 1 ? "" : "s"}`;
const spoken = (value) => {
  if (value === null || value.length === 0) return "(nothing)";
  return Array.isArray(value) ? value.join(", ") : String(value);
};

/** All a plan says, so that two plans that ask for different things never look the same. */
function overview({ id, mode, source, limits, nodes }) {
  const { maxWriters, maxGuests, maxMinutes, maxPaidCents } = limits;
  const stepLine = ({ id: step, kind, pool, needs, ttlMinutes }) =>
    [
      `  ${step} (${kind})${pool === undefined ? "" : ` in ${pool}`}`,
      ...(needs.length === 0 ? [] : [`after ${needs.join(" and ")}`]),
      ...(ttlMinutes === undefined ? [] : [`kept for ${counted(ttlMinutes, "minute")}`]),
    ].join(", ");
  return [
    `Plan ${id}, a ${mode}: job ${source.job} of ${source.build}, from ${source.repository} at ${source.revision}`,
    `At most ${counted(maxWriters, "writer")} and ${counted(maxGuests, "guest")} at once, ${counted(maxMinutes, "minute")} and ${counted(maxPaidCents, "cent")}.`,
    "",
    `Its ${counted(nodes.length, "step")}:`,
    ...nodes.map(stepLine),
  ];
}

const scheduleLines = ({ blocked, rounds }) => [
  ...(blocked.length === 0 ? [] : ["", "Blocked, so none of it can be started:"]),
  ...blocked.map(({ node, why }) => `  ${node === null ? "" : `${node} can't run: `}${why}`),
  ...(blocked.length === 0 || rounds.length === 0 ? [] : ["", "How far it could go:"]),
  ...rounds.flatMap(({ starts, waits }, index) => [
    "",
    `Round ${index + 1}`,
    ...starts.map(
      ({ node, machine }) => `  ${node} ${machine === null ? "needs no guest" : `on ${machine}`}`,
    ),
    ...waits.map(({ node, why }) => `  ${node} ${why}`),
  ]),
  "",
  "A round starts only if the one before it went well, and nothing here says it will.",
];

function changeLines(before, after) {
  const { added, removed, changed, digestChanged } = diffPlans(before, after);
  return [
    "",
    digestChanged ? "Changed since the plan before:" : "Nothing changed since the plan before.",
    ...added.map((part) => `  ${part} was added`),
    ...removed.map((part) => `  ${part} was removed`),
    ...changed.map(
      ({ part, field, was, now }) =>
        `  ${part}: ${field} went from ${spoken(was)} to ${spoken(now)}`,
    ),
    digestChanged
      ? "An approval of the plan before doesn't hold for this one."
      : "An approval of the plan before holds for this one, until it runs out or what it is bound to changes.",
  ];
}

/** A file's text, or enough of it to see that it is too big: a device may have no end. */
function read(path) {
  const file = NodeFS.openSync(path);
  try {
    const bytes = Buffer.alloc(LIMITS.bytes + 1);
    let size = 0;
    for (let got = -1; got !== 0 && size < bytes.length; size += got) {
      got = NodeFS.readSync(file, bytes, size, bytes.length - size);
    }
    return bytes.toString("utf8", 0, size);
  } finally {
    NodeFS.closeSync(file);
  }
}

function inventoryIn(json) {
  if (Buffer.byteLength(json) > LIMITS.bytes) {
    throw new Error(`the inventory is over ${LIMITS.bytes / 1024} KiB`);
  }
  let inventory;
  try {
    inventory = JSON.parse(json);
  } catch (error) {
    throw new Error(`the inventory isn't JSON: ${error.message}`, { cause: error });
  }
  const problems = readsOtherwise(json);
  if (problems.length > 0) throw new Error(`the inventory is wrong: ${problems.join("; ")}`);
  return inventory;
}

function main() {
  const { values, positionals } = NodeUtil.parseArgs({
    options: { was: { type: "string" } },
    allowPositionals: true,
  });
  if (positionals.length !== 2) {
    throw new Error("say node fork/fleet/preview.mjs <plan> <inventory> [--was <plan>]");
  }
  const [planFile, inventoryFile] = positionals;
  const { plan, problems } = readPlan(read(planFile));
  if (plan === null) {
    console.error(
      [
        "The plan is refused:",
        ...problems.map((problem) => `  ${problem}`),
        "It has no digest, so there is nothing to approve.",
      ].join("\n"),
    );
    return 1;
  }
  const said = schedule(plan, inventoryIn(read(inventoryFile)));
  const before = values.was === undefined ? null : readPlan(read(values.was));
  if (before?.plan === null)
    throw new Error(`the plan before is wrong: ${before.problems.join("; ")}`);
  console.log(
    [
      ...overview(normalPlan(plan)),
      ...scheduleLines(said),
      `Digest ${planDigest(plan, UNBOUND)}`,
      "It is bound to no target, work package, policy, machine or toolchain yet.",
      ...(before === null ? [] : changeLines(before.plan, plan)),
    ].join("\n"),
  );
  return said.blocked.length === 0 ? 0 : 1;
}

if (import.meta.main) {
  try {
    process.exitCode = main();
  } catch (error) {
    console.error(onOneLine(error.message));
    process.exitCode = 2;
  }
}
