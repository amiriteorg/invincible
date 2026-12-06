// Fails a copy of the phone's sources whose native code still names T3 in a string: Swift, Kotlin, Java, Objective-C and
// C++ in apps/mobile/modules, whose strings ship in the app's binary, past the wording (prepare.mjs puts the fork's words
// there first, and refuses to leave a copy that still has one). Their tests don't ship and stay out.
// usage: node fork/mobile/check-native.mjs [root]
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const NATIVE = /^apps\/mobile\/modules\/.+\.(?:swift|kts?|java|mm?|h|hpp|cpp|c)$/;
const TESTS = /\/(?:tests?|androidTest)\//;
/** T3's names, as check-bundle.mjs and check-dist.mjs know them. */
const NAME = /\bT3(?: |%20)(?:Code|Connect|Chat)\b/;
/** A string literal on one line: the code's own words are never in one. */
const STRING = /"(?:[^"\\\n]|\\.)*"/g;

/** The repository paths, of `files`, of the native sources the phone ships. */
export function shipped(files) {
  return files.filter((file) => NATIVE.test(file) && !TESTS.test(file));
}

/** Each string of `text` that names T3, with its line. */
export function namesOfT3(text) {
  return text
    .split("\n")
    .flatMap((line, index) =>
      [...line.matchAll(STRING)]
        .filter(([string]) => NAME.test(string))
        .map(([string]) => ({ line: index + 1, string })),
    );
}

/** `root`'s files under apps/mobile/modules, as repository paths: a copy that is built has no git to list them. */
export function modulesAt(root) {
  const out = [];
  const walk = (dir) => {
    for (const entry of NodeFS.readdirSync(NodePath.join(root, dir), { withFileTypes: true })) {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules" && entry.name !== "build") walk(path);
      } else out.push(path);
    }
  };
  walk("apps/mobile/modules");
  return out;
}

if (import.meta.main) {
  const root = NodePath.resolve(process.argv[2] ?? NodePath.join(import.meta.dirname, "../.."));
  let found = 0;
  for (const file of shipped(modulesAt(root)))
    for (const { line, string } of namesOfT3(
      NodeFS.readFileSync(NodePath.join(root, file), "utf8"),
    )) {
      found++;
      console.log(`${file}:${line}\t${string}`);
    }
  console.log(found === 0 ? "no native string names T3" : `${found} left`);
  process.exit(found === 0 ? 0 : 1);
}
