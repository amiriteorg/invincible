// Fails a copy of the phone's sources whose shipped native code names T3 anywhere, comments too, unless the line is
// allowed below with a reason: Swift, Kotlin, Java, Objective-C and C++ in apps/mobile/modules ship their strings in the
// app's binary, past the wording (prepare.mjs rewords the known ones first). Their tests don't ship and stay out.
// usage: node fork/mobile/check-native.mjs [root]
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const NATIVE = /^apps\/mobile\/modules\/.+\.(?:swift|kts?|java|mm?|h|hpp|cpp|c)$/;
const TESTS = /\/(?:tests?|androidTest)\//;
/**
 * T3's names, as check-bundle.mjs and check-dist.mjs know them, in a source's raw text: no language is parsed. The space
 * may be escaped as Swift (\u{20}), Kotlin and Java ( ), C (\x20, \040) or a URL (%20) write it.
 */
const NAME = /\bT3(?:\s|\\u\{0*20\}|\\u0020|\\U00000020|\\x0*20|\\0?40|%20)(?:Code|Connect|Chat)\b/;
/**
 * Lines that may name T3 in what ships, each { file, line: its text, trimmed, reason }. A comment that names T3 is
 * reworded by prepare.mjs, or listed here with why; none is yet.
 */
const ALLOWED = [];

/** The repository paths, of `files`, of the native sources the phone ships. */
export function shipped(files) {
  return files.filter((file) => NATIVE.test(file) && !TESTS.test(file));
}

/** Each line of `file`'s text that names T3 and isn't allowed, as the source has it. */
export function namesOfT3(text, file, allowed = ALLOWED) {
  return text.split("\n").flatMap((source, at) => {
    const line = source.trim();
    return NAME.test(line) && !allowed.some((entry) => entry.file === file && entry.line === line)
      ? [{ line: at + 1, text: line }]
      : [];
  });
}

/** `file`'s text, if it is a regular file in `root` or links to one there: a link out of the copy is never followed. */
export function readInside(root, file) {
  try {
    const real = NodeFS.realpathSync(NodePath.join(root, file));
    if (
      !real.startsWith(NodeFS.realpathSync(root) + NodePath.sep) ||
      !NodeFS.statSync(real).isFile()
    )
      return undefined;
    return NodeFS.readFileSync(real, "utf8");
  } catch {
    return undefined;
  }
}

/**
 * `root`'s files under apps/mobile/modules, as repository paths: a copy that is built has no git to list them. No link is
 * followed: a linked file is listed as itself, a linked folder isn't walked.
 */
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

/** Each line of the native code `root` ships that names T3, `texts` giving those a copy changes; and each not read. */
export function leftIn(root, texts = new Map()) {
  const left = [];
  for (const file of shipped(modulesAt(root))) {
    const text = texts.get(file) ?? readInside(root, file);
    if (text === undefined)
      left.push(`${file}\tnot read: no file inside the copy, but a link out of it or to nothing`);
    else
      for (const { line, text: source } of namesOfT3(text, file))
        left.push(`${file}:${line}\t${source}`);
  }
  return left;
}

if (import.meta.main) {
  const left = leftIn(
    NodePath.resolve(process.argv[2] ?? NodePath.join(import.meta.dirname, "../..")),
  );
  for (const entry of left) console.log(entry);
  console.log(left.length === 0 ? "no shipped native source names T3" : `${left.length} left`);
  process.exit(left.length === 0 ? 0 : 1);
}
