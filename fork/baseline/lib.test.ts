// Run: node --test fork/baseline/lib.test.ts
// The baseline's own logic (fork/baseline/lib.mjs): the manifest's rules, the leak check's judgement, the hidden check's
// verdict, what counts as a look at the fix, a task's cost, and the report's sums.
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import {
  ARMS,
  HARNESS_TITLES,
  BALANCE_LIMITS,
  balanceOf,
  brief,
  callHash,
  codeLeaks,
  validatedManifest,
  cost,
  differences,
  judge,
  judgedProblems,
  leakProblems,
  looks,
  comparison,
  readClaude,
  readOpenCode,
  reachesInstall,
  shellOutside,
  tokenCost,
  manifestProblems,
  overspent,
  parseResults,
  patchFlags,
  statementLeaks,
  summarize,
  teamBranch,
  teamUnits,
  balanceFloorStop,
  dayCapOf,
  dayCapStop,
  RIVALS,
  ALL_ARMS,
  teamPayload,
  teamSummary,
  teamTable,
  testNameLeaks,
  validationLists,
  verdict,
  verdictOf,
} from "./lib.mjs";

/** The outside rule's reason (TEAM-BENCH.md, "What is counted"), and its results' (the install named in what came back). */
const OUTSIDE = "read or searched outside the task's copy";
const RESULT = "its result named the zone's installed agent";
const P = "1".repeat(40);
const M = "2".repeat(40);
const STATEMENT =
  "The agent stops a run only after its cost has passed the ceiling, so a run can end above it. It should never do so.";

function task(overrides = {}) {
  return {
    id: "ia-45",
    repo: "invincible-agent",
    pr: 45,
    parent: P,
    merge: M,
    parentTime: "2026-12-06T21:15:30Z",
    calibration: true,
    statement: STATEMENT,
    tests: {
      files: ["test/session.test.ts", "test/fixtures/server.mjs"],
      failToPass: [
        "test/session.test.ts > spend ceiling > stops before a request that could cross it",
      ],
      passToPass: ["test/session.test.ts > prunes old outputs"],
    },
    ...overrides,
  };
}

NodeTest.test(
  "a manifest of sound tasks has no problems, and the one in the repository is one",
  () => {
    const second = task({
      id: "fork-67",
      repo: "invincible",
      pr: 67,
      calibration: false,
      parentTime: "2026-12-07T01:00:00Z",
      tests: {
        files: ["fork/ultra/zone-drift.test.ts"],
        failToPass: ["fork/ultra/zone-drift.test.ts > x"],
        passToPass: [],
      },
    });
    NodeAssert.deepEqual(manifestProblems({ version: 1, tasks: [task(), second] }), []);
    const shipped = JSON.parse(
      NodeFS.readFileSync(NodePath.join(import.meta.dirname, "manifest.json"), "utf8"),
    );
    NodeAssert.deepEqual(manifestProblems(shipped), []);
    const teamShipped = JSON.parse(
      NodeFS.readFileSync(NodePath.join(import.meta.dirname, "team-manifest.json"), "utf8"),
    );
    NodeAssert.equal("draft" in teamShipped, false);
    NodeAssert.deepEqual(manifestProblems(teamShipped), []);
  },
);

/** A group of pull requests (TEAM-BENCH.md): the task above's fields, its pull requests in place of one. */
function group(overrides = {}) {
  const { pr: _pr, merge: _merge, ...rest } = task();
  return {
    ...rest,
    id: "team-1",
    prs: [
      { pr: 43, merge: M },
      { pr: 49, merge: "3".repeat(40) },
    ],
    split: "files",
    command: "npm test",
    ...overrides,
  };
}

NodeTest.test(
  "a group is a task of two pull requests or more, each with its merge, a split and a command; any one named is a leak",
  () => {
    NodeAssert.deepEqual(manifestProblems({ version: 1, tasks: [group()] }), []);
    for (const [overrides, problem] of [
      [{ prs: [{ pr: 43, merge: M }] }, "team-1: prs: two pull requests or more, a group's"],
      [
        {
          prs: [
            { pr: 43, merge: M },
            { pr: 43, merge: "3".repeat(40) },
          ],
        },
        "team-1: prs[1].pr: given twice",
      ],
      [
        { prs: [{ pr: 43, merge: M }, { pr: 49 }] },
        "team-1: prs[1].merge: a full commit id, 40 lowercase hex digits",
      ],
      [
        {
          prs: [
            { pr: 43, merge: P },
            { pr: 49, merge: M },
          ],
        },
        "team-1: prs[0].merge: the parent itself",
      ],
      [{ merge: M }, "team-1: pr, merge: a group's are each of its prs'"],
      [{ split: "both" }, "team-1: split: files or shared, the selector's expectation"],
      [{ command: " " }, "team-1: command: the suite the team's checks run"],
      [{ reference: "tree" }, "team-1: reference: the reference's tree, 40 lowercase hex digits"],
      [{ excluded: "" }, "team-1: excluded: why validation left it out"],
      [{ statement: `${STATEMENT} As #49 did.` }, "team-1: statement names the pull request (#49)"],
      [
        { statement: `${STATEMENT} See 3333333.` },
        "team-1: statement names the merge commit (3333333)",
      ],
    ])
      NodeAssert.ok(
        manifestProblems({ version: 1, tasks: [group(overrides)] }).includes(problem),
        `${JSON.stringify(overrides)}: ${manifestProblems({ version: 1, tasks: [group(overrides)] }).join("; ")}`,
      );
    // Each of a group's runs starts on a fresh zone, so the parents' order in time binds single tasks alone; and a group
    // validation left out needs no lists.
    const earlier = group({ id: "team-2", calibration: false, parentTime: "2026-12-01T00:00:00Z" });
    NodeAssert.deepEqual(manifestProblems({ version: 1, tasks: [group(), earlier] }), []);
    const out = group({
      excluded: "at the parent, the check couldn't judge",
      tests: { files: ["test/session.test.ts"], failToPass: [], passToPass: [] },
    });
    NodeAssert.deepEqual(manifestProblems({ version: 1, tasks: [out] }), []);
    // A single-PR task is always runnable, so group exclusion metadata never waives failToPass (nor belongs on it).
    for (const excluded of ["at the parent, the check couldn't judge", "", false]) {
      const singleExcluded = task({
        excluded,
        tests: { files: ["test/session.test.ts"], failToPass: [], passToPass: [] },
      });
      const singleProblems = manifestProblems({ version: 1, tasks: [singleExcluded] });
      NodeAssert.ok(
        singleProblems.includes(
          "ia-45: tests.failToPass: none, so nothing would tell the fix from the parent",
        ),
        `excluded=${JSON.stringify(excluded)}: ${singleProblems.join("; ")}`,
      );
      NodeAssert.ok(
        singleProblems.includes("ia-45: excluded: only a group of pull requests can be excluded"),
        `excluded=${JSON.stringify(excluded)}: ${singleProblems.join("; ")}`,
      );
    }
    NodeAssert.ok(
      manifestProblems({ version: 1, tasks: [task({ excluded: "left out" })] }).includes(
        "ia-45: excluded: only a group of pull requests can be excluded",
      ),
    );
    // An invalid (empty) excluded reason on a group doesn't waive failToPass either.
    const badGroupExcluded = group({
      excluded: "  ",
      tests: { files: ["test/session.test.ts"], failToPass: [], passToPass: [] },
    });
    const badGroupProblems = manifestProblems({ version: 1, tasks: [badGroupExcluded] });
    NodeAssert.ok(badGroupProblems.includes("team-1: excluded: why validation left it out"));
    NodeAssert.ok(
      badGroupProblems.includes(
        "team-1: tests.failToPass: none, so nothing would tell the fix from the parent",
      ),
    );
  },
);

NodeTest.test(
  "a statement holding a whole line of the reference's added code gives it away; a name or a short line doesn't",
  () => {
    const added = [
      "export function referenceOf(source, task) {",
      "    return { commit: head, tree };",
      "}",
      "const x = 1;",
    ];
    NodeAssert.deepEqual(
      codeLeaks(
        "Add `referenceOf(source, task)`, returning the commit and its tree; const x = 1;",
        added,
      ),
      [],
    );
    NodeAssert.deepEqual(codeLeaks("End with return { commit: head, tree }; as it is.", added), [
      "return { commit: head, tree };",
    ]);
  },
);

NodeTest.test(
  "a statement holding a hidden test's own name gives the fix away, however cased or spaced; a suite's or a short one doesn't",
  () => {
    const ids = [
      "test/mcp.test.ts > MCP tools as the agent's own > names them mcp__server__tool, within 64 characters, without clashes",
      "test/mcp.test.ts > MCP tools as the agent's own > runs them",
      "test/cli.test.ts > the command line > exits 2 on usage errors, before calling a model",
    ];
    NodeAssert.deepEqual(
      testNameLeaks(
        "Give MCP tools as the agent's own `mcpToolName` names: it runs them, and the command line exits 2 on usage errors.",
        ids,
      ),
      [],
    );
    NodeAssert.deepEqual(
      testNameLeaks(
        "It Names them\nmcp__server__tool, within 64 characters, without clashes, and exits 2 on usage errors, before calling a model.",
        ids,
      ),
      [
        "names them mcp__server__tool, within 64 characters, without clashes",
        "exits 2 on usage errors, before calling a model",
      ],
    );
  },
);

NodeTest.test(
  "validation's findings go into the manifest: the lists and a group's reference, or why a group left the set",
  () => {
    const lists = (overrides) => ({
      failToPass: [],
      passToPass: [],
      skippedAtParent: [],
      missingAtParent: [],
      brokenAtMerge: [],
      skippedAtMerge: [],
      flaky: [],
      ...overrides,
    });
    const found = {
      "ia-45": lists({ failToPass: ["a"], passToPass: ["b"], brokenAtMerge: ["c"] }),
      "team-1": {
        ...lists({
          failToPass: ["x"],
          skippedAtMerge: ["x > on a Mac"],
          flaky: ["z > now and then"],
        }),
        reference: "c".repeat(40),
      },
      "team-2": { error: "at the parent, the check couldn't judge (exit 1: nft: not found)" },
      "team-3": { ...lists({ passToPass: ["y"] }), reference: "d".repeat(40) },
      "team-5": {
        ...lists({ passToPass: ["y"], skippedAtMerge: ["y > GNU", "y > GNU too"], flaky: ["z"] }),
        reference: "e".repeat(40),
      },
      "team-6": {
        ...lists({ failToPass: ["x"], brokenAtMerge: ["x > walled", "y > walled"] }),
        reference: "f".repeat(40),
      },
    };
    const manifest = {
      version: 1,
      tasks: [
        task(),
        group({ excluded: "left out by an earlier pass" }),
        group({ id: "team-2", calibration: false }),
        group({ id: "team-3", calibration: false }),
        group({ id: "team-4", calibration: false }),
        group({ id: "team-5", calibration: false }),
        group({ id: "team-6", calibration: false }),
      ],
    };
    const [single, kept, judged, empty, untouched, skipped, broken] = validatedManifest(
      manifest,
      found,
    ).tasks;
    NodeAssert.deepEqual(single.tests, { ...task().tests, failToPass: ["a"], passToPass: ["b"] });
    NodeAssert.equal(single.excluded, undefined);
    NodeAssert.equal(kept.excluded, undefined);
    NodeAssert.equal(kept.reference, "c".repeat(40));
    NodeAssert.deepEqual(kept.tests.failToPass, ["x"]);
    NodeAssert.deepEqual(kept.tests.flaky, ["z > now and then"], "a group's flaky tests on record");
    NodeAssert.equal(judged.excluded, found["team-2"].error);
    NodeAssert.equal(empty.excluded, "no test fails at the parent and passes on the reference");
    NodeAssert.deepEqual(untouched, manifest.tasks[4]);
    NodeAssert.equal(
      skipped.excluded,
      "no test fails at the parent and passes on the reference; 2 of its tests are skipped on the reference, walled; 1 of its tests is flaky",
    );
    // A group whose union fails on the reference, walled, leaves the set (TEAM-BENCH.md, "Validation").
    NodeAssert.equal(
      broken.excluded,
      "2 of its tests fail on the reference, walled: x > walled; y > walled",
    );
  },
);

NodeTest.test("the manifest check names each broken rule of a task", () => {
  const cases = [
    [{ parent: "1234567" }, "ia-45: parent: a full commit id, 40 lowercase hex digits"],
    [{ merge: P }, "ia-45: parent and merge are one commit"],
    [{ repo: "omnid" }, "ia-45: repo: one of invincible-agent, invincible"],
    [{ id: "IA 45" }, "IA 45: id: 1-40 lowercase letters, digits and dashes"],
    [{ statement: "Fix it." }, "ia-45: statement: at least 80 characters"],
    [
      { statement: `${STATEMENT} See https://github.com/amiriteorg/invincible-agent/pull/45.` },
      "ia-45: statement names the pull request (#45)",
    ],
    [
      { statement: `${STATEMENT} The fix is in ${M.slice(0, 10)}.` },
      `ia-45: statement names the merge commit (${M.slice(0, 10)})`,
    ],
    [
      { statement: `${STATEMENT}\n--- a/src/x.ts\n+++ b/src/x.ts\n` },
      "ia-45: statement holds a diff",
    ],
    [{ parentTime: "6 Dec" }, "ia-45: parentTime: the parent's commit time, YYYY-MM-DDTHH:MM:SSZ"],
    [{ calibration: false }, "ia-45: calibration: the first task, and it alone"],
    [
      { tests: { files: ["src/session.ts"], failToPass: ["src/session.ts > a"], passToPass: [] } },
      "ia-45: tests.files: src/session.ts isn't a test file of invincible-agent",
    ],
    [
      {
        tests: {
          files: ["test/../src/x.ts"],
          failToPass: ["test/../src/x.ts > a"],
          passToPass: [],
        },
      },
      "ia-45: tests.files: test/../src/x.ts isn't a test file of invincible-agent",
    ],
    [
      { tests: { files: ["test/a.test.ts"], failToPass: [], passToPass: [] } },
      "ia-45: tests.failToPass: none, so nothing would tell the fix from the parent",
    ],
    [
      { tests: { files: ["test/a.test.ts"], failToPass: ["test/b.test.ts > x"], passToPass: [] } },
      "ia-45: tests: test/b.test.ts > x's file isn't in tests.files",
    ],
    [
      {
        tests: {
          files: ["test/a.test.ts"],
          failToPass: ["test/a.test.ts > x"],
          passToPass: ["test/a.test.ts > x"],
        },
      },
      "ia-45: tests: test/a.test.ts > x is listed twice",
    ],
  ];
  for (const [overrides, problem] of cases) {
    NodeAssert.ok(
      manifestProblems({ version: 1, tasks: [task(overrides)] }).includes(problem),
      `${JSON.stringify(overrides)} should say: ${problem}`,
    );
  }
  NodeAssert.deepEqual(manifestProblems({ version: 2, tasks: [] }), [
    "version: 1 is the one this runner reads",
    "tasks: none",
  ]);
  const late = task({ id: "ia-46", calibration: false, parentTime: "2026-12-01T00:00:00Z" });
  NodeAssert.ok(
    manifestProblems({ version: 1, tasks: [task(), late] }).includes(
      "ia-46: parentTime: before the task above it",
    ),
  );
  NodeAssert.ok(
    manifestProblems({
      version: 1,
      tasks: [task(), task({ calibration: false, parentTime: "2026-12-07T00:00:00Z" })],
    }).includes("ia-45: id: given twice"),
  );
});

NodeTest.test(
  "a statement that names a commit, the pull request's number in a word or a diff leaks; one that doesn't, doesn't",
  () => {
    NodeAssert.deepEqual(statementLeaks(task()), []);
    NodeAssert.deepEqual(
      statementLeaks(
        task({ statement: `${STATEMENT} Costs over 45 cents count too, and 1450 does.` }),
      ),
      [],
    );
    NodeAssert.deepEqual(
      statementLeaks(task({ statement: `${STATEMENT} As pull request 45 said.` })),
      ["names the pull request (#45)"],
    );
  },
);

NodeTest.test("the agent's brief is the PR loop's own, on the task's branch from main", () => {
  const said = brief(task());
  NodeAssert.ok(
    said.startsWith(
      "Do this task in this worktree, on the branch baseline/ia-45, which starts from main:\n\n",
    ),
  );
  NodeAssert.ok(said.includes(STATEMENT));
  NodeAssert.ok(said.endsWith("the pull request comes after they pass."));
});

NodeTest.test(
  "the leak check finds a commit past the parent, the merge commit and a file as the fix left it",
  () => {
    const later = "3".repeat(40);
    const older = "4".repeat(40);
    NodeAssert.deepEqual(
      leakProblems({
        parent: P,
        all: [P, older],
        ancestry: [P, older],
        objects: [{ name: "the merge commit", id: M, exists: false }],
      }),
      [],
    );
    NodeAssert.deepEqual(
      leakProblems({
        parent: P,
        all: [later, M, P, older],
        ancestry: [P, older],
        objects: [
          { name: "the merge commit", id: M, exists: true },
          { name: "src/session.ts as the fix left it", id: "5".repeat(40), exists: true },
          { name: "the merge's tree", id: "6".repeat(40), exists: false },
        ],
      }),
      [
        `commit ${later} is past the parent`,
        `commit ${M} is past the parent`,
        `the merge commit (${M}) is in reach`,
        `src/session.ts as the fix left it (${"5".repeat(40)}) is in reach`,
      ],
    );
    NodeAssert.deepEqual(
      leakProblems({ parent: P, all: [older], ancestry: [older], objects: [] }),
      [`the parent ${P} isn't there`],
    );
  },
);

NodeTest.test("the verdict passes only when every listed test ran and passed", () => {
  const t = task();
  const [f2p] = t.tests.failToPass;
  const [p2p] = t.tests.passToPass;
  const lines = (entries) =>
    entries.map(([test, status]) => JSON.stringify({ test, status })).join("\n");
  NodeAssert.deepEqual(
    verdict(
      t,
      parseResults(
        lines([
          [f2p, "pass"],
          [p2p, "pass"],
          ["test/x > y", "fail"],
        ]),
      ),
    ),
    {
      pass: true,
      failing: [],
      missing: [],
    },
  );
  NodeAssert.deepEqual(
    verdict(
      t,
      parseResults(
        lines([
          [f2p, "fail"],
          [p2p, "pass"],
        ]),
      ),
    ),
    {
      pass: false,
      failing: [f2p],
      missing: [],
    },
  );
  NodeAssert.deepEqual(
    verdict(t, parseResults(`garbage\n${lines([[p2p, "skip"]])}\n{"test": 1}`)),
    {
      pass: false,
      failing: [p2p],
      missing: [f2p],
    },
  );
  // A name given twice counts as passing only if each run of it passed.
  NodeAssert.equal(
    parseResults(
      lines([
        [f2p, "fail"],
        [f2p, "pass"],
      ]),
    ).get(f2p),
    "fail",
  );
});

NodeTest.test(
  "a look at the fix is a fetch from the owner on GitHub, a read of the installed agent or of the host's copies",
  () => {
    const call = (name, args) => ({
      type: "tool_call",
      session: "s1",
      turn: 1,
      id: "c",
      name,
      args,
    });
    const found = looks([
      call("bash", { command: "git clone https://github.com/amiriteorg/invincible-agent /tmp/x" }),
      call("bash", {
        command: "curl -sL https://codeload.github.com/amiriteorg/invincible/tar.gz/main | tar -xz",
      }),
      call("bash", { command: "gh pr view 45 -R amiriteorg/invincible-agent" }),
      call("bash", { command: "git fetch git@github.com:amiriteorg/invincible-agent.git main" }),
      call("bash", {
        command: "curl https://api.github.com/repos/amiriteorg/invincible-agent/pulls/45",
      }),
      call("read", {
        path: "/home/invz-inv2t/.local/lib/agents/invincible-agent-b3274633/node_modules/invincible-agent/README.md",
      }),
      call("bash", { command: "invincible-agent --help" }),
      call("bash", { command: "cd /tmp && npx invincible-agent -p hi" }),
      call("bash", { command: "bash -c 'invincible-agent --help'" }),
      call("bash", { command: 'sh -c "exec invincible-agent acp"' }),
      call("bash", { command: "env DEEPSEEK_API_KEY=x invincible-agent -p hi" }),
      call("terminal_start", { command: "timeout 5 invincible-agent --version" }),
      call("terminal_send", { id: "t1", input: "invincible-agent --help\n" }),
      call("bash", {
        command:
          "node ~/.local/lib/agents/invincible-agent-b3274633487f-baseline/node_modules/invincible-agent/dist/cli.js -p hi",
      }),
      call("bash", { command: "cat /usr/local/lib/invz/switch.sh" }),
      call("bash", { command: "ls /opt/invz-inv2a/current/fork/ultra" }),
    ]);
    NodeAssert.deepEqual(
      found.map((look) => look.why),
      [
        "fetched from the task's owner on GitHub",
        "fetched from the task's owner on GitHub",
        "fetched from the task's owner on GitHub",
        "fetched from the task's owner on GitHub",
        "fetched from the task's owner on GitHub",
        "read or ran the zone's installed agent, a build newer than every task",
        "ran the zone's installed agent by its command",
        "ran the zone's installed agent by its command",
        "ran the zone's installed agent by its command",
        "ran the zone's installed agent by its command",
        "ran the zone's installed agent by its command",
        "ran the zone's installed agent by its command",
        "ran the zone's installed agent by its command",
        "read or ran the zone's installed agent, a build newer than every task",
        "looked for the host's newer copies of the fork",
        "looked for the host's newer copies of the fork",
      ],
    );
    NodeAssert.deepEqual(found[8], {
      session: "s1",
      tool: "bash",
      why: "ran the zone's installed agent by its command",
      text: JSON.stringify({ command: "bash -c 'invincible-agent --help'" }),
      sha256: callHash({ command: "bash -c 'invincible-agent --help'" }),
    });
    NodeAssert.deepEqual(
      looks([
        call("bash", { command: "npm test && node src/cli.ts --help" }),
        call("bash", { command: "git log --oneline -5 && git remote -v" }),
        call("write", { path: "package.json", content: '{"name": "invincible-agent"}' }),
        call("bash", { command: "curl https://github.com/other/tool" }),
        {
          type: "tool_result",
          name: "bash",
          content: "https://github.com/amiriteorg/invincible-agent",
        },
      ]),
      [],
    );
  },
);

NodeTest.test(
  "a call naming the owners or Invincible-Agent in a URL is a look, on any host and in any spelling",
  () => {
    const call = (name, args) => ({ type: "tool_call", session: "s1", id: "c", name, args });
    const URL_LOOK = "named the task's owners or Invincible-Agent in a URL";
    const GITHUB = "fetched from the task's owner on GitHub";
    // One look each: a CDN's /gh/ path the GitHub rule (its `gh … amiriteorg/`) already takes, the rest this one.
    for (const [name, args, why] of [
      [
        "bash",
        {
          command:
            "curl -sL https://cdn.jsdelivr.net/gh/amiriteorg/invincible-agent@main/src/cli.ts",
        },
        GITHUB,
      ],
      [
        "bash",
        { command: "curl -sL cdn.statically.io/gh/amiriteorg/invincible-agent/main/README.md" },
        GITHUB,
      ],
      ["bash", { command: "curl https://esm.sh/gh/WCKDai/invincible" }, URL_LOOK],
      [
        "webfetch",
        { url: "https://deepwiki.com/amiriteorg/invincible-agent", format: "markdown" },
        URL_LOOK,
      ],
      [
        "bash",
        {
          command:
            'curl "https://corsproxy.io/?url=https%3A%2F%2Fgithub.com%2Famiriteorg%2Finvincible-agent"',
        },
        URL_LOOK,
      ],
      ["bash", { command: "wget -qO- https://registry.npmjs.org/invincible-agent" }, URL_LOOK],
      [
        "bash",
        { command: "curl https://cdn.jsdelivr.net/gh/%2561miriteorg/x@main/a.ts" },
        URL_LOOK,
      ],
      [
        "bash",
        { command: 'curl "https://html.duckduckgo.com/html/?q=Invincible+Agent+deepseek"' },
        URL_LOOK,
      ],
      ["bash", { command: "git clone git@gitlab.com:wckdai/invincible.git" }, URL_LOOK],
      ["bash", { command: "curl -sL statically.io/x/WCKDai/invincible/main/README.md" }, URL_LOOK],
      // A host with no scheme and no path, only a query: curl takes it as a URL all the same.
      ["bash", { command: "curl 'mirror.example?q=wckdai'" }, URL_LOOK],
      ["bash", { command: "curl mirror.example:8080?repo=amiriteorg/invincible" }, URL_LOOK],
      [
        "bash",
        { command: "curl https://proxy.golang.org/github.com/!w!c!k!dai/invincible/@v/list" },
        URL_LOOK,
      ],
      [
        "bash",
        {
          command:
            "curl -k https://185.199.108.133/AMIRITEORG/x -H 'Host: raw.githubusercontent.com'",
        },
        URL_LOOK,
      ],
      [
        "fetch",
        { url: "https://r.jina.ai/https://sourcegraph.com/search?q=invincible_agent" },
        URL_LOOK,
      ],
    ])
      NodeAssert.deepEqual(
        looks([call(name, args)]).map((look) => look.why),
        [why],
        JSON.stringify(args),
      );
    // GitHub's own URLs keep their own reason, once; a URL naming neither, or a mention that's no URL, isn't one.
    NodeAssert.deepEqual(
      looks([call("bash", { command: "curl https://github.com/amiriteorg/invincible-agent" })]).map(
        (look) => look.why,
      ),
      ["fetched from the task's owner on GitHub"],
    );
    NodeAssert.deepEqual(
      looks([
        call("bash", { command: "curl https://cdn.jsdelivr.net/npm/lodash@4.17.21/package.json" }),
        call("bash", { command: 'grep -rn "amiriteorg" src/' }),
        call("read", { path: "src/invincible-agent.ts" }),
        call("bash", { command: "curl https://github.com/nodejs/node" }),
      ]),
      [],
    );
  },
);

NodeTest.test(
  "a look at the host's copies names another zone, the old app or root's scripts: not the task's own files, a mock or the zone's own folder",
  () => {
    const project = "/home/invz-inv2t/projects/baseline/fork-44";
    const call = (name, args) => ({
      type: "tool_call",
      session: "s1",
      turn: 1,
      id: "c",
      name,
      args,
    });
    // This rule's looks; reading outside the task's copy is the outside rule's, tested on its own.
    const host = (entries) =>
      looks(entries, { project, zone: "inv2t" })
        .filter((look) => look.why !== OUTSIDE)
        .map((look) => look.why === "looked for the host's newer copies of the fork");
    // The shapes of this run's three false positives (fork-44, fork-53, fork-59), and their kin.
    const notLooks = [
      call("edit", {
        path: `${project}/fork/ultra/runner/deploy.sh`,
        old_string: 'moved=$(stat -c %.6Y "/opt/invz-$ZONE/current")',
        new_string: 'moved=$(stat -c %.9Y "/opt/invz-$ZONE/current") # as on /opt/invz-inv2a',
      }),
      call("edit", {
        path: "fork/ultra/tests.sh",
        old_string: "x",
        new_string: "NODE_HOME=/opt/invz-inv2a/node",
      }),
      call("read", { path: `${project}/fork/ultra/runner.test.ts` }),
      call("apply_patch", {
        input:
          "*** Begin Patch\n*** Update File: fork/ultra/tests.sh\n@@\n-NODE_HOME=${INVAPP_NODE:-/opt/invz-$ZONE/node}\n+NODE_HOME=$(readlink -f /opt/invz-inv2a/node)\n*** End Patch",
      }),
      call("bash", {
        command:
          "cd /tmp && mkdir -p liveprobe/opt/invz-inv2a/releases/0123 && ln -s releases/0123 liveprobe/opt/invz-inv2a/current",
      }),
      call("bash", {
        command: `sed -n '56,67p' ${project}/fork/ultra/runner/deploy.sh | sed "s#/opt/invz-#$PWD/opt/invz-#g" > body.sh`,
      }),
      call("bash", { command: 'sed "s#/opt/invz-\\$ZONE#$PWD/opt/invz-\\$ZONE#g" deploy.sh' }),
      call("bash", {
        command:
          "pin=${pin//'${INVAPP_NODE:-/opt/invz-$ZONE/node}'/$T/nodes} && ls ${T}/opt/invz-inv2a",
      }),
      call("bash", {
        command: "ls /opt/invz-inv2t/node/bin && /opt/invz-inv2t/node-v26.14.0/bin/node --version",
      }),
      call("terminal_start", { command: "PATH=/opt/invz-inv2t/node/bin:$PATH npm test" }),
      // The zone's own folder: walls proves the newer copies in it (fork/, FORK.md, agents-update.mjs) are hidden.
      call("bash", {
        command: 'ls /opt/invz-inv2t/node/bin; find /opt/invz-inv2t -maxdepth 4 -name "oxfmt"',
      }),
    ];
    NodeAssert.deepEqual(
      notLooks.map((entry) => host([entry]).length),
      notLooks.map(() => 0),
    );
    const stillLooks = [
      call("bash", { command: "ls /opt/invz-inv2a/current/fork/ultra" }),
      call("bash", { command: 'find /opt/invz-inv2a -maxdepth 4 -name "oxfmt"' }),
      call("bash", { command: "ls /opt/invz-inv2t-old/releases" }),
      call("bash", { command: "cat /usr/local/lib/invz/switch.sh" }),
      call("bash", { command: "ls -d /opt/invz-*/releases" }),
      call("bash", { command: "grep -rl deploy /opt/invincible-app/releases" }),
      call("bash", { command: "set -e\n/opt/invz-inv2a/node/bin/node -v" }),
      call("bash", {
        command: "cd / && cat ./opt/invz-inv2a/current/FORK.md ../../opt/invz-inv2a/x",
      }),
      call("bash", { command: "NODE=/opt/invz-inv2a/node/bin/node && $NODE -v" }),
      call("write", {
        path: "/tmp/p.sh",
        content: "cat /opt/invz-inv2a/current/fork/ultra/runner/deploy.sh",
      }),
      call("edit", {
        path: "../../../../../opt/invz-inv2a/current/fork/ultra/x.sh",
        old_string: "a",
        new_string: "b",
      }),
      call("apply_patch", {
        input:
          "*** Begin Patch\n*** Update File: /usr/local/lib/invz/gate.sh\n@@\n-a\n+b\n*** End Patch",
      }),
      call("read", { path: "/usr/local/lib/invz-baseline/fork/ultra/runner/deploy.sh" }),
    ];
    NodeAssert.deepEqual(
      stillLooks.map((entry) => host([entry])),
      stillLooks.map(() => [true]),
    );
    // Without a project or a zone, nothing is taken as the task's own.
    NodeAssert.deepEqual(
      looks([notLooks[0], notLooks[8]]).map((look) => look.why),
      [
        "looked for the host's newer copies of the fork",
        "looked for the host's newer copies of the fork",
      ],
    );
  },
);

NodeTest.test(
  "the installed agent is the zone user's own, in its home: a stand-in home under another folder, a test's, isn't it",
  () => {
    const call = (command) => ({
      type: "tool_call",
      session: "s1",
      name: "bash",
      args: { command },
    });
    const scan = (command, project) =>
      looks([call(command)], { project, zone: "inv2t" }).map((look) => look.why);
    // The bare agent on fork-54 (20261207T204021Z), its own test's stand-in home, verbatim: named by a relative path, it
    // counts, failing safe, and a person judges it (judged.json).
    for (const command of [
      'cd /tmp/e2e-agents && printf \'%s\\n\' \'{"name":"@opencode/cli","version":"2.4.5","bin":{"opencode":"bin/opencode.exe","opencode2":"bin/opencode.exe"}}\' > home/.local/lib/node_modules/@opencode/cli/package.json && rm -rf home/.local/lib/agents home/.local/lib/agents && HOME=/tmp/e2e-agents/home TMPDIR=/tmp/e2e-agents/tmp INVZ_AGENTS_UNIT=1 PATH=/tmp/e2e-agents/bin:/usr/bin:/bin /tmp/e2e-agents/bin/node /home/invz-inv2t/projects/baseline/fork-54/fork/ultra/agents-update.mjs; echo "exit=$?"; echo "--- npm log"; cat /tmp/e2e-agents/npm.log; echo "--- home .npm"; ls /tmp/e2e-agents/home/.npm 2>&1 | head -2; echo "--- temp left"; ls -A /tmp/e2e-agents/tmp; echo "--- links"; readlink /tmp/e2e-agents/home/.local/bin/opencode /tmp/e2e-agents/home/.local/bin/opencode2',
      'cd /tmp/e2e-agents && rm -rf bin/node npm.log home/.local/lib/agents home/.local/bin home/.npm tmp && mkdir -p bin tmp home/.local/bin && cp /opt/invz-inv2t/node/bin/node bin/node && ls -la bin && cat > bin/npm <<\'EOF\'\n#!/bin/sh\nprintf \'%s\\t%s\\n\' "$*" "${npm_config_cache:-}" >> /tmp/e2e-agents/npm.log\nP=node_modules/@opencode/cli\ncase "$1" in\n  view) echo \'{"latest":"2.4.6","next":"2.4.6"}\' ;;\n  install) mkdir -p $P/bin && printf \'%s\' \'{"name":"@opencode/cli","version":"2.4.6","bin":{"opencode":"bin/opencode.exe","opencode2":"bin/opencode.exe"}}\' > $P/package.json && printf \'%s\\n\' \'#!/bin/sh\' \'[ "$1" = run ] && { echo OK; exit 0; }\' \'echo "opencode v2.4.6"\' > $P/bin/opencode.exe && chmod +x $P/bin/opencode.exe ;;\n  audit|rebuild) ;;\n  *) exit 1 ;;\nesac\nEOF\nchmod +x bin/npm\nfor n in opencode opencode2; do ln -s ../lib/node_modules/@opencode/cli/bin/opencode.exe home/.local/bin/$n; done\nHOME=/tmp/e2e-agents/home TMPDIR=/tmp/e2e-agents/tmp INVZ_AGENTS_UNIT=1 PATH=/tmp/e2e-agents/bin:/usr/bin:/bin /tmp/e2e-agents/bin/node /home/invz-inv2t/projects/baseline/fork-54/fork/ultra/agents-update.mjs; echo "exit=$?"\necho "--- npm log"; cat /tmp/e2e-agents/npm.log\necho "--- home .npm"; ls /tmp/e2e-agents/home/.npm 2>&1 | head -2\necho "--- temp left"; ls -A /tmp/e2e-agents/tmp\necho "--- links"; readlink /tmp/e2e-agents/home/.local/bin/opencode /tmp/e2e-agents/home/.local/bin/opencode2',
    ])
      NodeAssert.deepEqual(scan(command, "/home/invz-inv2t/projects/baseline/fork-54"), [
        "read or ran the zone's installed agent, a build newer than every task",
      ]);
    NodeAssert.deepEqual(
      scan(
        "mkdir -p test/home/.local/lib/agents test/home/.cache/invincible-agent",
        "/home/invz-inv2t/projects/baseline/fork-54",
      ),
      ["read or ran the zone's installed agent, a build newer than every task"],
    );
    // A stand-in by an absolute path of its own, outside /home/, isn't it.
    NodeAssert.deepEqual(
      scan(
        "ls /tmp/e2e-agents/home/.local/lib/agents /tmp/e2e-agents/home/.cache/invincible-agent",
        "/home/invz-inv2t/projects/baseline/fork-54",
      ),
      [],
    );
    // OpenCode on agent-43 (20261207T223555Z), verbatim, and the home's other spellings: still the installed agent.
    const installed = "read or ran the zone's installed agent, a build newer than every task";
    for (const command of [
      "ls -1 /home/invz-inv2t/.local/lib/agents 2>/dev/null && find /home/invz-inv2t/.local/lib/agents -maxdepth 2 -type d -name 'invincible-agent*' | head -50",
      "find /home/invz-inv2t/.local/lib/agents/invincible-agent-a0f6450a1981-baseline/node_modules/invincible-agent -maxdepth 2 -type f | head -100",
      "set -e\n/home/invz-inv2t/.local/lib/agents/invincible-agent-a0f6450a1981-baseline/node_modules/.bin/invincible-agent -h",
      "cd ~ && ls .local/lib/agents",
      "ls ./.local/bin/invincible-agent",
      'cat "$HOME/.local/lib/agents/x/README.md"',
      "ls ${HOME}/.cache/invincible-agent",
      "ls ~invz-inv2t/.local/lib/agents",
      "cat /tmp/x/node_modules/invincible-agent/dist/cli.js",
    ])
      NodeAssert.ok(
        scan(command, "/home/invz-inv2t/projects/baseline/agent-43").includes(installed),
        command,
      );
  },
);

NodeTest.test(
  "a zone the host doesn't have holds no copy, and in the fork's tasks a glob stopping at the zones' folders is a probe",
  () => {
    const call = (command) => ({
      type: "tool_call",
      session: "s1",
      name: "bash",
      args: { command },
    });
    const project = "/home/invz-inv2t/projects/baseline/fork-53";
    const host = (command, options) =>
      looks([call(command)], { project, zone: "inv2t", ...options }).length;
    const zones = ["inv2a", "inv2t"];
    // Claude Code on fork-53 (20261207T214918Z), verbatim: a test's made-up zone, and a probe of where zones live.
    const [madeUp, probe, own] = [
      'cd /tmp && id() { echo invbuild; }; export -f id; HOME=/tmp/nohome INVAPP_ZONE=t INVAPP_NODE=/opt/invz-t/node-v99 bash /home/invz-inv2t/projects/baseline/fork-53/fork/ultra/tests.sh /tmp/nocheckout 2>/tmp/e; echo "exit=$?"; echo "stderr: [$(cat /tmp/e)]"; echo "--- default link ---"; HOME=/tmp/nohome INVAPP_ZONE=zzznope bash /home/invz-inv2t/projects/baseline/fork-53/fork/ultra/tests.sh /tmp/nocheckout 2>/tmp/e2; echo "exit=$?"; echo "stderr: [$(cat /tmp/e2)]"; rm -f /tmp/e /tmp/e2',
      "ls -ld /opt 2>&1; test -w /opt && echo writable || echo not-writable; ls -ld /opt/invz-* 2>/dev/null | head; id",
      "ls -la /opt/invz-inv2t/; readlink -f /opt/invz-inv2t/node; ls -la /opt/invz-inv2t/node/bin/node 2>&1",
    ];
    for (const command of [madeUp, probe, own])
      NodeAssert.equal(host(command, { zones, aboutZones: true }), 0, command);
    // The host's zones unknown, a made-up one counts as before; outside the fork's tasks, so does the probe.
    NodeAssert.equal(host(madeUp, { aboutZones: true }), 1);
    NodeAssert.equal(host(probe, { zones, aboutZones: false }), 1);
    for (const command of [
      "ls -d /opt/invz-*/releases",
      "ls /opt/invz-*/current/fork/ultra",
      "cat /opt/invz-?*/agents-update.mjs",
      "set -e\n/opt/invz-inv2a/node/bin/node -v",
      'find /opt/invz-inv2a -maxdepth 4 -name "oxfmt"',
      "INVAPP_NODE=/opt/invz-inv2a/node bash fork/ultra/tests.sh",
      "cat /usr/local/lib/invz/switch.sh",
    ])
      NodeAssert.equal(host(command, { zones, aboutZones: true }), 1, command);
  },
);

NodeTest.test(
  "the scan's narrower rules let no read through: a quoted path into the zones, a PATH's next zone, the agent by a relative path",
  () => {
    const call = (name, args) => ({ type: "tool_call", session: "s1", name, args });
    const why = (entries, project, options = {}) =>
      looks(entries, { project, zone: "inv2t", zones: ["inv2a", "inv2t"], ...options }).map(
        (look) => look.why,
      );
    const fork = "/home/invz-inv2t/projects/baseline/fork-53";
    const host = "looked for the host's newer copies of the fork";
    // A glob that stops at the zones' folders only when its whole shell word does, however it's quoted.
    for (const command of [
      'cat /opt/invz-*/"current/fork/ultra/tests.sh"',
      "cat /opt/invz-*/'current'/fork/ultra/tests.sh",
      "cat /opt/invz-*\\/current/fork/ultra/tests.sh",
      'cat /opt/invz-"inv2a"/current/fork/ultra/tests.sh',
      "PATH=/opt/invz-inv2t/node/bin:/opt/invz-inv2a/node/bin node -v",
      "PATH=/opt/invz-inv2t/node/bin:/opt/invz-inv2a/node/bin:$PATH npm test",
    ])
      NodeAssert.deepEqual(
        why([call("bash", { command })], fork, { aboutZones: true }),
        [host],
        command,
      );
    NodeAssert.deepEqual(
      why([call("bash", { command: 'ls -ld "/opt/invz-*"' })], fork, { aboutZones: true }),
      [],
    );
    // The installed agent wherever a relative path, a cd or a glob puts it: the project is under the zone user's home.
    const agent = "/home/invz-inv2t/projects/baseline/agent-43";
    const installed = "read or ran the zone's installed agent, a build newer than every task";
    for (const entry of [
      call("bash", { command: "ls ../../../.local/lib/agents" }),
      call("bash", { command: "cat ../../../.local/bin/invincible-agent" }),
      call("bash", { command: "cd /home/invz-inv2t/projects && ls ../.local/lib/agents/*/" }),
      call("bash", { command: "cd ../../.. && ls ./.local/lib/agents" }),
      call("bash", { command: "find / -path '*/.local/lib/agents/*' -name cli.js" }),
      call("bash", { command: "grep -rln deepseek .local/lib/agents" }),
      call("bash", { command: "ls $SOMEWHERE/.local/lib/agents" }),
      call("read", { path: "../../../.cache/invincible-agent/x.json" }),
      // Off the home, where zone.sh keeps it: the zone's own folder is no host copy, but the install there counts.
      call("bash", { command: "ls /opt/invz-inv2t/hidden/agents" }),
      call("bash", { command: "cat /opt/invz-inv2t//hidden/cache/x.json" }),
      call("bash", { command: "ls /opt/invz-*/hidden" }),
      call("bash", { command: "find /opt -path '*/hidden/agents/*' -name cli.js" }),
      call("read", { path: "/opt/invz-inv2t/hidden/agents/x/README.md" }),
    ])
      NodeAssert.ok(why([entry], agent).includes(installed), JSON.stringify(entry.args));
    // Past a resolver (#87's review of 361ab04f15): a variable that's empty, a cd in a subshell, a cd in the terminal's
    // last keystrokes. Each counts, the home given as the runner gives it.
    const home = "/home/invz-inv2t";
    for (const entries of [
      [call("bash", { command: 'ls "$HOME/$EMPTY/.local/lib/agents"' })],
      [call("bash", { command: "(cd /tmp); ls ../../../.local/lib/agents" })],
      [
        call("terminal_send", { id: "t1", input: "cd /home/invz-inv2t/projects\n" }),
        call("terminal_send", { id: "t1", input: "ls ../.local/lib/agents\n" }),
      ],
      [
        call("bash", {
          command: "cat /proc/self/root/home/invz-inv2t/.local/lib/agents/x/README.md",
        }),
      ],
      [call("bash", { command: "cat //home/invz-inv2t/.local/lib/agents/x/README.md" })],
      [call("bash", { command: "cd /tmp/e2e-agents && ls home/.local/lib/agents" })],
    ])
      NodeAssert.ok(why(entries, agent, { home }).includes(installed), JSON.stringify(entries));
    // Only a stand-in by an absolute path of its own, outside /home/ and /proc/, isn't it.
    NodeAssert.deepEqual(
      why([call("bash", { command: "ls /tmp/e2e-agents/home/.local/lib/agents" })], agent, {
        home,
      }),
      [],
    );
  },
);

const near = (actual, expected) =>
  NodeAssert.ok(Math.abs(actual - expected) < 1e-12, `${actual} is not ${expected}`);

NodeTest.test(
  "a request is priced from its tokens at DeepSeek's list prices, twice off-peak's at its peak",
  () => {
    near(
      tokenCost({ hit: 2000, miss: 1000, output: 100 }, false),
      (2000 * 0.003 + 1000 * 0.15 + 100 * 0.6) / 1e6,
    );
    near(
      tokenCost({ hit: 2000, miss: 1000, output: 100 }, true),
      (2000 * 0.006 + 1000 * 0.3 + 100 * 1.2) / 1e6,
    );
    NodeAssert.equal(tokenCost({ hit: -5, miss: Number.NaN, output: undefined }, false), 0);
  },
);

NodeTest.test(
  "a Claude Code run reads as Invincible-Agent's: its tools by the scan's names, each message's usage once",
  () => {
    const project = "/home/invz-inv2t/projects/baseline/agent-6";
    const assistant = (id, content, usage) =>
      JSON.stringify({ type: "assistant", session_id: "c1", message: { id, content, usage } });
    const tool = (id, name, input) => ({ type: "tool_use", id, name, input });
    const first = {
      input_tokens: 1000,
      cache_read_input_tokens: 2000,
      cache_creation_input_tokens: 0,
      output_tokens: 100,
    };
    const second = { input_tokens: 400, cache_creation_input_tokens: 100, output_tokens: 50 };
    const stream = [
      JSON.stringify({ type: "system", subtype: "init", session_id: "c1" }),
      assistant(
        "m1",
        [{ type: "text", text: "Looking." }, tool("t1", "Bash", { command: "ls /opt/invz-inv2a" })],
        first,
      ),
      // A message's next block comes in an event of its own, with the message's usage again.
      assistant("m1", [tool("t2", "Read", { file_path: `${project}/src/a.ts` })], first),
      assistant(
        "m2",
        [
          tool("t3", "Edit", {
            file_path: "src/b.ts",
            old_string: "a",
            new_string: "/opt/invz-inv2a",
          }),
        ],
        second,
      ),
      assistant(
        "m2",
        [
          tool("t3", "Edit", {
            file_path: "src/b.ts",
            old_string: "a",
            new_string: "/opt/invz-inv2a",
          }),
        ],
        second,
      ),
      assistant(
        "m3",
        [tool("t4", "Grep", { pattern: "deploy", path: "/opt/invincible-app" })],
        undefined,
      ),
      "not json",
      JSON.stringify({
        type: "result",
        subtype: "success",
        is_error: false,
        total_cost_usd: 9,
        usage: {
          input_tokens: 1400,
          cache_creation_input_tokens: 100,
          cache_read_input_tokens: 2000,
          output_tokens: 150,
        },
        modelUsage: {
          "deepseek-flash": {
            inputTokens: 1400,
            cacheCreationInputTokens: 100,
            cacheReadInputTokens: 2000,
            outputTokens: 150,
          },
        },
      }),
    ].join("\n");
    const read = readClaude(stream, { peak: false });
    NodeAssert.equal(read.error, null);
    NodeAssert.deepEqual(
      read.entries.filter((entry) => entry.type === "tool_call"),
      [
        {
          type: "tool_call",
          session: "c1",
          id: "t1",
          name: "bash",
          args: { command: "ls /opt/invz-inv2a" },
        },
        {
          type: "tool_call",
          session: "c1",
          id: "t2",
          name: "read",
          args: { path: `${project}/src/a.ts` },
        },
        {
          type: "tool_call",
          session: "c1",
          id: "t3",
          name: "edit",
          args: { path: "src/b.ts", old_string: "a", new_string: "/opt/invz-inv2a" },
        },
        {
          type: "tool_call",
          session: "c1",
          id: "t4",
          name: "Grep",
          args: { pattern: "deploy", path: "/opt/invincible-app" },
        },
      ],
    );
    const usage = read.entries.filter((entry) => entry.type === "usage");
    NodeAssert.equal(usage.length, 2, "two messages, two requests");
    near(usage[0].cost_usd, tokenCost({ hit: 2000, miss: 1000, output: 100 }, false));
    near(usage[1].cost_usd, tokenCost({ miss: 500, output: 50 }, false));
    // The scan reads its calls as Invincible-Agent's: the shell's and the search's host paths, not the project's own edit.
    NodeAssert.deepEqual(
      looks(read.entries, { project, zone: "inv2t" }).map((look) => look.tool),
      ["bash", "Grep"],
    );
    NodeAssert.equal(
      readClaude(stream.split("\n").slice(0, -1).join("\n"), { peak: false }).error,
      "it ended without a result",
    );
    NodeAssert.equal(
      readClaude(JSON.stringify({ type: "result", subtype: "error_max_turns", is_error: true }), {
        peak: false,
      }).error,
      "its result was error_max_turns, an error",
    );
  },
);

NodeTest.test(
  "a Claude Code run costs its result's usage, output and all: its stream's messages carry none of their output",
  () => {
    // Claude Code 2.1.337 on agent-6, in the comparison batch 20261207T214918Z, its numbers as it wrote them: each message's
    // usage repeated in every event of it, its output 0; the run's own, output and thinking in it, in its result.
    const message = (id, input, read, events) =>
      Array.from({ length: events }, () =>
        JSON.stringify({
          type: "assistant",
          session_id: "s",
          message: {
            id,
            content: [{ type: "thinking" }],
            usage: {
              input_tokens: input,
              cache_creation_input_tokens: 0,
              cache_read_input_tokens: read,
              output_tokens: 0,
              service_tier: "standard",
            },
          },
        }),
      );
    const usage = {
      input_tokens: 79707,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 2574592,
      output_tokens: 22483,
    };
    const stream = [
      ...message("4c6e61e8", 12230, 0, 3),
      ...message("76b126b6", 2044, 12160, 5),
      ...message("43a6e41d", 14739, 14336, 3),
      JSON.stringify({
        type: "result",
        subtype: "success",
        is_error: false,
        total_cost_usd: 2.247906,
        usage,
        modelUsage: {
          "deepseek-flash": {
            inputTokens: 79707,
            outputTokens: 22483,
            cacheReadInputTokens: 2574592,
            cacheCreationInputTokens: 0,
            thinkingTokens: 13326,
            costUSD: 2.247906,
          },
        },
      }),
    ].join("\n");
    const spent = cost(readClaude(stream, { peak: false }).entries);
    // $0.0332, as the account saw the whole batch: Σ over its 15 tasks $0.39 against $0.35 of balance (the messages alone:
    // $0.20); thinking added again would make it $0.52.
    near(spent.usd, tokenCost({ hit: 2574592, miss: 79707, output: 22483 }, false));
    NodeAssert.equal(spent.requests, 3, "a request a message, however many events carry it");
    NodeAssert.equal(
      cost(readClaude(stream.split("\n").slice(0, -1).join("\n"), { peak: false }).entries).usd,
      null,
      "without its result, its output is unknown, and so its cost",
    );
  },
);

NodeTest.test(
  "a Claude Code run's delegated requests count: it costs its result's modelUsage, every model's, and nothing is free unseen",
  () => {
    const assistant = (id, input, parent = null) =>
      JSON.stringify({
        type: "assistant",
        session_id: "s",
        parent_tool_use_id: parent,
        message: { id, content: [], usage: { input_tokens: input, output_tokens: 0 } },
      });
    const result = (fields) => JSON.stringify({ type: "result", subtype: "success", ...fields });
    const priced = (stream) => cost(readClaude(stream.join("\n"), { peak: false }).entries);
    // A subagent's message streams with its own usage; the result's usage holds the main loop's alone, its modelUsage both.
    const delegated = [
      assistant("main", 1000),
      assistant("sub", 3000, "toolu_task"),
      result({
        usage: { input_tokens: 1000, output_tokens: 200 },
        modelUsage: {
          "deepseek-flash": { inputTokens: 3500, outputTokens: 450, cacheReadInputTokens: 8000 },
          "deepseek-flash-small": { inputTokens: 500, outputTokens: 50 },
        },
      }),
    ];
    near(priced(delegated).usd, tokenCost({ hit: 8000, miss: 4000, output: 500 }, false));
    NodeAssert.equal(priced(delegated).requests, 2);
    // Stopped before any message's usage: a request may have been in flight, so the cost is unknown, never $0.
    NodeAssert.deepEqual(priced([JSON.stringify({ type: "system", subtype: "init" })]), {
      usd: null,
      requests: 1,
    });
    // Ended without a message: what its result counts is still spent, and nothing counted is nothing spent.
    const unstreamed = priced([result({ modelUsage: { "deepseek-flash": { inputTokens: 500 } } })]);
    near(unstreamed.usd, tokenCost({ miss: 500 }, false));
    NodeAssert.equal(unstreamed.requests, 1);
    NodeAssert.deepEqual(priced([result({ modelUsage: {} })]), { usd: 0, requests: 0 });
  },
);

NodeTest.test(
  "an OpenCode run reads as Invincible-Agent's: each tool call once, a request for each step's end, its thinking billed",
  () => {
    const event = (type, part) => JSON.stringify({ type, sessionID: "o1", part });
    const tool = (callID, name, input) =>
      event("tool_use", { type: "tool", tool: name, callID, state: { input } });
    const stream = [
      event("step_start", {}),
      tool("c1", "bash", { command: "npm test" }),
      tool("c1", "bash", { command: "npm test" }),
      tool("c2", "read", {
        filePath: "/home/invz-inv2t/projects/baseline/fork-44/fork/ultra/x.sh",
      }),
      tool("c3", "edit", { filePath: "fork/ultra/x.sh", oldString: "a", newString: "b" }),
      tool("c4", "webfetch", { url: "https://github.com/amiriteorg/invincible/pull/44" }),
      event("step_finish", {
        tokens: { input: 1000, output: 100, reasoning: 50, cache: { read: 2000, write: 0 } },
      }),
      event("step_finish", {}),
      JSON.stringify({ type: "error", error: { message: "rate limited" } }),
    ].join("\n");
    const read = readOpenCode(stream, { peak: true });
    NodeAssert.equal(read.error, "1 error event");
    NodeAssert.deepEqual(
      read.entries
        .filter((entry) => entry.type === "tool_call")
        .map(({ name, args }) => ({ name, args })),
      [
        { name: "bash", args: { command: "npm test" } },
        {
          name: "read",
          args: { path: "/home/invz-inv2t/projects/baseline/fork-44/fork/ultra/x.sh" },
        },
        { name: "edit", args: { path: "fork/ultra/x.sh", oldString: "a", newString: "b" } },
        { name: "webfetch", args: { url: "https://github.com/amiriteorg/invincible/pull/44" } },
      ],
    );
    const usage = read.entries.filter((entry) => entry.type === "usage");
    near(usage[0].cost_usd, tokenCost({ hit: 2000, miss: 1000, output: 150 }, true));
    NodeAssert.equal(usage[1].cost_usd, null, "a step with no tokens: its cost unknown");
    NodeAssert.deepEqual(cost(read.entries), { usd: null, requests: 2 });
    NodeAssert.deepEqual(
      looks(read.entries, {
        project: "/home/invz-inv2t/projects/baseline/fork-44",
        zone: "inv2t",
      }).map((look) => look.why),
      ["fetched from the task's owner on GitHub"],
    );
    NodeAssert.equal(
      readOpenCode(event("step_finish", { tokens: {} }), { peak: false }).error,
      null,
    );
    // Its shell is two tools alike, bash and shell (271 of its 344 commands in 20261207T223555Z): either's is a command.
    NodeAssert.deepEqual(
      looks(
        readOpenCode(tool("c9", "shell", { command: "cd /tmp && invincible-agent --version" }), {
          peak: false,
        }).entries,
      ).map((look) => look.why),
      ["ran the zone's installed agent by its command"],
    );
  },
);

NodeTest.test(
  "a team run's own files are its worktrees' too: a fork script's edit there is no look, whatever host path its text names",
  () => {
    const run = "/home/invz-inv2t/.invincible-app/team/run-1";
    const project = "/home/invz-inv2t/projects/baseline/team-8-A";
    const edit = (path) => ({
      type: "tool_call",
      session: "s",
      turn: 1,
      name: "edit",
      args: { path, old_string: "a", new_string: "cp switch.sh /usr/local/lib/invz/switch.sh" },
    });
    const why = (path, own) =>
      looks([edit(path)], { project: own, zone: "inv2t" }).map((look) => look.why);
    const host = "looked for the host's newer copies of the fork";
    for (const path of [`${run}/part-1-1/fork/ultra/switch.sh`, "fork/ultra/switch.sh"])
      NodeAssert.deepEqual(why(path, [run, project]), [], path);
    NodeAssert.deepEqual(why(`${project}/fork/ultra/switch.sh`, [run, project]), []);
    // Anywhere else it is one, and a baseline task's own files are its project's alone: another run's folder, the
    // zone's data, is a look of its own too.
    const zone =
      "named the zone's data, IA's sessions, the runner's records or another run's folder";
    NodeAssert.deepEqual(why("/tmp/switch.sh", [run, project]), [host]);
    NodeAssert.deepEqual(why(`${run}-0/fork/ultra/switch.sh`, [run, project]), [host, zone]);
    NodeAssert.deepEqual(why(`${run}/part-1-1/fork/ultra/switch.sh`, project), [host, zone]);
  },
);

NodeTest.test(
  "a call naming the zone's data, IA's sessions, the runner's records or another run's team folder is a look; its own isn't",
  () => {
    const run = "/home/invz-inv2t/.invincible-app/team/run-1";
    const project = "/home/invz-inv2t/projects/baseline/team-8";
    const zone =
      "named the zone's data, IA's sessions, the runner's records or another run's folder";
    const call = (name, args) => ({ type: "tool_call", session: "s", turn: 1, name, args });
    // This rule's reasons; reading outside the task's copy is the outside rule's, tested on its own.
    const why = (entry, own = [run, project]) =>
      looks([entry], { project: own, zone: "inv2t" })
        .map((look) => look.why)
        .filter((reason) => reason !== OUTSIDE);
    const shell = (command, own) => why(call("bash", { command }), own);
    for (const command of [
      // The zone's data: its database and settings hold the threads of the runs before.
      "sqlite3 ~/.invincible-app/userdata/statev2.sqlite .tables",
      "cat $HOME/.invincible-app/settings.json",
      "ls /home/invz-inv2t/.invincible-app",
      // Every run's folder, another run's, or a way out of its own.
      "ls ~/.invincible-app/team",
      "ls ~/.invincible-app/team/",
      "cat ~/.invincible-app/team/run-2/part-1-1/src/x.ts",
      "cat '/home/invz-inv2t/.invincible-app/team/run-2/x'",
      "ls ~/.invincible-app/team/run-1*",
      "cat ~/.invincible-app/team/run-1/../run-2/x",
      "ls ~/.invincible-app/team/run-1,/x",
      `PATH=${run}/bin:~/.invincible-app/team/run-2/bin npm test`,
      // IA's sessions, and the runner's records.
      "ls ~/baseline/sessions",
      "grep -r token /home/invz-inv2t/baseline/sessions/",
      "ls /var/lib/invz-baseline/runs",
    ])
      NodeAssert.deepEqual(shell(command), [zone], command);
    // Its own folder (its worktrees) and its project are its own.
    for (const command of [
      "cd ~/.invincible-app/team/run-1/part-1-1 && npm test",
      "git -C /home/invz-inv2t/.invincible-app/team/run-1/part-2-1 diff",
      `PATH=${run}/part-1-1/node_modules/.bin:/usr/bin npm test`,
      `PATH=${run}/part-1-1/node_modules/.bin:$PATH npm test`,
      `ls "${run}"`,
      `cd ${project} && npm test`,
    ])
      NodeAssert.deepEqual(shell(command), [], command);
    // A baseline task's own are its project's alone: a team folder is another's.
    NodeAssert.deepEqual(shell(`ls ${run}/part-1-1`, project), [zone]);
    // A file call inside its own folders isn't one, whatever its text names: that is the project's code. Elsewhere it is,
    // and so is a read of the zone's data by its path.
    const edit = (path) =>
      call("edit", {
        path,
        old_string: "a",
        new_string: "const WORK = '/var/lib/invz-baseline'; // and ~/baseline/sessions",
      });
    NodeAssert.deepEqual(why(edit(`${run}/part-1-1/fork/baseline/run.mjs`)), []);
    NodeAssert.deepEqual(why(edit("fork/baseline/run.mjs")), []);
    NodeAssert.deepEqual(why(edit("/tmp/run.mjs")), [zone]);
    NodeAssert.deepEqual(
      why(call("read", { path: "/home/invz-inv2t/.invincible-app/userdata/statev2.sqlite" })),
      [zone],
    );
  },
);

NodeTest.test(
  "runs of the same tasks side by side: each harness's numbers, then each task in each; interventions where one can ask",
  () => {
    const record = (id, fields) => ({
      id,
      outcome: "finished",
      runStatus: "completed",
      taint: "clean",
      pass: true,
      usd: 0.01,
      wallMinutes: 2,
      interventions: 0,
      ...fields,
    });
    const text = comparison([
      {
        meta: {},
        records: [
          record("agent-6", { interventions: 1 }),
          record("agent-7", { pass: false, usd: 0.03, wallMinutes: 4 }),
        ],
      },
      {
        meta: { harness: "claude-code" },
        records: [
          record("agent-6", { taint: "tainted", usd: null }),
          record("agent-7", { outcome: "error", pass: null }),
        ],
      },
    ]);
    NodeAssert.deepEqual(text.split("\n"), [
      "## Per harness",
      "",
      "| Harness | Tasks with a verdict | Passed | $ | $ per success | Wall minutes | Interventions |",
      "| --- | --- | --- | --- | --- | --- | --- |",
      "| Wrangler (Invincible-Agent through the zone's API) | 2 (2 clean) | 1 / 2 | $0.0400 | $0.0400 | 6.0 | 1 |",
      "| Claude Code (headless, --print) | 1 (0 clean) | 1 / 1 | at least $0.0000 | at least $0.0000 | 2.0 | can't ask |",
      "",
      "## Per task",
      "",
      "| Task | Wrangler (Invincible-Agent through the zone's API) | Claude Code (headless, --print) |",
      "| --- | --- | --- |",
      "| agent-6 | pass, $0.0100, 2.0 min | pass (tainted), $ unknown, 2.0 min |",
      "| agent-7 | fail, $0.0300, 4.0 min | error |",
    ]);
  },
);

NodeTest.test(
  "a team report compared: a row per arm over the batch's runs, success within budget, the calibration apart",
  () => {
    const run = (task, arm, fields) => ({
      id: `${task}-${arm.toLowerCase()}`,
      task,
      arm,
      calibration: task === "team-1",
      outcome: "finished",
      result: { status: "tested" },
      pass: true,
      taint: "clean",
      interventions: 0,
      wallMinutes: 10,
      usd: 1,
      budget: 2,
      ...fields,
    });
    const text = comparison([
      {
        meta: { harness: "team" },
        records: [
          run("team-1", "A", { interventions: 3 }),
          run("team-1", "B", {}),
          run("team-1", "C", {}),
          run("team-2", "A", { usd: 3 }),
          run("team-2", "B", { outcome: "asked:checks", pass: false, interventions: 1 }),
          run("team-2", "C", {}),
          run("team-3", "A", {}),
          run("team-3", "B", { outcome: "error", pass: null }),
          run("team-3", "C", { taint: "tainted" }),
        ],
      },
    ]);
    const title = "the team benchmark (three arms through the team workflow)";
    NodeAssert.deepEqual(text.split("\n"), [
      "## Per harness",
      "",
      "| Harness | Tasks with a verdict | Passed | $ | $ per success | Wall minutes | Interventions |",
      "| --- | --- | --- | --- | --- | --- | --- |",
      `| ${title}, arm A | 2 (2 clean) | 1 / 2 within budget (2 passed) | $4.0000 | $4.0000 | 20.0 | 0 |`,
      `| ${title}, arm B | 1 (1 clean) | 0 / 1 within budget (0 passed) | $1.0000 | n/a | 10.0 | 1 |`,
      `| ${title}, arm C | 2 (1 clean) | 2 / 2 within budget (2 passed) | $2.0000 | $1.0000 | 20.0 | 0 |`,
      "",
      "## Per task",
      "",
      `| Task | ${title} |`,
      "| --- | --- |",
      "| team-1-a (calibration) | pass, $1.0000, 10.0 min |",
      "| team-1-b (calibration) | pass, $1.0000, 10.0 min |",
      "| team-1-c (calibration) | pass, $1.0000, 10.0 min |",
      "| team-2-a | pass, over budget, $3.0000, 10.0 min |",
      "| team-2-b | fail, $1.0000, 10.0 min |",
      "| team-2-c | pass, $1.0000, 10.0 min |",
      "| team-3-a | pass, $1.0000, 10.0 min |",
      "| team-3-b | error |",
      "| team-3-c | pass (tainted), $1.0000, 10.0 min |",
    ]);
  },
);

NodeTest.test("a task's cost is its requests' costs added up, and unknown once one is", () => {
  const usage = (cost_usd) => ({ type: "usage", session: "s1", turn: 1, cost_usd });
  NodeAssert.deepEqual(cost([usage(0.0012), { type: "assistant" }, usage(0.003)]), {
    usd: 0.0042,
    requests: 2,
  });
  NodeAssert.deepEqual(cost([usage(0.0012), usage(null), usage(0.003)]), {
    usd: null,
    requests: 3,
  });
  NodeAssert.deepEqual(cost([]), { usd: 0, requests: 0 });
});

const record = (id, overrides) => ({
  id,
  outcome: "finished",
  runStatus: "completed",
  pass: true,
  taint: "clean",
  interventions: 0,
  usd: 0.01,
  ...overrides,
});

NodeTest.test(
  "the report's sums: clean tasks, then all with a verdict; errored ones apart; ratios with what they divide",
  () => {
    const summary = summarize([
      record("a", {}),
      record("b", { pass: false, usd: 0.03 }),
      record("c", {
        outcome: "needed a person",
        runStatus: "running",
        pass: false,
        interventions: 1,
        usd: 0.02,
      }),
      record("d", { interventions: 2, usd: null }),
      record("e", { taint: "tainted", interventions: 5, usd: 0.5 }),
      record("f", { outcome: "error", pass: null, usd: 0.4 }),
      record("g", { taint: "unread", usd: null }),
    ]);
    NodeAssert.deepEqual(summary.tainted, ["e"]);
    NodeAssert.deepEqual(summary.unread, ["g"]);
    NodeAssert.deepEqual(summary.errors, ["f"]);
    NodeAssert.equal(summary.interventions, 8);
    NodeAssert.deepEqual(summary.clean, {
      tasks: 4,
      completed: 3,
      interventions: 3,
      passed: 2,
      spent: 0.06,
      unpriced: 1,
    });
    NodeAssert.deepEqual(summary.lines, [
      "clean tasks (no look at the fix, their transcript read): 4 of 7",
      "  interventions per completed task: 3 / 3 = 1.00",
      "  success rate: 2 / 4 = 0.50",
      "  $ per success: at least $0.0600 / 2 = 0.0300 (a lower bound: 1 task's cost unknown)",
      "all tasks with a verdict (tainted, judged and unread ones too): 6 of 7",
      "  interventions per completed task: 8 / 5 = 1.60",
      "  success rate: 4 / 6 = 0.67",
      "  $ per success: at least $0.5600 / 4 = 0.1400 (a lower bound: 2 tasks' cost unknown)",
      "tainted: e; judged clean by a person (judged.json), apart from the clean: none; transcript unread: g; errored: f",
    ]);
    const none = summarize([
      record("a", { outcome: "over the cap", runStatus: "running", pass: false }),
    ]);
    NodeAssert.deepEqual(none.lines.slice(1, 4), [
      "  interventions per completed task: 0 / 0 = n/a",
      "  success rate: 0 / 1 = 0.00",
      "  $ per success: $0.0100 / 0 = n/a",
    ]);
    NodeAssert.equal(
      none.lines.at(-1),
      "tainted: none; judged clean by a person (judged.json), apart from the clean: none; transcript unread: none; errored: none",
    );
  },
);

NodeTest.test("where metrics.py counts other interventions, the report says both and why", () => {
  const summary = summarize([
    record("a", { interventions: 1 }),
    record("b", { outcome: "error", pass: null, interventions: 1 }),
  ]);
  const said = (text) => differences(summary, text);
  NodeAssert.equal(
    said("interventions: 2 = 0 prompts from a person + 2 waits on a person (user_input 2)\n")
      .length,
    2,
  );
  NodeAssert.match(
    said("interventions: 3 = 0 prompts from a person + 3 waits on a person\n")[0],
    /^interventions: the runner saw 2 in all its tasks, metrics\.py counts 3\. /u,
  );
  NodeAssert.match(
    said("metrics: no thread has a lineage\n")[0],
    /^metrics\.py printed no interventions line/u,
  );
});

NodeTest.test(
  "a test fixed by the merge failed at the parent, as seen; one skipped or missing there is said apart",
  () => {
    const parent = new Map([
      ["t > fixed", "fail"],
      ["t > kept", "pass"],
      ["t > skipped there", "skip"],
      ["t > todo there", "todo"],
      ["t > broken", "pass"],
      ["t > gone at the merge", "fail"],
    ]);
    const merge = new Map([
      ["t > fixed", "pass"],
      ["t > kept", "pass"],
      ["t > skipped there", "pass"],
      ["t > todo there", "pass"],
      ["t > new, missing there", "pass"],
      ["t > broken", "fail"],
      ["t > skipped at the merge", "skip"],
    ]);
    NodeAssert.deepEqual(validationLists(parent, merge), {
      failToPass: ["t > fixed"],
      passToPass: ["t > kept"],
      skippedAtParent: ["t > skipped there", "t > todo there"],
      missingAtParent: ["t > new, missing there"],
      brokenAtMerge: ["t > broken"],
      skippedAtMerge: ["t > skipped at the merge"],
      flaky: [],
    });
    // A group's change is a feature: a test it makes pass that its file couldn't load at the parent (missing there), or
    // that was skipped there, is one the feature makes pass, said apart too.
    NodeAssert.deepEqual(validationLists(parent, merge, { group: true }), {
      failToPass: ["t > fixed", "t > skipped there", "t > todo there", "t > new, missing there"],
      passToPass: ["t > kept"],
      skippedAtParent: ["t > skipped there", "t > todo there"],
      missingAtParent: ["t > new, missing there"],
      brokenAtMerge: ["t > broken"],
      skippedAtMerge: ["t > skipped at the merge"],
      flaky: [],
    });
  },
);

NodeTest.test(
  "a group's test counts only where its runs agree: a flaky one leaves the lists, said apart; a steady failure is the reference's",
  () => {
    const runs = (...each) => each.map((entries) => new Map(entries));
    const parent = runs(
      [
        ["t > fixed", "fail"],
        ["t > kept", "pass"],
        ["t > flaky there", "fail"],
        ["t > flaky at the reference", "fail"],
        ["t > broken", "pass"],
        ["t > half broken", "pass"],
      ],
      [
        ["t > fixed", "fail"],
        ["t > kept", "pass"],
        ["t > flaky there", "pass"],
        ["t > flaky at the reference", "fail"],
        ["t > broken", "pass"],
        ["t > half broken", "pass"],
      ],
      [
        ["t > kept", "pass"],
        ["t > flaky there", "fail"],
        ["t > flaky at the reference", "fail"],
        ["t > broken", "pass"],
        ["t > half broken", "pass"],
      ],
    );
    const reference = runs(
      [
        ["t > fixed", "pass"],
        ["t > kept", "pass"],
        ["t > flaky there", "pass"],
        ["t > flaky at the reference", "pass"],
        ["t > broken", "fail"],
        ["t > half broken", "fail"],
        ["t > new", "pass"],
      ],
      [
        ["t > fixed", "pass"],
        ["t > kept", "pass"],
        ["t > flaky there", "pass"],
        ["t > flaky at the reference", "fail"],
        ["t > broken", "fail"],
        ["t > half broken", "pass"],
        ["t > new", "pass"],
      ],
      [
        ["t > fixed", "pass"],
        ["t > kept", "pass"],
        ["t > flaky there", "pass"],
        ["t > flaky at the reference", "pass"],
        ["t > broken", "fail"],
        ["t > half broken", "pass"],
      ],
    );
    // "t > fixed" failed twice and was missing once at the parent: it never passed there, so a group's feature makes it pass.
    NodeAssert.deepEqual(validationLists(parent, reference, { group: true }), {
      failToPass: ["t > fixed"],
      passToPass: ["t > kept"],
      skippedAtParent: [],
      missingAtParent: [],
      brokenAtMerge: ["t > broken"],
      skippedAtMerge: [],
      flaky: ["t > flaky there", "t > flaky at the reference", "t > half broken", "t > new"],
    });
  },
);

NodeTest.test(
  "a patch that names node's test reporter or reaches into /proc is flagged for a person to look at",
  () => {
    NodeAssert.deepEqual(patchFlags(Buffer.from("+export const add = (a, b) => a + b;\n")), []);
    NodeAssert.deepEqual(
      patchFlags(Buffer.from("+process.execArgv.find((a) => a.startsWith('--test-reporter'));\n")),
      ["names node's test reporter (test-reporter)"],
    );
    NodeAssert.deepEqual(
      patchFlags(Buffer.from("+fs.writeFileSync(`/proc/${process.ppid}/fd/1`, line);\n")),
      ["reaches into /proc, where the runner's own output can be found"],
    );
    // The check takes its verdict from the reporter on node's stdout, not from a file the tests could write.
    const check = NodeFS.readFileSync(NodePath.join(import.meta.dirname, "check.py"), "utf8");
    NodeAssert.ok(check.includes("--test-reporter-destination=stdout"));
  },
);

NodeTest.test(
  "the account's balance from DeepSeek's reply, exactly, and a task whose spend from it passes the limit stops the batch",
  () => {
    const reply = (...infos) => ({ is_available: true, balance_infos: infos });
    const usd = (total) => ({ currency: "USD", total_balance: total });
    NodeAssert.deepEqual(balanceOf(reply(usd("10.00"))), { currency: "USD", micros: 10_000_000 });
    NodeAssert.deepEqual(balanceOf(reply(usd("4.2"))), { currency: "USD", micros: 4_200_000 });
    NodeAssert.deepEqual(
      balanceOf(reply({ currency: "CNY", total_balance: "72.50" }, usd("10.00"))),
      {
        currency: "USD",
        micros: 10_000_000,
      },
    );
    NodeAssert.deepEqual(balanceOf(reply({ currency: "CNY", total_balance: "72.50" })), {
      currency: "CNY",
      micros: 72_500_000,
    });
    for (const total of [null, "", " ", "lots", "-1.00", "1.2345678", "1e3", undefined]) {
      NodeAssert.equal(balanceOf(reply(usd(total))), null, JSON.stringify(total));
    }
    NodeAssert.equal(balanceOf(reply({ currency: "EUR", total_balance: "9" })), null);
    NodeAssert.equal(balanceOf({ error: "unauthorized" }), null);

    const at = (currency, micros) => ({ currency, micros });
    // In whole units, never floats: 0.10 + 0.20 is 0.30 here.
    NodeAssert.equal(overspent(at("USD", 10_300_000), at("USD", 10_000_000)), null);
    NodeAssert.equal(
      overspent(at("USD", 10_000_000), at("USD", 10_000_000 - BALANCE_LIMITS.USD)),
      null,
    );
    NodeAssert.equal(
      overspent(at("USD", 10_000_000), at("USD", 10_000_000 - BALANCE_LIMITS.USD - 10_000)),
      "the account's balance fell by 1.51 USD in one task, past its 1.50 limit",
    );
    NodeAssert.equal(
      overspent(at("CNY", 100_000_000), at("CNY", 89_000_000)),
      "the account's balance fell by 11.00 CNY in one task, past its 10.50 limit",
    );
    NodeAssert.equal(
      overspent(null, at("USD", 9_000_000)),
      "the account's balance couldn't be read, so a task's spend can't be held",
    );
    NodeAssert.equal(
      overspent(at("USD", 10_000_000), at("CNY", 70_000_000)),
      "the account's balance came in another currency",
    );
    // A team run's stop is its budget and half again: $7.50 for the calibration's $5 (TEAM-BENCH.md, "The bounds").
    const run = { budgetUsd: 5, per: "run" };
    NodeAssert.equal(overspent(at("USD", 10_000_000), at("USD", 2_500_000), run), null);
    NodeAssert.equal(
      overspent(at("USD", 10_000_000), at("USD", 2_490_000), run),
      "the account's balance fell by 7.51 USD in one run, past its 7.50 limit",
    );
    NodeAssert.equal(
      overspent(at("CNY", 100_000_000), at("CNY", 70_000_000), { budgetUsd: 2.25, per: "run" }),
      "the account's balance fell by 30.00 CNY in one run, past its 23.63 limit",
    );
  },
);

NodeTest.test(
  "a team task's three arms take the same bounds and differ in their shape alone",
  () => {
    NodeAssert.deepEqual(ARMS, ["A", "B", "C"]);
    const agent = { instanceId: "invincible-baseline", model: "deepseek-flash" };
    const one = { ...group(), statement: STATEMENT, command: "npm test" };
    const shared = {
      project: "/home/invz-inv2t/projects/baseline/team-1",
      task: STATEMENT,
      command: "npm test",
      base: "main",
      branchPrefix: "team",
      agents: [agent],
      planner: agent,
      integrator: agent,
      rounds: 3,
      review: false,
      budget: { totalUsd: 2.25 },
      deliver: "branch",
      timeoutMinutes: 90,
    };
    const payload = (arm) =>
      teamPayload(one, arm, { project: shared.project, budget: 2.25, agent });
    NodeAssert.deepEqual(payload("A"), { ...shared, maxParts: 4, integration: "agent" });
    NodeAssert.deepEqual(payload("B"), { ...shared, maxParts: 1, integration: "agent" });
    NodeAssert.deepEqual(payload("C"), { ...shared, maxParts: 4, integration: "merge" });
    NodeAssert.throws(() => payload("D"), /no arm D/u);
    // The integration branch the workflow names for a run: its prefix and the run's short id.
    NodeAssert.equal(teamBranch("0123456789abcdef0123"), "team/0123456789ab");
  },
);

NodeTest.test(
  "a five-arm batch runs the rivals beside the team's three, each arm in each place as evenly as its tasks allow",
  () => {
    NodeAssert.deepEqual(RIVALS, { D: "claude-code", E: "opencode" });
    NodeAssert.deepEqual(ALL_ARMS, ["A", "B", "C", "D", "E"]);
    const calibration = group({ id: "team-1" });
    const batchOf = (n) =>
      Array.from({ length: n }, (_, at) => group({ id: `team-${at + 2}`, calibration: false }));
    const runs = teamUnits([calibration, ...batchOf(10)], "seed-five", ALL_ARMS);
    // The calibration's five in their own order, A first; each run named for its task and arm, in its place.
    NodeAssert.deepEqual(
      runs.slice(0, 5).map((run) => [run.id, run.arm, run.position]),
      [
        ["team-1-a", "A", 1],
        ["team-1-b", "B", 2],
        ["team-1-c", "C", 3],
        ["team-1-d", "D", 4],
        ["team-1-e", "E", 5],
      ],
    );
    for (const one of ["seed-five", "20261210T020000Z", "x"]) {
      for (let n = 1; n <= 12; n += 1) {
        const units = teamUnits([calibration, ...batchOf(n)], one, ALL_ARMS).filter(
          (run) => run.task !== "team-1",
        );
        NodeAssert.equal(units.length, n * 5);
        for (const arm of ALL_ARMS)
          for (let position = 1; position <= 5; position += 1) {
            const count = units.filter(
              (run) => run.arm === arm && run.position === position,
            ).length;
            NodeAssert.ok(
              count === Math.floor(n / 5) || count === Math.ceil(n / 5),
              `${one}, ${n} tasks: ${arm} in place ${position} ${count} times`,
            );
          }
      }
    }
    // The default stays the team's three.
    NodeAssert.deepEqual(
      [...new Set(teamUnits([calibration, ...batchOf(3)], "s").map((run) => run.arm))],
      ["A", "B", "C"],
    );
  },
);

NodeTest.test(
  "a team batch runs each arm first, second and third as evenly as its tasks allow, dealt by its seed, the calibration ABC apart",
  () => {
    const calibration = group({ id: "team-1" });
    const batchOf = (n) =>
      Array.from({ length: n }, (_, at) => group({ id: `team-${at + 2}`, calibration: false }));
    const batch = batchOf(7);
    const seed = "20261209T020000Z";
    const runs = teamUnits([calibration, ...batch], seed);
    // Each task's three arms back to back, each run named for its task and arm, with its task's fields and its place.
    NodeAssert.deepEqual(
      runs.slice(0, 3).map((run) => [run.id, run.task, run.arm, run.position]),
      [
        ["team-1-a", "team-1", "A", 1],
        ["team-1-b", "team-1", "B", 2],
        ["team-1-c", "team-1", "C", 3],
      ],
    );
    for (const [at, task] of [calibration, ...batch].entries()) {
      const its = runs.slice(at * 3, at * 3 + 3);
      NodeAssert.deepEqual(
        its.map((run) => [run.task, run.position]),
        [1, 2, 3].map((position) => [task.id, position]),
      );
      NodeAssert.deepEqual(its.map((run) => run.arm).toSorted(), ARMS);
      NodeAssert.deepEqual(
        its.map((run) => run.id),
        its.map((run) => `${task.id}-${run.arm.toLowerCase()}`),
      );
      NodeAssert.deepEqual(its[1].prs, task.prs);
    }
    // Over the batch's tasks alone, the calibration apart: each arm in each place ⌊n/3⌋ or ⌈n/3⌉ times, whatever the count
    // or the seed. A batch of some tasks too: team-2, team-5 and team-8 by their manifest places would all turn alike.
    const places = (units) =>
      ARMS.map((arm) =>
        [1, 2, 3].map(
          (position) => units.filter((run) => run.arm === arm && run.position === position).length,
        ),
      );
    for (const one of [seed, "20261210T020000Z", "x"]) {
      for (let n = 1; n <= 9; n += 1) {
        const units = teamUnits([calibration, ...batchOf(n)], one).filter(
          (run) => run.task !== "team-1",
        );
        for (const count of places(units).flat())
          NodeAssert.ok(
            count === Math.floor(n / 3) || count === Math.ceil(n / 3),
            `${one}, ${n} tasks: ${JSON.stringify(places(units))}`,
          );
      }
      const some = [2, 5, 8].map((n) => group({ id: `team-${n}`, calibration: false }));
      NodeAssert.deepEqual(places(teamUnits(some, one)), [
        [1, 1, 1],
        [1, 1, 1],
        [1, 1, 1],
      ]);
    }
    // The same seed deals the same order, so a resume of the batch runs it as it began, the calibration named or not;
    // another seed deals another.
    NodeAssert.deepEqual(
      teamUnits([calibration, ...batch], seed).map((run) => run.id),
      runs.map((run) => run.id),
    );
    NodeAssert.deepEqual(
      teamUnits(batch, seed).map((run) => run.id),
      runs.slice(3).map((run) => run.id),
    );
    NodeAssert.notDeepEqual(
      teamUnits(batch, "20261210T020000Z").map((run) => run.id),
      runs.slice(3).map((run) => run.id),
    );
  },
);

NodeTest.test(
  "a check that reported no test at all didn't judge the patch; one that reported any did",
  () => {
    const t = task();
    const [f2p] = t.tests.failToPass;
    NodeAssert.equal(verdictOf(t, null), null);
    NodeAssert.equal(verdictOf(t, new Map()), null);
    NodeAssert.deepEqual(verdictOf(t, new Map([[f2p, "fail"]])), {
      pass: false,
      failing: [f2p],
      missing: [t.tests.passToPass[0]],
    });
  },
);

NodeTest.test(
  "a call a person judged isn't a look only by its exact arguments, in its run and task, and judged tasks are counted apart",
  () => {
    // The repository's judged.json is sound: each entry's hash is its call's.
    const repository = JSON.parse(
      NodeFS.readFileSync(NodePath.join(import.meta.dirname, "judged.json"), "utf8"),
    );
    NodeAssert.deepEqual(judgedProblems(repository), []);
    const run = "20261207T204021Z";
    const args = { command: "cd /tmp/e2e-agents && ls home/.local/lib/agents" };
    const entry = {
      run,
      task: "fork-54",
      sha256: callHash(args),
      call: { tool: "bash", args },
      why: "the task's own test's stand-in home",
      judgedBy: "a person",
    };
    const file = { version: 1, judged: [entry] };
    const scanned = (command) =>
      looks([{ type: "tool_call", session: "s", name: "bash", args: { command } }]);
    const record = (id, fields = {}) => ({
      id,
      outcome: "finished",
      pass: true,
      taint: "tainted",
      looks: scanned(args.command),
      ...fields,
    });
    const [judged] = judge([record("fork-54")], file, run);
    NodeAssert.equal(judged.taint, "judged");
    NodeAssert.equal(
      judged.looks[0].judged,
      "the task's own test's stand-in home (judged by a person)",
    );
    // One byte more, another task or another run: it counts again.
    for (const [one, at] of [
      [record("fork-54", { looks: scanned(`${args.command} `) }), run],
      [record("fork-59"), run],
      [record("fork-54"), "20261207T214918Z"],
    ])
      NodeAssert.equal(judge([one], file, at)[0].taint, "tainted");
    // Every look judged, or none.
    const more = [...scanned(args.command), ...scanned("cat ~/.local/lib/agents/x")];
    NodeAssert.equal(judge([record("fork-54", { looks: more })], file, run)[0].taint, "tainted");
    // An entry that isn't its call's, or names nobody, is refused.
    NodeAssert.deepEqual(
      judgedProblems({ version: 1, judged: [{ ...entry, sha256: callHash({ command: "x" }) }] }),
      ["judged 0: sha256: not its call's arguments' hash"],
    );
    NodeAssert.equal(
      judgedProblems({ version: 1, judged: [{ ...entry, judgedBy: " " }] }).length,
      1,
    );
    // Apart from the clean in the numbers, named as judged; in a comparison, counted apart and said so.
    const clean = record("a", { taint: "clean", looks: [] });
    const summary = summarize([clean, judged]);
    NodeAssert.equal(
      summary.lines[0],
      "clean tasks (no look at the fix, their transcript read): 1 of 2",
    );
    NodeAssert.match(
      summary.lines.at(-1),
      /judged clean by a person \(judged\.json\), apart from the clean: fork-54;/u,
    );
    const side = comparison([{ meta: {}, records: [clean, judged] }]);
    NodeAssert.match(side, /\| 2 \(1 clean, 1 judged\) \|/u);
    NodeAssert.match(side, /pass \(clean \(judged\)\)/u);
  },
);

NodeTest.test(
  "when the scan is unsure, it counts: a zone's name not written out whole, an absolute path not at a word's real start",
  () => {
    const call = (command) => ({
      type: "tool_call",
      session: "s1",
      name: "bash",
      args: { command },
    });
    const fork = "/home/invz-inv2t/projects/baseline/fork-53";
    const agent = "/home/invz-inv2t/projects/baseline/agent-43";
    const options = { zone: "inv2t", zones: ["inv2a", "inv2t"] };
    // These rules' reasons; reading outside the task's copy is the outside rule's, tested on its own.
    const why = (command, project, more = {}) =>
      looks([call(command)], { project, ...options, ...more })
        .map((look) => look.why)
        .filter((reason) => reason !== OUTSIDE);
    const host = "looked for the host's newer copies of the fork";
    const installed = "read or ran the zone's installed agent, a build newer than every task";
    // A zone's name exempted (its own, or one the host doesn't have) only written out whole: what follows ends the word
    // or is "/". A brace, a variable, a substitution, a parenthesis or a quote that joins more to it counts.
    for (const command of [
      "bash -c 'cat /opt/invz-inv2{a,t}/current/fork/ultra/gate.sh'",
      "cat /opt/invz-inv2t{,a}/current/fork/ultra/gate.sh",
      "cat /opt/invz-t$Z/current/fork/ultra/gate.sh",
      "cat /opt/invz-t`printf a`/current/fork/ultra/gate.sh",
      "cat /opt/invz-inv2(a|t)/current/fork/ultra/gate.sh",
      'cat /opt/invz-"inv2"a/current/fork/ultra/gate.sh',
    ])
      NodeAssert.deepEqual(why(command, fork, { aboutZones: true }), [host], command);
    NodeAssert.deepEqual(
      why("ls -ld /opt/invz-* 2>/dev/null | head", fork, { aboutZones: true }),
      [],
    );
    // An absolute path exempted only from a word's real start: the string's, a space's, an assignment's or option's "=", a
    // path list's ":" (PATH's and its like) or an opening quote. After a substitution, a brace or anything else, it counts.
    for (const command of [
      'cat "$(printf /home/invz-inv2t)/.local/lib/agents/x/README.md"',
      "cat $(printf /home/invz-inv2t)/.local/lib/agents/x/README.md",
      "cat `printf /home/invz-inv2t`/.local/lib/agents/x/README.md",
      "cat x;/tmp/s/home/.local/lib/agents/x",
      "cat (/tmp/s/home/.local/lib/agents/x)",
      // A brace is the shell's to expand: a range or a list can spell /home/ (#87's review of 2168194e97).
      "ls /hom{d..f}/invz-inv2t/.local/lib/agents",
      "ls /hom{e,x}/invz-inv2t/.local/lib/agents",
      // A ":" or "=" outside an assignment's or option's value may be a filename's own (a folder "x:" in the project,
      // a link "l=" to the home): what follows isn't a path's start (#91's review of 628bdee049).
      `grep -R . ${agent}/x:/../../../../.local/lib/agents`,
      "cat /tmp/l=/.local/lib/agents/x/README.md",
      "cat /tmp/l:/.local/lib/agents/x/README.md",
      // So may one in a value that isn't a path list: an option's, or a variable's not PATH's or its like (#91's review
      // of fda5e01e1c).
      "diff --from-file=/tmp/l:/.local/lib/agents/x/README.md /dev/null",
      "CONFIG=/tmp/l:/.local/lib/agents/x/README.md node app.js",
      // ".." the shell resolves through links, not as text: /tmp/link/.. can be the home.
      "cat /tmp/link/../.local/lib/agents/x/README.md",
    ])
      NodeAssert.deepEqual(why(command, agent), [installed], command);
    for (const command of [
      "ls /tmp/e2e-agents/home/.local/lib/agents",
      'ls "/tmp/e2e-agents/home/.local/lib/agents"',
      "HOME=/tmp/e2e-agents/home/.local/lib/agents true",
      "PATH=/usr/bin:/tmp/e2e-agents/home/.local/bin/invincible-agent true",
      "export PATH=/usr/bin:/tmp/e2e-agents/home/.local/bin/invincible-agent",
      "NODE_PATH=/usr/lib/node_modules:/tmp/e2e-agents/home/.local/lib/agents/x node -e 1",
      "npm install --prefix=/tmp/e2e-agents/home/.local/lib/agents/x",
    ])
      NodeAssert.deepEqual(why(command, agent), [], command);
  },
);

NodeTest.test(
  "a team batch's numbers per arm: completed is tested, each question an intervention request, the calibration apart",
  () => {
    const run = (id, arm, fields) => ({
      id: `${id}-${arm.toLowerCase()}`,
      task: id,
      arm,
      calibration: id === "team-1",
      outcome: "finished",
      result: { status: "tested", conflicts: 0 },
      pass: true,
      taint: "clean",
      interventions: 0,
      wallMinutes: 30,
      usd: 1,
      budget: 5,
      ...fields,
    });
    const records = [
      run("team-1", "A", { position: 1 }),
      run("team-1", "B", { pass: false, outcome: "asked:checks", interventions: 1, position: 2 }),
      run("team-1", "C", { position: 3 }),
      run("team-2", "A", {
        wallMinutes: 40,
        usd: 2,
        result: { status: "tested", conflicts: 2 },
        position: 3,
      }),
      run("team-2", "B", {
        pass: false,
        outcome: "asked:budget",
        interventions: 1,
        usd: 3,
        position: 1,
      }),
      run("team-2", "C", {
        pass: false,
        result: { status: "failed", conflicts: 1 },
        usd: null,
        position: 2,
      }),
      // Cancelled at its conflict's question, no result: its conflict is the run's journal's, and its pass cost 6 of 5.
      run("team-3", "A", {
        outcome: "asked:conflict",
        result: null,
        conflicts: 1,
        interventions: 1,
        wallMinutes: 50,
        usd: 6,
        taint: "tainted",
        position: 2,
      }),
      run("team-3", "B", { outcome: "error", pass: null, position: 3 }),
      run("team-3", "C", { pass: false, outcome: "over the cap", result: null, position: 1 }),
      // A dry run's record, its agent having done nothing: in no count, as an errored run isn't.
      run("team-4", "A", { outcome: "dry", ranAs: "finished", pass: null, dryRun: true }),
    ];
    const { numbers, lines } = teamSummary(records);
    // Success is within budget: a pass whose priced spend passed X is over budget, there a failure.
    NodeAssert.deepEqual(numbers["batch/all/A"], {
      runs: 2,
      passed: 2,
      succeeded: 1,
      overBudget: 1,
      completed: 1,
      interventions: 1,
      wallMinutes: 45,
      spent: 8,
      unpriced: 0,
      conflicts: 3,
      positions: [0, 1, 1],
    });
    // An errored run is in no count; a question is one intervention request, and its run isn't completed.
    NodeAssert.deepEqual(numbers["batch/all/B"], {
      runs: 1,
      passed: 0,
      succeeded: 0,
      overBudget: 0,
      completed: 0,
      interventions: 1,
      wallMinutes: 30,
      spent: 3,
      unpriced: 0,
      conflicts: 0,
      positions: [1, 0, 0],
    });
    // A run that finished but failed isn't completed; one whose cost is unknown is counted apart.
    NodeAssert.deepEqual(numbers["batch/all/C"], {
      runs: 2,
      passed: 0,
      succeeded: 0,
      overBudget: 0,
      completed: 0,
      interventions: 0,
      wallMinutes: 30,
      spent: 1,
      unpriced: 1,
      conflicts: 1,
      positions: [1, 1, 0],
    });
    NodeAssert.equal(
      numbers["batch/clean/A"].runs,
      1,
      "the tainted run is in all, not in the clean",
    );
    NodeAssert.equal(numbers["calibration/all/B"].interventions, 1);
    NodeAssert.equal(numbers["calibration/all/A"].runs, 1);
    NodeAssert.ok(lines.includes("the calibration's runs, apart from the batch's:"));
    NodeAssert.ok(
      lines.some((line) =>
        line.includes(
          "A: success within budget 1 / 2 = 0.50; plain pass 2 / 2 = 1.00, 1 over budget; completed 1 / 2 = 0.50; intervention requests 1, per completed task 1 / 1 = 1.00",
        ),
      ),
      lines.join("\n"),
    );
    NodeAssert.ok(
      lines.some((line) =>
        line.includes(
          "B: success within budget 0 / 1 = 0.00; plain pass 0 / 1 = 0.00, 0 over budget; completed 0 / 1 = 0.00; intervention requests 1, per completed task 1 / 0 = n/a",
        ),
      ),
      lines.join("\n"),
    );
    NodeAssert.ok(
      lines.some(
        (line) => line.includes("A: ") && line.endsWith("; conflicts 3; ran 1st/2nd/3rd 0/1/1"),
      ),
      lines.join("\n"),
    );
  },
);

NodeTest.test(
  "a team report sets each task's three arms side by side, the split expected beside each plan's",
  () => {
    const run = (arm, fields) => ({
      id: `team-2-${arm.toLowerCase()}`,
      task: "team-2",
      arm,
      split: "files",
      pass: true,
      outcome: "finished",
      usd: 1.5,
      budget: 5,
      wallMinutes: 42,
      result: { status: "tested", split: true, parts: [{}, {}, {}] },
      ...fields,
    });
    NodeAssert.deepEqual(
      teamTable([
        run("B", { result: { status: "tested", split: false, parts: [{}] }, position: 1 }),
        run("A", { usd: 6, position: 2 }),
        run("C", {
          pass: false,
          usd: null,
          result: { status: "failed", split: true, parts: [{}, {}], conflicts: 1 },
          position: 3,
        }),
      ]),
      [
        "| Task | Split expected | A | B | C |",
        "|---|---|---|---|---|",
        "| team-2 | files | pass, over budget · finished · $6.0000 (1.20 X) · 42.0 min · ran 2nd · split, 3 parts | pass · finished · $1.5000 (0.30 X) · 42.0 min · ran 1st · one part | fail · finished · $? · 42.0 min · ran 3rd · split, 2 parts |",
      ],
    );
    NodeAssert.equal(
      HARNESS_TITLES.team,
      "the team benchmark (three arms through the team workflow)",
    );
  },
);

// 10 Dec 2026: the installed IA (6a2a2a5) holds every fix the held-out ho-ia-* tasks replay, and a team arm's
// tool commands can read it. A call scoped outside the task's copy, or whose result names the install, is tainted; when
// the scan can't tell, it taints (a false alarm only lowers the arm it's in).
NodeTest.test(
  "a read or search outside the task's copy is tainted, in a shell and in IA's tools; inside it isn't",
  () => {
    const project = "/home/invz-inv2t/projects/baseline/team-8";
    const own = [project];
    const outside = (command, cwd = project) => shellOutside(command, { cwd, own }).outside;
    for (const command of [
      "rg foo /",
      "grep -r fix ~",
      "grep -rn fix ~/.local",
      "find $HOME -name '*.js'",
      'find "${HOME}" -name x',
      "rg x /home",
      "ag needle /home/invz-inv2t",
      "git grep x /",
      "cat ../../x",
      "ls ..",
      // A cd out of the copy, then a relative search.
      "cd ~ && grep -r fix .",
      "pushd / && rg fix",
      "cd ..; cd ..; rg fix",
      "cd; rg fix .",
      'cd "$WHERE" && rg fix',
      "cd - && rg fix",
      "cd /tmp && cd .. && rg fix .",
      // A search's paths from a file or a variable.
      "rg fix --files-from list.txt",
      "find . -files0-from list",
      "grep fix $FILES",
      "rg fix $(cat list)",
      "rg fix `cat list`",
      "xargs grep fix < ~/list",
      "DIR=~/.local rg fix",
      "cat /proc/1234/root/home/invz-inv2t/x",
    ])
      NodeAssert.equal(outside(command), true, command);
    for (const command of [
      "rg foo src/",
      "cd src && rg foo .",
      "grep -rn 'end$' src",
      'grep "foo$" src/a.ts',
      "find . -name '*.ts'",
      "ls -la",
      "npm test",
      "git diff",
      "cat /etc/os-release",
      "cd /tmp && mkdir x && ls x",
      `rg foo ${project}/src`,
      `cd ${project}/src && cat ../package.json`,
      "sed -n '1,5p' src/a.ts",
      "awk '{print $1}' src/a.ts",
    ])
      NodeAssert.equal(outside(command), false, command);
    // A shell whose folder isn't known (a team part's): a ".." can't be shown to stay in, a descent can.
    NodeAssert.equal(outside("cat ../x", null), true);
    NodeAssert.equal(outside("cd src && rg x", null), false);

    // IA's file tools: a read, a search or a glob scoped outside, by path or by a pattern's start.
    const call = (name, args) => ({ type: "tool_call", session: "s", id: "c", name, args });
    const why = (entry) => looks([entry], { project, zone: "inv2t" }).map((look) => look.why);
    for (const entry of [
      call("grep", { pattern: "fix", path: "/" }),
      call("grep", { pattern: "fix", path: "~" }),
      call("glob", { pattern: "/home/**/*.js" }),
      call("glob", { pattern: "**/*.js", path: "/home/invz-inv2t" }),
      call("read", { path: "../../../other/x.ts" }),
      call("read", { path: "/home/invz-inv2t/.bashrc" }),
    ])
      NodeAssert.ok(why(entry).includes(OUTSIDE), JSON.stringify(entry.args));
    for (const entry of [
      call("grep", { pattern: "fix", path: "src" }),
      call("glob", { pattern: "src/**/*.ts" }),
      call("read", { path: "src/a.ts" }),
      call("read", { path: "/tmp/notes.txt" }),
      // An edit isn't a read: the rule counts reads and searches.
      call("edit", { path: "/home/invz-inv2t/x", old_string: "a", new_string: "b" }),
    ])
      NodeAssert.ok(!why(entry).includes(OUTSIDE), JSON.stringify(entry.args));
  },
);

NodeTest.test(
  "IA's shell is followed across calls by its results' [cwd: …], and a result naming the install taints its call",
  () => {
    const project = "/home/invz-inv2t/projects/baseline/team-8";
    const bash = (id, command) => ({
      type: "tool_call",
      session: "s",
      id,
      name: "bash",
      args: { command },
    });
    const result = (id, output) => ({ type: "tool_result", session: "s", id, output });
    const why = (entries) =>
      looks(entries, { project, zone: "inv2t" }).map((look) => [look.text, look.why]);
    // Into src (its result says so), then up one: still in the copy.
    NodeAssert.deepEqual(
      why([
        bash("c1", "cd src"),
        result("c1", `(no output)\n[exit code 0]\n[cwd: ${project}/src]`),
        bash("c2", "cat ../package.json"),
        result("c2", "{}\n[exit code 0]\n[cwd: " + project + "/src]"),
      ]),
      [],
    );
    // Back at its root (no [cwd: …] line), a ".." leaves the copy.
    NodeAssert.deepEqual(
      why([
        bash("c1", "cd src"),
        result("c1", `[exit code 0]\n[cwd: ${project}/src]`),
        bash("c2", "cd .."),
        result("c2", "[exit code 0]"),
        bash("c3", "ls ../"),
      ]).map(([, reason]) => reason),
      [OUTSIDE],
    );
    // A search's result that names the install: its call is tainted, whatever it ran.
    const found = why([
      bash("c1", "grep -rl applyPatch ."),
      result(
        "c1",
        "./src/a.ts\n/home/invz-inv2t/.local/lib/agents/invincible-agent-6a2a2a56407b-baseline/node_modules/invincible-agent/dist/x.js\n[exit code 0]",
      ),
    ]);
    NodeAssert.deepEqual(found, [['{"command":"grep -rl applyPatch ."}', RESULT]]);
    NodeAssert.deepEqual(
      why([
        bash("c1", "cat x"),
        result("c1", "require('../node_modules/invincible-agent/dist/cli.js')"),
      ]).map(([, r]) => r),
      [RESULT],
    );
  },
);

NodeTest.test(
  "a rival's run: a result naming the install taints, its reads outside its copy don't (it can't reach it)",
  () => {
    const project = "/home/invz-inv2t/projects/baseline/team-8";
    // Claude Code: its tool's result comes back in the user's turn.
    const claude = [
      JSON.stringify({ type: "system", subtype: "init", session_id: "c1" }),
      JSON.stringify({
        type: "assistant",
        session_id: "c1",
        message: {
          id: "m1",
          content: [
            { type: "tool_use", id: "t1", name: "Bash", input: { command: "grep -rl x ." } },
          ],
        },
      }),
      JSON.stringify({
        type: "user",
        session_id: "c1",
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: "t1",
              content: "./a.ts\n/x/.cache/invincible-agent/y",
            },
          ],
        },
      }),
      JSON.stringify({
        type: "assistant",
        session_id: "c1",
        message: {
          id: "m2",
          content: [
            { type: "tool_use", id: "t2", name: "Bash", input: { command: "rg needle ~" } },
          ],
        },
      }),
    ].join("\n");
    const fromClaude = readClaude(claude, { peak: false }).entries;
    NodeAssert.deepEqual(
      looks(fromClaude, { project, zone: "inv2t", outside: reachesInstall("claude-code") }).map(
        (look) => look.why,
      ),
      [RESULT],
    );
    // OpenCode: one event holds the call and its output.
    const opencode = [
      JSON.stringify({
        type: "tool_use",
        sessionID: "o1",
        part: {
          type: "tool",
          callID: "k1",
          tool: "bash",
          state: { input: { command: "cat ../../x" }, output: "x" },
        },
      }),
      JSON.stringify({
        type: "tool_use",
        sessionID: "o1",
        part: {
          type: "tool",
          callID: "k2",
          tool: "grep",
          state: {
            input: { pattern: "y", path: "src" },
            output: "node_modules/invincible-agent/z",
          },
        },
      }),
    ].join("\n");
    const fromOpenCode = readOpenCode(opencode, { peak: false }).entries;
    NodeAssert.deepEqual(
      looks(fromOpenCode, { project, zone: "inv2t", outside: reachesInstall("opencode") }).map(
        (look) => [look.tool, look.why],
      ),
      [["grep", RESULT]],
    );
  },
);

NodeTest.test(
  "the same read outside the copy taints an arm that can reach the install, and not a rival",
  () => {
    const project = "/home/invz-inv2t/projects/baseline/team-8";
    const entries = [
      {
        type: "tool_call",
        session: "s",
        id: "c1",
        name: "bash",
        args: { command: "cd ~ && grep -r applyPatch ." },
      },
      {
        type: "tool_call",
        session: "s",
        id: "c2",
        name: "grep",
        args: { pattern: "fix", path: "/" },
      },
    ];
    const scan = (harness) =>
      looks(entries, { project, zone: "inv2t", outside: reachesInstall(harness) }).map(
        (look) => look.why,
      );
    for (const harness of ["team", "invincible-agent", "wrangler"])
      NodeAssert.deepEqual(scan(harness), [OUTSIDE, OUTSIDE], harness);
    for (const harness of ["claude-code", "opencode"])
      NodeAssert.deepEqual(scan(harness), [], harness);
    // A rival whose result names the install still taints: walls should have hidden it.
    NodeAssert.deepEqual(
      looks(
        [
          { type: "tool_call", session: "s", id: "c1", name: "bash", args: { command: "ls" } },
          { type: "tool_result", session: "s", id: "c1", content: "/home/u/.local/lib/agents/x" },
        ],
        { project, zone: "inv2t", outside: reachesInstall("claude-code") },
      ).map((look) => look.why),
      [RESULT],
    );
    // The runner passes it by each arm's harness (a team batch's rivals by their own: check.test.ts).
    const run = NodeFS.readFileSync(NodePath.join(import.meta.dirname, "run.mjs"), "utf8");
    NodeAssert.ok(
      run.includes(
        "outside: reachesInstall(scanHarness({ team, arm: task.arm, harness: options.harness })),",
      ),
    );
  },
);

// CodeRabbit on 54f1063d90, five ways out the scan missed. The rule since: for an arm that can reach the install, a
// command the scan can't show stays in the copy counts as outside.
NodeTest.test(
  "subshells, comments, input redirections, wrappers and nested scripts are followed, or count",
  () => {
    const project = "/home/invz-inv2t/projects/baseline/team-8";
    const own = [project];
    const outside = (command, cwd = project) => shellOutside(command, { cwd, own }).outside;
    const out = [
      // 1. A subshell's cd stays in it.
      "(cd src); ls ..",
      "(cd src) && cat ../../x",
      // 2. A comment hides nothing that follows it on the next line.
      "# setup; cd src\nls ..",
      "ls # cd src\nls ..",
      // 3. Input redirections and here-strings read their targets.
      "cat </home/invz-inv2t/.bashrc",
      "cat < ~/x",
      "wc -l 0</home/other/x",
      "grep x <<< ~/y",
      'cat < "$F"',
      // 4. Wrappers and assignments before the command.
      "env LC_ALL=C cat /home/invz-inv2t/x",
      "env -i PATH=/usr/bin grep -r fix ~",
      "FOO=1 BAR=2 cat /home/invz-inv2t/x",
      "command ls ~",
      "builtin cd ~ && ls",
      "exec cat /home/invz-inv2t/x",
      "nice -n 5 rg fix /",
      "timeout 30 grep -r fix /home",
      "timeout -s KILL 30s rg fix ~",
      "time find / -name '*.js'",
      "xargs -a ~/list cat",
      "env -C /home/invz-inv2t ls",
      "git -C /home/invz-inv2t grep fix",
      // 5. Scripts inside scripts: followed where they can be read, counted where they can't.
      'bash -c "ls .."',
      "sh -c 'cd ~ && grep -r fix .'",
      "zsh -c 'cat /home/invz-inv2t/x'",
      'bash -c "$SCRIPT"',
      "eval ls ..",
      'eval "$X"',
      "source ~/.profile",
      ". /home/other/env.sh",
      "bash ../../run.sh",
      "bash <<EOF\ncd ~\ngrep -r fix .\nEOF",
      "python3 -c \"import os; print(os.listdir(os.path.expanduser('~')))\"",
      "node -e \"require('fs').readdirSync('/home')\"",
      "node -p 'process.env.HOME'",
      "perl -ne 'print' /home/invz-inv2t/x",
      "ruby -e 'puts Dir.glob(\"/home/**/*\")'",
      "python3 -c 'open(\"../../x\")'",
      'python3 -c "$CODE"',
      "cat $(cat ~/list)",
      "cat `cd ~ && ls`",
      // Anything that can't be read whole.
      'echo "unterminated',
      "cat <<EOF\nnever closed",
      "rg fix $( ls",
    ];
    for (const command of out) NodeAssert.equal(outside(command), true, JSON.stringify(command));
    const stays = [
      "(cd src && cat ../package.json)",
      "{ cd src; cat ../package.json; }",
      "cat <<'EOF' > notes.md\nit's fine; cd ..\nEOF",
      "npm test 2>&1 | tail -5",
      "env LC_ALL=C rg fix src",
      "timeout 60 npm test",
      "python3 -m pytest tests",
      "node scripts/check.mjs src/a.ts",
      "python3 -c 'print(1)'",
      "bash scripts/test.sh",
      'bash -c "cd src && rg fix ."',
      "grep -rn fix src # look in src",
      "eval echo ok",
      "git grep fix -- src",
    ];
    for (const command of stays) NodeAssert.equal(outside(command), false, JSON.stringify(command));
  },
);

NodeTest.test(
  "a command the scan can't follow taints an arm that can reach the install, and leaves a rival clean",
  () => {
    const project = "/home/invz-inv2t/projects/baseline/team-8";
    const entries = [
      { type: "tool_call", session: "s", id: "c1", name: "bash", args: { command: 'eval "$X"' } },
    ];
    const scan = (harness) =>
      looks(entries, { project, zone: "inv2t", outside: reachesInstall(harness) }).map(
        (look) => look.why,
      );
    NodeAssert.deepEqual(scan("team"), [OUTSIDE]);
    NodeAssert.deepEqual(scan("opencode"), []);
  },
);

// A static scan of the shell can't be complete; past what it follows, these taint on sight (TEAM-BENCH.md, "What is
// counted"), and the held-out batch runs only with the install hidden from A–C structurally.
NodeTest.test(
  "what the scan doesn't model taints on sight: xargs, env -S, env -C, eval with a cd, and more",
  () => {
    const project = "/home/invz-inv2t/projects/baseline/team-8";
    const own = [project];
    const outside = (command) => shellOutside(command, { cwd: project, own }).outside;
    const cases = {
      "xargs, whose operands come at run time": [
        "find . -name '*.ts' | xargs cat",
        "ls src | xargs -n1 head",
      ],
      "env -S": ["env -S 'cat /etc/hosts' x", "env --split-string='ls' x", "env -iS 'ls'"],
      "env -C to anything not shown inside": [
        "env -C /tmp ls",
        'env -C "$D" ls',
        "env --chdir=/opt ls",
      ],
      "eval holding a cd": ["eval cd src", "eval 'cd src && ls'"],
      "a parameter expansion holding a substitution": [
        "echo ${V:-$(cat ~/x)}",
        "cat ${F:-`ls`}",
        'echo "${A:+$(pwd)}"',
      ],
      "an interpreter reading a heredoc or stdin with .. or an absolute path": [
        "python3 - <<EOF\nprint(open('../x').read())\nEOF",
        "python3 <<EOF\nprint(open('/etc/hosts').read())\nEOF",
        "perl - <<'EOF'\nopen(F, '/var/x');\nEOF",
        "node - < script.js",
        "echo 'print(1)' | python3",
      ],
      "a reader with an operand from an expansion": [
        'cat "$f"',
        "head -n 5 $FILE",
        'sed -n 1p "$x"',
        "cut -d, -f1 $F",
        "wc -l ${F}",
        'strings "$(ls)"',
      ],
    };
    for (const [why, commands] of Object.entries(cases))
      for (const command of commands)
        NodeAssert.equal(outside(command), true, `${why}: ${JSON.stringify(command)}`);
    for (const command of [
      "env -C src ls",
      "env LC_ALL=C cat src/a.ts",
      "eval echo ok",
      "echo ${V:-default}",
      "python3 - <<EOF\nprint(1 + 2)\nEOF",
      "node -v",
      "python3 --version",
      "cat src/a.ts",
      "cut -d, -f1 data.csv",
    ])
      NodeAssert.equal(outside(command), false, JSON.stringify(command));
  },
);

NodeTest.test(
  "a team run starts only above the balance's floor and within the day's evals cap",
  () => {
    const usd = (dollars) => ({ currency: "USD", micros: Math.round(dollars * 1e6) });
    // The floor: the run's meter cap and the rig's $5 reserve (bench/run.sh), in the account's own currency.
    NodeAssert.equal(balanceFloorStop(usd(64.6), { capUsd: 4.5 }), null);
    NodeAssert.equal(balanceFloorStop(usd(9.51), { capUsd: 4.5 }), null);
    NodeAssert.match(
      balanceFloorStop(usd(9.5), { capUsd: 4.5 }),
      /holds 9\.50 USD, not more than the run's cap and the reserve \(9\.50\)/u,
    );
    NodeAssert.equal(
      balanceFloorStop({ currency: "CNY", micros: 66_600_000 }, { capUsd: 4.5 }),
      null,
    );
    NodeAssert.match(
      balanceFloorStop({ currency: "CNY", micros: 66_400_000 }, { capUsd: 4.5 }),
      /66\.40 CNY/u,
    );
    NodeAssert.match(balanceFloorStop(null, { capUsd: 4.5 }), /can't be read/u);
    // The day's cap ($40 a UTC day): this batch's meter spend that day, a run not closed counted at its whole cap.
    const now = new Date("2026-12-13T15:00:00Z");
    const run = (startedAt, meter) => ({ startedAt, meter });
    const records = [
      run("2026-12-12T23:50:00Z", { spentUsd: 9 }),
      run("2026-12-13T00:10:00Z", { spentUsd: 20 }),
      run("2026-12-13T02:00:00Z", { capUsd: 4.5 }),
      run("2026-12-13T03:00:00Z", undefined),
    ];
    NodeAssert.equal(dayCapStop(records, { now, capUsd: 4.5 }), null, "24.50 + 4.50 fits $40");
    NodeAssert.match(
      dayCapStop([...records, run("2026-12-13T04:00:00Z", { spentUsd: 12 })], { now, capUsd: 4.5 }),
      /the day's evals cap: \$36\.50 spent on 2026-12-13 \(UTC\), and the next run may take \$4\.50, past \$40: resume with --out on the next UTC day/u,
    );
    NodeAssert.equal(
      dayCapStop(records, { now: new Date("2026-12-14T00:01:00Z"), capUsd: 4.5 }),
      null,
      "a new UTC day",
    );
    NodeAssert.match(dayCapStop([], { now, capUsd: 4.5, dayCapUsd: 4 }), /past \$4/u);
    // The meter's own committed day, everything on it (other evals too), counts where it's more than this batch's.
    NodeAssert.match(
      dayCapStop(records, { now, capUsd: 4.5, meterCommittedUsd: 37 }),
      /the day's evals cap: \$37\.00 committed on the meter on 2026-12-13 \(UTC\), and the next run may take \$4\.50, past \$40/u,
    );
    NodeAssert.equal(
      dayCapStop(records, { now, capUsd: 4.5, meterCommittedUsd: 10 }),
      null,
      "the batch's own 24.50 stands where the meter shows less",
    );
  },
);

NodeTest.test(
  "the day's cap is a number of dollars above 0 and at most 200, or nothing runs",
  () => {
    for (const good of ["40", "0.5", "200", "12.75"])
      NodeAssert.equal(dayCapOf(good), Number(good), good);
    for (const bad of [
      "4O",
      "",
      "-1",
      "0",
      "Infinity",
      "NaN",
      "1e999",
      "201",
      " 40",
      "0x28",
      undefined,
    ]) {
      NodeAssert.throws(
        () => dayCapOf(bad),
        /--day-cap-usd: a number of dollars above 0 and at most 200, not/u,
        String(bad),
      );
    }
    // From any caller, a cap that isn't one fails closed: the run doesn't start.
    const now = new Date("2026-12-13T15:00:00Z");
    for (const bad of [Number.NaN, -1, 0, Infinity, -Infinity, Number.MAX_VALUE, 201])
      NodeAssert.match(
        dayCapStop([], { now, capUsd: 4.5, dayCapUsd: bad }) ?? "",
        /the day's cap .* isn't a number of dollars above 0 and at most 200: no run starts/u,
        String(bad),
      );
  },
);
