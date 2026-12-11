import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import {
  REBRANDED_PREFIX,
  withRebrandedEnvNames,
} from "../apps/desktop/scripts/dev-electron-env.mjs";
import { ENV_PREFIX } from "../fork/ids.ts";
import { rebrand } from "../fork/rebrand.ts";
import { createDevRunnerEnv } from "./dev-runner.ts";

// The fork's build rebrands the desktop's main process to read INVAPP_* (fork/rebrand.ts), and `vp run dev:desktop`
// runs that build; the dev runner speaks T3CODE_*, and the desktop's dev launcher passes both.

// Every T3CODE_* name the desktop's main process reads, as its source spells them.
const desktopReads = (): ReadonlyArray<string> => {
  const names = new Set<string>();
  const walk = (dir: string) => {
    for (const entry of NodeFS.readdirSync(dir, { withFileTypes: true })) {
      const path = NodePath.join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) {
        for (const match of NodeFS.readFileSync(path, "utf8").matchAll(/"(T3CODE_[A-Z0-9_]+)"/g)) {
          names.add(match[1]!);
        }
      }
    }
  };
  walk(NodePath.join(import.meta.dirname, "../apps/desktop/src"));
  return [...names].toSorted();
};

it.layer(NodeServices.layer)("dev:desktop's environment (fork)", (it) => {
  describe("the desktop dev launcher", () => {
    it("names variables with the fork's rebrand prefix", () => {
      assert.equal(REBRANDED_PREFIX, ENV_PREFIX);
    });

    it.effect(
      "hands Electron every name it reads, as the rebranded main process spells it, and no stale home",
      () =>
        Effect.gen(function* () {
          const runnerEnv = yield* createDevRunnerEnv({
            mode: "dev:desktop",
            baseEnv: { PATH: "/usr/bin", [`${ENV_PREFIX}HOME`]: "/Users/someone/.invincible-app" },
            serverOffset: 31,
            webOffset: 31,
            t3Home: "/tmp/scratch-home",
            browser: undefined,
            autoBootstrapProjectFromCwd: undefined,
            logWebSocketEvents: undefined,
            host: undefined,
            port: undefined,
            devUrl: undefined,
          });
          const launchEnv = withRebrandedEnvNames(runnerEnv);
          const read = desktopReads();
          assert.isTrue(read.includes("T3CODE_PORT") && read.includes("T3CODE_HOME"));
          for (const upstreamName of read) {
            const value = runnerEnv[upstreamName];
            if (value === undefined) continue;
            const rebrandedName = JSON.parse(rebrand(`"${upstreamName}"`)) as string;
            assert.equal(launchEnv[rebrandedName], value, `${rebrandedName} for ${upstreamName}`);
          }
          assert.equal(launchEnv[`${ENV_PREFIX}PORT`], runnerEnv.T3CODE_PORT);
          assert.equal(launchEnv[`${ENV_PREFIX}HOME`], "/tmp/scratch-home");
        }),
    );
  });
});
