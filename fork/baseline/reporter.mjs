// node --test's reporter for the hidden check (fork/baseline/check.py): one JSON line per test that ran, its id (its file
// from the check's tree, its suites and its own name, joined by " > ") and how it ended. A suite isn't a test of its own.
import * as NodePath from "node:path";

export default async function* reporter(source) {
  // Per file, the names of the tests open at each nesting level: a test's start comes before its subtests'.
  const open = new Map();
  for await (const event of source) {
    const data = event.data;
    if (event.type === "test:start") {
      const names = open.get(data.file) ?? [];
      names.length = data.nesting;
      names.push(data.name);
      open.set(data.file, names);
    } else if (
      (event.type === "test:pass" || event.type === "test:fail") &&
      data.details?.type !== "suite"
    ) {
      const suites = (open.get(data.file) ?? []).slice(0, data.nesting);
      const file = data.file === undefined ? "" : NodePath.relative(process.cwd(), data.file);
      const status = data.skip
        ? "skip"
        : data.todo
          ? "todo"
          : event.type === "test:pass"
            ? "pass"
            : "fail";
      yield `${JSON.stringify({ test: [file, ...suites, data.name].join(" > "), status })}\n`;
    }
  }
}
