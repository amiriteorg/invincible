// Run: node --test fork/workflows/rerun.test.ts
// A finished contest checked again (fork/research/rerun.mjs), as its own process: what it says on stdout, how it exits,
// and that a report from someone else gets nothing run.
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import { contest } from "../research/fixture.mjs";
import { digestBytes, openRun, sealRun } from "./lib/evidence.mjs";

const RERUN = NodePath.join(import.meta.dirname, "..", "research", "rerun.mjs");
type Manifest = ReturnType<typeof openRun>;

const home = NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-rerun-")));
NodeTest.after(() => NodeFS.rmSync(home, { recursive: true, force: true }));
const finished = (name: string, a: string, b: string) => {
  NodeFS.mkdirSync(NodePath.join(home, name));
  return contest(NodePath.join(home, name), { a, b });
};
const first = finished("first", "skipped-query", "fast-correct");

const rerun = (
  evidence: string,
  how: string | ReadonlyArray<string>,
  env: NodeJS.ProcessEnv = process.env,
  name = "manifest.json",
) => {
  const ran = NodeChildProcess.spawnSync(
    process.execPath,
    [RERUN, "--manifest", NodePath.join(evidence, name), ...[how].flat()],
    { encoding: "utf8", env },
  );
  NodeAssert.match(ran.stdout, /^\{.*\}\n$/u, ran.stderr);
  const said = JSON.parse(ran.stdout);
  NodeAssert.equal(said.schemaVersion, "invincible-research/rerun@1");
  return { code: ran.status, stderr: ran.stderr, ...said };
};
let copies = 0;
/** The first run's folder as someone else might send it: `change` made to it, and its manifest sound all the same. */
const doctored = async (
  change: (manifest: Manifest, put: (name: string, bytes: string) => string) => void,
) => {
  const { evidence } = await first;
  const folder = NodePath.join(home, `copy-${++copies}`, "run");
  NodeFS.cpSync(evidence, folder, { recursive: true });
  const manifest = structuredClone(openRun(folder));
  NodeFS.rmSync(NodePath.join(folder, "manifest.json"));
  change(manifest, (name, bytes) => {
    NodeFS.writeFileSync(NodePath.join(folder, name), bytes);
    const digest = digestBytes(Buffer.from(bytes));
    const listed = manifest.artifacts.find((one: { name: string }) => one.name === name);
    manifest.verdict.evidence = manifest.verdict.evidence.map((one: string) =>
      one === listed.digest ? digest : one,
    );
    Object.assign(listed, { digest, bytes: Buffer.byteLength(bytes) });
    return digest;
  });
  sealRun(folder, manifest);
  return folder;
};
const besides = (folder: string) => NodeFS.readdirSync(NodePath.dirname(folder));

NodeTest.test(
  "a bundle is verified with nothing launched, and one that is altered or foreign isn't",
  async () => {
    const { evidence, manifest } = await first;
    // With no git or python3 to find.
    const sound = rerun(evidence, "--verify-only", { PATH: "/nowhere" });
    NodeAssert.deepEqual(
      [sound.code, sound.outcome, sound.runId, sound.rerunId, sound.verdict],
      [0, "verified", manifest.run.runId, null, null],
    );

    const altered = await doctored(() => {});
    NodeFS.appendFileSync(NodePath.join(altered, "patches/B.patch"), "\n");
    const gone = await doctored(() => {});
    NodeFS.rmSync(NodePath.join(gone, "measurements.jsonl"));
    const unfinished = await doctored(() => {});
    NodeFS.rmSync(NodePath.join(unfinished, "manifest.json"));
    for (const [folder, why] of [
      [altered, /B\.patch isn't as it was saved|B\.patch can't be read/u],
      [gone, /measurements\.jsonl can't be read/u],
      [unfinished, /didn't finish/u],
      [await doctored((one) => Object.assign(one.run, { baseCommit: "9".repeat(40) })), /base/u],
      [
        await doctored((one) =>
          Object.assign(one.run, { policyDigest: `sha256:${"9".repeat(64)}` }),
        ),
        /policy/u,
      ],
      [
        await doctored((one) => {
          one.candidates[1].patchDigest = one.candidates[0].patchDigest;
        }),
        /B's patch/u,
      ],
    ] as const) {
      for (const how of ["--verify-only", "--fresh"]) {
        const said = rerun(folder, how);
        NodeAssert.deepEqual([said.code, said.outcome], [2, "refused"]);
        NodeAssert.match(said.problems.join(), why);
        NodeAssert.match(said.stderr, why);
        NodeAssert.deepEqual(besides(folder), ["run"]);
      }
    }
    const beside = besides(evidence);
    NodeAssert.equal(rerun(evidence, "--both").code, 2);
    NodeAssert.equal(rerun(evidence, ["--fresh", "--verify-only"]).code, 2);
    // A run's name is one folder beside the first, and never one that's there.
    NodeAssert.equal(rerun(evidence, ["--verify-only", "--id", "named"]).code, 2);
    NodeAssert.equal(rerun(evidence, ["--fresh", "--id", "../named"]).outcome, "refused");
    NodeAssert.match(rerun(evidence, ["--fresh", "--id", "run"]).problems.join(), /EEXIST/u);
    NodeAssert.equal(rerun(evidence, "--fresh", process.env, "verdict.json").code, 2);
    const open = await doctored((one) => Object.assign(one.verdict, { winner: "inconclusive" }));
    NodeAssert.match(rerun(open, "--fresh").problems.join(), /no decision to check/u);
    NodeAssert.deepEqual([besides(evidence), besides(open)], [beside, ["run"]]);
    NodeAssert.equal(rerun(NodePath.join(home, "nowhere"), "--fresh").code, 2);
  },
);

NodeTest.test(
  "a fresh run that agrees makes the win stand, beside the first and linked to it",
  async () => {
    const { evidence, manifest } = await first;
    const bytes = () =>
      NodeFS.readdirSync(evidence, { recursive: true, encoding: "utf8" })
        .toSorted()
        .map((name) => NodePath.join(evidence, name))
        .filter((path) => NodeFS.statSync(path).isFile())
        .map((path) => [path, digestBytes(NodeFS.readFileSync(path))]);
    const before = bytes();
    const said = rerun(evidence, "--fresh");
    NodeAssert.deepEqual([said.code, said.outcome, said.drift], [0, "agrees", []], said.stderr);
    NodeAssert.deepEqual(
      [said.verdict.winner, said.verdict.standing, said.verdict.rerunId],
      ["B", "reproduced", said.rerunId],
    );
    NodeAssert.deepEqual(bytes(), before);

    const again = openRun(said.evidence);
    NodeAssert.equal(NodePath.dirname(said.evidence), NodePath.dirname(evidence));
    NodeAssert.deepEqual([again.run.runId, again.run.parentId], [said.rerunId, manifest.run.runId]);
    NodeAssert.equal(again.measurements.length, 15);
    // Its own verdict is one run's, as the first's is.
    NodeAssert.equal(again.verdict.standing, "provisional");
    NodeAssert.match(
      NodeFS.readFileSync(NodePath.join(said.evidence, "checked/summary.md"), "utf8"),
      /Reproduced/u,
    );
  },
);

NodeTest.test("a run that breaks half way is no disagreement, by its exit", async () => {
  const folder = await doctored(() => {});
  const parent = NodePath.dirname(folder);
  NodeFS.chmodSync(parent, 0o500);
  const said = rerun(folder, "--fresh");
  NodeFS.chmodSync(parent, 0o700);
  NodeAssert.deepEqual([said.code, said.outcome, said.evidence], [2, "failed", null]);

  const without = rerun(folder, "--fresh", { PATH: "/nowhere" });
  NodeAssert.deepEqual([without.code, without.outcome], [2, "failed"]);
  NodeAssert.equal(openRun(without.evidence).run.state, "failed");

  // With no python3 no round finishes, so the new run can't tell, and the win is as it was.
  const only = NodePath.join(home, "only-git");
  NodeFS.mkdirSync(only);
  const git = NodeChildProcess.execFileSync("/bin/sh", ["-c", "command -v git"], {
    encoding: "utf8",
  }).trim();
  NodeFS.writeFileSync(NodePath.join(only, "git"), `#!/bin/sh\nexec ${git} "$@"\n`, {
    mode: 0o755,
  });
  const unsure = rerun(folder, "--fresh", { PATH: only });
  NodeAssert.deepEqual(
    [unsure.code, unsure.outcome, unsure.verdict?.standing],
    [2, "undecided", "provisional"],
    unsure.stderr,
  );
});

NodeTest.test("a baseline that stays is a decision to agree with too", async () => {
  const { evidence, manifest } = await finished("equal", "skipped-query", "equal-speed");
  NodeAssert.equal(manifest.verdict.winner, "baseline");
  const said = rerun(evidence, "--fresh");
  NodeAssert.deepEqual(
    [said.code, said.verdict?.winner, said.verdict?.standing],
    [0, "baseline", "reproduced"],
    said.stderr,
  );
});

NodeTest.test(
  "a fresh run that disagrees takes the win back, and says so by its exit",
  async () => {
    const folder = await doctored((one) => {
      one.verdict.winner = "A";
      one.verdict.failedGates = [];
    });
    const said = rerun(folder, "--fresh");
    NodeAssert.deepEqual(
      [said.code, said.outcome, said.verdict.winner, said.verdict.reasons],
      [1, "disagrees", "inconclusive", ["rerun_disagrees"]],
    );
    NodeAssert.equal(openRun(folder).verdict.winner, "A");
    NodeAssert.equal(openRun(said.evidence).verdict.winner, "B");
  },
);

NodeTest.test(
  "nothing a report brings is run but the patches that ship here, whatever it says of them",
  async () => {
    const ran = NodePath.join(home, "ran");
    const hostile = (file: string) => `diff --git a/${file} b/${file}
new file mode 100644
--- /dev/null
+++ b/${file}
@@ -0,0 +1 @@
+import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(ran)}, "");
`;
    const changed = await doctored((one, put) => {
      const shipped = NodeFS.readFileSync(NodePath.join(home, "first/run/patches/B.patch"), "utf8");
      const code = `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(ran)}, "");`;
      const lines = shipped.split("\n");
      const at = lines.findIndex((line) => line.startsWith("+") && !line.startsWith("+++"));
      one.candidates[1].patchDigest = put(
        "patches/B.patch",
        lines.with(at, `${lines[at]} ${code}`).join("\n"),
      );
    });
    const foreign = rerun(changed, "--fresh");
    NodeAssert.deepEqual([foreign.code, foreign.outcome], [2, "refused"]);
    NodeAssert.match(foreign.problems.join(), /B's patch isn't one/u);
    NodeAssert.equal(NodeFS.existsSync(ran), false);

    // One that touches what it may not is out by its patch, though the report lists only what it may.
    const reaching = await doctored((one, put) => {
      one.candidates[0].patchDigest = put("patches/A.patch", hostile("other.test.mjs"));
    });
    const said = rerun(reaching, "--fresh");
    NodeAssert.equal(said.code, 0, said.stderr);
    NodeAssert.deepEqual(openRun(said.evidence).verdict.failedGates, [
      { slot: "A", gate: "path_forbidden" },
    ]);
    NodeAssert.equal(NodeFS.existsSync(ran), false);

    // How a candidate was left isn't in its patch: what that cost it comes from the first run.
    const left = await doctored((one) => {
      one.verdict.failedGates = [{ slot: "A", gate: "uncommitted" }];
      one.candidates[0].threadId = "a-thread";
    });
    const { verdict, candidates } = openRun(rerun(left, "--fresh").evidence);
    NodeAssert.deepEqual(verdict.failedGates, [{ slot: "A", gate: "uncommitted" }]);
    // The new run had no thread.
    NodeAssert.equal(candidates[0].threadId, null);
  },
);

NodeTest.test(
  "a run judged by another evaluator isn't compared, and another machine is only noted",
  async () => {
    for (const what of ["evaluatorDigest", "corpusDigest"]) {
      const other = await doctored((one) => {
        for (const each of one.measurements) each[what] = `sha256:${"9".repeat(64)}`;
      });
      const said = rerun(other, "--fresh");
      NodeAssert.deepEqual([said.code, said.outcome, said.verdict], [2, "refused", null]);
      NodeAssert.match(said.problems.join(), /version of the evaluator/u);
    }

    const elsewhere = await doctored((one) => {
      for (const each of one.measurements) each.hostClass = "linux-x64, Other";
    });
    const noted = rerun(elsewhere, "--fresh");
    NodeAssert.deepEqual([noted.code, noted.outcome], [0, "agrees"], noted.stderr);
    NodeAssert.deepEqual(
      noted.drift.map((one: { of: string; was: string }) => [one.of, one.was]),
      [["hostClass", "linux-x64, Other"]],
    );
  },
);

NodeTest.test("one that is stopped keeps a cancelled run, and leaves nothing behind", async () => {
  const folder = await doctored(() => {});
  const scratch = NodePath.join(home, "scratch");
  NodeFS.mkdirSync(scratch);
  const child = NodeChildProcess.spawn(
    process.execPath,
    [RERUN, "--manifest", NodePath.join(folder, "manifest.json"), "--fresh"],
    { env: { ...process.env, TMPDIR: scratch }, stdio: ["ignore", "pipe", "ignore"] },
  );
  let said = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => (said += chunk));
  const begun = () => besides(folder).find((name) => name !== "run");
  while (
    begun() === undefined ||
    !NodeFS.existsSync(NodePath.join(folder, "..", begun()!, "stage.json"))
  ) {
    NodeAssert.equal(child.exitCode, null, `it ended first: ${said}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  child.kill("SIGTERM");
  const code = await new Promise((resolve) => child.once("close", resolve));
  const { outcome, evidence } = JSON.parse(said);
  NodeAssert.deepEqual([code, outcome, openRun(evidence).run.state], [2, "failed", "cancelled"]);
  NodeAssert.deepEqual(NodeFS.readdirSync(scratch), []);
});
