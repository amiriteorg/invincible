/* oxlint-disable t3code/no-untranslated-copy -- the fork's Bots UI stays English until its words join the catalogs (FORK.md) */
import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BotItemRef } from "@t3tools/contracts/bots";

import type { AppBarMenuItem } from "../../components/ui/AppBar.types";
import { serverEnvironment } from "../../state/server";

/** "Give to a bot" for the actions menu of an issue or pull request; none for a session that can't start tasks. */
export function useGiveToBotMenu(
  environmentId: string,
  item: BotItemRef,
  label: string,
): ReadonlyArray<AppBarMenuItem> {
  const navigation = useNavigation();
  const allowed = useAtomValue(
    serverEnvironment.giveToBot.permissionAtom(EnvironmentId.make(environmentId)),
  );
  return allowed
    ? [
        {
          id: "give-to-bot",
          title: "Give to a bot",
          icon: "person.badge.plus",
          onPress: () => navigation.navigate("GiveToBot", { environmentId, item, label }),
        },
      ]
    : [];
}
