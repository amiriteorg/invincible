// Run: node --test fork/workflows/evidence.test.ts
// A research run's records, its lifecycle and its files on disk (fork/workflows/lib/evidence.mjs, RESEARCH.md).
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import {
  admit,
  advance,
  canonical,
  claim,
  digestBytes,
  digestOf,
  ENDED,
  loadArtifact,
  manifestProblems,
  newRun,
  openRun,
  payloadProblems,
  rerunOf,
  saveArtifact,
  sealRun,
  settle,
  shareable,
  writeOnce,
} from "./lib/evidence.mjs";

const folder = (t: NodeTest.TestContext) => {
  const made = NodeFS.realpathSync(
    NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-evidence-")),
  );
  t.after(() => NodeFS.rmSync(made, { recursive: true, force: true }));
  return made;
};

const git = (cwd: string, ...args: ReadonlyArray<string>) =>
  NodeChildProcess.execFileSync(
    "git",
    ["-c", "user.name=fixture", "-c", "user.email=fixture@invalid", ...args],
    { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  ).trim();

const SHA = "0123456789abcdef0123456789abcdef01234567";
const payload = {
  project: "/fixture",
  baseCommit: SHA,
  task: "Reduce query latency while preserving every ordered result.",
  adapter: "fixture-v1",
  mode: "fixture",
  policy: "pilot-v1",
  seed: 41,
  candidateCount: 2,
};
const admitted = {
  project: "/fixture",
  baseCommit: SHA,
  inputDigest: digestOf(payload),
  policyDigest: digestOf({ rounds: 5 }),
  adapterVersion: "fixture-v1",
  seed: 41,
};
const started = () =>
  newRun({ runId: "run-1", requestKey: "key-1", projectAlias: "fixture", admitted, at: 1000 });
const toEnd = (run: ReturnType<typeof started>, last = "completed") =>
  ["prepared", "running", "verifying", "reporting", last].reduce(
    (at, state, index) => advance(at, state, 2000 + index),
    run,
  );
const verdict = {
  winner: "baseline",
  standing: "final",
  reasons: ["baseline_retained"],
  failedGates: [],
  evidence: [] as Array<string>,
  rerunId: null,
  reviewStatus: "unreviewed",
};
const manifestOf = (run: ReturnType<typeof started>, over = {}) => ({
  schemaVersion: run.schemaVersion,
  synthetic: true,
  run,
  candidates: [],
  measurements: [],
  usage: [],
  verdict,
  artifacts: [],
  ...over,
});

NodeTest.test("a payload is refused for each value out of bounds, unknown or missing", () => {
  NodeAssert.deepEqual(payloadProblems(payload), []);
  const refused: ReadonlyArray<readonly [object, RegExp]> = [
    [{ ...payload, command: "rm -rf /" }, /command isn't a field/u],
    [{ ...payload, project: "relative/path" }, /project isn't an absolute path/u],
    [{ ...payload, project: "/a/../b" }, /project isn't an absolute path/u],
    [{ ...payload, baseCommit: "main" }, /baseCommit isn't a full commit id/u],
    [{ ...payload, baseCommit: "--upload-pack=x" }, /baseCommit isn't a full commit id/u],
    [{ ...payload, task: " " }, /task isn't text/u],
    [{ ...payload, adapter: "constructor" }, /adapter isn't one of fixture-v1/u],
    [{ ...payload, policy: "__proto__" }, /policy isn't one of pilot-v1/u],
    [{ ...payload, mode: "metered" }, /mode isn't one of fixture/u],
    [{ ...payload, seed: 1.5 }, /seed isn't a whole number/u],
    [{ ...payload, seed: -1 }, /seed isn't a whole number/u],
    [{ ...payload, candidateCount: 3 }, /candidateCount isn't a whole number from 2 to 2/u],
  ];
  for (const [one, why] of refused) NodeAssert.match(payloadProblems(one).join("\n"), why);
  const { seed: _, ...without } = payload;
  NodeAssert.match(payloadProblems(without).join(), /seed is missing/u);
  for (const one of [null, [], "x"])
    NodeAssert.match(payloadProblems(one).join(), /isn't an object/u);
});

NodeTest.test(
  "a run is admitted only for a repository under a configured root, at a commit that repository holds",
  async (t) => {
    const root = folder(t);
    const project = NodePath.join(root, "project");
    NodeFS.mkdirSync(NodePath.join(project, "inner"), { recursive: true });
    git(project, "init", "--quiet");
    git(project, "commit", "--quiet", "--allow-empty", "-m", "base");
    const baseCommit = git(project, "rev-parse", "HEAD");
    git(project, "tag", "-a", "v1", "-m", "v1");
    const ask = { ...payload, project, baseCommit };

    const taken = await admit(ask, { roots: [root] });
    NodeAssert.equal(taken.project, project);
    NodeAssert.equal(taken.baseCommit, baseCommit);
    NodeAssert.equal(taken.policyDigest, digestOf(taken.policy));
    NodeAssert.ok(Object.isFrozen(taken.policy));
    // The same request has the same digest; another seed, another.
    NodeAssert.equal((await admit(ask, { roots: [root] })).inputDigest, taken.inputDigest);
    NodeAssert.notEqual(
      (await admit({ ...ask, seed: 42 }, { roots: [root] })).inputDigest,
      taken.inputDigest,
    );

    await NodeAssert.rejects(admit(ask, { roots: [] }), /isn't under a configured root/u);
    // Beside a root whose name begins the same, and through a link out of the root.
    await NodeAssert.rejects(
      admit(ask, { roots: [project.slice(0, -1)] }),
      /isn't under a configured root/u,
    );
    const inside = NodePath.join(root, "roots");
    NodeFS.mkdirSync(inside);
    NodeFS.symlinkSync(project, NodePath.join(inside, "link"));
    await NodeAssert.rejects(
      admit({ ...ask, project: NodePath.join(inside, "link") }, { roots: [inside] }),
      /isn't under a configured root/u,
    );
    await NodeAssert.rejects(
      admit({ ...ask, project: NodePath.join(project, "inner") }, { roots: [root] }),
      /isn't a repository's own folder/u,
    );
    await NodeAssert.rejects(
      admit({ ...ask, baseCommit: SHA }, { roots: [root] }),
      /holds no commit/u,
    );
    await NodeAssert.rejects(
      admit({ ...ask, baseCommit: git(project, "rev-parse", "v1") }, { roots: [root] }),
      /holds no commit/u,
    );
  },
);

NodeTest.test("a commit a partial clone lacks is refused, not fetched", async (t) => {
  const root = folder(t);
  const origin = NodePath.join(root, "origin");
  NodeFS.mkdirSync(origin);
  git(origin, "init", "--quiet", "-b", "main");
  git(origin, "config", "uploadpack.allowFilter", "true");
  git(origin, "config", "uploadpack.allowAnySHA1InWant", "true");
  git(origin, "commit", "--quiet", "--allow-empty", "-m", "one");
  const project = NodePath.join(root, "clone");
  git(root, "clone", "--quiet", "--filter=blob:none", `file://${origin}`, project);
  git(origin, "commit", "--quiet", "--allow-empty", "-m", "two");
  const later = git(origin, "rev-parse", "HEAD");
  await NodeAssert.rejects(
    admit({ ...payload, project, baseCommit: later }, { roots: [root] }),
    /holds no commit/u,
  );
  // Asked plainly, git does fetch it: the refusal above came from admit's git, not from there being nothing to fetch.
  NodeAssert.equal(git(project, "rev-parse", "--verify", `${later}^{commit}`), later);
});

NodeTest.test("a run goes one way through its states, and an ended one never moves", () => {
  let run = started();
  NodeAssert.equal(run.state, "accepted");
  NodeAssert.throws(() => advance(run, "running", 1), /accepted can't become running/u);
  NodeAssert.throws(() => advance(run, "completed", 1), /accepted can't become completed/u);
  for (const state of ["prepared", "running", "verifying", "reporting"]) {
    for (const end of ["cancelled", "timed_out", "failed"]) {
      NodeAssert.equal(advance(run, end, 5000).state, end);
    }
    run = advance(run, state, 5000);
    // A step run again after a restart: the state it reached stays, its time too.
    NodeAssert.equal(advance(run, state, 9000), run);
  }
  NodeAssert.throws(() => advance(run, "prepared", 1), /reporting can't become prepared/u);
  for (const end of ENDED) {
    const ended = advance(run, end, 6000);
    for (const to of ["running", ...ENDED.filter((one) => one !== end)]) {
      NodeAssert.throws(() => advance(ended, to, 7000), /can't become/u);
    }
    NodeAssert.throws(() => {
      (ended as { state: string }).state = "running";
    }, TypeError);
  }
  // A clock set back never puts a state before the one it came from.
  NodeAssert.equal(advance(run, "completed", 10).timestamps.completed, 5000);
});

NodeTest.test("a rerun has an id of its own and names the run it repeats", () => {
  const first = toEnd(started());
  const again = rerunOf(first, { runId: "run-2", requestKey: "key-2", at: 9000 });
  NodeAssert.equal(again.parentId, "run-1");
  NodeAssert.equal(again.state, "accepted");
  NodeAssert.equal(again.inputDigest, first.inputDigest);
  NodeAssert.throws(
    () => rerunOf(first, { runId: "run-1", requestKey: "key-2", at: 9000 }),
    /an id of its own/u,
  );
  NodeAssert.throws(
    () => rerunOf(started(), { runId: "run-2", requestKey: "key-2", at: 9000 }),
    /hasn't ended/u,
  );
});

NodeTest.test("bytes are saved under their digest, and read back only as they were", (t) => {
  const root = folder(t);
  const saved = saveArtifact(root, "patches/A.patch", Buffer.from("diff"));
  NodeAssert.equal(saved.digest, digestBytes(Buffer.from("diff")));
  NodeAssert.equal(loadArtifact(root, saved).toString(), "diff");
  // Saved again, as by a step run again, it changes nothing; other bytes under the name are refused.
  NodeAssert.deepEqual(saveArtifact(root, "patches/A.patch", Buffer.from("diff")), saved);
  NodeAssert.throws(
    () => saveArtifact(root, "patches/A.patch", Buffer.from("other")),
    /is there already, with other contents/u,
  );
  NodeFS.chmodSync(NodePath.join(root, "patches/A.patch"), 0o600);
  NodeFS.writeFileSync(NodePath.join(root, "patches/A.patch"), "difg");
  NodeAssert.throws(() => loadArtifact(root, saved), /isn't as it was saved/u);
  NodeFS.rmSync(NodePath.join(root, "patches/A.patch"));
  NodeAssert.throws(() => loadArtifact(root, saved), /can't be read/u);
});

NodeTest.test(
  "no name, link or size takes a file out of the run's folder or past its bound",
  (t) => {
    const outer = folder(t);
    const root = NodePath.join(outer, "run");
    NodeFS.mkdirSync(root);
    const bytes = Buffer.from("x");
    for (const name of [
      "../out",
      "/etc/x",
      "a/../../out",
      "a//b",
      "",
      ".",
      "a/.hidden",
      "a\0b",
      "a\\b",
    ]) {
      NodeAssert.throws(() => writeOnce(root, name, bytes), /isn't a name/u, JSON.stringify(name));
    }
    NodeFS.mkdirSync(NodePath.join(outer, "elsewhere"));
    NodeFS.symlinkSync(NodePath.join(outer, "elsewhere"), NodePath.join(root, "linked"));
    NodeAssert.throws(() => writeOnce(root, "linked/x", bytes), /isn't a folder of the run's own/u);
    NodeAssert.deepEqual(NodeFS.readdirSync(NodePath.join(outer, "elsewhere")), []);
    // A link in a file's place is neither read nor written through.
    NodeFS.writeFileSync(NodePath.join(outer, "secret"), "x");
    NodeFS.symlinkSync(NodePath.join(outer, "secret"), NodePath.join(root, "file"));
    const entry = { name: "file", digest: digestBytes(bytes), bytes: 1 };
    NodeAssert.throws(() => loadArtifact(root, entry), /can't be read/u);
    NodeAssert.throws(() => writeOnce(root, "file", bytes), /can't be read/u);
    NodeAssert.throws(
      () => saveArtifact(root, "big", Buffer.alloc(11), { maxBytes: 10 }),
      /more than the 10 it may be/u,
    );
    // The run's own folder as a link is refused too.
    NodeFS.symlinkSync(root, NodePath.join(outer, "alias"));
    NodeAssert.throws(
      () => writeOnce(NodePath.join(outer, "alias"), "x", bytes),
      /isn't a folder of the run's own/u,
    );
  },
);

NodeTest.test(
  "a manifest is refused for another major version, or a record that doesn't fit",
  () => {
    const good = manifestOf(toEnd(started()));
    NodeAssert.deepEqual(manifestProblems(good), []);
    const measured = {
      slot: "A",
      candidateDigest: digestOf("a"),
      evaluatorDigest: digestOf("e"),
      corpusDigest: digestOf("c"),
      hostClass: "test",
      toolchain: "node 26",
      queryCount: 5,
      round: 1,
      order: 1,
      p95Us: 64_000,
      peakRssBytes: 1024,
      mismatchCount: 0,
    };
    const candidate = {
      slot: "A",
      attempt: 1,
      threadId: null,
      environmentId: null,
      role: "implementer",
      headCommit: SHA,
      patchDigest: digestOf("p"),
      changedPaths: ["search.mjs"],
      checks: [{ name: "native", status: "passed" }],
      terminalReason: null,
    };
    const used = {
      dispatchId: "candidate/A/turn/1",
      reserved: null,
      priced: { currency: "EUR", minor: 12 },
      unpricedTokens: 0,
      missingThreads: [],
      elapsedMs: 10,
      costStatus: "priced",
    };
    NodeAssert.deepEqual(
      manifestProblems({
        ...good,
        measurements: [measured],
        candidates: [candidate],
        usage: [used],
      }),
      [],
    );
    const refused: ReadonlyArray<readonly [object, RegExp]> = [
      [{ ...good, schemaVersion: "invincible-research/run@2" }, /version 2, and this reads 1/u],
      [{ ...good, schemaVersion: "other/run@1" }, /isn't a research run/u],
      [{ ...good, extra: 1 }, /extra isn't a field/u],
      [{ ...good, measurements: [{ ...measured, p95Us: 64.5 }] }, /p95Us isn't a whole number/u],
      [{ ...good, measurements: [measured, measured] }, /A is measured twice in round 1/u],
      [{ ...good, candidates: [candidate, candidate] }, /A's attempt 1 is there twice/u],
      [
        { ...good, candidates: [{ ...candidate, changedPaths: ["../x"] }] },
        /changedPaths\[0\] isn't a path in the repository/u,
      ],
      [
        { ...good, usage: [{ ...used, priced: { currency: "EUR", minor: 0.1 } }] },
        /minor isn't a whole number/u,
      ],
      [{ ...good, usage: [{ ...used, priced: null }] }, /priced, with no price/u],
      [{ ...good, usage: [{ ...used, unpricedTokens: 5 }] }, /priced, with 5 tokens that aren't/u],
      [{ ...good, usage: [used, used] }, /candidate\/A\/turn\/1 is counted twice/u],
      [
        { ...good, verdict: { ...verdict, evidence: [digestOf("gone")] } },
        /evidence .* isn't one of its artifacts/u,
      ],
      [{ ...good, verdict: null }, /completed with no verdict/u],
    ];
    for (const [one, why] of refused) NodeAssert.match(manifestProblems(one).join("\n"), why);
  },
);

NodeTest.test(
  "the manifest goes in last, once, when all it names is there; opening it checks every byte",
  (t) => {
    const root = folder(t);
    const saved = saveArtifact(root, "measurements.jsonl", Buffer.from("{}\n"));
    const run = toEnd(started());
    const manifest = manifestOf(run, {
      artifacts: [saved],
      verdict: { ...verdict, evidence: [saved.digest] },
    });
    NodeAssert.throws(() => openRun(root), /has no manifest.json: it didn't finish/u);
    NodeAssert.throws(() => sealRun(root, manifestOf(started())), /hasn't ended/u);
    const missing = { name: "gone.txt", digest: digestOf("gone"), bytes: 4 };
    NodeAssert.throws(
      () => sealRun(root, { ...manifest, artifacts: [saved, missing] }),
      /gone.txt can't be read/u,
    );
    NodeAssert.equal(NodeFS.existsSync(NodePath.join(root, "manifest.json")), false);
    sealRun(root, manifest);
    sealRun(root, manifest);
    NodeAssert.deepEqual(openRun(root), manifest);
    NodeAssert.throws(
      () => sealRun(root, { ...manifest, verdict: { ...manifest.verdict, winner: "A" } }),
      /with other contents/u,
    );
    NodeFS.chmodSync(NodePath.join(root, "measurements.jsonl"), 0o600);
    NodeFS.writeFileSync(NodePath.join(root, "measurements.jsonl"), "{ \n");
    NodeAssert.throws(() => openRun(root), /measurements.jsonl isn't as it was saved/u);
  },
);

NodeTest.test(
  "a shareable report holds no thread, environment, request key or project path",
  () => {
    const run = toEnd(started());
    const shared = shareable(
      manifestOf(run, {
        candidates: [
          {
            slot: "A",
            attempt: 1,
            threadId: "thread-private",
            environmentId: "env-private",
            role: "implementer",
            headCommit: SHA,
            patchDigest: null,
            changedPaths: [],
            checks: [],
            terminalReason: null,
          },
        ],
        usage: [
          {
            dispatchId: "candidate/A/turn/1",
            reserved: null,
            priced: null,
            unpricedTokens: 3,
            missingThreads: ["thread-lost"],
            elapsedMs: 1,
            costStatus: "unpriced",
          },
        ],
      }),
    );
    NodeAssert.doesNotMatch(JSON.stringify(shared), /thread-|env-private|key-1|\/fixture/u);
    NodeAssert.equal(shared.usage[0]!.missingThreads, 1);
  },
);

const intent = { id: "candidate/A/turn/1", action: "agent", inputDigest: digestOf("brief") };

NodeTest.test(
  "an action is launched once: after a restart it is found, or waits for a person",
  async (t) => {
    const root = folder(t);
    const never = () => NodeAssert.fail("asked before anything was launched");
    NodeAssert.deepEqual(await claim(root, intent, never), { next: "launch" });
    NodeAssert.deepEqual(await claim(root, intent, () => ({ state: "found", ref: "thread-1" })), {
      next: "adopt",
      ref: "thread-1",
    });
    NodeAssert.deepEqual(await claim(root, intent, () => ({ state: "absent" })), {
      next: "launch",
    });
    // It can't tell, or fails to: nothing starts.
    NodeAssert.equal((await claim(root, intent, () => ({ state: "unknown" }))).next, "review");
    NodeAssert.equal(
      (await claim(root, intent, () => Promise.reject(new Error("off")))).next,
      "review",
    );
    await NodeAssert.rejects(
      claim(root, { ...intent, inputDigest: digestOf("another brief") }, never),
      /with other contents/u,
    );
    settle(root, intent.id, { outcome: "completed", ref: "thread-1" });
    settle(root, intent.id, { outcome: "completed", ref: "thread-1" });
    NodeAssert.deepEqual(await claim(root, intent, never), {
      next: "done",
      outcome: "completed",
      ref: "thread-1",
    });
    NodeAssert.throws(
      () => settle(root, intent.id, { outcome: "failed", ref: "thread-1" }),
      /with other contents/u,
    );
    NodeAssert.throws(
      () => settle(root, "candidate/B/turn/1", { outcome: "completed", ref: null }),
      /was never intended/u,
    );
  },
);

// A process of its own, killed as a crash is: no cleanup of its runs.
const LIB = NodePath.join(import.meta.dirname, "lib", "evidence.mjs");
const killedAt = (point: string, root: string, name: string, text: string) => {
  const ran = NodeChildProcess.spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { writeOnce } from ${JSON.stringify(LIB)};
       const [root, name, text, point] = process.argv.slice(1);
       writeOnce(root, name, Buffer.from(text), (at) => {
         if (at === point) process.kill(process.pid, "SIGKILL");
       });`,
      root,
      name,
      text,
      point,
    ],
    { encoding: "utf8" },
  );
  NodeAssert.equal(ran.signal, "SIGKILL", ran.stderr);
};

NodeTest.test(
  "killed before or after a file is in its place, a run finds it whole or not there, and goes on",
  async (t) => {
    for (const point of ["written", "placed"]) {
      const root = folder(t);
      killedAt(point, root, "manifest.json", "whole");
      const file = NodePath.join(root, "manifest.json");
      NodeAssert.equal(NodeFS.existsSync(file), point === "placed", point);
      if (point === "placed") NodeAssert.equal(NodeFS.readFileSync(file, "utf8"), "whole");
      NodeAssert.equal(writeOnce(root, "manifest.json", Buffer.from("whole")), point === "written");
      NodeAssert.equal(NodeFS.readFileSync(file, "utf8"), "whole");
    }
    // The same for an intent: one that wasn't in its place is no intent, so nothing was launched; one that was, asks.
    for (const [point, asked] of [
      ["written", 0],
      ["placed", 1],
    ] as const) {
      const root = folder(t);
      killedAt(point, root, `intents/${intent.id}.json`, canonical(intent));
      let lookups = 0;
      const next = await claim(root, intent, () => {
        lookups += 1;
        return { state: "unknown" };
      });
      NodeAssert.equal(lookups, asked, point);
      NodeAssert.equal(next.next, asked === 0 ? "launch" : "review", point);
    }
  },
);
