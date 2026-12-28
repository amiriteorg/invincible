// Node.js for the agents npm installs, on a Mac that has none. The Mac app brings no npm, so its list of agents left these
// out without a word, Invincible-Agent among them. A Mac with a Node.js of its own on its PATH never gets this one.
import * as Context from "effect/Context";

import type { AcpRegistryAgent } from "./AcpRegistrySupport.ts";

// Its SHA-256 is nodejs.org's, from this version's SHASUMS256.txt.
const VERSION = "26.15.1";
const FOLDER = `node-v${VERSION}-darwin-arm64`;

/** Installed as the registry's binary agents are: fetched when first needed, checked, and moved into place whole. */
export const ManagedNode = Context.Reference<AcpRegistryAgent>(
  "@t3tools/provider-acp-registry/server/managedNode/ManagedNode",
  {
    defaultValue: () => ({
      // No agent's id starts with a dot, so none can be this, and no client can remove it as one.
      id: ".nodejs",
      name: "Node.js",
      version: VERSION,
      description: "Runs the agents npm installs.",
      distribution: {
        binary: {
          "darwin-aarch64": {
            archive: `https://nodejs.org/dist/v${VERSION}/${FOLDER}.tar.gz`,
            cmd: `./${FOLDER}/bin/node`,
            sha256: "61736b6519adcc3142aba5a7cffe0763cd750f96b58a27ea4c95f109d9fe6515",
          },
        },
      },
    }),
  },
);
