// A run's measurement line, written once (fork/workflows/record.test.ts): a step that wrote its line and was stopped
// before the engine kept its result runs again after a restart, and writes no second line.
import * as NodeFS from "node:fs";

/**
 * Appends `line` to `file` unless a line there already has `field` equal to `value`, written by an earlier run of the
 * same step. A line that doesn't parse, as one cut short, matches nothing. Whether it wrote `line`.
 */
export function appendOnce(file, line, { field, value }) {
  if (NodeFS.existsSync(file)) {
    for (const one of NodeFS.readFileSync(file, "utf8").split("\n")) {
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
  NodeFS.appendFileSync(file, line);
  return true;
}
