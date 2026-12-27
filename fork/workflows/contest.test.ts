// Run: node --test fork/workflows/contest.test.ts
// A contest's steps (fork/workflows/lib/contest.mjs) with real git and evaluators that misbehave. The workflow itself is
// proven in the engine: apps/server/src/workflows/rival.fork.test.ts.
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import { makeProject, PATCHES } from "../research/fixture.mjs";
import {
  capture,
  close,
  evaluate,
  measure,
  prepare,
  readConfig,
  stage,
  takeTurn,
  tidy,
  timeLeft,
} from "./lib/contest.mjs";
import { openRun } from "./lib/evidence.mjs";
import { addWorktreeAt } from "./lib/worktree.mjs";

const TOOLS = NodePath.join(import.meta.dirname, "..", "research");
const evaluator = { tools: TOOLS, adapter: "fixture-v1" };

const folder = (t: NodeTest.TestContext) => {
  const made = NodeFS.realpathSync(
    NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-contest-")),
  );
  t.after(() => NodeFS.rmSync(made, { recursive: true, force: true }));
  return made;
};
const git = (cwd: string, ...args: ReadonlyArray<string>) =>
  NodeChildProcess.execFileSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@invalid", "-c", "commit.gpgsign=false", ...args],
    { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  ).trim();
const write = (at: string, name: string, text: string) =>
  NodeFS.writeFileSync(NodePath.join(at, name), text);

/** A run begun on the fixture's project, with a worktree for each slot. */
const begin = async (t: NodeTest.TestContext) => {
  const home = folder(t);
  const project = NodePath.join(home, "project");
  const baseCommit = makeProject(project);
  const root = NodePath.join(home, "evidence");
  NodeFS.mkdirSync(root);
  const payload = {
    project,
    baseCommit,
    task: "Faster",
    adapter: "fixture-v1",
    mode: "fixture",
    policy: "pilot-v1",
    seed: 41,
    candidateCount: 2,
  };
  const asked = { payload, config: { roots: [home] }, runId: "run-1", requestKey: "key" };
  const begun = await prepare(root, asked);
  const run = NodePath.join(home, "rival");
  const treeOf = (slot: string) => ({ path: NodePath.join(run, slot), branch: `rival/${slot}` });
  for (const slot of ["A", "B"]) {
    await addWorktreeAt({ project, ...treeOf(slot), commit: baseCommit });
  }
  const take = (slot: string, failure: string | null = null) =>
    capture(root, { slot, role: `role ${slot}`, tree: treeOf(slot), baseCommit, failure });
  const commit = (slot: string, files: Readonly<Record<string, string>>) => {
    const { path } = treeOf(slot);
    for (const [name, text] of Object.entries(files)) write(path, name, text);
    git(path, "add", "-A");
    git(path, "commit", "-qm", slot);
  };
  const work = NodePath.join(run, "work");
  const input = { evaluator, begun, work, timeoutMs: 60_000 };
  const tidied = () =>
    tidy({ project, baseCommit, folder: run, work, trees: [treeOf("A"), treeOf("B")] });
  return {
    home,
    project,
    baseCommit,
    root,
    asked,
    begun,
    run,
    treeOf,
    take,
    commit,
    work,
    input,
    tidied,
  };
};
const right = { "search.mjs": PATCHES["fast-correct"].search };

NodeTest.test(
  "research runs only where its owner set it up, by a file only they can write",
  (t) => {
    const home = folder(t);
    const set = (config: unknown, mode = 0o600) => {
      write(home, "research.json", typeof config === "string" ? config : JSON.stringify(config));
      NodeFS.chmodSync(NodePath.join(home, "research.json"), mode);
    };
    NodeAssert.throws(() => readConfig(home), /isn't set up here/u);
    const sound = { roots: ["/projects"], tools: TOOLS };
    set(sound);
    NodeAssert.deepEqual(readConfig(home), sound);
    for (const [config, why] of [
      ["{", /can't be read/u],
      [{ roots: [], tools: TOOLS }, /needs "roots"/u],
      [{ roots: ["projects"], tools: TOOLS }, /needs "roots"/u],
      [{ roots: ["/projects"] }, /needs "roots"/u],
      [{ ...sound, command: "make" }, /command isn't a field/u],
      ["null", /needs "roots"/u],
    ] as const) {
      set(config);
      NodeAssert.throws(() => readConfig(home), why);
    }
    const budget = { currency: "EUR", nightMinor: 500, monthMinor: 10_000, perUsdBp: 9000 };
    set({ ...sound, budget });
    NodeAssert.deepEqual(readConfig(home), { ...sound, budget });
    for (const over of [
      { nightMinor: 0.5 },
      { currency: "€" },
      { perUsdBp: 0 },
      { weekMinor: 1 },
    ]) {
      set({ ...sound, budget: { ...budget, ...over } });
      NodeAssert.throws(() => readConfig(home), /budget\./u);
    }
    set(sound, 0o622);
    NodeAssert.throws(() => readConfig(home), /can be written by others/u);
  },
);

NodeTest.test(
  "a candidate is taken only as a clean commit from the base on its own branch, of plain files",
  async (t) => {
    const refusedFor = async (
      leave: (run: Awaited<ReturnType<typeof begin>>, path: string) => void,
    ) => {
      const run = await begin(t);
      leave(run, run.treeOf("A").path);
      return (await run.take("A")).refused;
    };
    NodeAssert.deepEqual(await refusedFor((run) => run.commit("A", right)), []);
    NodeAssert.deepEqual(await refusedFor(() => {}), ["no_change"]);
    // It failed before it committed: what it left stays in its worktree.
    NodeAssert.deepEqual(await refusedFor((_, path) => write(path, "search.mjs", "half")), [
      "no_change",
      "uncommitted",
    ]);
    NodeAssert.deepEqual(
      await refusedFor((run, path) => {
        run.commit("A", right);
        write(path, "notes.txt", "more");
      }),
      ["uncommitted"],
    );
    NodeAssert.deepEqual(
      await refusedFor((run, path) => {
        run.commit("A", right);
        git(path, "checkout", "-q", "--detach");
      }),
      ["off_branch"],
    );
    NodeAssert.deepEqual(
      await refusedFor((run, path) => {
        git(path, "checkout", "-q", "--orphan", "other");
        run.commit("A", right);
        git(path, "branch", "-q", "-f", "rival/A", "HEAD");
        git(path, "checkout", "-q", "rival/A");
      }),
      ["not_from_base"],
    );
    NodeAssert.deepEqual(
      await refusedFor((run, path) => {
        NodeFS.rmSync(NodePath.join(path, "search.mjs"));
        NodeFS.symlinkSync("/etc/hosts", NodePath.join(path, "search.mjs"));
        run.commit("A", {});
      }),
      ["not_a_file"],
    );
  },
);

NodeTest.test(
  "the evaluator takes only its own project, before any of another's runs",
  async (t) => {
    const run = await begin(t);
    run.commit("A", right);
    const payload = { ...run.asked.payload, baseCommit: git(run.project, "rev-parse", "rival/A") };
    const root = NodePath.join(run.home, "other");
    await NodeAssert.rejects(
      prepare(root, { ...run.asked, payload }),
      /isn't fixture-v1's project/u,
    );
    NodeAssert.equal(NodeFS.existsSync(root), false);
  },
);

NodeTest.test(
  "a candidate whose turn failed, or that took the file away, can't win, and the other still can",
  async (t) => {
    const run = await begin(t);
    run.commit("A", right);
    run.commit("B", right);
    NodeAssert.deepEqual((await run.take("A", "it ended with 7")).refused, ["turn_failed"]);
    await run.take("B");
    const { answer } = await stage(run.root, run.input);
    NodeAssert.deepEqual(
      answer?.slots.map((one: { slot: string }) => one.slot),
      ["baseline", "B"],
    );

    const other = await begin(t);
    NodeFS.rmSync(NodePath.join(other.treeOf("A").path, "search.mjs"));
    other.commit("A", {});
    other.commit("B", right);
    await other.take("A");
    await other.take("B");
    const staged = await stage(other.root, other.input);
    NodeAssert.deepEqual(
      staged.answer?.slots.map((one: { slot: string; checks: Array<{ status: string }> }) => [
        one.slot,
        one.checks[0]?.status,
      ]),
      [
        ["baseline", "passed"],
        ["A", "failed"],
        ["B", "passed"],
      ],
    );
  },
);

NodeTest.test("a round counts only as an answer to what was asked, by who set it up", async (t) => {
  const run = await begin(t);
  run.commit("A", right);
  await run.take("A");
  const { answer } = await stage(run.root, run.input);
  const { evaluatorDigest } = answer.facts;
  const tools = folder(t);
  const seen = {
    passes: 1,
    queryCount: 18,
    mismatchCount: 0,
    gates: [],
    p95Us: 80,
    peakRssBytes: 100,
  };
  const all = ["baseline", "A"].map((slot) => ({ slot, observed: seen }));
  let round = 0;
  const failureOf = async (said: object) => {
    write(tools, "fixture.mjs", `process.stdout.write(${JSON.stringify(JSON.stringify(said))})`);
    round += 1;
    const asked = { ...run.input, evaluator: { ...evaluator, tools }, round };
    return (await measure(run.root, asked)).failure;
  };
  const withA = (more: object) => [all[0], { slot: "A", observed: { ...seen, ...more } }];
  NodeAssert.equal(await failureOf({ evaluatorDigest, slots: all }), null);
  for (const [said, why] of [
    [{ evaluatorDigest, slots: withA({ peakRssBytes: null }) }, /one without the other/u],
    [{ evaluatorDigest, slots: withA({ mismatchCount: 1 }) }, /says both right and wrong/u],
    [{ evaluatorDigest, slots: withA({ gates: ["ids_changed"] }) }, /says both right and wrong/u],
    [{ evaluatorDigest, slots: [...all, { slot: "B", observed: seen }] }, /isn't what was asked/u],
    [{ evaluatorDigest, slots: [all[0], all[1], all[1]] }, /isn't what was asked/u],
    [{ evaluatorDigest, slots: [all[0]] }, /isn't what was asked/u],
    [{ evaluatorDigest: `sha256:${"0".repeat(64)}`, slots: all }, /another version/u],
  ] as const) {
    NodeAssert.match((await failureOf(said)) ?? "", why);
  }
});

NodeTest.test(
  "a turn that a restart or the contest's end cut short isn't its candidate's failure",
  async (t) => {
    const run = await begin(t);
    const tools = folder(t);
    write(tools, "fixture.mjs", "setInterval(() => {}, 1e3)");
    const turn = (slot: string, minutes: number) =>
      takeTurn(run.root, { evaluator: { ...evaluator, tools }, slot, request: {}, minutes });
    const failure = "it took too long";
    // The whole of its time was its own.
    NodeAssert.deepEqual(await turn("A", 0.01), { failure, late: false });
    // The server was down when that time ended.
    NodeAssert.deepEqual(await turn("A", 0.01), { failure, late: true });
    const kept = structuredClone(run.begun);
    kept.run.timestamps.accepted = Date.now() + 500 - kept.policy.contestMinutes * 60_000;
    write(run.root, "run.json", JSON.stringify(kept));
    NodeAssert.deepEqual(await turn("B", 45), { failure, late: true });
  },
);

NodeTest.test("what a killed server was running ends too", async (t) => {
  const home = folder(t);
  write(
    home,
    "tool.mjs",
    `import * as fs from "node:fs";
process.on("SIGTERM", () => { fs.writeFileSync("ended", ""); process.exit(1); });
setInterval(() => {}, 1e3);
fs.writeFileSync("going", "");`,
  );
  write(
    home,
    "server.mjs",
    `import { runScript } from ${JSON.stringify(NodePath.join(import.meta.dirname, "lib/contest.mjs"))};
await runScript("tool.mjs", [], { timeoutMs: 60_000 });`,
  );
  const seen = (file: string) =>
    new Promise<void>((resolve) => {
      const watching = NodeFS.watch(home, (_event, name) => {
        if (name !== file) return;
        watching.close();
        resolve();
      });
    });
  const going = seen("going");
  const server = NodeChildProcess.spawn(process.execPath, ["server.mjs"], { cwd: home });
  await going;
  const ended = seen("ended");
  server.kill("SIGKILL");
  await ended;
});

NodeTest.test("a contest whose last round is cut off by its end has run out of time", async (t) => {
  const run = await begin(t);
  await stage(run.root, run.input);
  const tools = folder(t);
  write(tools, "fixture.mjs", "setInterval(() => {}, 1e3)");
  const begun = structuredClone(run.begun);
  begun.run.timestamps.accepted = Date.now() + 500 - begun.policy.contestMinutes * 60_000;
  const asked = { ...run.input, begun, evaluator: { ...evaluator, tools }, round: 5 };
  NodeAssert.equal((await measure(run.root, asked)).late, true);
});

NodeTest.test(
  "a patch holds the whole change, modes and bytes, and a step run again finds what it kept",
  async (t) => {
    const run = await begin(t);
    const { path } = run.treeOf("A");
    const bytes = Buffer.from([0xe9, 0x00, 0xff, 0x0a]);
    NodeFS.writeFileSync(NodePath.join(path, "data.bin"), bytes);
    NodeFS.writeFileSync(NodePath.join(path, "latin.txt"), Buffer.from([0x63, 0xe9, 0x0a]));
    NodeFS.chmodSync(NodePath.join(path, "search.mjs"), 0o755);
    run.commit("A", {});
    const kept = await run.take("A");
    NodeAssert.deepEqual(kept.candidate.changedPaths, ["data.bin", "latin.txt", "search.mjs"]);
    const again = NodePath.join(run.home, "again");
    // With none of the candidate's own objects: git would fill a patch's gaps from them.
    git(run.home, "clone", "-q", "--no-local", "--single-branch", run.project, again);
    git(again, "apply", "--index", NodePath.join(run.root, "patches/A.patch"));
    NodeAssert.equal(git(again, "write-tree"), git(path, "rev-parse", "HEAD^{tree}"));
    // The branch moves on after it was taken: the evidence doesn't.
    run.commit("A", right);
    NodeAssert.deepEqual(await run.take("A"), kept);
    NodeAssert.deepEqual(await prepare(run.root, run.asked), run.begun);
  },
);

NodeTest.test(
  "nobody runs a candidate that changed what it may not, and the other is still judged",
  async (t) => {
    const run = await begin(t);
    const ran = NodePath.join(run.home, "ran");
    run.commit("A", {
      ...right,
      "search.test.mjs": `import * as fs from "node:fs"; fs.writeFileSync(${JSON.stringify(ran)}, "");`,
    });
    run.commit("B", right);
    await run.take("A");
    await run.take("B");
    const staged = await stage(run.root, run.input);
    NodeAssert.deepEqual(
      staged.answer?.slots.map((one: { slot: string }) => one.slot),
      ["baseline", "B"],
    );
    NodeAssert.equal(NodeFS.existsSync(ran), false);
    for (const round of [1, 2, 3, 4, 5]) await measure(run.root, { ...run.input, round });
    const { verdict, candidates } = await close(run.root, "completed");
    NodeAssert.deepEqual([verdict.winner, verdict.standing], ["B", "provisional"]);
    NodeAssert.deepEqual(verdict.failedGates, [{ slot: "A", gate: "path_forbidden" }]);
    NodeAssert.equal(candidates.length, 2);
    // Closed is closed, whatever is asked next.
    NodeAssert.equal((await close(run.root, "cancelled")).run.state, "completed");

    // Nor one that changed only what it may, and left more than it committed.
    const other = await begin(t);
    other.commit("A", right);
    write(other.treeOf("A").path, "notes.txt", "more");
    await other.take("A");
    const { answer } = await stage(other.root, other.input);
    NodeAssert.deepEqual(
      answer?.slots.map((one: { slot: string }) => one.slot),
      ["baseline"],
    );
  },
);

NodeTest.test(
  "an evaluator that fails, lies or hangs gives no verdict, and leaves nothing running",
  async (t) => {
    const tools = folder(t);
    const answers = async (script: string, timeoutMs = 20_000) => {
      write(tools, "fixture.mjs", script);
      return evaluate({ tools, adapter: "fixture-v1" }, { step: "candidate" }, { timeoutMs });
    };
    process.env.CONTEST_TEST_TOKEN = "made up";
    t.after(() => delete process.env.CONTEST_TEST_TOKEN);
    NodeAssert.deepEqual(
      await answers(
        'if ("CONTEST_TEST_TOKEN" in process.env) process.exit(9); process.stdout.write("{}")',
      ),
      { answer: {} },
    );
    for (const [script, why] of [
      ["process.exit(3)", /ended with 3/u],
      ['process.stdout.write("done")', /isn't JSON/u],
      ['process.stdout.write(JSON.stringify({ expected: ["d1"] }))', /expected isn't a field/u],
      ['process.stdout.write("x".repeat(3_000_000))', /said too much/u],
    ] as const) {
      NodeAssert.match((await answers(script)).failure ?? "", why);
    }
    const { failure } = await answers(
      "process.on('SIGTERM', () => {}); setInterval(() => {}, 1e3)",
      300,
    );
    NodeAssert.match(failure ?? "", /took too long/u);

    // One that leaves a process of its own holding its output.
    const kept = NodePath.join(tools, "kept");
    const { failure: held } = await answers(
      `import * as cp from "node:child_process";
import * as fs from "node:fs";
const child = cp.spawn(process.execPath, ["-e", "setInterval(() => {}, 1e3)"], { detached: true, stdio: ["ignore", "inherit", "ignore"] });
fs.writeFileSync(${JSON.stringify(kept)}, String(child.pid));
process.exit(0);`,
      1500,
    );
    process.kill(Number(NodeFS.readFileSync(kept, "utf8")), "SIGKILL");
    NodeAssert.match(held ?? "", /took too long/u);

    // The real one, stopped while a contestant of its own never answers.
    const run = await begin(t);
    const pid = NodePath.join(run.home, "pid");
    run.commit("A", {
      "search.mjs": `import * as fs from "node:fs";
export const search = (documents) => {
  if (documents.length < 9) return documents.map((one) => one.id).toSorted((a, b) => (a === "b" ? -1 : b === "b" ? 1 : a < b ? -1 : 1));
  fs.writeFileSync(${JSON.stringify(pid)}, String(process.pid));
  for (;;) {}
};`,
    });
    await run.take("A");
    await stage(run.root, run.input);
    const stopping = new AbortController();
    const measuring = measure(run.root, { ...run.input, round: 1, signal: stopping.signal });
    let over = false;
    void measuring.then(
      () => (over = true),
      () => (over = true),
    );
    while (!NodeFS.existsSync(pid) || NodeFS.readFileSync(pid, "utf8") === "") {
      NodeAssert.equal(over, false, "it ended before its contestant began");
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    stopping.abort();
    await NodeAssert.rejects(measuring, /was stopped/u);
    // It says nothing about the candidate: a step run again measures.
    NodeAssert.equal(NodeFS.existsSync(NodePath.join(run.root, "rounds/1.json")), false);
    const left = Number(NodeFS.readFileSync(pid, "utf8"));
    const alive = () => {
      try {
        return process.kill(left, 0);
      } catch {
        return false;
      }
    };
    for (let i = 0; i < 100 && alive(); i++) await new Promise((r) => setTimeout(r, 20));
    NodeAssert.equal(alive(), false);
  },
);

NodeTest.test(
  "a run that is stopped keeps a report of what it had, and one past its time gives no verdict",
  async (t) => {
    const run = await begin(t);
    run.commit("A", right);
    await run.take("A");
    const manifest = await close(run.root, "cancelled");
    NodeAssert.deepEqual(openRun(run.root), manifest);
    NodeAssert.deepEqual([manifest.run.state, manifest.verdict], ["cancelled", null]);
    // A step that ends late changes nothing in a report that is out.
    await run.take("B");
    NodeAssert.deepEqual(await close(run.root, "completed"), manifest);
    NodeAssert.equal(manifest.candidates.length, 1);
    NodeAssert.match(
      NodeFS.readFileSync(NodePath.join(run.root, "summary.md"), "utf8"),
      /Cancelled/u,
    );

    const slow = await begin(t);
    const accepted = Date.now() - slow.begun.policy.contestMinutes * 60_000 - 1;
    const begun = { ...slow.begun, run: { ...slow.begun.run, timestamps: { accepted } } };
    const round = await measure(slow.root, { ...slow.input, begun, round: 1 });
    NodeAssert.deepEqual([round.late, round.slots], [true, []]);
    NodeAssert.equal((await close(slow.root, "timed_out")).verdict, null);
  },
);

NodeTest.test(
  "a part of a run begun again after a restart gets only the time it had left, within the contest's",
  async (t) => {
    const { root, begun } = await begin(t);
    const accepted = begun.run.timestamps.accepted;
    t.mock.timers.enable({ apis: ["Date"], now: accepted });
    const minutes = (part: string) => timeLeft(root, part, 45).then((ms) => ms / 60_000);
    NodeAssert.equal(await minutes("turn-A"), 45);
    t.mock.timers.setTime(accepted + 40 * 60_000);
    NodeAssert.equal(await minutes("turn-A"), 5);
    t.mock.timers.setTime(accepted + 100 * 60_000);
    NodeAssert.equal(await minutes("stage"), 20);
    // With none left, nothing is launched: there are no tools there.
    const late = await evaluate(
      { ...evaluator, tools: "/nowhere" },
      { step: "candidate" },
      { timeoutMs: await minutes("turn-A") },
    );
    NodeAssert.deepEqual(late, { failure: "it took too long" });
  },
);

NodeTest.test(
  "cleaning up takes only what is the run's and holds nothing new, and can be repeated",
  async (t) => {
    const run = await begin(t);
    run.commit("A", right);
    write(run.treeOf("B").path, "search.mjs", "half done\n");
    NodeFS.mkdirSync(run.work);
    const branches = () => git(run.project, "branch", "--format=%(refname:short)").split("\n");
    await run.tidied();
    await run.tidied();
    NodeAssert.equal(NodeFS.existsSync(run.treeOf("A").path), false);
    NodeAssert.equal(NodeFS.existsSync(run.work), false);
    // Uncommitted work stays for a person, and so does the branch with a commit.
    NodeAssert.equal(
      NodeFS.readFileSync(NodePath.join(run.treeOf("B").path, "search.mjs"), "utf8"),
      "half done\n",
    );
    NodeAssert.deepEqual(branches(), ["main", "rival/A", "rival/B"]);
    git(run.treeOf("B").path, "checkout", "-q", "--", ".");
    // On no branch, a commit there would be lost with the worktree.
    git(run.treeOf("B").path, "checkout", "-q", "--detach");
    await run.tidied();
    NodeAssert.equal(NodeFS.existsSync(run.treeOf("B").path), true);
    git(run.treeOf("B").path, "checkout", "-q", "rival/B");
    await run.tidied();
    NodeAssert.deepEqual(branches(), ["main", "rival/A"]);
    NodeAssert.equal(NodeFS.existsSync(run.run), false);
  },
);
