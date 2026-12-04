// Run: node --test fork/mobile/brand.test.ts
// The phone's brand is the fork's: upstream's brand components resolve to the stand-ins in fork/mobile/stubs, which keep
// upstream's exports and props; and a built bundle that still carries T3's name or marks is refused (check-bundle.mjs).
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import { ATTRIBUTION } from "../attribution.ts";
import { PRODUCT } from "../ids.ts";
import { findings, bundlesAt } from "./check-bundle.mjs";
import { withFork as withForkConfig } from "./config.ts";
import { TRANSLATIONS, withoutT3 } from "./prepare.mjs";

const ROOT = NodePath.resolve(import.meta.dirname, "../..");
const COMPONENTS = NodePath.join(ROOT, "apps/mobile/src/components");
const STUBS = NodePath.join(import.meta.dirname, "stubs");
const require = NodeModule.createRequire(import.meta.url);
const { BRAND, brandStandIn, withFork } = require("./metro.cjs");

const read = (file: string) => NodeFS.readFileSync(file, "utf8");
const upstreamFile = (name: string) =>
  [".tsx", ".ts"].map((ext) => NodePath.join(COMPONENTS, `${name}${ext}`)).find(NodeFS.existsSync)!;
const withoutComments = (source: string) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

/** A module's exports, and each exported function's parameters as written (comments and spacing aside). */
function surface(source: string) {
  const code = withoutComments(source);
  const names = [...code.matchAll(/^export (?:async )?(?:function|const|let|class) (\w+)/gm)].map(
    (found) => found[1]!,
  );
  const params = new Map<string, string>();
  for (const found of code.matchAll(/^export function (\w+)\(/gm)) {
    let depth = 1;
    let at = found.index + found[0].length;
    const start = at;
    for (; depth > 0; at++) depth += code[at] === "(" ? 1 : code[at] === ")" ? -1 : 0;
    params.set(found[1]!, code.slice(start, at - 1).replace(/\s+/g, ""));
  }
  return { names: names.sort(), params };
}

NodeTest.test(
  "upstream's brand resolves to the fork's stand-ins, wherever it is imported from",
  () => {
    for (const [name, stand] of Object.entries(BRAND) as Array<[string, string]>) {
      NodeAssert.ok(NodeFS.existsSync(upstreamFile(name)), `upstream has no ${name} any more`);
      NodeAssert.ok(NodeFS.existsSync(NodePath.join(STUBS, stand)), stand);
      NodeAssert.equal(brandStandIn(upstreamFile(name)), stand);
    }
    NodeAssert.equal(
      brandStandIn("/x/apps/mobile/src/components/CompactBrandTitle.ios.tsx"),
      "CompactBrandTitle.tsx",
    );
    for (const other of [
      "/x/apps/mobile/src/components/ui/AppText.tsx",
      "/x/apps/mobile/src/components/LoadingScreen.tsx",
      "/x/node_modules/y/apps/mobile/src/components/BrandMark.tsx",
    ])
      NodeAssert.equal(brandStandIn(other), undefined, other);

    // As Metro asks: the request is resolved as upstream's own resolver would, then a brand file is swapped.
    const resolver = withFork({
      resolver: {
        resolveRequest: (context: { originModulePath: string }, name: string) =>
          name.endsWith(".png")
            ? { type: "assetFiles", filePaths: [name] }
            : {
                type: "sourceFile",
                filePath: NodePath.resolve(
                  NodePath.dirname(context.originModulePath),
                  `${name}.tsx`,
                ),
              },
      },
    }).resolver;
    const from = (file: string, name: string) =>
      resolver.resolveRequest({ originModulePath: file }, name, "ios");
    const loading = NodePath.join(COMPONENTS, "LoadingScreen.tsx");
    const workLog = NodePath.join(ROOT, "apps/mobile/src/features/threads/thread-work-log.tsx");
    NodeAssert.equal(from(loading, "./BrandMark").filePath, NodePath.join(STUBS, "BrandMark.tsx"));
    NodeAssert.equal(
      from(workLog, "../../components/T3Wordmark").filePath,
      NodePath.join(STUBS, "T3Wordmark.tsx"),
    );
    NodeAssert.equal(
      from(loading, "./ui/AppText").filePath,
      NodePath.join(COMPONENTS, "ui/AppText.tsx"),
    );
    NodeAssert.deepEqual(from(loading, "./x.png"), { type: "assetFiles", filePaths: ["./x.png"] });
  },
);

NodeTest.test("each stand-in exports what upstream's does, with upstream's props", () => {
  for (const [name, stand] of Object.entries(BRAND) as Array<[string, string]>) {
    const theirs = surface(read(upstreamFile(name)));
    const ours = surface(read(NodePath.join(STUBS, stand)));
    NodeAssert.deepEqual(ours.names, theirs.names, `${stand}'s exports`);
    NodeAssert.deepEqual(ours.params, theirs.params, `${stand}'s props`);
  }
});

NodeTest.test("the stand-ins say the fork's name and draw its I-beam, and nothing of T3's", () => {
  const mobile = JSON.parse(read(NodePath.join(ROOT, "apps/mobile/package.json")));
  const packages = { ...mobile.dependencies, ...mobile.devDependencies };
  for (const stand of Object.values(BRAND) as Array<string>) {
    const source = read(NodePath.join(STUBS, stand));
    NodeAssert.deepEqual(findings(source), [], stand);
    // What upstream's callers import keeps its name; nothing else of the stand-in says T3.
    const said = withoutComments(source).replaceAll(
      /\bT3Wordmark\b|\bT3_CODE_BRAND_MARK_SOURCE\b/g,
      "",
    );
    NodeAssert.doesNotMatch(said, /T3/, stand);
    for (const [, spec] of source.matchAll(/(?:from |require\()"([^"]+)"/g)) {
      if (spec!.startsWith(".")) {
        const at = NodePath.resolve(STUBS, spec!);
        NodeAssert.ok(
          ["", ".ts", ".tsx"].some((ext) => NodeFS.existsSync(at + ext)),
          `${stand} imports ${spec}, which isn't there`,
        );
      } else {
        const name = spec!
          .split("/")
          .slice(0, spec!.startsWith("@") ? 2 : 1)
          .join("/");
        NodeAssert.ok(
          name in packages,
          `${stand} imports ${name}, which the phone app doesn't have`,
        );
      }
    }
  }
  const title = read(NodePath.join(STUBS, "CompactBrandTitle.tsx"));
  NodeAssert.match(title, /\{PRODUCT\}/);
  NodeAssert.match(title, /<T3Wordmark /);
  NodeAssert.doesNotMatch(withoutComments(title), /"Code"|>Code</);
  NodeAssert.match(read(NodePath.join(STUBS, "BrandMark.tsx")), /\{PRODUCT\}/);
  NodeAssert.match(
    read(NodePath.join(STUBS, "T3Wordmark.tsx")),
    /"M22 14H78V30H59V70H78V86H22V70H41V30H22Z"[\s\S]*viewBox="22 14 56 72"/,
  );
  // The brand mark is the icon the phone app has (fork/mobile/config.ts).
  const icon = (withForkConfig({ ios: {} }) as any).ios.icon.light as string;
  NodeAssert.match(
    read(NodePath.join(STUBS, "brandAssets.ts")),
    /require\("\.\.\/icon\/light\.png"\)/,
  );
  NodeAssert.equal(icon, "../../fork/mobile/icon/light.png");
  NodeAssert.equal(PRODUCT, "Invincible");
});

NodeTest.test(
  "the bundle check refuses T3's name, wordmark and brand images, as upstream draws them",
  () => {
    const kinds = (bytes: string | Buffer) => [...new Set(findings(bytes).map((one) => one.kind))];
    NodeAssert.deepEqual(kinds(read(upstreamFile("T3Wordmark"))), ["wordmark"]);
    NodeAssert.deepEqual(
      findings(read(upstreamFile("brandAssets"))).map((one) => one.text),
      ["blueprint-ios-1024", "nightly-ios-1024", "black-ios-1024"],
    );
    NodeAssert.deepEqual(kinds(read(NodePath.join(ROOT, "apps/mobile/assets/widget/T3Mark.svg"))), [
      "wordmark",
    ]);
    NodeAssert.deepEqual(kinds('"Sent by T3 Code"'), ["name"]);
    // Hermes: strings run together, and one that isn't all ASCII is UTF-16, at either byte.
    NodeAssert.deepEqual(kinds("ReadyT3 ConnectSign in"), ["name"]);
    const wide = Buffer.from("Inicia T3 Code en ese equipo: ¿listo?", "utf16le");
    NodeAssert.deepEqual(kinds(wide), ["name"]);
    NodeAssert.deepEqual(kinds(Buffer.concat([Buffer.from([0x41]), wide])), ["name"]);
    NodeAssert.deepEqual(findings('"T3 Code"x"T3 Code"')[0]!.times, 2);
    // The source the app is derived from is named, and the fork's own words pass.
    NodeAssert.deepEqual(findings(ATTRIBUTION), []);
    NodeAssert.deepEqual(findings(`label: "${PRODUCT}", t3code: "invapp", T3Wordmark`), []);
  },
);

NodeTest.test(
  "the bundle check looks through a bundle, an app's folder, or says there is none",
  () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "inv-bundle-"));
    try {
      const app = NodePath.join(dir, "Invincible.app");
      NodeFS.mkdirSync(NodePath.join(app, "assets"), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(app, "assets", "black-ios-1024.png"), "T3 Code");
      NodeFS.writeFileSync(NodePath.join(app, "main.jsbundle"), `x("${PRODUCT}")`);
      NodeFS.symlinkSync(NodePath.join(dir, "elsewhere.js"), NodePath.join(app, "linked.js"));
      NodeAssert.deepEqual(bundlesAt(app), [NodePath.join(app, "main.jsbundle")]);
      const run = (...paths: Array<string>) =>
        NodeChildProcess.spawnSync(
          process.execPath,
          [NodePath.join(import.meta.dirname, "check-bundle.mjs"), ...paths],
          { encoding: "utf8", timeout: 30_000 },
        );
      NodeAssert.equal(run(app).status, 0);
      NodeFS.writeFileSync(NodePath.join(app, "main.jsbundle"), 'x("Sent by T3 Code")');
      const refused = run(app);
      NodeAssert.equal(refused.status, 1);
      NodeAssert.match(refused.stdout, /^name\t.*main\.jsbundle\t"T3 Code" ×1/m);
      NodeFS.mkdirSync(NodePath.join(dir, "empty"));
      NodeAssert.equal(run(NodePath.join(dir, "empty")).status, 2);
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  },
);

NodeTest.test(
  "the phone's translations leave out what names T3, and keep the rest as it is",
  () => {
    const folder = NodePath.join(ROOT, TRANSLATIONS);
    const files = NodeFS.readdirSync(folder).filter((name) => name.endsWith(".json"));
    NodeAssert.ok(files.length > 1);
    for (const name of files) {
      const before = JSON.parse(read(NodePath.join(folder, name)));
      const out = withoutT3(read(NodePath.join(folder, name)));
      const after = JSON.parse(out);
      NodeAssert.doesNotMatch(out, /\bT3/, name);
      NodeAssert.deepEqual(findings(out), [], name);
      for (const [key, value] of Object.entries(before))
        if (!/\bT3/.test(JSON.stringify(value)))
          NodeAssert.deepEqual(after[key], value, `${name} ${key}`);
      NodeAssert.equal(withoutT3(out), out);
    }
  },
);

NodeTest.test(
  "the widgets' and Live Activity's mark is the I-beam, where upstream copies T3's in",
  () => {
    const theirs = read(NodePath.join(ROOT, "apps/mobile/plugins/withWidgetLogoAsset.cjs"));
    const constant = (name: string) => new RegExp(`const ${name} = "([^"]+)"`).exec(theirs)![1];
    NodeAssert.match(
      theirs,
      /path\.join\(cfg\.modRequest\.platformProjectRoot, TARGET_NAME, CATALOG_NAME\)/,
    );
    NodeAssert.match(theirs, /path\.join\(catalogDir, IMAGE_SET\)/);
    NodeAssert.match(theirs, /copyFileSync\(source, path\.join\(imageSetDir, SVG_NAME\)\)/);
    const ours = /const WIDGET_MARK = \[([^\]]+)\]/.exec(
      read(NodePath.join(import.meta.dirname, "plugin.cjs")),
    )!;
    NodeAssert.deepEqual(
      [...ours[1]!.matchAll(/"([^"]+)"/g)].map((found) => found[1]),
      ["TARGET_NAME", "CATALOG_NAME", "IMAGE_SET", "SVG_NAME"].map(constant),
    );
    const svg = read(NodePath.join(import.meta.dirname, "icon/widget.svg"));
    NodeAssert.deepEqual(findings(svg), []);
    NodeAssert.match(svg, /d="M22 14H78V30H59V70H78V86H22V70H41V30H22Z"/);
    // Both stretch it over a frame half again as wide as it is high: so is its box, around the I-beam's centre (50, 50).
    for (const widget of ["AgentActivityWidget.tsx", "AgentActivity.tsx"])
      NodeAssert.match(
        read(NodePath.join(ROOT, "apps/mobile/src/widgets", widget)),
        /frame\(\{ width: height \* 1\.5, height \}\)[\s\S]{0,200}<Image assetName="T3Mark" modifiers=\{\[resizable\(\)\]\} \/>/,
      );
    const [x, y, width, height] = /viewBox="([^"]+)"/.exec(svg)![1]!.split(" ").map(Number);
    NodeAssert.deepEqual([width! / height!, x! + width! / 2, y! + height! / 2], [1.5, 50, 50]);
  },
);
