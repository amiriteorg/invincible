// Run: node --test fork/check-dist.test.ts
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

const CHECK = NodePath.join(import.meta.dirname, "check-dist.mjs");

/** check-dist.mjs over a folder holding one bundle file with `text`: its exit code and what it printed. */
function look(text: string): { readonly status: number | null; readonly said: string } {
  const dist = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "check-dist-"));
  try {
    NodeFS.writeFileSync(NodePath.join(dist, "index.js"), text);
    const run = NodeChildProcess.spawnSync(process.execPath, [CHECK, dist], { encoding: "utf8" });
    return { status: run.status, said: run.stdout };
  } finally {
    NodeFS.rmSync(dist, { recursive: true, force: true });
  }
}

NodeTest.test("a bundle with no telemetry host is clean", () => {
  const { status, said } = look('fetch("http://127.0.0.1:7480/api/health");');
  NodeAssert.equal(status, 0, said);
});

// Where the analytics, crash and tracing SDKs a sync could bring in send what they collect.
for (const host of [
  "o450.ingest.sentry.io",
  "o450.ingest.us.sentry.io",
  "us.i.posthog.com",
  "api-js.mixpanel.com",
  "api2.amplitude.com",
  "api.segment.io",
  "cdn.segment.com",
  "notify.bugsnag.com",
  "sessions.bugsnag.com",
  "browser-intake-datadoghq.com",
  "www.google-analytics.com",
  "www.googletagmanager.com",
]) {
  NodeTest.test(`a bundle that sends to ${host} fails`, () => {
    const { status, said } = look(`navigator.sendBeacon("https://${host}/e", body);`);
    NodeAssert.equal(status, 1, said);
    NodeAssert.match(said, /^host\t/m);
  });
}
