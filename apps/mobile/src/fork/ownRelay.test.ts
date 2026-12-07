import { ManagedRelay } from "@t3tools/client-runtime/relay";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import { expect, it } from "@effect/vitest";
import { afterEach, vi } from "vite-plus/test";

import { layer, ownServersBehind, setOwnServers, type OwnServer } from "./ownRelay";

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
  pushToken: "ab".repeat(32),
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
    const body = answer.status === 204 ? null : JSON.stringify({ ok: answer.status < 300 });
    return new Response(body, { status: answer.status });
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
    // Any 2xx is taken; a server that sends no push answers 404 and needs nothing.
    const asked = answering({
      "192.0.2.1:7480": { status: 201 },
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

it.effect(
  "counts a change only once every server has it, and asks the one that missed it again",
  () =>
    Effect.gen(function* () {
      setOwnServers(() => servers);
      const register = () => run((relay) => relay.registerDevice({ clerkToken: "own", payload }));
      // Titles turned off while one server is out of reach: that server may still hold them on.
      answering({ "192.0.2.1:7480": { status: 200 }, "two.example.test": { status: 0 } });
      expect((yield* register())._tag).toBe("Failure");
      expect(ownServersBehind()).toEqual({ behind: 1, servers: 2 });
      answering({ "192.0.2.1:7480": { status: 200 }, "two.example.test": { status: 503 } });
      expect((yield* register())._tag).toBe("Failure");
      expect(ownServersBehind()).toEqual({ behind: 1, servers: 2 });
      // A refusal is no taking either: the server may keep what it took before.
      for (const refused of [401, 409]) {
        answering({ "192.0.2.1:7480": { status: 200 }, "two.example.test": { status: refused } });
        expect((yield* register())._tag).toBe("Failure");
        expect(ownServersBehind()).toEqual({ behind: 1, servers: 2 });
      }
      answering({ "192.0.2.1:7480": { status: 200 }, "two.example.test": { status: 200 } });
      expect((yield* register())._tag).toBe("Success");
      expect(ownServersBehind()).toEqual({ behind: 0, servers: 2 });
    }),
);

it.effect("sends one registration at a time, so an older one can't land after a newer one", () =>
  Effect.gen(function* () {
    let titles = true;
    let fannedOut = 0;
    setOwnServers(
      () => {
        fannedOut++;
        return [servers[0]!];
      },
      () => titles,
    );
    // A stand-in server keeps what reaches it last, and the first request is slow on the way.
    const started = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    let kept: unknown;
    let first = true;
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      if (first) {
        first = false;
        started.resolve();
        await gate.promise;
      }
      kept = (JSON.parse(String(init.body)) as { titles?: unknown }).titles;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    const register = () => run((relay) => relay.registerDevice({ clerkToken: "own", payload }));
    const older = yield* Effect.forkChild(register());
    yield* Effect.promise(() => started.promise);
    // Titles turned off while the first is on its way: the second runs until it waits, and hasn't gone out.
    titles = false;
    const newer = yield* Effect.forkChild(register(), { startImmediately: true });
    expect(fannedOut).toBe(1);
    gate.resolve();
    expect((yield* Fiber.join(older))._tag).toBe("Success");
    expect((yield* Fiber.join(newer))._tag).toBe("Success");
    expect(kept).toBe(false);
    expect(ownServersBehind()).toEqual({ behind: 0, servers: 1 });
  }),
);

it.effect(
  "tells no server of a phone without a token, and takes back one with notifications off",
  () =>
    Effect.gen(function* () {
      setOwnServers(() => servers);
      const asked = answering({
        "192.0.2.1:7480": { status: 200 },
        "two.example.test": { status: 200 },
      });
      const { pushToken: _token, ...tokenless } = payload;
      const quiet = yield* run((relay) =>
        relay.registerDevice({ clerkToken: "own", payload: tokenless }),
      );
      expect(quiet._tag).toBe("Success");
      expect(asked).toEqual([]);
      // Upstream sends no token with notifications off. Each server is told as a registration, so it lets the phone go
      // wherever this session may, even where another of the phone's sessions holds it.
      const off = {
        ...tokenless,
        preferences: { ...payload.preferences, notificationsEnabled: false },
      };
      const exit = yield* run((relay) => relay.registerDevice({ clerkToken: "own", payload: off }));
      expect(exit._tag).toBe("Success");
      expect(
        asked.map(({ url, init }) => [
          url,
          init.method,
          init.body && JSON.parse(String(init.body)),
        ]),
      ).toEqual([
        ["http://192.0.2.1:7480/api/push/devices", "POST", off],
        ["https://two.example.test/api/push/devices", "POST", off],
      ]);
    }),
);

it.effect("takes the phone back from each server by its id", () =>
  Effect.gen(function* () {
    setOwnServers(() => servers);
    const asked = answering({
      "192.0.2.1:7480": { status: 204 },
      "two.example.test": { status: 204 },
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
