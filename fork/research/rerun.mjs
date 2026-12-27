#!/usr/bin/env node
// A finished contest checked again (fork/workflows/RESEARCH.md), with no server and no model:
//   node fork/research/rerun.mjs --manifest RUN/manifest.json --verify-only   its files and versions, launching nothing
//   node fork/research/rerun.mjs --manifest RUN/manifest.json --fresh         measured again, in a new run beside it
//                                                                   (--id ID names that run, so it can be looked for;
//                                                                   --project DIR is a checkout of a project that isn't
//                                                                   made here, of which only the base commit is used)
// It says one line of JSON on stdout, and what went wrong on stderr. It exits 0 for a sound bundle or a decision that
// came out the same, 1 for one that didn't, and 2 where it can't tell: inputs it won't take, or a run that failed.
// A report can come from anyone: the evaluator is this folder's own, and no command, path or code in a report is used.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import {
  close,
  evaluate,
  evaluatorOf,
  measure,
  policyOf,
  prepareAgain,
  SLOTS,
  stage,
  takeAgain,
} from "../workflows/lib/contest.mjs";
import { reportAgain } from "../workflows/lib/demo.mjs";
import { ADAPTERS, FIELDS, openRun } from "../workflows/lib/evidence.mjs";
import { confirm } from "../workflows/lib/rival.mjs";

const SCHEMA = "invincible-research/rerun@1";
const EXITS = { verified: 0, agrees: 0, disagrees: 1, undecided: 2, refused: 2, failed: 2 };

/** What this can't check, as distinct from a check that failed. */
class Refused extends Error {}
const refuse = (why) => {
  throw new Refused(why);
};

/** The run at `path`, with every file it lists as it was saved, and all it was judged by still here. */
function verified(path) {
  if (NodePath.basename(path) !== "manifest.json") refuse(`${path} isn't a run's manifest.json`);
  const from = NodePath.dirname(NodePath.resolve(path));
  let first;
  try {
    first = openRun(from);
  } catch (error) {
    return refuse(error.message);
  }
  const { run, candidates, artifacts } = first;
  const adapter = ADAPTERS[run.adapterVersion];
  if (!NodeFS.existsSync(NodePath.join(import.meta.dirname, adapter.tool))) {
    refuse(`${run.adapterVersion} isn't installed here`);
  }
  if (run.baseCommit !== adapter.base) {
    refuse(`${run.baseCommit} isn't the base commit of ${run.adapterVersion}`);
  }
  if (policyOf(run) === null) refuse("it was judged by a policy that isn't one of ours now");
  for (const { slot, patchDigest } of candidates) {
    const saved = artifacts.find((one) => one.name === `patches/${slot}.patch`);
    if (patchDigest !== (saved?.digest ?? null)) refuse(`${slot}'s patch isn't the one it lists`);
  }
  return { from, first };
}

/** `first` measured again in the new folder `root`, its scratch files in `scratch`. */
async function again({ first, from, root, runId, scratch, signal, drift, checkout }) {
  const evaluator = { tools: import.meta.dirname, adapter: first.run.adapterVersion };
  const project = NodePath.join(scratch, "project");
  const work = NodePath.join(scratch, "work");
  const limits = { timeoutMs: policyOf(first.run).candidateMinutes * 60_000, signal };
  const begun = await prepareAgain(root, { first, runId, project });
  const made = await evaluate(evaluator, { step: "project", project, from: checkout }, limits);
  if (made.failure) throw new Error(`the project can't be made: ${made.failure}`);
  for (const slot of SLOTS) {
    try {
      await takeAgain(root, { first, from, slot, project, ships: made.answer.ships });
    } catch (error) {
      refuse(error.message);
    }
  }
  const { answer, failure } = await stage(root, { evaluator, begun, work, ...limits });
  if (failure) throw new Error(`the contest can't be set up: ${failure}`);

  const { facts } = answer;
  const [was] = first.measurements;
  for (const of of ["hostClass", "toolchain"]) {
    if (was[of] !== facts[of]) drift.push({ of, was: was[of], now: facts[of] });
  }
  const evaluatorDigest = evaluatorOf(facts);
  const same = (one) =>
    one.evaluatorDigest === evaluatorDigest && one.corpusDigest === facts.corpusDigest;
  if (!first.measurements.every(same)) {
    refuse("it was judged by another version of the evaluator, so a new run says nothing of it");
  }
  for (let round = 1; round <= begun.policy.rounds; round++) {
    const { late } = await measure(root, { evaluator, begun, work, round, signal });
    if (late) return close(root, "timed_out");
  }
  return close(root, "completed");
}

/**
 * What checking the run at `path` came to. `fresh` measures it again, as the run `id`; otherwise nothing is launched or
 * written.
 */
export async function rerun(path, { fresh, signal, id = NodeCrypto.randomUUID(), checkout }) {
  const said = {
    schemaVersion: SCHEMA,
    outcome: "refused",
    runId: null,
    rerunId: null,
    evidence: null,
    verdict: null,
    drift: [],
    problems: [],
  };
  let scratch = null;
  try {
    const { from, first } = verified(path);
    said.runId = first.run.runId;
    if (!fresh) return { ...said, outcome: "verified" };
    if ((first.verdict?.winner ?? "inconclusive") === "inconclusive" || !first.measurements[0]) {
      refuse("it came to no decision to check: start a new contest instead");
    }
    if (FIELDS.ID(id, "--id").length > 0) refuse(FIELDS.ID(id, "--id")[0]);
    const runId = id;
    const root = NodePath.join(NodePath.dirname(from), runId);
    NodeFS.mkdirSync(root, { mode: 0o700 });
    Object.assign(said, { rerunId: runId, evidence: root });
    scratch = NodeFS.realpathSync(
      NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "research-rerun-")),
    );
    const { drift } = said;
    const second = await again({ first, from, root, runId, scratch, signal, drift, checkout });
    if (second.verdict === null) throw new Error("it ran out of time");
    const verdict = confirm(first, second);
    reportAgain(root, "checked", { ...first, verdict });
    const outcome =
      verdict.standing === "reproduced"
        ? "agrees"
        : second.verdict.winner === "inconclusive"
          ? "undecided"
          : "disagrees";
    const problems = outcome === "undecided" ? ["the new run came to no decision itself"] : [];
    return { ...said, outcome, verdict, problems };
  } catch (error) {
    // What it had is kept as a run that ended, unless it hadn't begun.
    const problems = [error.message];
    if (said.evidence !== null && NodeFS.existsSync(NodePath.join(said.evidence, "run.json"))) {
      try {
        await close(said.evidence, signal?.aborted ? "cancelled" : "failed");
      } catch (unkept) {
        problems.push(`${said.evidence} has no report: ${unkept.message}`);
      }
    }
    const outcome = error instanceof Refused && !signal?.aborted ? "refused" : "failed";
    return { ...said, outcome, problems };
  } finally {
    if (scratch !== null) NodeFS.rmSync(scratch, { recursive: true, force: true });
  }
}

async function main() {
  const stopping = new AbortController();
  for (const one of ["SIGINT", "SIGTERM"]) process.once(one, () => stopping.abort());
  let values = {};
  try {
    ({ values } = NodeUtil.parseArgs({
      options: {
        manifest: { type: "string" },
        "verify-only": { type: "boolean", default: false },
        fresh: { type: "boolean", default: false },
        id: { type: "string" },
        project: { type: "string" },
      },
    }));
  } catch {
    // Said below, as for any other line it can't take.
  }
  const { manifest, fresh, id, project } = values;
  // From here, as the evaluator reads it from another folder.
  const checkout = project === undefined ? undefined : NodePath.resolve(project);
  const usage =
    "say --manifest RUN/manifest.json, and --verify-only or --fresh [--id ID] [--project DIR]";
  const said =
    manifest === undefined ||
    fresh === values["verify-only"] ||
    ((id ?? project) !== undefined && !fresh)
      ? { schemaVersion: SCHEMA, outcome: "refused", problems: [usage] }
      : await rerun(manifest, { fresh, signal: stopping.signal, id, checkout });
  for (const one of said.problems) console.error(one);
  process.stdout.write(`${JSON.stringify(said)}\n`);
  process.exitCode = EXITS[said.outcome];
}

if (import.meta.main) {
  // Node's own exit for an error nobody caught is 1, which here is a verdict.
  process.on("uncaughtException", (error) => {
    console.error(error);
    process.exit(2);
  });
  await main();
}
