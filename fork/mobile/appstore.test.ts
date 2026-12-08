// Run: node --test fork/mobile/appstore.test.ts
// What App Review reads of the phone app, held where it can be without a Mac: the privacy policy it links, and the
// permissions it says it may ask for.
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";
import * as NodeURL from "node:url";

import { PRIVACY_POLICY_URL } from "../ids.ts";
import { withFork } from "./config.ts";

const ROOT = NodePath.resolve(import.meta.dirname, "../..");
const require = NodeModule.createRequire(import.meta.url);
const { phoneWords } = require("./words.cjs");

NodeTest.test(
  "About's Legal row opens the fork's privacy policy, from source and as built",
  async () => {
    const file = NodePath.join(ROOT, "apps/mobile/src/features/settings/lib/legal-document-url.ts");
    const source = NodeFS.readFileSync(file, "utf8");
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "inv-legal-"));
    const override = process.env.EXPO_PUBLIC_MARKETING_SITE_URL;
    delete process.env.EXPO_PUBLIC_MARKETING_SITE_URL;
    try {
      // A build bundles the file past the phone's wording (fork/mobile/transformer.cjs), which sends T3's hosts nowhere.
      for (const [name, text] of [
        ["source.ts", source],
        ["built.ts", phoneWords(source, file)],
      ] as const) {
        const at = NodePath.join(dir, name);
        NodeFS.writeFileSync(at, text);
        const legal = await import(NodeURL.pathToFileURL(at).href);
        NodeAssert.equal(legal.LEGAL_URL, PRIVACY_POLICY_URL, name);
        NodeAssert.ok(legal.isLegalDocumentUrl(PRIVACY_POLICY_URL), name);
      }
    } finally {
      if (override !== undefined) process.env.EXPO_PUBLIC_MARKETING_SITE_URL = override;
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  },
);

/** The phone's own code, and the packages it bundles, as shipped: no tests, no vendored C. */
function shippedSources(): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (const dir of [
    "apps/mobile/src",
    "apps/mobile/modules",
    "packages/client-runtime/src",
    "packages/shared/src",
  ])
    for (const name of NodeFS.readdirSync(NodePath.join(ROOT, dir), { recursive: true }) as string[])
      if (
        /\.(tsx?|swift|mm?)$/.test(name) &&
        !/\.test\.tsx?$|(^|\/)(tests?|__tests__|node_modules|Vendor)\//.test(name)
      )
        out.push([`${dir}/${name}`, NodeFS.readFileSync(NodePath.join(ROOT, dir, name), "utf8")]);
  return out;
}

NodeTest.test("the app says it may use Face ID nowhere, and nothing in it asks for Face ID", () => {
  // Upstream names expo-secure-store bare, so its plugin wrote its own sentence: build 202612050405 shipped
  // "Allow Invincible to access your Face ID biometric data." with nothing that asks.
  NodeAssert.match(
    NodeFS.readFileSync(NodePath.join(ROOT, "apps/mobile/app.config.ts"), "utf8"),
    /^ {4}"expo-secure-store",$/m,
  );
  const config = withFork({
    plugins: ["expo-secure-store"],
    extra: { appVariant: "production" },
  }) as any;
  NodeAssert.deepEqual(
    config.plugins.filter((one: unknown) => JSON.stringify(one).includes("expo-secure-store")),
    [["expo-secure-store", { faceIDPermission: false }]],
  );
  // What would ask: a stored item kept behind Face ID, or LocalAuthentication itself.
  const sources = shippedSources();
  NodeAssert.ok(sources.some(([, text]) => text.includes('from "expo-secure-store"')));
  const asks = sources.filter(([, text]) =>
    /requireAuthentication|LocalAuthentication|LAContext|authenticateAsync/.test(text),
  );
  NodeAssert.deepEqual(
    asks.map(([file]) => file),
    [],
  );
});
