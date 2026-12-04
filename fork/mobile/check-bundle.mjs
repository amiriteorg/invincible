// Fails a built phone bundle that still carries T3's name, its wordmark or its brand images: Metro's JavaScript or Hermes'
// bytecode, alone or in a folder (an Invincible.app, an unzipped APK). usage: node fork/mobile/check-bundle.mjs <path>...
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

// Hermes keeps strings one after another, unseparated, so no rule asks for a word's boundary.
export const RULES = [
  ["name", /T3(?: |%20)(?:Code|Connect|Chat)/g],
  // T3's marks as upstream draws them: T3Wordmark.tsx (the widget's T3Mark.svg too), and brandAssets.ts's images.
  ["wordmark", /M33\.4509 93V47\.56H15\.5309V37H64\.3309|15\.5309 37 94\.3941 56\.96/g],
  ["brand image", /(?:black|blueprint|nightly)-ios-1024/g],
];
/** The sentence that must name the source the app is derived from (fork/attribution.ts). */
export const ALLOWED = [/derived from the T3 Code source code/];
const BUNDLE = /\.(?:jsbundle|bundle|hbc|[cm]?js)$/;

/** What of T3's a bundle's bytes carry: each kind and text once, with how often and where it was first. */
export function findings(bytes) {
  const buffer = typeof bytes === "string" ? Buffer.from(bytes) : bytes;
  const seen = new Map();
  // Hermes keeps a string that isn't all ASCII as UTF-16, at either byte.
  for (const text of [
    buffer.toString("latin1"),
    buffer.toString("utf16le"),
    buffer.subarray(1).toString("utf16le"),
  ])
    for (const [kind, pattern] of RULES)
      for (const match of text.matchAll(pattern)) {
        const around = text.slice(
          Math.max(0, match.index - 40),
          match.index + match[0].length + 40,
        );
        if (ALLOWED.some((allowed) => allowed.test(around))) continue;
        const key = `${kind}\t${match[0]}`;
        const one = seen.get(key) ?? { kind, text: match[0], times: 0, around };
        one.times++;
        seen.set(key, one);
      }
  return [...seen.values()];
}

/** The bundles at a path: the file itself, or every bundle in a folder (links aren't followed). */
export function bundlesAt(target) {
  if (NodeFS.lstatSync(target).isSymbolicLink()) return [];
  if (!NodeFS.statSync(target).isDirectory()) return [target];
  return NodeFS.readdirSync(target).flatMap((name) => {
    const inner = NodePath.join(target, name);
    return NodeFS.lstatSync(inner).isDirectory() || BUNDLE.test(name) ? bundlesAt(inner) : [];
  });
}

if (import.meta.main) {
  const files = process.argv.slice(2).flatMap(bundlesAt);
  if (files.length === 0) {
    console.error("no bundle to look through: give a bundle, an .app or an unzipped APK");
    process.exit(2);
  }
  let left = 0;
  for (const file of files)
    for (const one of findings(NodeFS.readFileSync(file))) {
      left++;
      const around = one.around.replace(/[^\x20-\x7e]+/g, "·");
      console.log(`${one.kind}\t${file}\t${JSON.stringify(one.text)} ×${one.times}\t${around}`);
    }
  console.log(left === 0 ? `clean: ${files.length} bundle(s)` : `${left} left`);
  process.exit(left === 0 ? 0 : 1);
}
