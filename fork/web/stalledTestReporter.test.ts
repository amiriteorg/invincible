import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";

import StalledTestReporter from "../../apps/web/test/stalledTestReporter.ts";

const stalled = () => {
  const failures: string[] = [];
  const reporter = new StalledTestReporter(1_000, (message) => failures.push(message));
  return { reporter, failures };
};

NodeTest.test("a file that stops reporting fails the run, naming it", (t) => {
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

NodeTest.test("a slow file that keeps reporting results, and a finished run, never fail", (t) => {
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
});
