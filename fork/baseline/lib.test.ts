// Run: node --test fork/baseline/lib.test.ts
// The baseline's own logic (fork/baseline/lib.mjs): the manifest's rules, the leak check's judgement, the hidden check's
// verdict, what counts as a look at the fix, a task's cost, and the report's sums.
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import {
  BALANCE_LIMITS,
  balanceOf,
  brief,
  cost,
  differences,
  leakProblems,
  looks,
  manifestProblems,
  overspent,
  parseResults,
  patchFlags,
  statementLeaks,
  summarize,
  validationLists,
  verdict,
  verdictOf,
} from "./lib.mjs";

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
    const host = (entries) =>
      looks(entries, { project, zone: "inv2t" }).map(
        (look) => look.why === "looked for the host's newer copies of the fork",
      );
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
      "all tasks with a verdict (tainted and unread ones too): 6 of 7",
      "  interventions per completed task: 8 / 5 = 1.60",
      "  success rate: 4 / 6 = 0.67",
      "  $ per success: at least $0.5600 / 4 = 0.1400 (a lower bound: 2 tasks' cost unknown)",
      "tainted: e; transcript unread: g; errored: f",
    ]);
    const none = summarize([
      record("a", { outcome: "over the cap", runStatus: "running", pass: false }),
    ]);
    NodeAssert.deepEqual(none.lines.slice(1, 4), [
      "  interventions per completed task: 0 / 0 = n/a",
      "  success rate: 0 / 1 = 0.00",
      "  $ per success: $0.0100 / 0 = n/a",
    ]);
    NodeAssert.equal(none.lines.at(-1), "tainted: none; transcript unread: none; errored: none");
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
