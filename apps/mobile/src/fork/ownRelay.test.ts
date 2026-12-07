import { ManagedRelay } from "@t3tools/client-runtime/relay";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { expect, it } from "@effect/vitest";
import { afterEach, vi } from "vite-plus/test";

import { layer, setOwnServers, type OwnServer } from "./ownRelay";

const servers: ReadonlyArray<OwnServer> = [
  {
    environmentId: "one",
    httpBaseUrl: "http://192.0.2.1:7480/",
    authorization: { _tag: "Bearer", token: "one-token" },
  },
  {
    environmentId: "two",
    httpBaseUrl: "https://two.example.test",
    authorization: { _tag: "Dpop", accessToken: "two-token", expiresAtEpochMs: 0 },
  },
];
const payload = {
  deviceId: "phone",
  label: "Phone",
  platform: "ios" as const,
  iosMajorVersion: 27,
  preferences: {
    liveActivitiesEnabled: false,
    notificationsEnabled: true,
    notifyOnApproval: true,
    notifyOnInput: true,
    notifyOnCompletion: true,
    notifyOnFailure: true,
  },
};

function answering(answers: Readonly<Record<string, { status: number }>>) {
  const asked: Array<{ url: string; init: RequestInit }> = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    asked.push({ url, init });
    const answer = answers[new URL(url).host]!;
    if (answer.status === 0) throw new TypeError("unreachable");
    return new Response(JSON.stringify({ ok: answer.status === 200 }), { status: answer.status });
  });
  return asked;
}
const upstream = (relayUrl: string) =>
  Layer.mock(ManagedRelay.ManagedRelayClient)({
    relayUrl,
    registerDevice: () => Effect.succeed({ ok: true as const }),
  });
const signer = Layer.mock(ManagedRelay.ManagedRelayDpopSigner)({
  createProof: ({ method, url, accessToken }) =>
    Effect.succeed(`${method} ${url} ${accessToken ?? ""}`),
});
const run = <A, E>(
  use: (relay: ManagedRelay.ManagedRelayClient["Service"]) => Effect.Effect<A, E>,
  relayUrl = "http://relay.invalid",
) =>
  Effect.flatMap(ManagedRelay.ManagedRelayClient, use).pipe(
    Effect.provide(layer.pipe(Layer.provide(upstream(relayUrl)), Layer.provide(signer))),
    Effect.exit,
  );

afterEach(() => {
  vi.unstubAllGlobals();
  setOwnServers(() => []);
});

it.effect("registers with each server, with that server's own session and no other's", () =>
  Effect.gen(function* () {
    setOwnServers(() => servers);
    const asked = answering({
      "192.0.2.1:7480": { status: 200 },
      "two.example.test": { status: 404 },
    });
    const exit = yield* run((relay) => relay.registerDevice({ clerkToken: "own", payload }));
    expect(exit._tag).toBe("Success");
    expect(
      asked.map(({ url, init }) => {
        const headers = new Headers(init.headers);
        return [url, init.method, headers.get("authorization"), headers.get("dpop")];
      }),
    ).toEqual([
      ["http://192.0.2.1:7480/api/push/devices", "POST", "Bearer one-token", null],
      // A session bound to this phone's key: each request is signed for itself.
      [
        "https://two.example.test/api/push/devices",
        "POST",
        "DPoP two-token",
        "POST https://two.example.test/api/push/devices two-token",
      ],
    ]);
  }),
);

it.effect("tells a server a question's title may go to Apple only where the owner said so", () =>
  Effect.gen(function* () {
    const told = Effect.fnUntraced(function* () {
      const asked = answering({
        "192.0.2.1:7480": { status: 200 },
        "two.example.test": { status: 200 },
      });
      yield* run((relay) => relay.registerDevice({ clerkToken: "own", payload }));
      return asked.map(
        ({ init }) => (JSON.parse(String(init.body)) as { titles?: unknown }).titles,
      );
    });
    setOwnServers(() => servers);
    expect(yield* told()).toEqual([false, false]);
    let titles = true;
    setOwnServers(
      () => servers,
      () => titles,
    );
    expect(yield* told()).toEqual([true, true]);
    titles = false;
    expect(yield* told()).toEqual([false, false]);
  }),
);

it.effect("has failed when no server took it, whatever went wrong", () =>
  Effect.gen(function* () {
    setOwnServers(() => servers);
    answering({ "192.0.2.1:7480": { status: 0 }, "two.example.test": { status: 404 } });
    expect((yield* run((relay) => relay.registerDevice({ clerkToken: "own", payload })))._tag).toBe(
      "Failure",
    );
    setOwnServers(() => []);
    expect((yield* run((relay) => relay.registerDevice({ clerkToken: "own", payload })))._tag).toBe(
      "Failure",
    );
  }),
);

it.effect("takes the phone back from each server by its id", () =>
  Effect.gen(function* () {
    setOwnServers(() => servers);
    const asked = answering({
      "192.0.2.1:7480": { status: 200 },
      "two.example.test": { status: 200 },
    });
    const exit = yield* run((relay) =>
      relay.unregisterDevice({ clerkToken: "own", deviceId: "phone/1" }),
    );
    expect(exit._tag).toBe("Success");
    expect(asked.map(({ url, init }) => [url, init.method])).toEqual([
      ["http://192.0.2.1:7480/api/push/devices/phone%2F1", "DELETE"],
      ["https://two.example.test/api/push/devices/phone%2F1", "DELETE"],
    ]);
  }),
);

it.effect("leaves a configured relay's client as it is", () =>
  Effect.gen(function* () {
    setOwnServers(() => servers);
    const asked = answering({});
    expect(
      (yield* run(
        (relay) => relay.registerDevice({ clerkToken: "own", payload }),
        "https://relay.example.test",
      ))._tag,
    ).toBe("Success");
    expect(asked).toEqual([]);
  }),
);
