// Lists what failed in a run of fork/ultra/tests.sh, one line each: <suite>\t<file>\t<test>. A suite that ended badly with no
// failing test in its report (a crash, a time out, a typecheck) is a line of its own: <suite>\t-\texit <code>; so are the
// unhandled errors Vitest caught, which its JSON report leaves out: <suite>\t-\t<n> unhandled errors.
// usage: node fork/ultra/failures.mjs <out>
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const out = process.argv[2];
if (out === undefined) throw new Error("usage: failures.mjs <out>");
const lines = [];
for (const name of NodeFS.readdirSync(out).sort()) {
  if (!name.endsWith(".exit")) continue;
  const suite = name.slice(0, -".exit".length);
  const code = NodeFS.readFileSync(NodePath.join(out, name), "utf8").trim();
  const report = NodePath.join(out, `${suite}.json`);
  let found = 0;
  if (NodeFS.existsSync(report)) {
    const { testResults = [] } = JSON.parse(NodeFS.readFileSync(report, "utf8"));
    for (const file of testResults) {
      const at = file.name.replace(
        /^.*?\/(apps|packages|scripts|evals|infra|oxlint-plugin-t3code)\//,
        "$1/",
      );
      const failed = (file.assertionResults ?? []).filter((one) => one.status === "failed");
      for (const one of failed) lines.push(`${suite}\t${at}\t${one.fullName}`);
      if (failed.length === 0 && file.status === "failed")
        lines.push(
          `${suite}\t${at}\t(the file failed: ${String(file.message ?? "").split("\n")[0]})`,
        );
      found += failed.length === 0 && file.status === "failed" ? 1 : failed.length;
    }
  }
  const log = NodePath.join(out, `${suite}.log`);
  const said = NodeFS.existsSync(log) ? NodeFS.readFileSync(log, "utf8") : "";
  const caught = /Vitest caught (\d+) unhandled errors? during the test run/.exec(said);
  if (caught) lines.push(`${suite}\t-\t${caught[1]} unhandled errors`);
  else if (said.includes("There were unhandled errors during test collection"))
    lines.push(`${suite}\t-\tunhandled errors during test collection`);
  else if (code !== "0" && found === 0) lines.push(`${suite}\t-\texit ${code}`);
}
for (const line of lines) console.log(line);
