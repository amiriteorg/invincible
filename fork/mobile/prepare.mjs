// Makes upstream's phone config end in the fork's (fork/mobile/config.ts), its Metro config take the fork's wording and
// stand-ins (fork/mobile/metro.cjs), and its Android build link no Expo observation, in a copy that is built; a git checkout
// is refused. Each line it looks for must be there once, or it stops. usage: node fork/mobile/prepare.mjs
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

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

export function prepared(text, { file, from, to }) {
  const parts = text.split(from);
  if (parts.length !== 2)
    throw new Error(
      `${file}: ${JSON.stringify(from)} is there ${parts.length - 1} times, not once`,
    );
  return parts.join(to);
}

if (import.meta.main) {
  if (NodeFS.existsSync(NodePath.join(ROOT, ".git"))) {
    console.error(
      "prepare.mjs rewrites upstream's files: run it in a copy that is built, not in a checkout",
    );
    process.exit(1);
  }
  for (const edit of EDITS) {
    const at = NodePath.join(ROOT, edit.file);
    NodeFS.writeFileSync(at, prepared(NodeFS.readFileSync(at, "utf8"), edit));
    console.log(`${edit.file}: the fork's`);
  }
}
