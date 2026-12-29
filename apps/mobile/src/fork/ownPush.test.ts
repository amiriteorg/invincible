import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vite-plus/test";

const told = vi.hoisted(() => ({
  os: "ios",
  extra: undefined as unknown,
  token: "one-token" as string | null,
  cleared: 0,
  clearing: undefined as Promise<void> | undefined,
  preferences: undefined as unknown,
  identities: [] as Array<string | undefined>,
  titles: undefined as undefined | (() => boolean),
  follow: new Map<unknown, () => void>(),
  foreground: undefined as undefined | ((state: string) => void),
  behind: { behind: 0, servers: 1 },
  refreshed: 0,
}));
vi.mock("../state/atom-registry", () => ({
  appAtomRegistry: {
    get: (atom: string) =>
      atom === "preferences"
        ? told.preferences
        : atom === "connections"
          ? { one: { environmentId: "one", relayManaged: false } }
          : told.token === null
            ? Option.none()
            : Option.some({
                httpBaseUrl: "https://one.example.test",
                httpAuthorization: { _tag: "Bearer", token: told.token },
              }),
    subscribe: (atom: string, follow: () => void, options?: { immediate?: boolean }) => {
      told.follow.set(atom, follow);
      if (options?.immediate) follow();
      return () => told.follow.delete(atom);
    },
  },
}));
vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return told.os;
    },
  },
  AppState: {
    addEventListener: (_event: string, listener: (state: string) => void) => {
      told.foreground = listener;
      return { remove: () => (told.foreground = undefined) };
    },
  },
}));
vi.mock("../state/session", () => ({
  environmentSession: { preparedConnectionValueAtom: () => "prepared" },
}));
vi.mock("../state/use-remote-environment-registry", () => ({
  savedConnectionsByIdAtom: "connections",
}));
vi.mock("../state/preferences", () => ({ mobilePreferencesAtom: "preferences" }));
vi.mock("expo-constants", () => ({
  default: {
    get expoConfig() {
      return { extra: told.extra };
    },
  },
}));
vi.mock("../persistence/imperative", () => ({
  clearAgentAwarenessRegistrationRecord: () => {
    told.cleared++;
    told.clearing = Promise.resolve();
    return told.clearing;
  },
}));
vi.mock("../features/agent-awareness/remoteRegistration", () => ({
  setAgentAwarenessRelayTokenProvider: (_provider: unknown, identity?: string) =>
    told.identities.push(identity),
  refreshAgentAwarenessRegistration: () => "refresh",
}));
vi.mock("../lib/runtime", () => ({
  runtime: {
    runPromise: (effect: unknown) => {
      if (effect === "refresh") told.refreshed++;
      return Promise.resolve();
    },
  },
}));
vi.mock("./ownRelay", () => ({
  setOwnServers: (_read: unknown, titles?: () => boolean) => {
    told.titles = titles;
  },
  ownServersBehind: () => told.behind,
}));

const { installOwnPush, ownPushHere } = await import("./ownPush");
const set = (preferences: object | null) => {
  told.preferences =
    preferences === null ? AsyncResult.initial() : AsyncResult.success(preferences);
  told.follow.get("preferences")?.();
};
beforeEach(() => {
  told.os = "ios";
  told.extra = undefined;
  told.token = "one-token";
  told.cleared = 0;
  told.clearing = undefined;
  told.identities.length = 0;
  told.titles = undefined;
  told.behind = { behind: 0, servers: 1 };
  told.refreshed = 0;
  set(null);
});
afterEach(() => {
  vi.useRealTimers();
});

it("registers once the settings are read, and again when the titles' switch changes", () => {
  const stop = installOwnPush();
  expect(told.identities).toEqual([]);
  expect(told.titles?.()).toBe(false);

  // Apple sees a title: none until the owner turns them on.
  set({});
  expect(told.identities).toHaveLength(1);
  expect(told.identities[0]).toContain("untitled");
  expect(told.titles?.()).toBe(false);
  set({ liveActivitiesEnabled: false });
  expect(told.identities).toHaveLength(1);

  set({ notificationTitles: true });
  expect(told.titles?.()).toBe(true);
  set({ notificationTitles: false });
  expect(told.titles?.()).toBe(false);
  expect(told.identities).toHaveLength(3);
  expect(new Set(told.identities).size).toBe(2);
  expect(told.identities[1]).not.toContain("untitled");

  stop();
  expect(told.follow.size).toBe(0);
  expect(told.foreground).toBeUndefined();
});

it("registers again on the first time the app opens on a new day", () => {
  vi.setSystemTime(new Date("2026-12-07T22:00:00Z"));
  onTestFinished(installOwnPush());
  set({});
  expect(told.identities).toHaveLength(1);
  told.foreground?.("active");
  expect(told.identities).toHaveLength(1);
  vi.setSystemTime(new Date("2026-12-08T07:00:00Z"));
  told.foreground?.("background");
  expect(told.identities).toHaveLength(1);
  told.foreground?.("active");
  expect(told.identities).toHaveLength(2);
  expect(told.identities[1]).toContain("2026-12-08");
});

it("asks a server again, past upstream's record, when its session there is new", async () => {
  onTestFinished(installOwnPush());
  set({});
  expect(told.identities).toHaveLength(1);
  // The same server paired again the same day: its new session doesn't hold this phone yet.
  told.token = "one-token-again";
  told.follow.get("connections")?.();
  await told.clearing;
  expect(told.cleared).toBe(1);
  expect(told.refreshed).toBe(1);
  // The identity stays, and holds no session's credential.
  expect(told.identities).toHaveLength(1);
  expect(told.identities.join(" ")).not.toContain("one-token");
  told.follow.get("connections")?.();
  expect(told.cleared).toBe(1);
  // The only server gone for a while, then back with the same session: upstream is told the same identity again, which
  // retries a registration that hasn't succeeded, and nothing more is asked...
  told.token = null;
  told.follow.get("connections")?.();
  told.token = "one-token-again";
  told.follow.get("connections")?.();
  expect(told.identities).toHaveLength(2);
  expect(told.cleared).toBe(1);
  // ...but back with a new one, paired again the same day, the servers are asked again.
  told.token = null;
  told.follow.get("connections")?.();
  told.token = "one-token-third";
  told.follow.get("connections")?.();
  await told.clearing;
  expect(told.cleared).toBe(2);
  expect(told.refreshed).toBe(2);
  expect(new Set(told.identities).size).toBe(1);
});

it("asks again, while a server hasn't taken the settings, each time they are looked at", () => {
  onTestFinished(installOwnPush());
  set({});
  expect(told.refreshed).toBe(0);
  told.behind = { behind: 1, servers: 2 };
  set({ liveActivitiesEnabled: false });
  expect(told.identities).toHaveLength(1);
  expect(told.refreshed).toBe(1);
  told.behind = { behind: 0, servers: 2 };
  set({ liveActivitiesEnabled: true });
  expect(told.refreshed).toBe(1);
});

it("registers no phone but an iPhone with no relay: the servers send to Apple alone", () => {
  told.os = "android";
  const stop = installOwnPush();
  set({ notificationTitles: true });
  expect(told.identities).toEqual([]);
  expect(told.titles).toBeUndefined();
  expect(told.follow.size).toBe(0);
  stop();
  // Where a relay is set, upstream's own registration is left as it is.
  told.os = "ios";
  told.extra = {
    relay: { url: "https://relay.example.test" },
    clerk: { publishableKey: "pk_test", jwtTemplate: "relay" },
  };
  const relayed = installOwnPush();
  set({ notificationTitles: true });
  expect(told.identities).toEqual([]);
  expect(told.follow.size).toBe(0);
  relayed();
  // A relay's address is enough, whatever else the build lacks.
  told.extra = { relay: { url: "https://relay.example.test" } };
  expect(ownPushHere()).toBe(false);
  const relayOnly = installOwnPush();
  set({ notificationTitles: true });
  expect(told.identities).toEqual([]);
  relayOnly();
});
