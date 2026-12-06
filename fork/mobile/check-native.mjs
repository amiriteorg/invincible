// Fails a copy of the phone's sources whose native code names T3 outside a comment: what Swift, Kotlin, Java, Objective-C
// and C++ in apps/mobile/modules have there ships in the app's binary, past the wording (prepare.mjs puts the fork's words
// there first, and refuses to leave a copy that still has one). Their tests don't ship and stay out.
// usage: node fork/mobile/check-native.mjs [root]
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const NATIVE = /^apps\/mobile\/modules\/.+\.(?:swift|kts?|java|mm?|h|hpp|cpp|c)$/;
const TESTS = /\/(?:tests?|androidTest)\//;
/** T3's names, as check-bundle.mjs and check-dist.mjs know them. Each has a space: in code, only a string can hold one. */
const NAME = /\bT3(?: |%20)(?:Code|Connect|Chat)\b/;
// Swift and Kotlin nest block comments; C, C++, Objective-C and Java end one at its first */.
const NESTED = /\.(?:swift|kts?)$/;
// A comment, or a string or character no comment starts in, whichever comes first. A character is one letter or one
// escape, so C++'s 1'000 has none.
const TOKENS = /\/\/[^\n]*|\/\*|"""[\s\S]*?"""|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\(?:\w+|.))'/g;

/** The repository paths, of `files`, of the native sources the phone ships. */
export function shipped(files) {
  return files.filter((file) => NATIVE.test(file) && !TESTS.test(file));
}

function blockEnd(text, from, nested) {
  const marks = nested ? /\/\*|\*\//g : /\*\//g;
  marks.lastIndex = from;
  for (let depth = 1; ;) {
    const mark = marks.exec(text);
    if (mark === null) return text.length;
    if (mark[0] === "/*") depth++;
    else if (--depth === 0) return marks.lastIndex;
  }
}

/** `file`'s text with its comments blanked and its lines kept: what is left ships. */
function withoutComments(text, file) {
  const tokens = new RegExp(TOKENS);
  let out = "";
  let at = 0;
  for (let token = tokens.exec(text); token !== null; token = tokens.exec(text)) {
    if (token[0] === "/*") tokens.lastIndex = blockEnd(text, tokens.lastIndex, NESTED.test(file));
    else if (!token[0].startsWith("//")) continue;
    const comment = text.slice(token.index, tokens.lastIndex);
    out += text.slice(at, token.index) + comment.replaceAll(/[^\n]/g, " ");
    at = tokens.lastIndex;
  }
  return out + text.slice(at);
}

/** Each line of `file`'s text that names T3 outside a comment, as the source has it. */
export function namesOfT3(text, file) {
  const lines = text.split("\n");
  return withoutComments(text, file)
    .split("\n")
    .flatMap((code, at) => (NAME.test(code) ? [{ line: at + 1, text: lines[at].trim() }] : []));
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
    for (const { line, text } of namesOfT3(
      NodeFS.readFileSync(NodePath.join(root, file), "utf8"),
      file,
    )) {
      found++;
      console.log(`${file}:${line}\t${text}`);
    }
  console.log(found === 0 ? "no native string names T3" : `${found} left`);
  process.exit(found === 0 ? 0 : 1);
}
