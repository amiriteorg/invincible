/** Settings › Notifications where there is no relay: whether this phone is told, by its own servers, what a workflow asks. */
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Notifications from "expo-notifications";
import { useGT } from "gt-react-native";
import { useSyncExternalStore } from "react";
import { Linking } from "react-native";

import { AppText as Text } from "../components/ui/AppText";
import { ScreenScrollView as ScrollView } from "../components/ui/ScreenScrollView";
import { requestAgentNotificationPermission } from "../features/agent-awareness/notificationPermissions";
import {
  getAgentAwarenessRegistrationStatus,
  refreshAgentAwarenessRegistration,
  subscribeAgentAwarenessRegistrationStatus,
} from "../features/agent-awareness/remoteRegistration";
import { SettingsScreen } from "../features/settings/components/SettingsScreen";
import { SettingsSection } from "../features/settings/components/SettingsSection";
import { SettingsSwitchRow } from "../features/settings/components/SettingsSwitchRow";
import { makePermissionStatusAtom } from "../lib/permissionStatusAtom";
import { runtime } from "../lib/runtime";
import { mobilePreferencesAtom, saveMobilePreferences } from "../state/preferences";
import { useAtomCommand } from "../state/use-atom-command";
import { ownServersBehind, subscribeOwnServersBehind } from "./ownRelay";

type Permission = "checking" | "on" | "off";
const permissionAtom = makePermissionStatusAtom<Permission>({
  label: "mobile:own-push-permission",
  initial: "checking",
  read: async () => {
    const found = await settlePromise(() => Notifications.getPermissionsAsync());
    return found._tag === "Success" && found.value.granted ? "on" : "off";
  },
});

export function OwnPushSettings() {
  const gt = useGT();
  const permission = useAtomValue(permissionAtom);
  const setPermission = useAtomSet(permissionAtom);
  const preferences = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const registration = useSyncExternalStore(
    subscribeAgentAwarenessRegistrationStatus,
    getAgentAwarenessRegistrationStatus,
    () => "unknown" as const,
  );
  const behind = useSyncExternalStore(
    subscribeOwnServersBehind,
    ownServersBehind,
    ownServersBehind,
  );
  // Apple sees a title: off until the owner turns it on.
  const titles =
    AsyncResult.isSuccess(preferences) && preferences.value.notificationTitles === true;

  const turn = async (on: boolean) => {
    // iOS asks once; after that, and to turn them off, they are the system's to change.
    if (!on) return void Linking.openSettings();
    const asked = await runtime.runPromise(
      requestAgentNotificationPermission.pipe(
        Effect.tap((answer) =>
          answer.type === "granted" ? refreshAgentAwarenessRegistration() : Effect.void,
        ),
        Effect.orElseSucceed(() => ({ type: "denied" as const, canAskAgain: true })),
      ),
    );
    setPermission(asked.type === "granted" ? "on" : "off");
    if (asked.type === "denied" && !asked.canAskAgain) void Linking.openSettings();
  };

  return (
    <SettingsScreen title={gt`Notifications`}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        className="flex-1"
        contentContainerClassName="gap-3 px-5 pt-4"
      >
        <SettingsSection>
          <SettingsSwitchRow
            icon="bell.badge"
            label={gt`Notifications`}
            disabled={permission === "checking"}
            value={permission === "on"}
            onValueChange={(on) => void turn(on)}
          />
          <SettingsSwitchRow
            icon="textformat.size"
            label={gt`Question titles`}
            subtitle={gt`Apple sees what a title says`}
            disabled={!AsyncResult.isSuccess(preferences)}
            value={titles}
            onValueChange={(notificationTitles) => void savePreferences({ notificationTitles })}
          />
        </SettingsSection>
        <Text accessibilityLiveRegion="polite" className="px-4 text-sm text-foreground-muted">
          {behind.behind === 1
            ? gt`1 of ${{ servers: behind.servers }} servers hasn’t taken these settings yet. It’s asked again when the app opens.`
            : behind.behind > 1
              ? gt`${{ behind: behind.behind }} of ${{ servers: behind.servers }} servers haven’t taken these settings yet. They’re asked again when the app opens.`
              : permission === "on" && registration === "failed"
                ? gt`None of your servers took this phone’s registration. A server sends notifications once its Apple push key is added.`
                : titles
                  ? gt`When a workflow asks you something: checks that failed, or a pull request ready to merge. Sent by your own server, through Apple, with the question’s title.`
                  : gt`When a workflow asks you something: checks that failed, or a pull request ready to merge. Sent by your own server, through Apple, without the question’s title.`}
        </Text>
      </ScrollView>
    </SettingsScreen>
  );
}
