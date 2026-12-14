// @effect-diagnostics nodeBuiltinImport:off globalDate:off
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, describe, it } from "@effect/vitest";
import {
  type AuthClientSession,
  AuthOrchestrationReadScope,
  AuthSessionId,
  AuthStandardClientScopes,
  EnvironmentId,
  type WorkflowQuestion,
  type WorkflowRunsUpdate,
} from "@t3tools/contracts";
import type { RelayDeviceRegistrationRequest } from "@t3tools/contracts/relay";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { HttpRouter } from "effect/http";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as Workflows from "../workflows/Workflows.ts";
import * as OwnPush from "./OwnPush.ts";
import {
  type PushMessage,
  type PushOutcome,
  type PushQuestion,
  type PushTakes,
  pushSocket,
} from "./sender.ts";

const NOW = Date.parse("2026-12-07T12:00:00.000Z");
const DAY = 24 * 60 * 60_000;
const A_MONTH_AND_A_DAY_ON = new Date(NOW + 32 * DAY).toISOString();
const PHONE = AuthSessionId.make("session-phone");
const OTHER = AuthSessionId.make("session-other");
/** A session that may read, as a guest's or an MCP token's: not what a phone's own pairing grants. */
const READER = AuthSessionId.make("session-reader");
/** A signed-in session as the server lists it: with what a phone's own pairing grants, unless said otherwise. */
const listed = (
  sessionId: AuthSessionId,
  scopes: AuthClientSession["scopes"] = AuthStandardClientScopes,
) => ({ sessionId, scopes }) as AuthClientSession;
const TOKEN = "ab".repeat(32);
const RUN = "2421476cbdeb84a8c0a2562e1be9f643";

const registration = (
  over: Partial<RelayDeviceRegistrationRequest> = {},
): RelayDeviceRegistrationRequest => ({
  deviceId: "phone-1",
  label: "Phone",
  platform: "ios",
  iosMajorVersion: 27,
  bundleId: "sh.invincible.bot",
  apsEnvironment: "production",
  pushToken: TOKEN,
  preferences: {
    liveActivitiesEnabled: true,
    notificationsEnabled: true,
    notifyOnApproval: true,
    notifyOnInput: true,
    notifyOnCompletion: true,
    notifyOnFailure: true,
  },
  ...over,
});
const question = (over: Partial<WorkflowQuestion> = {}): WorkflowQuestion => ({
  runId: RUN,
  name: "ready",
  kind: "merge",
  request: {
    title: "Ready for you to merge: https://github.com/acme/web/pull/7",
    choices: ["leave it to you"],
  },
  askedAt: new Date(NOW).toISOString(),
  thread: null,
  ...over,
});
/** The phones kept, as `session:id`. */
const keptPhones = (secrets: ReadonlyMap<string, Uint8Array>) => {
  const bytes = secrets.get("own-push");
  if (bytes === undefined) return [];
  const kept = JSON.parse(new TextDecoder().decode(bytes)) as {
    devices: Array<{ sessionId: string; registration: { deviceId: string } }>;
  };
  return kept.devices.map((device) => `${device.sessionId}:${device.registration.deviceId}`);
};
/** What was sent, as the question it has to be. */
const sentQuestion = (message: PushMessage | undefined): PushQuestion | undefined => {
  if (message !== undefined && message.kind !== "question") throw new Error(`a ${message.kind}`);
  return message;
};
const CHECKS = question({
  name: "gate/1/after/1",
  kind: "checks",
  request: { title: "The checks still fail after 3 attempts (vp: exit 1)" },
});

function setup(
  options: {
    readonly here?: boolean;
    readonly answer?: (message: PushMessage) => PushOutcome;
  } = {},
) {
  const sent: Array<PushMessage> = [];
  const secrets = new Map<string, Uint8Array>();
  const failing = { read: false, write: false, afterWrite: false, sessions: false };
  let sessions: ReadonlyArray<AuthSessionId> = [PHONE, OTHER, READER];
  let takes: PushTakes = "question";
  const sender = {
    isHere: () => options.here ?? true,
    send: async (message: PushMessage): Promise<PushOutcome> => {
      sent.push(message);
      return options.answer?.(message) ?? { ok: true };
    },
    takes: async () => takes,
  };
  const layer = Layer.mergeAll(
    Layer.mock(ServerSecretStore.ServerSecretStore)({
      get: (name) =>
        failing.read
          ? Effect.fail(
              new ServerSecretStore.SecretStoreReadError({ resource: name, cause: "disk" }),
            )
          : Effect.succeed(Option.fromNullishOr(secrets.get(name))),
      set: (name, value) =>
        failing.write
          ? Effect.fail(
              new ServerSecretStore.SecretStorePersistError({ resource: name, cause: "disk" }),
            )
          : Effect.suspend(() => {
              secrets.set(name, value);
              // A write can go through and still fail: the file renamed into place, then its mode not set.
              return failing.afterWrite
                ? Effect.fail(
                    new ServerSecretStore.SecretStorePersistError({
                      resource: name,
                      cause: "chmod",
                    }),
                  )
                : Effect.void;
            }),
    }),
    Layer.mock(EnvironmentAuth.EnvironmentAuth)({
      listSessions: () =>
        failing.sessions
          ? Effect.fail(
              new EnvironmentAuth.ServerAuthSessionCredentialValidationError({ cause: "db" }),
            )
          : Effect.succeed(
              sessions.map((sessionId) =>
                listed(sessionId, sessionId === READER ? [AuthOrchestrationReadScope] : undefined),
              ),
            ),
    }),
  );
  const service = Effect.andThen(
    TestClock.setTime(NOW),
    OwnPush.make(sender, Effect.succeed("env")),
  );
  return {
    sent,
    secrets,
    layer,
    service,
    failing,
    sessionsAre: (next: ReadonlyArray<AuthSessionId>) => (sessions = next),
    takesAre: (next: PushTakes) => (takes = next),
  };
}

describe("own push", () => {
  it.effect("is off where nothing sends", () => {
    const t = setup({ here: false });
    return Effect.gen(function* () {
      const push = yield* t.service;
      assert.isFalse(yield* push.configured);
      assert.equal(yield* push.register(PHONE, registration(), false), "refused");
      yield* push.tell([question()]);
      assert.deepEqual(t.sent, []);
    }).pipe(Effect.provide(t.layer));
  });

  it.effect("tells each phone of a loop's question once, and of no other kind", () => {
    const t = setup();
    return Effect.gen(function* () {
      const push = yield* t.service;
      assert.equal(yield* push.register(PHONE, registration(), false), "ok");
      const result = yield* push.tell([
        CHECKS,
        question(),
        question({ name: "approve", kind: "approval" }),
        question({ name: "plain", kind: undefined }),
      ]);
      assert.deepEqual(result, { sent: 2, failed: 0 });
      const [checks, merge] = t.sent;
      const { collapse, ...rest } = merge!;
      assert.deepEqual(rest, {
        kind: "question",
        token: TOKEN,
        host: "production",
        environment: "env",
        run: RUN,
      });
      // One notification a run: its questions share one collapse id.
      assert.equal(collapse, checks!.collapse);
      assert.match(collapse ?? "", /^[\w-]{22}$/);
      yield* push.tell([CHECKS, question()]);
      assert.equal(t.sent.length, 2);
    }).pipe(Effect.provide(t.layer));
  });

  it.effect(
    "tells each phone of the team's and bots' questions too: conflicts, spend, stalls, and clarifying questions",
    () => {
      const t = setup();
      return Effect.gen(function* () {
        const push = yield* t.service;
        assert.equal(yield* push.register(PHONE, registration(), false), "ok");
        const result = yield* push.tell([
          question({
            name: "merge/ui/conflict/1",
            kind: "conflict",
            request: { title: "Merging part ui still conflicts after 3 tries, in README.md" },
          }),
          question({
            name: "work/spend/ask",
            kind: "spend",
            request: {
              title: "The run's budget is spent: $5.20 of $5.00. Add $5.00 more, or give up?",
            },
          }),
          question({
            name: "parts/stall/1/ask",
            kind: "stall",
            request: {
              title:
                "Stalled: part ui: no progress in 3 turns before fix, at 1a2b3c4d5e. It has cost $4.10. Go on, or give up?",
            },
          }),
          question({
            name: "ask/0",
            kind: "question",
            request: {
              title: "@docs asks: Should we target v1 or v2?",
            },
          }),
        ]);
        assert.deepEqual(result, { sent: 4, failed: 0 });
      }).pipe(Effect.provide(t.layer));
    },
  );

  it.effect("names the question to Apple only where the phone's owner said yes", () => {
    const t = setup();
    return Effect.gen(function* () {
      const push = yield* t.service;
      assert.equal(yield* push.register(PHONE, registration(), true), "ok");
      yield* push.tell([question()]);
      assert.equal(
        sentQuestion(t.sent[0])?.title,
        "Ready for you to merge: https://github.com/acme/web/pull/7",
      );
    }).pipe(Effect.provide(t.layer));
  });

  it("makes a title the program takes, or gives none", () => {
    const titled = (title: unknown) => OwnPush.titleOf(question({ request: { title } as never }));
    assert.deepEqual(titled("  Ready\nfor \u202e you\u0000 "), { title: "Ready for you" });
    const long = titled(`${"x".repeat(200)}`).title ?? "";
    assert.equal(long.length, 120);
    assert.isTrue(long.endsWith("…"));
    assert.isTrue(titled(`${"x".repeat(118)}😀😀`).title?.isWellFormed());
    assert.deepEqual(titled(" \n "), {});
    assert.deepEqual(titled(7), {});
    assert.deepEqual(OwnPush.titleOf(question({ request: ["Ready"] })), {});
    // What it takes out can't be seen, so its own source holds none of it: NOT_WORDS is written in escapes.
    const source = NodeFS.readFileSync(new URL("./OwnPush.ts", import.meta.url), "utf8");
    assert.notMatch(source, /\p{Cf}/u);
  });

  it.effect("a restart tells nobody twice, and goes on with the new", () => {
    const t = setup();
    return Effect.gen(function* () {
      const first = yield* t.service;
      assert.equal(yield* first.register(PHONE, registration(), false), "ok");
      yield* first.tell([question()]);
      const again = yield* t.service;
      yield* again.tell([question()]);
      assert.equal(t.sent.length, 1);
      // What went while it couldn't be kept is kept on the next pass, though nothing else changed.
      t.failing.write = true;
      yield* again.tell([CHECKS]);
      t.failing.write = false;
      yield* again.tell([]);
      assert.equal(t.sent.length, 2);
      const third = yield* t.service;
      yield* third.tell([CHECKS]);
      assert.equal(t.sent.length, 2);
    }).pipe(Effect.provide(t.layer));
  });

  it.effect("tells a phone nothing once its session is gone, and forgets it", () => {
    const t = setup();
    return Effect.gen(function* () {
      const push = yield* t.service;
      assert.equal(yield* push.register(PHONE, registration(), false), "ok");
      t.sessionsAre([OTHER]);
      yield* push.tell([question()]);
      t.sessionsAre([PHONE, OTHER]);
      yield* push.tell([CHECKS]);
      assert.deepEqual(t.sent, []);
    }).pipe(Effect.provide(t.layer));
  });

  it.effect("takes a phone's word from its own session alone", () => {
    const t = setup();
    return Effect.gen(function* () {
      const push = yield* t.service;
      assert.equal(yield* push.register(PHONE, registration(), false), "ok");
      yield* push.unregister(OTHER, "phone-1");
      yield* push.tell([question()]);
      assert.equal(t.sent.length, 1);
      yield* push.unregister(PHONE, "phone-1");
      yield* push.tell([CHECKS]);
      assert.equal(t.sent.length, 1);
    }).pipe(Effect.provide(t.layer));
  });

  it.effect("refuses another app's phone and what is no token, and keeps one phone a token", () => {
    const another = registration({ deviceId: "one-more", pushToken: "cd".repeat(32) });
    const t = setup();
    return Effect.gen(function* () {
      const push = yield* t.service;
      for (const refused of [
        registration({ bundleId: "com.example.other" }),
        registration({ pushToken: "../x" }),
        {
          ...registration(),
          platform: "android",
          androidApiLevel: 34,
          iosMajorVersion: undefined,
        } as RelayDeviceRegistrationRequest,
      ])
        assert.equal(yield* push.register(PHONE, refused, false), "refused");
      for (let n = 0; n < 32; n++)
        assert.equal(
          yield* push.register(
            PHONE,
            registration({ deviceId: `phone-${n}`, pushToken: n.toString(16).padStart(64, "0") }),
            false,
          ),
          "ok",
        );
      assert.equal(
        yield* push.register(PHONE, registration({ deviceId: "one-more" }), false),
        "refused",
      );
      // The app installed again: a new id with a token one of them has takes that phone's place.
      assert.equal(
        yield* push.register(
          PHONE,
          registration({ deviceId: "phone-0-again", pushToken: "0".repeat(64) }),
          false,
        ),
        "ok",
      );
      yield* push.tell([question()]);
      assert.equal(t.sent.length, 32);
      // At the cap, a phone whose session is gone gives up its place; with the sessions unread, none does.
      t.failing.sessions = true;
      assert.equal(yield* push.register(OTHER, another, false), "unavailable");
      t.failing.sessions = false;
      t.sessionsAre([OTHER]);
      assert.equal(yield* push.register(OTHER, another, false), "ok");
    }).pipe(Effect.provide(t.layer));
  });

  it.effect("keeps its switches: notifications or questions turned off aren't told", () => {
    const t = setup();
    return Effect.gen(function* () {
      const push = yield* t.service;
      const off = registration().preferences;
      assert.equal(
        yield* push.register(
          PHONE,
          registration({ preferences: { ...off, notificationsEnabled: false } }),
          false,
        ),
        "ok",
      );
      assert.equal(
        yield* push.register(
          PHONE,
          registration({
            deviceId: "phone-2",
            pushToken: "cd".repeat(32),
            preferences: { ...off, notifyOnInput: false },
          }),
          false,
        ),
        "ok",
      );
      yield* push.tell([question()]);
      assert.deepEqual(t.sent, []);
    }).pipe(Effect.provide(t.layer));
  });

  it.effect("a program from before questions is sent none, and asked again", () => {
    const t = setup();
    return Effect.gen(function* () {
      const push = yield* t.service;
      assert.equal(yield* push.register(PHONE, registration(), false), "ok");
      t.takesAre("no question");
      assert.deepEqual(yield* push.tell([question()]), { sent: 0, failed: 1 });
      t.takesAre("question");
      yield* push.tell([CHECKS]);
      assert.deepEqual(
        t.sent.map((sent) => sent.kind),
        ["question"],
      );
    }).pipe(Effect.provide(t.layer));
  });

  it.effect("forgets a phone whose token Apple no longer knows, until it registers again", () => {
    const t = setup({ answer: () => ({ ok: false, gone: true, why: "410 Unregistered" }) });
    return Effect.gen(function* () {
      const push = yield* t.service;
      assert.equal(yield* push.register(PHONE, registration(), false), "ok");
      assert.deepEqual(yield* push.tell([question()]), { sent: 0, failed: 1 });
      assert.deepEqual(keptPhones(t.secrets), []);
      yield* push.tell([CHECKS]);
      assert.equal(t.sent.length, 1);
      assert.equal(yield* push.register(PHONE, registration(), false), "ok");
    }).pipe(Effect.provide(t.layer));
  });

  it.effect("never writes over phones it couldn't read, and reads them when it can", () => {
    const t = setup();
    return Effect.gen(function* () {
      const first = yield* t.service;
      assert.equal(yield* first.register(PHONE, registration(), false), "ok");
      const stored = t.secrets.get("own-push");
      t.failing.read = true;
      const push = yield* t.service;
      const second = registration({ deviceId: "phone-2", pushToken: "cd".repeat(32) });
      assert.equal(yield* push.register(PHONE, second, false), "unavailable");
      yield* push.tell([question()]);
      assert.strictEqual(t.secrets.get("own-push"), stored);
      assert.deepEqual(t.sent, []);
      t.failing.read = false;
      assert.equal(yield* push.register(PHONE, second, false), "ok");
      yield* push.tell([CHECKS]);
      assert.deepEqual(t.sent.map((sent) => sent.token).sort(), [TOKEN, "cd".repeat(32)]);
    }).pipe(Effect.provide(t.layer));
  });

  it.effect("bytes it can't read as phones are a failed read: never written over", () => {
    const t = setup();
    return Effect.gen(function* () {
      const corrupt = new TextEncoder().encode("{not the phones");
      t.secrets.set("own-push", corrupt);
      const push = yield* t.service;
      assert.equal(yield* push.register(PHONE, registration(), false), "unavailable");
      yield* push.tell([question()]);
      assert.strictEqual(t.secrets.get("own-push"), corrupt);
      assert.deepEqual(t.sent, []);
    }).pipe(Effect.provide(t.layer));
  });

  it.effect("sessions it can't read keep a phone's place as it is, and say so", () => {
    const t = setup();
    return Effect.gen(function* () {
      const push = yield* t.service;
      assert.equal(yield* push.register(PHONE, registration(), false), "ok");
      const stored = t.secrets.get("own-push");
      t.failing.sessions = true;
      const elsewhere = registration({ pushToken: "cd".repeat(32) });
      assert.equal(yield* push.register(OTHER, elsewhere, false), "unavailable");
      assert.strictEqual(t.secrets.get("own-push"), stored);
    }).pipe(Effect.provide(t.layer));
  });

  it.effect("keeps nothing it couldn't keep: a failed save is undone and said", () => {
    const t = setup();
    return Effect.gen(function* () {
      const push = yield* t.service;
      t.failing.write = true;
      assert.equal(yield* push.register(PHONE, registration(), false), "unavailable");
      yield* push.tell([question()]);
      assert.deepEqual(t.sent, []);
      t.failing.write = false;
      assert.equal(yield* push.register(PHONE, registration(), false), "ok");
      t.failing.write = true;
      assert.equal(yield* push.unregister(PHONE, "phone-1"), "unavailable");
      t.failing.write = false;
      yield* push.tell([CHECKS]);
      assert.equal(t.sent.length, 1);
      // A write that went through and still failed: the next pass writes what was answered, and a restart reads that.
      t.failing.afterWrite = true;
      const second = registration({ deviceId: "phone-2", pushToken: "cd".repeat(32) });
      assert.equal(yield* push.register(PHONE, second, false), "unavailable");
      t.failing.afterWrite = false;
      yield* push.tell([]);
      const again = yield* t.service;
      yield* again.tell([question({ name: "later" })]);
      assert.deepEqual(
        t.sent.slice(1).map((sent) => sent.token),
        [TOKEN],
      );
    }).pipe(Effect.provide(t.layer));
  });

  it.effect("one token is one phone, whatever case it was written in", () => {
    const t = setup();
    return Effect.gen(function* () {
      const push = yield* t.service;
      const upper = registration({ pushToken: TOKEN.toUpperCase() });
      assert.equal(yield* push.register(PHONE, upper, false), "ok");
      assert.equal(yield* push.register(PHONE, registration({ deviceId: "phone-2" }), false), "ok");
      yield* push.tell([question()]);
      assert.deepEqual(
        t.sent.map((sent) => sent.token),
        [TOKEN],
      );
    }).pipe(Effect.provide(t.layer));
  });

  it.effect(
    "another session takes a phone's place only as that phone, or once its owner is gone",
    () => {
      const t = setup();
      return Effect.gen(function* () {
        const push = yield* t.service;
        assert.equal(yield* push.register(PHONE, registration(), false), "ok");
        const elsewhere = registration({ pushToken: "cd".repeat(32) });
        assert.equal(yield* push.register(OTHER, elsewhere, false), "refused");
        // The same phone, paired again: its token says so.
        assert.equal(yield* push.register(OTHER, registration(), false), "ok");
        assert.equal(yield* push.unregister(PHONE, "phone-1"), "ok");
        yield* push.tell([question()]);
        assert.equal(t.sent.length, 1);

        // Its owner signed out (the session revoked): another session may take its place, and hears only of later
        // questions, not one still owed to the phone before it.
        let calls = 0;
        const u = setup({
          answer: () =>
            ++calls === 1
              ? { ok: false, gone: false, why: "503 ServiceUnavailable" }
              : { ok: true },
        });
        const fresh = yield* Effect.provide(u.service, u.layer);
        assert.equal(yield* fresh.register(PHONE, registration(), false), "ok");
        assert.deepEqual(yield* fresh.tell([question()]), { sent: 0, failed: 1 });
        u.sessionsAre([OTHER]);
        assert.equal(yield* fresh.register(OTHER, elsewhere, false), "ok");
        yield* TestClock.adjust(5 * 60_000);
        assert.deepEqual(yield* fresh.tell([]), { sent: 0, failed: 0 });
        yield* fresh.tell([CHECKS]);
        assert.deepEqual(
          u.sent.map((sent) => sent.token),
          [TOKEN, "cd".repeat(32)],
        );
      }).pipe(Effect.provide(t.layer));
    },
  );

  it.effect("only a session with the owner's scope moves a phone from another session", () => {
    const t = setup();
    return Effect.gen(function* () {
      const push = yield* t.service;
      assert.equal(yield* push.register(PHONE, registration(), false), "ok");
      // A reader that learned the phone's id and token moves neither, and nothing changes.
      assert.equal(yield* push.register(READER, registration(), true), "refused");
      assert.equal(
        yield* push.register(READER, registration({ deviceId: "phone-2" }), true),
        "refused",
      );
      assert.deepEqual(keptPhones(t.secrets), ["session-phone:phone-1"]);
      yield* push.tell([question()]);
      assert.equal(sentQuestion(t.sent[0])?.title, undefined);
      // A full session with another token, while the owner is signed in: refused.
      const elsewhere = registration({ pushToken: "cd".repeat(32) });
      assert.equal(yield* push.register(OTHER, elsewhere, false), "refused");
      // A full session with the phone's token: the same phone paired again takes its place.
      assert.equal(yield* push.register(OTHER, registration(), false), "ok");
      assert.deepEqual(keptPhones(t.secrets), ["session-other:phone-1"]);
      // The app installed again under its own session: a new id with its token takes its place.
      assert.equal(
        yield* push.register(OTHER, registration({ deviceId: "phone-1b" }), false),
        "ok",
      );
      assert.deepEqual(keptPhones(t.secrets), ["session-other:phone-1b"]);
      // Sessions it can't read leave every place as it is.
      t.failing.sessions = true;
      assert.equal(
        yield* push.register(READER, registration({ deviceId: "phone-1b" }), true),
        "unavailable",
      );
      assert.deepEqual(keptPhones(t.secrets), ["session-other:phone-1b"]);
      // A reader that took a free id first holds no phone's place against its owner, whatever the token.
      t.failing.sessions = false;
      const squatted = registration({ deviceId: "phone-3", pushToken: "ef".repeat(32) });
      assert.equal(yield* push.register(READER, squatted, false), "ok");
      assert.equal(yield* push.register(PHONE, registration({ deviceId: "phone-3" }), false), "ok");
      assert.deepEqual(keptPhones(t.secrets), ["session-phone:phone-3"]);
    }).pipe(Effect.provide(t.layer));
  });

  it.effect(
    "keeps no phone without a token, and lets go of one that turns notifications off",
    () => {
      const t = setup();
      return Effect.gen(function* () {
        const push = yield* t.service;
        const { pushToken: _token, ...tokenless } = registration();
        assert.equal(yield* push.register(PHONE, tokenless, false), "ok");
        assert.deepEqual(keptPhones(t.secrets), []);
        assert.equal(yield* push.register(PHONE, registration(), false), "ok");
        const off = { ...registration().preferences, notificationsEnabled: false };
        // A reader's word changes nothing of this session's phone, whatever token it carries, and is answered so: the
        // phone isn't stopped.
        assert.equal(
          yield* push.register(READER, registration({ preferences: off }), false),
          "refused",
        );
        const another = registration({ pushToken: "cd".repeat(32), preferences: off });
        assert.equal(yield* push.register(READER, another, false), "refused");
        assert.deepEqual(keptPhones(t.secrets), ["session-phone:phone-1"]);
        assert.equal(yield* push.register(PHONE, registration({ preferences: off }), false), "ok");
        assert.deepEqual(keptPhones(t.secrets), []);
        // The same phone paired again under a full session, whose old session still holds it: off is off.
        assert.equal(yield* push.register(PHONE, registration(), false), "ok");
        assert.equal(yield* push.register(OTHER, registration({ preferences: off }), false), "ok");
        assert.deepEqual(keptPhones(t.secrets), []);
        yield* push.tell([question()]);
        assert.deepEqual(t.sent, []);
        // The app installed again under the same session, opting out under its new id: the old id stops too.
        assert.equal(yield* push.register(PHONE, registration(), false), "ok");
        const reinstalled = registration({ deviceId: "phone-1b", preferences: off });
        assert.equal(yield* push.register(PHONE, reinstalled, false), "ok");
        assert.deepEqual(keptPhones(t.secrets), []);
        // A reader opting out under an id of its own, with the phone's token, changes nothing of another session's.
        assert.equal(yield* push.register(PHONE, registration(), false), "ok");
        const readers = registration({ deviceId: "phone-9", preferences: off });
        assert.equal(yield* push.register(READER, readers, false), "refused");
        assert.deepEqual(keptPhones(t.secrets), ["session-phone:phone-1"]);
        // The same phone paired again under a full session and a new id, opting out there: the old id stops too.
        const repaired = registration({ deviceId: "phone-1c", preferences: off });
        assert.equal(yield* push.register(OTHER, repaired, false), "ok");
        assert.deepEqual(keptPhones(t.secrets), []);
        // A re-paired owner's opt-out under the phone's id lets go of the entry another session holds there, whatever
        // token it carries (upstream sends none with notifications off), and nothing more is sent.
        assert.equal(yield* push.register(PHONE, registration(), false), "ok");
        assert.equal(yield* push.register(OTHER, another, false), "ok");
        assert.deepEqual(keptPhones(t.secrets), []);
        assert.equal(yield* push.register(PHONE, registration(), false), "ok");
        const { pushToken: _dropped, ...tokenlessOff } = registration({ preferences: off });
        assert.equal(yield* push.register(OTHER, tokenlessOff, false), "ok");
        assert.deepEqual(keptPhones(t.secrets), []);
        yield* push.tell([question({ name: "after" })]);
        assert.deepEqual(t.sent, []);
        // An owner's opt-out leaves a phone with another id and token as it is.
        assert.equal(yield* push.register(PHONE, registration(), false), "ok");
        const unrelated = registration({ deviceId: "phone-2", pushToken: "ef".repeat(32) });
        assert.equal(yield* push.register(OTHER, unrelated, false), "ok");
        assert.equal(yield* push.register(OTHER, tokenlessOff, false), "ok");
        assert.deepEqual(keptPhones(t.secrets), ["session-other:phone-2"]);
        // Once the session that held the phone is gone, a reader's opt-out lets go of it too.
        assert.equal(yield* push.register(PHONE, registration(), false), "ok");
        t.sessionsAre([OTHER, READER]);
        assert.equal(yield* push.register(READER, readers, false), "ok");
        assert.deepEqual(keptPhones(t.secrets), ["session-other:phone-2"]);
      }).pipe(Effect.provide(t.layer));
    },
  );

  it.effect("a question a phone didn't get is sent to it again later, and told once", () => {
    let failedOnce = false;
    const t = setup({
      answer: (message) => {
        if (message.token !== TOKEN || failedOnce) return { ok: true };
        failedOnce = true;
        return { ok: false, gone: false, why: "503 ServiceUnavailable" };
      },
    });
    return Effect.gen(function* () {
      const push = yield* t.service;
      assert.equal(yield* push.register(PHONE, registration(), false), "ok");
      const second = registration({ deviceId: "phone-2", pushToken: "cd".repeat(32) });
      assert.equal(yield* push.register(PHONE, second, false), "ok");
      assert.deepEqual(yield* push.tell([question()]), { sent: 1, failed: 1 });
      // Not before its time, however often a pass comes.
      assert.deepEqual(yield* push.tell([]), { sent: 0, failed: 0 });
      yield* TestClock.adjust(5 * 60_000);
      assert.deepEqual(yield* push.tell([]), { sent: 1, failed: 0 });
      assert.deepEqual(
        t.sent.slice(2).map((sent) => sent.token),
        [TOKEN],
      );
      yield* TestClock.adjust(5 * 60_000);
      assert.deepEqual(yield* push.tell([question()]), { sent: 0, failed: 0 });
      assert.equal(t.sent.length, 3);
      // And after a restart, nothing is owed.
      const again = yield* t.service;
      yield* TestClock.adjust(5 * 60_000);
      assert.deepEqual(yield* again.tell([]), { sent: 0, failed: 0 });
    }).pipe(Effect.provide(t.layer));
  });

  it.effect("a question still not sent after its first try and three more is given up", () => {
    const t = setup({ answer: () => ({ ok: false, gone: false, why: "no answer" }) });
    return Effect.gen(function* () {
      const push = yield* t.service;
      assert.equal(yield* push.register(PHONE, registration(), false), "ok");
      yield* push.tell([question()]);
      for (let retry = 0; retry < 4; retry++) {
        yield* TestClock.adjust(5 * 60_000);
        yield* push.tell([]);
      }
      assert.equal(t.sent.length, 4);
    }).pipe(Effect.provide(t.layer));
  });

  it.effect("reads the zone's socket from its variable, and nothing else", () =>
    Effect.gen(function* () {
      const read = (env: NodeJS.ProcessEnv) =>
        pushSocket.pipe(Effect.provideService(HostProcess.Environment, env));
      assert.equal(yield* read({}), null);
      assert.equal(yield* read({ T3CODE_PUSH_SOCKET: "  " }), null);
      assert.equal(
        yield* read({ T3CODE_PUSH_SOCKET: " /run/invz-inv2a-push.sock " }),
        "/run/invz-inv2a-push.sock",
      );
    }),
  );

  it.effect("forgets what it told a month and a day after it was asked", () => {
    const t = setup();
    return Effect.gen(function* () {
      const push = yield* t.service;
      yield* push.tell([question()]);
      yield* TestClock.adjust(32 * DAY);
      yield* push.tell([{ ...CHECKS, askedAt: A_MONTH_AND_A_DAY_ON }]);
      const kept = JSON.parse(new TextDecoder().decode(t.secrets.get("own-push"))) as {
        told: Record<string, string>;
      };
      assert.deepEqual(Object.keys(kept.told), [`${RUN}/gate/1/after/1`]);
    }).pipe(Effect.provide(t.layer));
  });
});

const UPDATES: ReadonlyArray<WorkflowRunsUpdate> = [
  { workflows: [], runs: [], questions: [CHECKS] },
  { _tag: "changed", runs: [], removed: [], questions: [question()], closed: [] },
];

/** A bot's report as the bot leaves it (OwnPush.REPORTS), posted at NOW unless said otherwise. */
const notice = (over: { run?: string; line?: string; at?: number; bot?: string } = {}) => ({
  key: `${OwnPush.REPORTS}${over.bot ?? "brief"}`,
  value: {
    run: over.run ?? "run-brief-1",
    thread: "room-thread",
    line: over.line ?? "2 pull requests wait on your review\nThen the rest, a line each.",
    at: new Date(over.at ?? NOW).toISOString(),
  },
});

describe("own push, a bot's report", () => {
  it.effect(
    "tells each phone once a run that the bot answered, opening its room, and no line without titles",
    () => {
      const t = setup();
      t.takesAre("report");
      return Effect.gen(function* () {
        const push = yield* t.service;
        assert.equal(yield* push.register(PHONE, registration(), false), "ok");
        assert.deepEqual(yield* push.tell([], [notice()]), { sent: 1, failed: 0 });
        const [report] = t.sent;
        const { collapse, ...rest } = report as PushMessage & { readonly collapse: string };
        assert.deepEqual(rest, {
          kind: "report",
          token: TOKEN,
          host: "production",
          environment: "env",
          thread: "room-thread",
          bot: "brief",
        });
        assert.match(collapse, /^[\w-]{22}$/);
        // Seen again on every pass while it stays in the store: told once.
        yield* push.tell([], [notice()]);
        assert.equal(t.sent.length, 1);
        // The next run's report is told too, in the place of the one before.
        yield* push.tell([], [notice({ run: "run-brief-2" })]);
        assert.equal(t.sent.length, 2);
        assert.equal((t.sent[1] as { readonly collapse?: string }).collapse, collapse);
      }).pipe(Effect.provide(t.layer));
    },
  );

  it.effect(
    "gives the report's first line, cut to a hundred, only where the phone's owner said yes",
    () => {
      const t = setup();
      t.takesAre("report");
      return Effect.gen(function* () {
        const push = yield* t.service;
        assert.equal(yield* push.register(PHONE, registration(), true), "ok");
        yield* push.tell([], [notice()]);
        assert.equal(
          (t.sent[0] as { readonly line?: string }).line,
          "2 pull requests wait on your review",
        );
        yield* push.tell([], [notice({ run: "run-brief-2", line: `\n\n${"word ".repeat(40)}` })]);
        const long = (t.sent[1] as { readonly line?: string }).line ?? "";
        assert.equal(long.length, 100);
        assert.isTrue(long.endsWith("…"));
      }).pipe(Effect.provide(t.layer));
    },
  );

  it.effect(
    "tells nothing with no report left, and nothing of one stale, malformed, or turned off",
    () => {
      const t = setup();
      t.takesAre("report");
      return Effect.gen(function* () {
        const push = yield* t.service;
        assert.equal(yield* push.register(PHONE, registration(), true), "ok");
        assert.deepEqual(yield* push.tell([], []), { sent: 0, failed: 0 });
        yield* push.tell(
          [],
          [
            notice({ at: NOW - 61 * 60_000 }),
            notice({ bot: "Not A Bot" }),
            { key: `${OwnPush.REPORTS}brief`, value: { run: "r", thread: "t" } },
            { key: "bots/brief", value: notice().value },
          ],
        );
        assert.deepEqual(t.sent, []);
        // Completion alerts off on the phone: no report, though questions still come.
        assert.equal(
          yield* push.register(
            PHONE,
            registration({
              preferences: { ...registration().preferences, notifyOnCompletion: false },
            }),
            true,
          ),
          "ok",
        );
        yield* push.tell([question()], [notice({ run: "run-brief-3" })]);
        assert.deepEqual(
          t.sent.map((sent) => sent.kind),
          ["question"],
        );
      }).pipe(Effect.provide(t.layer));
    },
  );

  it.effect("a program from before reports still gets the questions, and no report", () => {
    const t = setup();
    return Effect.gen(function* () {
      const push = yield* t.service;
      assert.equal(yield* push.register(PHONE, registration(), false), "ok");
      assert.deepEqual(yield* push.tell([question()], [notice()]), { sent: 1, failed: 1 });
      assert.deepEqual(
        t.sent.map((sent) => sent.kind),
        ["question"],
      );
      // Installed again, now with reports: the one held goes on its next try.
      t.takesAre("report");
      yield* TestClock.adjust("5 minutes");
      yield* push.tell([]);
      assert.deepEqual(
        t.sent.map((sent) => sent.kind),
        ["question", "report"],
      );
    }).pipe(Effect.provide(t.layer));
  });
});

describe("own push, as the server runs it", () => {
  it.live("follows the questions as they are asked, to the zone's push socket", () =>
    Effect.gen(function* () {
      const folder = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "own-push-"));
      const socket = NodePath.join(folder, "push.sock");
      const lines: Array<Record<string, unknown>> = [];
      const { promise: two, resolve } = Promise.withResolvers<void>();
      const program = NodeNet.createServer((connection) => {
        connection.setEncoding("utf8");
        connection.on("error", () => {});
        connection.once("data", (line: string) => {
          const asked = JSON.parse(line) as Record<string, unknown>;
          if (asked.kind === "takes")
            return connection.end('{"ok":true,"takes":{"question":true}}\n');
          lines.push(asked);
          if (lines.length === 2) resolve();
          connection.end('{"ok":true}\n');
        });
      }).listen(socket);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          program.close();
          NodeFS.rmSync(folder, { recursive: true });
        }),
      );
      const kept = {
        devices: [{ sessionId: PHONE, registration: registration(), titles: false }],
        told: {},
      };
      const secrets = new Map<string, Uint8Array>([
        ["own-push", new TextEncoder().encode(JSON.stringify(kept))],
      ]);
      const layer = OwnPush.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.mock(ServerSecretStore.ServerSecretStore)({
              get: (name) => Effect.succeed(Option.fromNullishOr(secrets.get(name))),
              set: (name, value) => Effect.sync(() => void secrets.set(name, value)),
            }),
            Layer.mock(EnvironmentAuth.EnvironmentAuth)({
              listSessions: () => Effect.succeed([listed(PHONE)]),
            }),
            Layer.mock(ServerEnvironment.ServerEnvironment)({
              getEnvironmentId: Effect.succeed(EnvironmentId.make("env")),
            }),
            Layer.mock(Workflows.Workflows)({
              watch: Stream.concat(Stream.fromIterable(UPDATES), Stream.never),
              questions: Effect.succeed([]),
            }),
          ),
        ),
      );
      yield* Effect.gen(function* () {
        yield* OwnPush.OwnPush;
        yield* Effect.promise(() => two);
      }).pipe(
        Effect.provide(layer),
        Effect.provideService(HostProcess.Environment, { T3CODE_PUSH_SOCKET: socket }),
      );
      assert.deepEqual(
        lines.map(({ kind, run, environment, title }) => ({ kind, run, environment, title })),
        [
          { kind: "question", run: RUN, environment: "env", title: undefined },
          { kind: "question", run: RUN, environment: "env", title: undefined },
        ],
      );
    }).pipe(Effect.scoped),
  );

  it.live(
    "reads the bots' reports from the store with the questions, and sends each to the socket",
    () =>
      Effect.gen(function* () {
        const folder = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "own-push-"));
        const socket = NodePath.join(folder, "push.sock");
        const lines: Array<Record<string, unknown>> = [];
        const { promise: reported, resolve } = Promise.withResolvers<void>();
        const program = NodeNet.createServer((connection) => {
          connection.setEncoding("utf8");
          connection.on("error", () => {});
          connection.once("data", (line: string) => {
            const asked = JSON.parse(line) as Record<string, unknown>;
            if (asked.kind === "takes")
              return connection.end('{"ok":true,"takes":{"question":true,"report":true}}\n');
            lines.push(asked);
            if (asked.kind === "report") resolve();
            connection.end('{"ok":true}\n');
          });
        }).listen(socket);
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            program.close();
            NodeFS.rmSync(folder, { recursive: true });
          }),
        );
        const kept = {
          devices: [{ sessionId: PHONE, registration: registration(), titles: true }],
          told: {},
        };
        const secrets = new Map<string, Uint8Array>([
          ["own-push", new TextEncoder().encode(JSON.stringify(kept))],
        ]);
        const asked: Array<string> = [];
        const postedAt = yield* Clock.currentTimeMillis;
        const layer = OwnPush.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.mock(ServerSecretStore.ServerSecretStore)({
                get: (name) => Effect.succeed(Option.fromNullishOr(secrets.get(name))),
                set: (name, value) => Effect.sync(() => void secrets.set(name, value)),
              }),
              Layer.mock(EnvironmentAuth.EnvironmentAuth)({
                listSessions: () => Effect.succeed([listed(PHONE)]),
              }),
              Layer.mock(ServerEnvironment.ServerEnvironment)({
                getEnvironmentId: Effect.succeed(EnvironmentId.make("env")),
              }),
              Layer.mock(Workflows.Workflows)({
                watch: Stream.concat(Stream.fromIterable(UPDATES.slice(0, 1)), Stream.never),
                questions: Effect.succeed([]),
                stored: (prefix) =>
                  Effect.sync(() => {
                    asked.push(prefix);
                    return [notice({ at: postedAt })];
                  }),
              }),
            ),
          ),
        );
        yield* Effect.gen(function* () {
          yield* OwnPush.OwnPush;
          yield* Effect.promise(() => reported);
        }).pipe(
          Effect.provide(layer),
          Effect.provideService(HostProcess.Environment, { T3CODE_PUSH_SOCKET: socket }),
        );
        assert.deepEqual(asked.slice(0, 1), [OwnPush.REPORTS]);
        const report = lines.find((line) => line.kind === "report");
        assert.deepEqual(
          { ...report, token: undefined, collapse: undefined },
          {
            kind: "report",
            token: undefined,
            host: "production",
            environment: "env",
            thread: "room-thread",
            bot: "brief",
            line: "2 pull requests wait on your review",
            collapse: undefined,
          },
        );
      }).pipe(Effect.scoped),
  );

  it.effect("tells a question a failed read kept back on the next minute's pass, once", () => {
    const t = setup();
    const workflows = Layer.mock(Workflows.Workflows)({
      watch: Stream.concat(Stream.fromIterable(UPDATES.slice(0, 1)), Stream.never),
      questions: Effect.succeed([CHECKS]),
    });
    return Effect.gen(function* () {
      const first = yield* t.service;
      assert.equal(yield* first.register(PHONE, registration(), false), "ok");
      // A restart that couldn't read the phones when the open questions first came.
      t.failing.read = true;
      const push = yield* t.service;
      const following = yield* OwnPush.asked(yield* Workflows.Workflows).pipe(
        Stream.runForEach((questions) => push.tell(questions)),
        Effect.forkChild,
      );
      yield* TestClock.adjust("1 second");
      assert.deepEqual(t.sent, []);
      t.failing.read = false;
      yield* TestClock.adjust("1 minute");
      yield* TestClock.adjust("1 minute");
      yield* push.tell([]);
      yield* Fiber.interrupt(following);
      assert.deepEqual(
        t.sent.map((sent) => sent.token),
        [TOKEN],
      );
    }).pipe(Effect.provide(Layer.merge(t.layer, workflows)));
  });
});

describe("own push's routes", () => {
  it("lets a paired session that reads threads register its phone, and nobody else", async () => {
    const calls: Array<ReadonlyArray<unknown>> = [];
    let configured = true;
    let said: "ok" | "refused" | "unavailable" = "ok";
    const push = OwnPush.OwnPush.of({
      configured: Effect.sync(() => configured),
      register: (sessionId, device, titles) =>
        Effect.sync(() => {
          calls.push(["register", sessionId, device.deviceId, titles]);
          return said;
        }),
      unregister: (sessionId, deviceId) =>
        Effect.sync(() => {
          calls.push(["unregister", sessionId, deviceId]);
          return said === "unavailable" ? said : ("ok" as const);
        }),
      tell: () => Effect.succeed({ sent: 0, failed: 0 }),
    });
    const session = (sessionId: AuthSessionId, scopes: ReadonlyArray<string>) =>
      Effect.succeed({ sessionId, scopes } as unknown as EnvironmentAuth.AuthenticatedSession);
    const layerApp = OwnPush.routeLayer.pipe(
      Layer.provide(Layer.succeed(OwnPush.OwnPush, push)),
      Layer.provide(
        Layer.mock(EnvironmentAuth.EnvironmentAuth)({
          authenticateHttpRequest: (request) =>
            request.headers.authorization === "Bearer phone"
              ? session(PHONE, [AuthOrchestrationReadScope])
              : request.headers.authorization === "Bearer guest"
                ? session(OTHER, [])
                : Effect.fail(new EnvironmentAuth.ServerAuthMissingCredentialError()),
        }),
      ),
    );
    const { handler, dispose } = HttpRouter.toWebHandler(layerApp, { disableLogger: true });
    const ask = async (method: string, path: string, who: string, body?: unknown) =>
      (
        await handler(
          new Request(`https://server.example${path}`, {
            method,
            headers: { authorization: `Bearer ${who}`, "content-type": "application/json" },
            ...(body === undefined
              ? {}
              : { body: typeof body === "string" ? body : JSON.stringify(body) }),
          }),
        )
      ).status;
    try {
      assert.equal(await ask("POST", "/api/push/devices", "nobody", registration()), 401);
      assert.equal(await ask("POST", "/api/push/devices", "guest", registration()), 403);
      assert.equal(await ask("POST", "/api/push/devices", "phone", "nonsense"), 400);
      assert.equal(await ask("POST", "/api/push/devices", "phone", registration()), 200);
      assert.equal(
        await ask("POST", "/api/push/devices", "phone", { ...registration(), titles: true }),
        200,
      );
      // Apple sees a title, so only a plain yes is one.
      for (const titles of ["yes", 1, false])
        await ask("POST", "/api/push/devices", "phone", { ...registration(), titles });
      said = "refused";
      assert.equal(await ask("POST", "/api/push/devices", "phone", registration()), 409);
      assert.equal(await ask("DELETE", "/api/push/devices/phone-1", "phone"), 200);
      // Phones that couldn't be read or kept: nothing changed, and the phone asks again later.
      said = "unavailable";
      assert.equal(await ask("POST", "/api/push/devices", "phone", registration()), 503);
      assert.equal(await ask("DELETE", "/api/push/devices/phone-1", "phone"), 503);
      configured = false;
      assert.equal(await ask("POST", "/api/push/devices", "phone", registration()), 404);
      assert.deepEqual(calls, [
        ["register", PHONE, "phone-1", false],
        ["register", PHONE, "phone-1", true],
        ["register", PHONE, "phone-1", false],
        ["register", PHONE, "phone-1", false],
        ["register", PHONE, "phone-1", false],
        ["register", PHONE, "phone-1", false],
        ["unregister", PHONE, "phone-1"],
        ["register", PHONE, "phone-1", false],
        ["unregister", PHONE, "phone-1"],
      ]);
    } finally {
      await dispose();
    }
  });
});
