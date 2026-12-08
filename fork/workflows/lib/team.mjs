// The team workflow's own logic (TEAM.md), apart from its workflows so node --test reaches it
// (fork/workflows/team.test.ts): its bounds, the plan's checks, the scopes, the routing, the spend and the pull
// request's body.
import { fenced } from "./checks.mjs";

const whole = (value, fallback, low, high) =>
  Math.min(high, Math.max(low, Math.floor(Number.isFinite(value) ? value : fallback)));
const aboveZero = (value) => (Number.isFinite(value) && value > 0 ? value : undefined);

/** maxParts 2 to 5 (4), rounds 1 to 5 (3), and the budget's numbers, each kept only when above 0. */
export function teamBounds(payload) {
  return {
    maxParts: whole(payload.maxParts, 4, 2, 5),
    rounds: whole(payload.rounds, 3, 1, 5),
    budget: {
      totalUsd: aboveZero(payload.budget?.totalUsd),
      partUsd: aboveZero(payload.budget?.partUsd),
    },
  };
}

/** Whether `file`, a path from the repository's root, is in `scope`: a file it names, or one under a folder it names. */
export function inScope(file, scope) {
  return scope.some((entry) => (entry.endsWith("/") ? file.startsWith(entry) : file === entry));
}

/** The files a part changed outside its scope. */
export function outOfScope(changed, scope) {
  return changed.filter((file) => !inScope(file, scope));
}

// A path from the repository's root: no empty, `.` or `..` segment, and a trailing slash only for a folder.
const rooted = (entry) => {
  const segments = entry.split("/");
  if (entry.endsWith("/")) segments.pop();
  return segments.length > 0 && segments.every((one) => one !== "" && one !== "." && one !== "..");
};

const ownerName = (owner) => (owner === "scaffold" ? "the scaffold" : `\`${owner}\``);

/**
 * The plan's mechanical checks (TEAM.md, "1. Plan"), against `files`, the base's tree: why the plan can't be run as it
 * is, nothing when it can. The parts' scopes share no file, the base's or a new one, and no folder lies in another's.
 */
export function planProblems(plan, { maxParts, files }) {
  const problems = [];
  const { parts, contracts } = plan;
  const base = new Set(files);
  if (parts.length < 2 || parts.length > maxParts) {
    problems.push(
      `it has ${parts.length} part${parts.length === 1 ? "" : "s"}; a split has 2 to ${maxParts}`,
    );
  }
  const ids = new Set();
  for (const part of parts) {
    if (ids.has(part.id)) problems.push(`\`${part.id}\` names more than one part`);
    ids.add(part.id);
    if (part.id === "scaffold" || part.id === "integration") {
      problems.push(`\`${part.id}\` is the ${part.id}'s name; a part needs another`);
    }
    if (part.scope.length === 0) problems.push(`\`${part.id}\` has no scope`);
    for (const entry of part.scope) {
      if (!rooted(entry)) problems.push(`\`${entry}\` isn't a path from the repository's root`);
      else if (!entry.endsWith("/") && files.some((file) => file.startsWith(`${entry}/`))) {
        problems.push(`\`${entry}\` is a folder of the base: write \`${entry}/\``);
      }
    }
    if ((part.acceptance ?? []).length === 0)
      problems.push(`\`${part.id}\` has no acceptance criterion`);
    if ((part.tests?.files ?? []).length === 0) problems.push(`\`${part.id}\` has no test`);
  }
  for (const [i, a] of parts.entries()) {
    for (const b of parts.slice(i + 1)) {
      const named = (part) =>
        part.scope.filter((entry) => !entry.endsWith("/") && !base.has(entry));
      const shared = [
        ...files.filter((file) => inScope(file, a.scope) && inScope(file, b.scope)),
        ...named(a).filter((file) => inScope(file, b.scope)),
        ...named(b).filter((file) => inScope(file, a.scope) && !named(a).includes(file)),
      ];
      if (shared.length > 0) {
        const more = shared.length > 1 ? ` and ${shared.length - 1} more` : "";
        problems.push(`\`${a.id}\` and \`${b.id}\` both take ${shared[0]}${more}`);
      }
      for (const left of a.scope.filter((entry) => entry.endsWith("/"))) {
        for (const right of b.scope.filter((entry) => entry.endsWith("/"))) {
          if (left.startsWith(right) || right.startsWith(left)) {
            problems.push(`\`${a.id}\` and \`${b.id}\`'s folders nest: ${left} and ${right}`);
          }
        }
      }
    }
  }
  const names = new Set();
  for (const contract of contracts) {
    if (names.has(contract.name))
      problems.push(`\`${contract.name}\` names more than one contract`);
    names.add(contract.name);
    const owner = contract.owner;
    if (owner !== "scaffold" && !ids.has(owner)) {
      problems.push(
        `\`${contract.name}\`'s owner, \`${owner}\`, is neither the scaffold nor a part`,
      );
      continue;
    }
    const owning = parts.find((part) => part.id === owner);
    if (owning !== undefined && !owning.provides.includes(contract.name)) {
      problems.push(`\`${contract.name}\` is owned by \`${owner}\`, which doesn't provide it`);
    }
    for (const part of parts) {
      if (part.id !== owner && part.provides.includes(contract.name)) {
        problems.push(
          `\`${part.id}\` provides \`${contract.name}\`, which ${ownerName(owner)} owns`,
        );
      }
    }
    if (!parts.some((part) => part.id !== owner && part.uses.includes(contract.name))) {
      problems.push(`no part uses \`${contract.name}\` but its owner`);
    }
  }
  for (const part of parts) {
    for (const [verb, listed] of [
      ["uses", part.uses],
      ["provides", part.provides],
    ]) {
      for (const name of listed.filter((one) => !names.has(one))) {
        problems.push(`\`${part.id}\` ${verb} \`${name}\`, which isn't a contract`);
      }
    }
  }
  return problems;
}

/**
 * The integrator's routing by owner: a part's id, or `integration` for a failure across parts. An owner the plan
 * doesn't have goes to the integration, so no failure is dropped.
 */
export function byOwner(failures, plan) {
  const ids = new Set(plan.parts.map((part) => part.id));
  // No inherited names: a part may be called `constructor`.
  const owned = Object.create(null);
  for (const failure of failures) {
    const owner = ids.has(failure.owner) ? failure.owner : "integration";
    (owned[owner] ??= []).push(failure);
  }
  return owned;
}

/** What some threads' usage cost: the sum of what could be priced, and whether any of it couldn't. */
export function spentOf(usages) {
  return {
    pricedUsd: usages.reduce((sum, usage) => sum + usage.pricedUsd, 0),
    unpriced: usages.some((usage) => usage.costUsd === null),
  };
}

/**
 * The budget a turn would start past, the run's before the part's, or null. Spend binds on what could be priced:
 * unpriced tokens count for nothing (TEAM.md, "Limits").
 */
export function budgetReached(budget, { total, part }) {
  if (budget.totalUsd !== undefined && total.pricedUsd >= budget.totalUsd) {
    return { budget: "run", spentUsd: total.pricedUsd, budgetUsd: budget.totalUsd };
  }
  if (part !== undefined && budget.partUsd !== undefined && part.pricedUsd >= budget.partUsd) {
    return { budget: "part", spentUsd: part.pricedUsd, budgetUsd: budget.partUsd };
  }
  return null;
}

const dollars = (usd) => (usd > 0 && usd < 0.01 ? "under $0.01" : `$${usd.toFixed(2)}`);

/** A cost as people read it: in dollars when all of it is priced, and never as $0 when some of it isn't. */
export function costLabel(spent) {
  if (!spent.unpriced) return dollars(spent.pricedUsd);
  return spent.pricedUsd > 0 ? `${dollars(spent.pricedUsd)} priced, the rest unpriced` : "unpriced";
}

// Words in inline code, which no backtick in them can close, on one line: GitHub links no mention in code.
const code = (text) => {
  const line = String(text).replace(/\s+/gu, " ");
  const longest = Math.max(0, ...[...line.matchAll(/`+/gu)].map((match) => match[0].length));
  const ticks = "`".repeat(longest + 1);
  return longest > 0 ? `${ticks} ${line} ${ticks}` : `${ticks}${line}${ticks}`;
};
const agentName = (agent) => `${code(agent.instanceId)} ${code(agent.model)}`;
const indented = (text) =>
  text
    .split("\n")
    .map((line) => (line === "" ? line : `  ${line}`))
    .join("\n");
// An agent's words as data: in a fence, where GitHub shows no image and links no mention.
const quoted = (label, text) => (text?.trim() ? fenced(label, text.trim()) : null);

/**
 * The pull request's body, from the run's record (TEAM.md, "7. Deliver"): the task; each part with its scope, state,
 * rounds, cost and agent, a failed first attempt beside its retry; the contracts; the merges and the wiring; the checks
 * round by round; the review's findings; the total cost. What agents wrote is fenced, the rest names things in code.
 */
export function prBody(record) {
  const out = [record.task.trim(), ""];
  if (!record.plan.split) out.push(`Not split: ${code(record.plan.reason)}.`, "");
  const titles = new Map(record.plan.parts.map((part) => [part.id, part]));
  if (record.parts.length > 0) {
    out.push("## Parts", "");
    for (const part of record.parts) {
      const planned = titles.get(part.id);
      const rounds = `${part.rounds} round${part.rounds === 1 ? "" : "s"}`;
      out.push(
        `- **${code(part.id)}** ${code(planned?.title ?? part.id)}: ${part.state}, ${rounds}, ${costLabel(part.cost)}, by ${agentName(part.agent)}.`,
      );
      if (planned !== undefined) out.push(`  - Scope: ${planned.scope.map(code).join(", ")}`);
      if (part.retried !== undefined) {
        out.push(
          `  - Its first attempt, ${agentName(part.retried.agent)}, ended ${part.retried.state}: ${costLabel(part.retried.cost)}.`,
        );
      }
      const notes = quoted("notes", part.notes?.summary);
      if (notes !== null) out.push("", indented(notes));
    }
    out.push("");
  }
  if (record.plan.contracts.length > 0) {
    out.push("## Contracts", "");
    for (const contract of record.plan.contracts) {
      out.push(
        `- ${code(contract.name)} (${code(contract.kind)}), owned by ${contract.owner === "scaffold" ? "the scaffold" : code(contract.owner)}: ${contract.files.map(code).join(", ")}`,
      );
      const shape = quoted("shape", contract.shape);
      if (shape !== null) out.push("", indented(shape));
    }
    out.push("");
  }
  const wiring = quoted("wiring", record.wiring);
  if (record.merges.length > 0 || wiring !== null) {
    out.push("## Integration", "");
    for (const merge of record.merges) {
      out.push(
        merge.conflicted.length === 0
          ? `- ${code(merge.part)} merged cleanly.`
          : `- ${code(merge.part)} conflicted in ${merge.conflicted.map(code).join(", ")}, ${merge.resolved ? "resolved" : "not resolved"}.`,
      );
    }
    if (wiring !== null) out.push("", wiring);
    out.push("");
  }
  out.push("## Checks", "");
  for (const [i, check] of record.checks.entries()) {
    const reason = check.verdict.reason ? ` (${check.verdict.reason})` : "";
    const routed = Object.entries(check.routed).map(
      ([owner, count]) => `${owner === "integration" ? "the integration" : code(owner)} ${count}`,
    );
    const to = routed.length > 0 ? `; routed to ${routed.join(", ")}` : "";
    out.push(`- Round ${i + 1}: ${check.verdict.status}${reason}${to}.`);
  }
  out.push("");
  const findings = quoted("findings", record.review);
  if (findings !== null) out.push("## Review", "", findings, "");
  out.push(`**Cost:** ${costLabel(record.cost)}.`);
  return `${out.join("\n")}\n`;
}
