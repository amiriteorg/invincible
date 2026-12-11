import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

const REPORTER = NodePath.join(import.meta.dirname, "../../apps/web/test/stalledTestReporter.ts");
// Upstream's own tree (fork/sync-ultra.sh --baseline) carries fork/ but not the reporter.
const BASELINE = NodeFS.existsSync(REPORTER)
  ? {}
  : {
      skip: "upstream's own tree (fork/sync-ultra.sh --baseline): no apps/web/test/stalledTestReporter.ts",
    };
const { default: StalledTestReporter } = NodeFS.existsSync(REPORTER)
  ? ((await import(REPORTER)) as typeof import("../../apps/web/test/stalledTestReporter.ts"))
  : { default: undefined as never };

const stalled = () => {
  const failures: string[] = [];
  const reporter = new StalledTestReporter({
    stallMs: 1_000,
    fail: (message) => failures.push(message),
  });
  return { reporter, failures };
};

NodeTest.test("a file that stops reporting fails the run, naming it", BASELINE, (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { reporter, failures } = stalled();
  reporter.onTestModuleStart({ moduleId: "/web/src/stuck.browser.test.tsx" });
  reporter.onTestCaseReady();
  t.mock.timers.tick(999);
  NodeAssert.deepEqual(failures, []);
  t.mock.timers.tick(1);
  NodeAssert.equal(failures.length, 1);
  NodeAssert.match(
    failures[0]!,
    /No test reported anything for 1 s; still running:\n {2}\/web\/src\/stuck\.browser\.test\.tsx\n/,
  );
});

NodeTest.test(
  "a slow file that keeps reporting results, and a finished run, never fail",
  BASELINE,
  (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { reporter, failures } = stalled();
    reporter.onTestModuleStart({ moduleId: "/web/src/slow.browser.test.tsx" });
    for (let test = 0; test < 10; test++) {
      t.mock.timers.tick(900);
      reporter.onTestCaseResult();
    }
    reporter.onTestModuleEnd({ moduleId: "/web/src/slow.browser.test.tsx" });
    t.mock.timers.tick(5_000);
    reporter.onTestModuleStart({ moduleId: "/web/src/last.browser.test.tsx" });
    reporter.onTestRunEnd();
    t.mock.timers.tick(5_000);
    NodeAssert.deepEqual(failures, []);
  },
);

NodeTest.test(
  "built as vitest builds a command-line reporter, it waits the full 120 s",
  BASELINE,
  (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const failures: string[] = [];
    const reporter = new StalledTestReporter({ fail: (message) => failures.push(message) });
    reporter.onTestModuleStart({ moduleId: "/web/src/stuck.browser.test.tsx" });
    t.mock.timers.tick(119_999);
    NodeAssert.deepEqual(failures, []);
    t.mock.timers.tick(1);
    NodeAssert.match(failures[0]!, /for 120 s;/);
  },
);
