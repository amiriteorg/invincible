// Exits 1 where a run of fork/ultra/tests.sh failed a test that fork/ultra/known-failing.txt (upstream's own failures on
// this machine, from fork/sync-ultra.sh --baseline) doesn't list, or failed it more often than the list has it. Writes
// <out>/verdict.txt and <out>/known.txt.
// usage: node fork/ultra/verdict.mjs <out> <known-failing.txt>
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const [out, knownFile] = process.argv.slice(2);
if (out === undefined || knownFile === undefined)
  throw new Error("usage: verdict.mjs <out> <known-failing.txt>");
const key = (line) => line.split("\t").slice(0, 3).join("\t");
const lines = (file) =>
  NodeFS.existsSync(file)
    ? NodeFS.readFileSync(file, "utf8")
        .split("\n")
        .filter((line) => line.trim() !== "" && !line.startsWith("#"))
    : [];
const failed = lines(NodePath.join(out, "failures.txt")).map(key);
// A line of the list allows as many failures as it is listed, once as a rule: a test named alike failing again is not
// upstream's.
const allowed = new Map();
for (const line of lines(knownFile).map(key)) allowed.set(line, (allowed.get(line) ?? 0) + 1);
const left = new Map(allowed);
const knownNow = [];
const unexpected = [];
for (const line of failed) {
  const n = left.get(line) ?? 0;
  if (n > 0) {
    left.set(line, n - 1);
    knownNow.push(line);
  } else unexpected.push(line);
}
const passedNow = [...allowed.keys()].filter((line) => !failed.includes(line));
NodeFS.writeFileSync(NodePath.join(out, "known.txt"), knownNow.map((line) => `${line}\n`).join(""));
NodeFS.writeFileSync(
  NodePath.join(out, "verdict.txt"),
  [
    `${unexpected.length} failed that upstream's own commit doesn't fail here:`,
    ...unexpected,
    `${passedNow.length} listed in ${NodePath.basename(knownFile)} passed this time (the line may go):`,
    ...passedNow,
  ].join("\n") + "\n",
);
console.log(
  `${failed.length} failed: ${failed.length - unexpected.length} upstream's own, ${unexpected.length} not`,
);
process.exit(unexpected.length === 0 ? 0 : 1);
