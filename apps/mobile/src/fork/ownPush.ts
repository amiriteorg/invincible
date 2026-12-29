/**
 * Turns upstream's notification registration on for a phone with no relay: it is registered with each server it is
 * connected to (ownRelay.ts), again when those or its titles' switch change, and the first time the app opens on a new
 * day (upstream skips a registration it has already made).
 */
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { AppState, Platform } from "react-native";

import {
  refreshAgentAwarenessRegistration,
  setAgentAwarenessRelayTokenProvider,
} from "../features/agent-awareness/remoteRegistration";
import { resolveCloudPublicConfig } from "../features/cloud/publicConfig";
import { runtime } from "../lib/runtime";
import { clearAgentAwarenessRegistrationRecord } from "../persistence/imperative";
import { appAtomRegistry } from "../state/atom-registry";
import { mobilePreferencesAtom } from "../state/preferences";
import { environmentSession } from "../state/session";
import { savedConnectionsByIdAtom } from "../state/use-remote-environment-registry";
import { ownServersBehind, setOwnServers, type OwnServer } from "./ownRelay";

function connected(): ReadonlyArray<OwnServer> {
  return Object.values(appAtomRegistry.get(savedConnectionsByIdAtom)).flatMap((connection) => {
    if (connection.relayManaged) return [];
    const prepared = Option.getOrNull(
      appAtomRegistry.get(environmentSession.preparedConnectionValueAtom(connection.environmentId)),
    );
    return prepared === null || prepared.httpAuthorization === null
      ? []
      : [
          {
            environmentId: connection.environmentId,
            httpBaseUrl: prepared.httpBaseUrl,
            authorization: prepared.httpAuthorization,
          },
        ];
  });
}

/** Whether Apple may be told a question's title: only where the owner said so; unknown until the settings are read. */
function titles(): boolean | null {
  const preferences = appAtomRegistry.get(mobilePreferencesAtom);
  return AsyncResult.isSuccess(preferences) ? preferences.value.notificationTitles === true : null;
}

/**
 * Whether this phone is told by its own servers: an iPhone, since their sender speaks to Apple alone, in a build with no
 * relay, which every build of the fork is. Where a relay is set, upstream's registration is left as it is.
 */
export function ownPushHere(): boolean {
  return Platform.OS === "ios" && !resolveCloudPublicConfig().relay.url;
}

export function installOwnPush(): () => void {
  if (!ownPushHere()) return () => {};
  setOwnServers(connected, () => titles() === true);
  let current = "";
  // The session each server was last seen with, kept here only: a new one (the phone paired again) doesn't hold this
  // phone yet, so the servers are asked again.
  const sessions = new Map<string, string>();
  // Upstream would match its record of the last registration and send nothing, so that goes first.
  const askAgain = () =>
    void clearAgentAwarenessRegistrationRecord().then(
      () => runtime.runPromise(refreshAgentAwarenessRegistration()),
      () => undefined,
    );
  const update = (retry: boolean) => {
    const titled = titles();
    if (titled === null) return;
    const servers = connected();
    let paired = false;
    for (const { environmentId, authorization } of servers) {
      const session =
        authorization._tag === "Bearer" ? authorization.token : authorization.accessToken;
      paired ||= sessions.has(environmentId) && sessions.get(environmentId) !== session;
      sessions.set(environmentId, session);
    }
    const day = new Date(Date.now()).toISOString().slice(0, 10);
    const identity =
      servers.length === 0
        ? ""
        : `own ${day} ${titled ? "" : "untitled "}${servers
            .map((server) => server.environmentId)
            .sort()
            .join(" ")}`;
    if (identity === current) {
      if (identity === "") return;
      if (paired) askAgain();
      // A server that hasn't taken the settings yet (titles turned off, say) is asked again.
      else if (retry && ownServersBehind().behind > 0)
        void runtime.runPromise(refreshAgentAwarenessRegistration());
      return;
    }
    current = identity;
    // A phone that has lost its servers for now keeps what it registered. When they're back, upstream is told again and
    // retries a registration that hasn't succeeded; one back with a new session (paired again while gone) is asked
    // again, since upstream may already have that identity.
    if (identity === "") return;
    setAgentAwarenessRelayTokenProvider(async () => "own", identity);
    if (paired) askAgain();
  };
  const follow = () => update(true);
  // The identity carries the day, so the first time the app opens on a new day it registers again. Upstream asks the
  // servers again itself each time the app opens.
  const opened = AppState.addEventListener("change", (state) => {
    if (state === "active") update(false);
  });
  const unsubscribe = [
    appAtomRegistry.subscribe(savedConnectionsByIdAtom, follow, { immediate: true }),
    appAtomRegistry.subscribe(mobilePreferencesAtom, follow),
    () => opened.remove(),
  ];
  return () => {
    for (const stop of unsubscribe) stop();
    setOwnServers(() => []);
  };
}
