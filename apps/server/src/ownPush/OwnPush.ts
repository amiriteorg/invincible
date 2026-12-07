// @effect-diagnostics nodeBuiltinImport:off globalDate:off
/**
 * Push from this server itself, with no relay in between (FORK.md, "Push"): the phones a paired session registered are told
 * of the questions a workflow waits on a person for, of the kinds in ASKED alone, once each, as they are asked. What is sent
 * goes through the one program that has the owner's Apple key (sender.ts); where none is named, the routes answer 404.
 */
import * as NodeCrypto from "node:crypto";

import {
  AuthOrchestrationReadScope,
  type AuthSessionId,
  type WorkflowQuestion,
} from "@t3tools/contracts";
import { RelayDeviceRegistrationRequest } from "@t3tools/contracts/relay";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as Workflows from "../workflows/Workflows.ts";
import {
  askToSend,
  askWhatItTakes,
  PUSH_TOPIC,
  pushSocket,
  pushSocketIsHere,
  type PushOutcome,
  type PushQuestion,
  type PushTakes,
} from "./sender.ts";

const KEPT = "own-push";
const MAX_DEVICES = 32;
/** The questions a phone is told of: the PR loop's (fork/workflows/pr-loop.ts), checks that failed and a merge. */
const ASKED: ReadonlySet<string> = new Set(["checks", "merge"]);
/** A question is remembered as told past the longest the loop leaves one open (30 days), then forgotten. */
const TOLD_FOR_MS = 31 * 24 * 60 * 60_000;
const PUSH_TOKEN = /^[0-9a-fA-F]{64,512}$/;
const TITLE = 120;
// What the program refuses in a title (fork/push/sender.ts): no control, line or direction characters.
const NOT_WORDS = /[\p{Cc}\p{Zl}\p{Zp}؜‎‏‪-‮⁦-⁩]+/gu;

const Device = Schema.Struct({
  sessionId: Schema.String,
  registration: RelayDeviceRegistrationRequest,
  /** Whether Apple may be told a question's title: only where the phone's owner said so. */
  titles: Schema.optional(Schema.Boolean),
});
type Device = typeof Device.Type;
const Kept = Schema.fromJsonString(
  Schema.Struct({
    devices: Schema.Array(Device),
    /** The questions told, by run and name, with when each was asked: a restart tells nobody twice. */
    told: Schema.Record(Schema.String, Schema.String),
  }),
);
const decodeKept = Schema.decodeUnknownOption(Kept);
const encodeKept = Schema.encodeSync(Kept);

const keyOf = (question: WorkflowQuestion) => `${question.runId}/${question.name}`;
/** One notification a run: its newest question takes the place of the one before. */
const collapseOf = (environment: string, run: string) =>
  NodeCrypto.createHash("sha256").update(`${environment}/${run}`).digest("base64url").slice(0, 22);
const wants = (device: Device) =>
  device.registration.preferences.notificationsEnabled &&
  device.registration.preferences.notifyOnInput;

/** The question's own title, as the program takes one, or none. */
export function titleOf(question: WorkflowQuestion): { readonly title?: string } {
  const { request } = question;
  const said =
    typeof request === "object" && request !== null && !Array.isArray(request)
      ? (request as { readonly title?: unknown }).title
      : undefined;
  if (typeof said !== "string") return {};
  let text = said.replace(NOT_WORDS, " ").replace(/\s+/gu, " ").trim();
  if (text.length > TITLE) text = `${text.slice(0, TITLE - 1).trimEnd()}…`;
  text = text.toWellFormed();
  return text === "" ? {} : { title: text };
}

export class OwnPush extends Context.Service<
  OwnPush,
  {
    /** Whether what sends is here. */
    readonly configured: Effect.Effect<boolean>;
    readonly register: (
      sessionId: AuthSessionId,
      registration: RelayDeviceRegistrationRequest,
      titles: boolean,
    ) => Effect.Effect<"ok" | "refused">;
    readonly unregister: (sessionId: AuthSessionId, deviceId: string) => Effect.Effect<void>;
    /** Each phone is told of the questions here it hasn't been told of: those of the kinds in ASKED, once each. */
    readonly tell: (
      questions: ReadonlyArray<WorkflowQuestion>,
    ) => Effect.Effect<{ readonly sent: number; readonly failed: number }>;
  }
>()("t3/ownPush/OwnPush") {}

/** @public */
export const make = Effect.fn("OwnPush.make")(function* (
  sender: {
    readonly isHere: () => boolean;
    readonly send: (message: PushQuestion) => Promise<PushOutcome>;
    readonly takes: () => Promise<PushTakes>;
  },
  environmentId: Effect.Effect<string>,
) {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const one = yield* Semaphore.make(1);

  const kept = yield* secrets.get(KEPT).pipe(
    Effect.map((found) =>
      Option.flatMap(found, (bytes) => decodeKept(new TextDecoder().decode(bytes))),
    ),
    Effect.orElseSucceed(() => Option.none()),
  );
  const devices = new Map<string, Device>(
    Option.match(kept, {
      onNone: () => [],
      onSome: (value) => value.devices.map((device) => [device.registration.deviceId, device]),
    }),
  );
  const told = new Map<string, string>(
    Option.match(kept, { onNone: () => [], onSome: (value) => Object.entries(value.told) }),
  );
  // Asked before a send until it says it takes questions: one installed again later is asked again.
  let takes: PushTakes = "unknown";

  const save = Effect.suspend(() =>
    secrets.set(
      KEPT,
      new TextEncoder().encode(
        encodeKept({ devices: [...devices.values()], told: Object.fromEntries(told) }),
      ),
    ),
  ).pipe(
    Effect.catch((cause) => Effect.logWarning("own push: could not keep the phones", { cause })),
  );

  const configured = Effect.sync(sender.isHere);

  const register: OwnPush["Service"]["register"] = (sessionId, registration, titles) =>
    one.withPermits(1)(
      Effect.gen(function* () {
        if (!(yield* configured) || registration.platform !== "ios") return "refused" as const;
        if (registration.bundleId !== undefined && registration.bundleId !== PUSH_TOPIC)
          return "refused" as const;
        if (registration.pushToken !== undefined && !PUSH_TOKEN.test(registration.pushToken))
          return "refused" as const;
        // One Apple token is one phone: an app installed again has a new id and may have the same token.
        const replaced = [...devices]
          .filter(
            ([id, device]) =>
              id !== registration.deviceId &&
              registration.pushToken !== undefined &&
              device.registration.pushToken === registration.pushToken,
          )
          .map(([id]) => id);
        if (!devices.has(registration.deviceId) && devices.size - replaced.length >= MAX_DEVICES)
          return "refused" as const;
        for (const id of replaced) devices.delete(id);
        devices.set(registration.deviceId, { sessionId, registration, titles });
        yield* save;
        return "ok" as const;
      }),
    );

  const unregister: OwnPush["Service"]["unregister"] = (sessionId, deviceId) =>
    one.withPermits(1)(
      Effect.suspend(() => {
        if (devices.get(deviceId)?.sessionId !== sessionId) return Effect.void;
        devices.delete(deviceId);
        return save;
      }),
    );

  const send = Effect.fnUntraced(function* (fresh: ReadonlyArray<WorkflowQuestion>) {
    if (!(yield* configured) || devices.size === 0) return { sent: 0, failed: 0 };
    if (takes !== "question") takes = yield* Effect.promise(() => sender.takes());
    if (takes !== "question") {
      yield* Effect.logWarning("own push: the push program sends no questions", { takes });
      return { sent: 0, failed: 0 };
    }
    const active = yield* auth.listSessions().pipe(
      Effect.map((sessions) => new Set<string>(sessions.map((session) => session.sessionId))),
      Effect.orElseSucceed(() => null),
    );
    // Without the list of sessions nobody is known to be allowed still: nothing is sent.
    if (active === null) return { sent: 0, failed: devices.size };
    for (const [id, device] of devices) if (!active.has(device.sessionId)) devices.delete(id);
    const environment = yield* environmentId;
    const sends: Array<{ readonly id: string; readonly message: PushQuestion }> = [];
    for (const question of fresh)
      for (const [id, device] of devices) {
        const { pushToken, apsEnvironment } = device.registration;
        if (pushToken === undefined || !wants(device)) continue;
        sends.push({
          id,
          message: {
            kind: "question",
            token: pushToken,
            host: apsEnvironment ?? "production",
            environment,
            run: question.runId,
            ...(device.titles === true ? titleOf(question) : {}),
            collapse: collapseOf(environment, question.runId),
          },
        });
      }
    let failed = 0;
    yield* Effect.forEach(
      sends,
      ({ id, message }) =>
        Effect.promise(() => sender.send(message)).pipe(
          Effect.flatMap((outcome) => {
            if (outcome.ok) return Effect.void;
            failed++;
            if (outcome.why === "no push program" || outcome.why === "no answer") takes = "unknown";
            const device = devices.get(id);
            // A token Apple says no phone has is dropped; the phone registers it again when it has one.
            if (outcome.gone && device !== undefined) {
              const { pushToken: _gone, ...registration } = device.registration;
              devices.set(id, { ...device, registration });
            }
            return Effect.logWarning("own push: a question wasn't sent", { why: outcome.why });
          }),
        ),
      { concurrency: 4, discard: true },
    );
    return { sent: sends.length - failed, failed };
  });

  const tell: OwnPush["Service"]["tell"] = (questions) =>
    one.withPermits(1)(
      Effect.gen(function* () {
        const fresh = questions.filter(
          (question) =>
            question.kind !== undefined && ASKED.has(question.kind) && !told.has(keyOf(question)),
        );
        if (fresh.length === 0) return { sent: 0, failed: 0 };
        const now = yield* Clock.currentTimeMillis;
        for (const question of fresh) told.set(keyOf(question), question.askedAt);
        for (const [key, askedAt] of told) {
          const at = Date.parse(askedAt);
          if (!Number.isFinite(at) || now - at > TOLD_FOR_MS) told.delete(key);
        }
        const result = yield* send(fresh);
        yield* save;
        return result;
      }),
    );

  return OwnPush.of({ configured, register, unregister, tell });
});

export const layer = Layer.effect(
  OwnPush,
  Effect.gen(function* () {
    const socket = yield* pushSocket;
    const environment = yield* ServerEnvironment.ServerEnvironment;
    const push = yield* make(
      {
        isHere: () => pushSocketIsHere(socket),
        send: (message) =>
          socket === null
            ? Promise.resolve({ ok: false, gone: false, why: "no push program" })
            : askToSend(socket, message),
        takes: () => (socket === null ? Promise.resolve("unknown") : askWhatItTakes(socket)),
      },
      environment.getEnvironmentId,
    );
    // Each question as it is asked: a phone registered later hears of the ones asked after.
    if (socket !== null) {
      const workflows = yield* Workflows.Workflows;
      yield* workflows.watch.pipe(
        Stream.runForEach((update) => push.tell(update.questions)),
        Effect.catchCause((cause) =>
          Effect.logWarning("own push: stopped following questions", {
            cause: Cause.pretty(cause),
          }),
        ),
        Effect.forkScoped,
      );
    }
    return push;
  }),
);

const NO_STORE = { "cache-control": "no-store" };
const refuse = (status: number, error: string) =>
  HttpServerResponse.jsonUnsafe({ error }, { status, headers: NO_STORE });
const OK = HttpServerResponse.jsonUnsafe({ ok: true }, { headers: NO_STORE });
const decodeDevice = Schema.decodeUnknownEffect(RelayDeviceRegistrationRequest);
const decodeTitles = Schema.decodeUnknownOption(
  Schema.Struct({ titles: Schema.optional(Schema.Boolean) }),
);

type Auth = EnvironmentAuth.EnvironmentAuth["Service"];

/** A paired client that may read its threads may register its phone; nobody else may ask for anything here. */
const admit = Effect.fnUntraced(function* (push: OwnPush["Service"], auth: Auth) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const session = yield* auth.authenticateHttpRequest(request).pipe(Effect.option);
  if (Option.isNone(session)) return refuse(401, "unauthorized");
  if (!session.value.scopes.includes(AuthOrchestrationReadScope))
    return refuse(403, "scope_required");
  if (!(yield* push.configured)) return refuse(404, "push_not_configured");
  return { request, sessionId: session.value.sessionId };
});

const routes = (push: OwnPush["Service"], auth: Auth) =>
  Layer.mergeAll(
    HttpRouter.add(
      "POST",
      "/api/push/devices",
      Effect.gen(function* () {
        const admitted = yield* admit(push, auth);
        if (HttpServerResponse.isHttpServerResponse(admitted)) return admitted;
        const asked = yield* admitted.request.json.pipe(
          Effect.flatMap((value) =>
            Effect.map(decodeDevice(value), (device) => ({ device, titles: decodeTitles(value) })),
          ),
          Effect.option,
        );
        if (Option.isNone(asked)) return refuse(400, "invalid_request");
        const { device, titles } = asked.value;
        // Apple sees a title: only an explicit yes sends one.
        const said = yield* push.register(
          admitted.sessionId,
          device,
          Option.match(titles, { onNone: () => false, onSome: (found) => found.titles === true }),
        );
        return said === "ok" ? OK : refuse(409, "refused");
      }),
    ),
    HttpRouter.add(
      "DELETE",
      "/api/push/devices/:deviceId",
      Effect.gen(function* () {
        const admitted = yield* admit(push, auth);
        if (HttpServerResponse.isHttpServerResponse(admitted)) return admitted;
        const { deviceId } = yield* HttpRouter.params;
        if (deviceId) yield* push.unregister(admitted.sessionId, deviceId);
        return OK;
      }),
    ),
  );

export const routeLayer = Layer.unwrap(
  Effect.gen(function* () {
    return routes(yield* OwnPush, yield* EnvironmentAuth.EnvironmentAuth);
  }),
);
