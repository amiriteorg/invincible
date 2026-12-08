// A run's measurement line, written once (fork/workflows/record.test.ts): a step that wrote its line and was stopped
// before the engine kept its result runs again after a restart, and writes no second line.
import * as NodeFS from "node:fs";

/**
 * Appends `line` to `file` unless a line there already has `field` equal to `value`, written by an earlier run of the
 * same step. A line that doesn't parse, as one cut short, matches nothing, and `line` starts on a line of its own after
 * it. Whether it wrote `line`.
 */
export function appendOnce(file, line, { field, value }) {
  let text = "";
  if (NodeFS.existsSync(file)) {
    text = NodeFS.readFileSync(file, "utf8");
    for (const one of text.split("\n")) {
      if (one.trim() === "") continue;
      let parsed;
      try {
        parsed = JSON.parse(one);
      } catch {
        continue;
      }
      if (parsed !== null && typeof parsed === "object" && parsed[field] === value) return false;
    }
  }
  NodeFS.appendFileSync(file, text === "" || text.endsWith("\n") ? line : `\n${line}`);
  return true;
}
