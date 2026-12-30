/* oxlint-disable t3code/no-untranslated-copy -- the fork's Bots UI stays English until its words join the catalogs (FORK.md) */
import {
  BOT_SENDS,
  botHeldBack,
  botsOverviewUnsupported,
  botsToGive,
  botTitle,
} from "@t3tools/client-runtime/bot-sides";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { BOT_NOTE_MAX_CHARS, type BotItemRef } from "@t3tools/contracts/bots";
import { StackActions, type StaticScreenProps, useNavigation } from "@react-navigation/native";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useState } from "react";
import { View } from "react-native";

import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { EmptyState } from "../../components/ui/EmptyState";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListSection } from "../../components/ui/ListSection";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { uuidv4 } from "../../lib/uuid";
import { useProjects } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { BotAvatar } from "./BotAvatar";

export type GiveToBotParams = {
  readonly environmentId: string;
  readonly item: BotItemRef;
  /** The item as its page names it: "acme/web#12". */
  readonly label: string;
};

/** Gives an issue or pull request to one of its project's bots, as web's dialog does (GiveToBotDialog.tsx). */
export function GiveToBotSheet({ route }: StaticScreenProps<GiveToBotParams>) {
  const { item, label } = route.params;
  const environmentId = EnvironmentId.make(route.params.environmentId);
  const navigation = useNavigation();
  const overview = useEnvironmentQuery(
    serverEnvironment.botsOverview({ environmentId, input: {} }),
  );
  const project = useProjects().find(
    (known) => known.environmentId === environmentId && known.id === item.projectId,
  );
  const give = useAtomCommand(serverEnvironment.giveToBot, { reportFailure: false });
  const [chosen, setChosen] = useState<string | null>(null);
  const [note, setNote] = useState("");
  // One task a press: a press again after a lost answer is the same one, until what is given changes.
  const [press, setPress] = useState(uuidv4);
  const [giving, setGiving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toGive =
    overview.data !== null
      ? botsToGive(overview.data, item.projectId)
      : overview.error !== null && botsOverviewUnsupported(overview.error)
        ? ({ state: "outdated" } as const)
        : null;
  const bots = toGive?.state === "ready" ? toGive.bots : [];
  const free = bots.filter((candidate) => botHeldBack(candidate) === null);
  const bot = free.find(({ name }) => name === chosen) ?? free[0];

  const submit = async () => {
    if (giving || bot === undefined) return;
    setGiving(true);
    setError(null);
    const added = note.trim();
    const result = await give({
      environmentId,
      input: {
        name: bot.name,
        item,
        ...(added === "" ? {} : { note: added }),
        idempotencyKey: press,
      },
    });
    setGiving(false);
    if (AsyncResult.isFailure(result)) {
      const failure = squashAtomCommandFailure(result);
      setError(failure instanceof Error ? failure.message : String(failure));
      return;
    }
    // Closed while it was given, the sheet is gone, and its place is the page it was opened from.
    if (navigation.isFocused())
      navigation.dispatch(
        StackActions.replace("WorkflowRun", { environmentId, runId: result.value.runId }),
      );
  };

  return (
    <View className="flex-1 bg-screen">
      <AppBar
        title="Give to a bot"
        onClose={() => {
          if (navigation.canGoBack()) navigation.goBack();
        }}
        closeAccessibilityLabel="Cancel"
        actions={
          toGive?.state === "ready"
            ? [
                {
                  accessibilityLabel: bot === undefined ? "Give" : `Give to ${botTitle(bot.name)}`,
                  icon: "checkmark",
                  loading: giving,
                  disabled: bot === undefined,
                  onPress: () => void submit(),
                },
              ]
            : []
        }
      />
      <ScreenScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-4 px-5 pt-2 pb-8"
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        automaticallyAdjustKeyboardInsets
        scrollToOverflowEnabled
      >
        {toGive === null ? (
          overview.error === null ? (
            <EmptyState variant="plain" title="Loading bots…" detail="One moment." />
          ) : (
            <EmptyState
              variant="plain"
              title="Could not load the bots"
              detail={overview.error}
              actionLabel="Try again"
              onAction={() => overview.refresh()}
            />
          )
        ) : toGive.state === "outdated" ? (
          <EmptyState
            variant="plain"
            title="Update this server first"
            detail="It is an older version, which can't give bots work from here yet."
          />
        ) : toGive.state !== "ready" ? (
          <EmptyState
            variant="plain"
            title={
              toGive.state === "off"
                ? "Bots are off on this server"
                : `${project?.title ?? "This project"} has no bots yet`
            }
            detail={
              toGive.state === "off"
                ? "Turn them on from the project's bots."
                : "Add one, then give it this."
            }
            {...(project === undefined
              ? {}
              : {
                  actionLabel: "Open the project's bots",
                  onAction: () =>
                    navigation.dispatch(
                      StackActions.replace("Bots", {
                        environmentId,
                        project: project.workspaceRoot,
                      }),
                    ),
                })}
          />
        ) : (
          <>
            <Text className="text-sm text-foreground-muted">
              {`The bot reads ${label} and does what its instructions say, in a checkout of its own.`}
            </Text>
            {error === null ? null : (
              <Text accessibilityRole="alert" className="text-sm text-danger-foreground">
                {error}
              </Text>
            )}
            <ListSection>
              {bots.map(({ name, about, deliver, paused, dayReached }, index) => {
                const heldBack = botHeldBack({ paused, dayReached });
                return (
                  <ListChoiceRow
                    key={name}
                    label={botTitle(name)}
                    leading={<BotAvatar name={name} size={28} />}
                    description={
                      heldBack !== null
                        ? heldBack
                        : [deliver === undefined ? null : BOT_SENDS[deliver], about]
                            .filter((line) => line !== null && line !== "")
                            .join("\n")
                    }
                    selected={name === bot?.name}
                    separated={index > 0}
                    disabled={heldBack !== null}
                    onPress={() => {
                      if (name === bot?.name) return;
                      setChosen(name);
                      setPress(uuidv4());
                    }}
                  />
                );
              })}
            </ListSection>
            <View className="gap-1">
              <Text className="font-t3-medium text-sm text-foreground">Anything to add?</Text>
              <TextInput
                accessibilityLabel="Anything to add?"
                className="min-h-[96px] rounded-xl border border-separator bg-grouped-card px-3 py-2 text-base text-foreground"
                placeholder="Optional"
                multiline
                maxLength={BOT_NOTE_MAX_CHARS}
                value={note}
                onChangeText={(text) => {
                  setNote(text);
                  setPress(uuidv4());
                }}
              />
              <Text className="text-xs text-foreground-muted">
                {`The bot follows what you write here. What ${item.kind === "issue" ? "the issue" : "the pull request"} says is only information to it.`}
              </Text>
            </View>
          </>
        )}
      </ScreenScrollView>
    </View>
  );
}
