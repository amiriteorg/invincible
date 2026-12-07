/**
 * Turns upstream's notification registration on for a phone with no relay: it is registered with each server it is
 * connected to (ownRelay.ts), again when those or its titles' switch change and once a day (upstream skips a registration it
 * has already made).
 */
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { Platform } from "react-native";

import { setAgentAwarenessRelayTokenProvider } from "../features/agent-awareness/remoteRegistration";
import { appAtomRegistry } from "../state/atom-registry";
import { mobilePreferencesAtom } from "../state/preferences";
import { environmentSession } from "../state/session";
import { savedConnectionsByIdAtom } from "../state/use-remote-environment-registry";
import { setOwnServers, type OwnServer } from "./ownRelay";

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

export function installOwnPush(): () => void {
  // The servers' push sender speaks to Apple alone, and they turn any other phone away.
  if (Platform.OS !== "ios") return () => {};
  setOwnServers(connected, () => titles() === true);
  let current = "";
  const follow = () => {
    const titled = titles();
    if (titled === null) return;
    const servers = connected();
    const day = new Date(Date.now()).toISOString().slice(0, 10);
    const identity =
      servers.length === 0
        ? ""
        : `own ${day} ${titled ? "" : "untitled "}${servers
            .map((server) => server.environmentId)
            .sort()
            .join(" ")}`;
    if (identity === current) return;
    current = identity;
    // A phone that has lost its servers for now keeps what it registered; it says so again when they are back.
    if (identity !== "") setAgentAwarenessRelayTokenProvider(async () => "own", identity);
  };
  const unsubscribe = [
    appAtomRegistry.subscribe(savedConnectionsByIdAtom, follow, { immediate: true }),
    appAtomRegistry.subscribe(mobilePreferencesAtom, follow),
  ];
  return () => {
    for (const stop of unsubscribe) stop();
    setOwnServers(() => []);
  };
}
