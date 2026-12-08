// Run: node --test fork/mobile/appstore.test.ts
// What App Review reads of the phone app, held where it can be without a Mac: the privacy policy it links.
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";
import * as NodeURL from "node:url";

import { PRIVACY_POLICY_URL } from "../ids.ts";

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
