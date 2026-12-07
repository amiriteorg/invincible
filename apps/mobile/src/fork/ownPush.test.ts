import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { beforeEach, expect, it, vi } from "vite-plus/test";

const told = vi.hoisted(() => ({
  os: "ios",
  preferences: undefined as unknown,
  identities: [] as Array<string | undefined>,
  titles: undefined as undefined | (() => boolean),
  follow: new Map<unknown, () => void>(),
}));
vi.mock("../state/atom-registry", () => ({
  appAtomRegistry: {
    get: (atom: string) =>
      atom === "preferences"
        ? told.preferences
        : atom === "connections"
          ? { one: { environmentId: "one", relayManaged: false } }
          : Option.some({
              httpBaseUrl: "https://one.example.test",
              httpAuthorization: { _tag: "Bearer", token: "one-token" },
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
}));
vi.mock("../state/session", () => ({
  environmentSession: { preparedConnectionValueAtom: () => "prepared" },
}));
vi.mock("../state/use-remote-environment-registry", () => ({
  savedConnectionsByIdAtom: "connections",
}));
vi.mock("../state/preferences", () => ({ mobilePreferencesAtom: "preferences" }));
vi.mock("../features/agent-awareness/remoteRegistration", () => ({
  setAgentAwarenessRelayTokenProvider: (_provider: unknown, identity?: string) =>
    told.identities.push(identity),
}));
vi.mock("./ownRelay", () => ({
  setOwnServers: (_read: unknown, titles?: () => boolean) => {
    told.titles = titles;
  },
}));

const { installOwnPush } = await import("./ownPush");
const set = (preferences: object | null) => {
  told.preferences =
    preferences === null ? AsyncResult.initial() : AsyncResult.success(preferences);
  told.follow.get("preferences")?.();
};
beforeEach(() => {
  told.os = "ios";
  told.identities.length = 0;
  told.titles = undefined;
  set(null);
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
});

it("registers no phone but an iPhone: the servers send to Apple alone", () => {
  told.os = "android";
  const stop = installOwnPush();
  set({ notificationTitles: true });
  expect(told.identities).toEqual([]);
  expect(told.titles).toBeUndefined();
  expect(told.follow.size).toBe(0);
  stop();
});
