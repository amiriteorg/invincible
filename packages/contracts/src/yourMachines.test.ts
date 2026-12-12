import { describe, expect, it } from "vite-plus/test";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

import { WS_METHODS, WsRpcGroup } from "./rpc.ts";
import { YourMachinesListResult } from "./yourMachines.ts";

// As the wire decodes it: dates travel as ISO strings.
const decode = Schema.decodeUnknownExit(Schema.toCodecJson(YourMachinesListResult));

const unreachable = {
  environmentId: "env-mini",
  label: "mini",
  health: "unreachable",
  routes: [{ url: "http://100.64.0.2:7480", kind: "tailnet" }],
  route: null,
  platform: null,
  serverVersion: null,
  alwaysOn: null,
  missingCapabilities: null,
  lastSeenAt: "2026-12-10T08:00:00.000Z",
  lastError: null,
};

describe("Your machines contract", () => {
  it("is a WS RPC", () => {
    expect(WsRpcGroup.requests.has(WS_METHODS.yourMachinesList)).toBe(true);
  });

  it("carries a machine that didn't answer, with only its link's record", () => {
    const decoded = decode({ enabled: true, machines: [unreachable] });
    expect(Exit.isSuccess(decoded)).toBe(true);
  });

  it("carries a machine that answered, with what it says of itself", () => {
    const route = { url: "http://100.64.0.3:7480", kind: "tailnet" };
    const decoded = decode({
      enabled: true,
      machines: [
        {
          ...unreachable,
          health: "reachable",
          routes: [route, { url: "http://192.168.1.9:7480", kind: "lan" }],
          route,
          platform: { os: "darwin", arch: "arm64" },
          serverVersion: "0.0.40",
          alwaysOn: true,
          missingCapabilities: ["threadPinning"],
        },
      ],
    });
    expect(Exit.isSuccess(decoded)).toBe(true);
  });

  it("refuses a health or a route kind it doesn't know", () => {
    expect(
      Exit.isFailure(decode({ enabled: true, machines: [{ ...unreachable, health: "asleep" }] })),
    ).toBe(true);
    expect(
      Exit.isFailure(
        decode({
          enabled: true,
          machines: [{ ...unreachable, routes: [{ url: "http://x", kind: "relay" }] }],
        }),
      ),
    ).toBe(true);
  });
});
