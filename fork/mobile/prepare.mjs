// In a copy that is built, never a checkout: upstream's phone config ends in the fork's (fork/mobile/config.ts), its
// Metro config takes the fork's wording and stand-ins (metro.cjs), Android links no Expo observation, and translations
// and native strings leave T3 out. A line it looks for that isn't there once, or a native string naming T3, stops it.
// usage: node fork/mobile/prepare.mjs
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { DISPLAY_NAME, PRODUCT } from "../ids.ts";
import { modulesAt, namesOfT3, shipped, stringsOf } from "./check-native.mjs";

const ROOT = NodePath.resolve(import.meta.dirname, "../..");

export const EDITS = [
  {
    file: "apps/mobile/app.config.ts",
    from: "\nexport default config;\n",
    to: '\nimport { withFork } from "../../fork/mobile/config.ts";\nexport default withFork(config);\n',
  },
  {
    file: "apps/mobile/metro.config.js",
    from: "    withUniwindConfig(config, {",
    to: '    withUniwindConfig(require("../../fork/mobile/metro.cjs").withFork(config), {',
  },
  // expo-image asks for ExpoObserve wherever it is linked, and on Android it throws with no Expo project (the fork has
  // none), before the app is registered. Its JavaScript is a stand-in already (metro.cjs).
  {
    file: "apps/mobile/package.json",
    from: '    "autolinking": {\n',
    to: '    "autolinking": {\n      "android": { "exclude": ["expo-observe"] },\n',
  },
];

/** The phone's translations, which Metro bundles as JSON, past the wording's Babel step (fork/mobile/transformer.cjs). */
export const TRANSLATIONS = "apps/mobile/src/i18n/translations";

/**
 * A translation without its texts that name T3. Each translates an English text the wording changed, so its hash is no
 * longer asked for and it is never shown; where one were, the fork's English would be.
 */
export function withoutT3(text) {
  const kept = Object.entries(JSON.parse(text)).filter(
    ([, value]) => !/\bT3/.test(JSON.stringify(value)),
  );
  return `${JSON.stringify(Object.fromEntries(kept), null, 2)}\n`;
}

/** A string that is the label a ClipData gives what Android copies: the first argument after this. */
const CLIP_LABEL = /ClipData\.new(?:Plain|Html)Text\(\s*$/;

/**
 * The fork's words in the strings the phone's native code ships, past the wording (FORK.md 10), its comments left as they
 * are: a clipboard entry's label is the app's name as it is shown; any other string that names T3, a sentence or a folder
 * things are kept in, says the product's word.
 */
export function nativeWords(text) {
  let out = "";
  let at = 0;
  for (const { index, string } of stringsOf(text)) {
    if (!/\bT3 Code\b/.test(string)) continue;
    const words = CLIP_LABEL.test(text.slice(Math.max(0, index - 80), index))
      ? DISPLAY_NAME
      : PRODUCT;
    out += text.slice(at, index) + string.replaceAll(/\bT3 Code\b/g, words);
    at = index + string.length;
  }
  return out + text.slice(at);
}

/** The native sources of `files` that the fork's words change, as they leave them, and each string still naming T3. */
export function nativeFiles(read, files) {
  const changed = new Map();
  const left = [];
  for (const file of shipped(files)) {
    const text = read(file);
    const out = nativeWords(text);
    if (out !== text) changed.set(file, out);
    for (const { line, string } of namesOfT3(out)) left.push(`${file}:${line} ${string}`);
  }
  return { changed, left };
}

export function prepared(text, { file, from, to }) {
  const parts = text.split(from);
  if (parts.length !== 2)
    throw new Error(
      `${file}: ${JSON.stringify(from)} is there ${parts.length - 1} times, not once`,
    );
  return parts.join(to);
}

/**
 * Each file the edits change, as they leave it, made from `read` before anything is written: a line that isn't there
 * throws with no file changed, so a copy is never left half prepared (the build skips this once app.config.ts is done).
 */
export function preparedFiles(read) {
  const files = new Map();
  for (const edit of EDITS)
    files.set(edit.file, prepared(files.get(edit.file) ?? read(edit.file), edit));
  return files;
}

/** The file whose edit marks a copy as prepared: the build prepares a copy whose app.config.ts isn't the fork's yet. */
export const PREPARED_MARK = "apps/mobile/app.config.ts";

/** `writes` as they are written: the mark last, so a copy that carries it has every other write done. */
export function inWriteOrder(writes) {
  return [
    ...writes.filter(([file]) => file !== PREPARED_MARK),
    ...writes.filter(([file]) => file === PREPARED_MARK),
  ];
}

if (import.meta.main) {
  if (NodeFS.existsSync(NodePath.join(ROOT, ".git"))) {
    console.error(
      "prepare.mjs rewrites upstream's files: run it in a copy that is built, not in a checkout",
    );
    process.exit(1);
  }
  const read = (file) => NodeFS.readFileSync(NodePath.join(ROOT, file), "utf8");
  const files = preparedFiles(read);
  // The translations and the native sources are made before anything is written too.
  const translations = NodeFS.readdirSync(NodePath.join(ROOT, TRANSLATIONS))
    .filter((name) => name.endsWith(".json"))
    .map((name) => [
      NodePath.join(TRANSLATIONS, name),
      withoutT3(read(NodePath.join(TRANSLATIONS, name))),
    ]);
  const native = nativeFiles(read, modulesAt(ROOT));
  if (native.left.length > 0) {
    console.error(
      `native strings that still name T3, which no word of the fork's covers:\n${native.left.join("\n")}`,
    );
    process.exit(1);
  }
  for (const [file, text] of inWriteOrder([...files, ...translations, ...native.changed]))
    NodeFS.writeFileSync(NodePath.join(ROOT, file), text);
  for (const file of files.keys()) console.log(`${file}: the fork's`);
  console.log(`${TRANSLATIONS}: no T3`);
  for (const file of native.changed.keys()) console.log(`${file}: the fork's words`);
}
