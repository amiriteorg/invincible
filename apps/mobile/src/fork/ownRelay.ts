/**
 * Push with no relay (FORK.md, "Push"): upstream asks its relay to register this phone for notifications; here each
 * connected server is asked instead, over that server's own session. Upstream's registration code is as it was. Only
 * where its device requests go is different; its Live Activity requests stay the relay's, which a build with none fails.
 */
import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import { ManagedRelay } from "@t3tools/client-runtime/relay";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

/** A server this phone is connected to, with its session there. */
export interface OwnServer {
  readonly environmentId: string;
  readonly httpBaseUrl: string;
  readonly authorization: NonNullable<PreparedConnection["httpAuthorization"]>;
}

const TIMEOUT_MS = 10_000;
let servers: () => ReadonlyArray<OwnServer> = () => [];
let wantsTitles: () => boolean = () => false;
/** Of the servers last asked to register this phone, how many didn't take it: they may hold what it asked before. */
let behind = { behind: 0, servers: 0 };
// A server keeps whichever registration reaches it last, so one waits for the one before it to settle.
const oneAtATime = Semaphore.makeUnsafe(1);
const watching = new Set<() => void>();
const noteBehind = (next: { behind: number; servers: number }) => {
  behind = next;
  for (const listener of watching) listener();
};
export const ownServersBehind = () => behind;
export function subscribeOwnServersBehind(listener: () => void): () => void {
  watching.add(listener);
  return () => void watching.delete(listener);
}

/** The servers to ask, and whether this phone's owner lets them name a question to Apple: no until they say so. */
export function setOwnServers(
  read: () => ReadonlyArray<OwnServer>,
  titles: () => boolean = () => false,
): void {
  servers = read;
  wantsTitles = titles;
  noteBehind({ behind: 0, servers: 0 });
}

const taken = (status: number) => status >= 200 && status < 300;
/** Neither taken nor 404 (no push there): a server that refused it, or wasn't reached, may hold what it took before. */
const unsettled = (status: number) => !taken(status) && status !== 404;

class NoServerTookItError extends Schema.TaggedError<NoServerTookItError>()("NoServerTookItError", {
  statuses: Schema.Array(Schema.Number),
}) {
  override get message(): string {
    return this.statuses.some(taken)
      ? "Not every connected server took the request."
      : "No connected server took the request.";
  }
}

type Method = "POST" | "DELETE";
/** The server's status; 0 where it couldn't be reached. */
async function request(
  url: string,
  method: Method,
  credentials: Readonly<Record<string, string>>,
  payload?: object,
): Promise<number> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      method,
      signal: abort.signal,
      headers: { ...credentials, ...(payload ? { "content-type": "application/json" } : {}) },
      ...(payload ? { body: JSON.stringify(payload) } : {}),
    });
    return response.status;
  } catch {
    return 0;
  } finally {
    clearTimeout(timer);
  }
}

/** Asked with its session there, as upstream's own requests are: a bearer's token, or one only this phone's key can use. */
const ask = Effect.fn("ownRelay.ask")(function* (
  signer: ManagedRelay.ManagedRelayDpopSigner["Service"],
  server: OwnServer,
  method: Method,
  path: string,
  payload?: object,
) {
  const url = `${server.httpBaseUrl.replace(/\/$/, "")}${path}`;
  const { authorization } = server;
  if (authorization._tag === "Bearer")
    return yield* Effect.promise(() =>
      request(url, method, { authorization: `Bearer ${authorization.token}` }, payload),
    );
  const dpop = yield* signer
    .createProof({ method, url, accessToken: authorization.accessToken })
    .pipe(Effect.option);
  if (Option.isNone(dpop)) return 0;
  return yield* Effect.promise(() =>
    request(
      url,
      method,
      { authorization: `DPoP ${authorization.accessToken}`, dpop: dpop.value },
      payload,
    ),
  );
});

const took = (
  action: "register relay mobile device" | "unregister relay mobile device",
  statuses: ReadonlyArray<number>,
  done = statuses.some(taken),
) =>
  done
    ? Effect.succeed({ ok: true as const })
    : Effect.fail(
        new ManagedRelay.ManagedRelayRequestFailedError({
          action,
          cause: new NoServerTookItError({ statuses }),
        }),
      );

/** Upstream's relay client; with no relay set, its device requests are answered by the servers themselves. */
export const layer = Layer.effect(
  ManagedRelay.ManagedRelayClient,
  Effect.gen(function* () {
    const relay = yield* ManagedRelay.ManagedRelayClient;
    const signer = yield* ManagedRelay.ManagedRelayDpopSigner;
    /** Asks every server, at once: one that sends no push answers 404 and needs nothing. */
    const askAll = (method: Method, path: string, payload?: object) =>
      Effect.forEach(servers(), (server) => ask(signer, server, method, path, payload), {
        concurrency: "unbounded",
      });
    /** Every server settled, and for a registration, one of them took it. */
    const settled = (statuses: ReadonlyArray<number>, needsTaken: boolean) => {
      noteBehind({ behind: statuses.filter(unsettled).length, servers: statuses.length });
      const done = (!needsTaken || statuses.some(taken)) && !statuses.some(unsettled);
      return took("register relay mobile device", statuses, done);
    };
    // The address lib/runtime.ts gives a build with no relay, which every build of the fork is.
    if (relay.relayUrl !== "http://relay.invalid") return relay;
    return ManagedRelay.ManagedRelayClient.of({
      ...relay,
      // Done only once every server has it: one that missed titles turning off still sends them. Upstream keeps no
      // record of a registration that failed, and asks again when the app next opens.
      registerDevice: Effect.fn("ownRelay.registerDevice")(function* ({ payload }) {
        // A phone that can't be told keeps nothing on any server: with notifications off, each is told so, and lets
        // it go wherever this session may, even where another of the phone's sessions holds it.
        const off = !payload.preferences.notificationsEnabled;
        if (!off && payload.pushToken === undefined) return { ok: true as const };
        return yield* oneAtATime.withPermits(1)(
          Effect.gen(function* () {
            const body = off ? payload : { ...payload, titles: wantsTitles() };
            return yield* settled(yield* askAll("POST", "/api/push/devices", body), !off);
          }),
        );
      }),
      unregisterDevice: Effect.fn("ownRelay.unregisterDevice")(function* ({ deviceId }) {
        return yield* took(
          "unregister relay mobile device",
          yield* askAll("DELETE", `/api/push/devices/${encodeURIComponent(deviceId)}`),
        );
      }),
    });
  }),
);
