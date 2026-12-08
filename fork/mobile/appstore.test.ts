// Run: node --test fork/mobile/appstore.test.ts
// What App Review reads of the phone app, held where it can be without a Mac: the privacy policy it links, the
// permissions it says it may ask for, its privacy manifest and its answer on encryption.
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";
import * as NodeURL from "node:url";

import { PRIVACY_POLICY_URL } from "../ids.ts";
import { PRIVACY_MANIFEST, withFork } from "./config.ts";
import { preparedFiles } from "./prepare.mjs";

const ROOT = NodePath.resolve(import.meta.dirname, "../..");
const require = NodeModule.createRequire(import.meta.url);
const { phoneWords } = require("./words.cjs");
const { STAND_INS } = require("./metro.cjs");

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
    for (const name of NodeFS.readdirSync(NodePath.join(ROOT, dir), {
      recursive: true,
    }) as string[])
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

NodeTest.test(
  "the app's privacy manifest says it collects nothing, and that its user defaults are its App Group's too",
  () => {
    const config = withFork({ ios: { infoPlist: {} }, extra: { appVariant: "production" } }) as any;
    NodeAssert.equal(config.ios.privacyManifests, PRIVACY_MANIFEST);
    NodeAssert.equal(PRIVACY_MANIFEST.NSPrivacyTracking, false);
    NodeAssert.deepEqual(PRIVACY_MANIFEST.NSPrivacyTrackingDomains, []);
    NodeAssert.deepEqual(PRIVACY_MANIFEST.NSPrivacyCollectedDataTypes, []);
    NodeAssert.deepEqual(PRIVACY_MANIFEST.NSPrivacyAccessedAPITypes, [
      {
        NSPrivacyAccessedAPIType: "NSPrivacyAccessedAPICategoryUserDefaults",
        NSPrivacyAccessedAPITypeReasons: ["CA92.1", "1C8F.1"],
      },
    ]);
    // The App Group is upstream's, which the widgets and the share extension share with the app (1C8F.1).
    const upstream = NodeFS.readFileSync(NodePath.join(ROOT, "apps/mobile/app.config.ts"), "utf8");
    NodeAssert.match(upstream, /groupIdentifier: `group\.\$\{iosBundleIdentifier\}`/);
    NodeAssert.match(upstream, /appGroupId: `group\.\$\{iosBundleIdentifier\}`/);
    // Upstream sets no manifest of its own for withFork to drop.
    NodeAssert.doesNotMatch(upstream, /privacyManifests/);
  },
);

NodeTest.test(
  "the app answers App Store Connect's export question itself: no non-exempt encryption",
  () => {
    for (const variant of ["production", "preview"])
      NodeAssert.equal(
        (withFork({ ios: { infoPlist: {} }, extra: { appVariant: variant } }) as any).ios.infoPlist
          .ITSAppUsesNonExemptEncryption,
        false,
      );
    // The crypto in the app's own native code is CryptoKit's P-256 signing, for its sessions' proofs; nothing else
    // shipped encrypts with its own code.
    const sources = shippedSources();
    NodeAssert.ok(sources.some(([, text]) => text.includes("P256.Signing.PrivateKey")));
    const own = sources.filter(
      ([file, text]) =>
        /\.(swift|mm?)$/.test(file) &&
        /CommonCrypto|CCCrypt|SecKeyCreateEncryptedData|AES\.GCM|ChaChaPoly|SymmetricKey/.test(
          text,
        ),
    );
    NodeAssert.deepEqual(
      own.map(([file]) => file),
      [],
    );
  },
);

NodeTest.test(
  "the iPhone links neither Clerk's native SDK nor Expo Observe's, whose JavaScript are stand-ins",
  () => {
    const file = "apps/mobile/package.json";
    const read = (one: string) => NodeFS.readFileSync(NodePath.join(ROOT, one), "utf8");
    const upstream = JSON.parse(read(file)).expo.autolinking;
    const built = JSON.parse(preparedFiles(read).get(file)!).expo.autolinking;
    // Expo autolinking's own names for them (`expo-modules-autolinking resolve --platform apple`): ClerkExpo comes from
    // @clerk/expo-native-components; ExpoObserve and ExpoAppMetrics, which only expo-observe depends on, from theirs.
    NodeAssert.deepEqual(built.ios.exclude, [
      ...upstream.ios.exclude,
      "@clerk/expo-native-components",
      "expo-observe",
      "expo-app-metrics",
    ]);
    // Nothing the app's JavaScript reaches asks for them: each entry point it imports is a stand-in (metro.cjs), and
    // expo-image asks for ExpoObserve only if it is there (requireOptionalNativeModule).
    for (const name of [
      "@clerk/expo",
      "@clerk/expo/native-components",
      "@clerk/expo/token-cache",
      "expo-observe",
    ])
      NodeAssert.ok(Object.hasOwn(STAND_INS, name), name);
    const imports = new Set(
      shippedSources().flatMap(([, text]) =>
        [...text.matchAll(/from "(@clerk\/[^"]+|expo-observe|expo-app-metrics)"/g)].map(
          (m) => m[1],
        ),
      ),
    );
    NodeAssert.deepEqual(
      [...imports].filter((name) => !Object.hasOwn(STAND_INS, name)),
      [],
    );
  },
);
