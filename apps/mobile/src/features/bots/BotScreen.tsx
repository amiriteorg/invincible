/* oxlint-disable t3code/no-untranslated-copy -- the fork's Bots UI stays English until its words join the catalogs (FORK.md) */
import { useAtomValue } from "@effect/atom-react";
import { botHeldBack, botTitle } from "@t3tools/client-runtime/bot-sides";
import {
  botAgentLabel,
  botFacts,
  botTodaySummary,
  botsUnsupportedByServer,
  botTaskRow,
  formatBotSpend,
} from "@t3tools/client-runtime/bots";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { workflowRunState } from "@t3tools/client-runtime/workflows";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { WorkflowQuestion, WorkflowRun } from "@t3tools/contracts/workflow";
import {
  StackActions,
  useIsFocused,
  useNavigation,
  type StaticScreenProps,
} from "@react-navigation/native";
import { useMessages } from "gt-react-native";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useState } from "react";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { RelativeTime } from "../../components/RelativeTime";
import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { ListSection } from "../../components/ui/ListSection";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { cn } from "../../lib/cn";
import { useEnvironmentPresentation } from "../../state/presentation";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { WORKFLOW_TONE_CLASS } from "../workflows/WorkflowsScreen";
import { BotAsks } from "./BotAsks";
import { BotAvatar } from "./BotAvatar";
import { BotRoutines } from "./BotRoutines";
import { useOpenBotChat } from "./BotsHome";
import { BotsWithoutProject } from "./BotsScreen";
import { botsRouteProject } from "./botsScreenModel";

export type BotParams = {
  readonly environmentId: string;
  /** Absent when a link to it leaves out `?project=`. */
  readonly project?: string;
  readonly name: string;
};

const INSTRUCTION_LINES = 6;

function TaskRow(props: {
  readonly bot: string;
  readonly run: WorkflowRun;
  readonly questions: ReadonlyArray<WorkflowQuestion>;
  readonly separated: boolean;
  readonly onOpen: () => void;
}) {
  const { run, questions } = props;
  const m = useMessages();
  const { title, said, cost, sentPr } = botTaskRow(run, props.bot);
  const { word, tone } = workflowRunState({ run, questions, children: [] }, m);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${title}, ${word}`}
      className={cn(
        "gap-1 px-4 py-3 active:bg-subtle",
        props.separated && "border-t border-border-subtle",
      )}
      onPress={props.onOpen}
    >
      <View className="flex-row items-baseline gap-3">
        <Text className="min-w-0 flex-1 font-t3-medium text-base text-foreground" numberOfLines={1}>
          {title}
        </Text>
        <Text className={cn("font-t3-medium text-xs", WORKFLOW_TONE_CLASS[tone])}>{word}</Text>
      </View>
      {said === null ? null : (
        <Text className="text-sm text-foreground-muted" numberOfLines={2}>
          {said}
        </Text>
      )}
      <View className="flex-row flex-wrap gap-x-3">
        <Text className="text-xs text-foreground-muted">
          <RelativeTime timestamp={run.startedAt} />
        </Text>
        {cost === null ? null : <Text className="text-xs text-foreground-muted">{cost}</Text>}
        {sentPr ? (
          <Text className="text-xs text-foreground-muted">Opened a pull request</Text>
        ) : null}
      </View>
    </Pressable>
  );
}

function Tasks(props: {
  readonly environmentId: EnvironmentId;
  readonly project: string;
  readonly name: string;
}) {
  const { environmentId, project, name } = props;
  const navigation = useNavigation();
  const { data, error } = useEnvironmentQuery(
    serverEnvironment.botHistory({ environmentId, input: { project, name } }),
  );
  const live = useEnvironmentQuery(serverEnvironment.workflowsLive({ environmentId, input: {} }));
  const note =
    data === null
      ? error === null
        ? "Loading its tasks…"
        : botsUnsupportedByServer(error)
          ? "Update this server to see its tasks here."
          : error
      : data.tasks.length === 0
        ? `None yet. Write @${name} in the project's room, or give it an issue or a pull request from its page.`
        : null;
  return (
    <ListSection
      title="Tasks"
      trailing={
        data === null || data.month.tasks === 0 ? undefined : (
          <Text className="px-2 text-xs text-foreground-muted">
            {`${formatBotSpend(data.month)} in the last 30 days`}
          </Text>
        )
      }
      footer={data?.more === true ? "Older tasks are under Runs." : undefined}
    >
      {note !== null ? (
        <Text className="px-4 py-3 text-sm text-foreground-muted">{note}</Text>
      ) : (
        data?.tasks.map((run, index) => (
          <TaskRow
            key={run.runId}
            bot={name}
            run={run}
            questions={(live.data?.questions ?? []).filter(({ runId }) => runId === run.runId)}
            separated={index > 0}
            onOpen={() =>
              navigation.dispatch(
                StackActions.push("WorkflowRun", { environmentId, runId: run.runId }),
              )
            }
          />
        ))
      )}
    </ListSection>
  );
}

function Instructions(props: { readonly text: string }) {
  const [whole, setWhole] = useState(false);
  const [long, setLong] = useState(false);
  return (
    <ListSection title="What it's told">
      <View className="gap-1 px-4 py-3">
        <Text
          className="text-base leading-normal text-foreground"
          numberOfLines={long && !whole ? INSTRUCTION_LINES : undefined}
          onTextLayout={({ nativeEvent }) => {
            if (nativeEvent.lines.length > INSTRUCTION_LINES) setLong(true);
          }}
        >
          {props.text}
        </Text>
        {long ? (
          <Pressable
            accessibilityRole="button"
            hitSlop={12}
            className="self-start pt-1 active:opacity-60"
            onPress={() => setWhole((shown) => !shown)}
          >
            <Text className="text-sm text-primary-text">{whole ? "Show less" : "Show all"}</Text>
          </Pressable>
        ) : null}
      </View>
    </ListSection>
  );
}

/** One bot: what it is told, what it may do, and what it has done, as web's page has it (BotPage.tsx). */
export function BotScreen({ route }: StaticScreenProps<BotParams>) {
  const project = botsRouteProject(route.params.project);
  if (project === null) return <BotsWithoutProject />;
  return <BotPage {...route.params} project={project} />;
}

function BotPage(props: BotParams & { readonly project: string }) {
  const { project, name } = props;
  const environmentId = EnvironmentId.make(props.environmentId);
  const navigation = useNavigation();
  const focused = useIsFocused();
  const insets = useSafeAreaInsets();
  const list = useEnvironmentQuery(
    serverEnvironment.botsList({ environmentId, input: { project } }),
  );
  const providers = useAtomValue(serverEnvironment.configValueAtom(environmentId))?.providers;
  const canOperate = useAtomValue(serverEnvironment.setBot.permissionAtom(environmentId));
  const environment = useEnvironmentPresentation(environmentId).presentation;
  const pauseBot = useAtomCommand(serverEnvironment.pauseBot, { reportFailure: false });
  const chat = useOpenBotChat();
  const [pausing, setPausing] = useState(false);
  const { data } = list;
  const item = data?.bots.find((bot) => bot.name === name);
  const connected = environment?.connection.phase === "connected";
  const disabled = !canOperate || !connected;

  const pause = (paused: boolean) => {
    setPausing(true);
    void pauseBot({ environmentId, input: { project, name, paused } }).then((result) => {
      setPausing(false);
      if (!AsyncResult.isFailure(result)) return;
      const failure = squashAtomCommandFailure(result);
      Dialog.alert(
        paused ? "Could not pause it" : "Could not resume it",
        failure instanceof Error ? failure.message : String(failure),
      );
    });
  };

  const body = (() => {
    if (data === null) {
      return !connected ? (
        <EmptyState
          variant="plain"
          title={`Not connected to ${environment?.entry.target.label ?? "this server"}`}
          detail="This bot will show here when it reconnects."
        />
      ) : list.error === null ? (
        <EmptyState variant="plain" title="Loading the bot…" detail="One moment." />
      ) : (
        <EmptyState
          variant="plain"
          title="Could not load the bot"
          detail={list.error}
          actionLabel="Try again"
          onAction={() => list.refresh()}
        />
      );
    }
    if (item === undefined) {
      return (
        <EmptyState
          variant="plain"
          title={`No bot @${name} in this project`}
          detail="It was deleted, or this link is to another server."
          actionLabel="See the project's bots"
          onAction={() =>
            navigation.dispatch(StackActions.popTo("Bots", { environmentId, project }))
          }
        />
      );
    }
    const { record } = item;
    const personal = data.personal === true;
    const paused = item.pausedAt !== undefined;
    const heldBack = botHeldBack({ paused, dayReached: item.dayReached !== null });
    return (
      <>
        <View className="flex-row items-center gap-3 px-1">
          <BotAvatar name={name} size={56} />
          <View className="min-w-0 flex-1 gap-0.5">
            <Text className="font-t3-bold text-lg text-foreground">{`@${name}`}</Text>
            {record === null ? null : (
              <Text className="text-sm text-foreground-muted">
                {botAgentLabel(record, providers ?? [])}
              </Text>
            )}
            {heldBack === null ? null : (
              <Text className="text-sm text-warning-foreground">
                {paused ? "Paused. It takes no new task." : `${heldBack}.`}
              </Text>
            )}
          </View>
        </View>
        <View className="flex-row flex-wrap gap-2">
          {record === null ? null : (
            <>
              <Button
                tone="primary"
                label="Chat"
                accessibilityLabel={`Chat with @${name}`}
                disabled={disabled}
                loading={chat.opening !== null}
                onPress={() => void chat.open({ environmentId, project, name, chatThreadId: null })}
              />
              {data.pauses === true ? (
                <Button
                  label={paused ? "Resume" : "Pause"}
                  accessibilityLabel={`${paused ? "Resume" : "Pause"} @${name}`}
                  disabled={disabled}
                  loading={pausing}
                  onPress={() => pause(!paused)}
                />
              ) : null}
            </>
          )}
          <Button
            label="Edit"
            accessibilityLabel={`Edit @${name}`}
            disabled={disabled}
            onPress={() =>
              navigation.dispatch(StackActions.push("BotForm", { environmentId, project, name }))
            }
          />
        </View>
        <BotAsks environmentId={environmentId} bots={[item]} />
        {record === null ? (
          <Text className="px-1 text-sm text-danger-foreground">{item.problems.join(" ")}</Text>
        ) : item.labelProblem === undefined ? null : (
          <Text className="px-1 text-sm text-danger-foreground">{item.labelProblem}</Text>
        )}
        {record === null ? null : (
          <>
            <Instructions text={record.instructions} />
            {data.routines === true ? (
              <BotRoutines
                environmentId={environmentId}
                project={project}
                name={name}
                personal={personal}
                connected={connected}
              />
            ) : null}
            <Settings
              facts={[
                ...botFacts(record, { personal }),
                ...(personal && data.countsChats !== true
                  ? []
                  : [
                      {
                        label: "Today",
                        value: botTodaySummary(item, { dayUsd: record.budget.dayUsd, personal }),
                      },
                    ]),
              ]}
            />
          </>
        )}
        {record === null || personal || !data.workflowsEnabled ? null : (
          <Tasks environmentId={environmentId} project={project} name={name} />
        )}
      </>
    );
  })();

  return (
    <View className="flex-1 bg-screen">
      <AppBar
        title={botTitle(name)}
        onBack={() => {
          if (navigation.canGoBack()) navigation.goBack();
        }}
      />
      <ScreenScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-5 px-5 pt-2"
        keyboardShouldPersistTaps="handled"
        // The keyboard of the form over this page would leave it scrolled.
        automaticallyAdjustKeyboardInsets={focused}
        contentContainerStyle={{ paddingBottom: insets.bottom + 48 }}
      >
        {body}
      </ScreenScrollView>
    </View>
  );
}

function Settings(props: {
  readonly facts: ReadonlyArray<{ readonly label: string; readonly value: string }>;
}) {
  if (props.facts.length === 0) return null;
  return (
    <ListSection title="How it works">
      {props.facts.map(({ label, value }, index) => (
        <View
          key={label}
          accessible
          className={cn("flex-row gap-4 px-4 py-2.5", index > 0 && "border-t border-border-subtle")}
        >
          <Text className="w-16 text-sm text-foreground-muted">{label}</Text>
          <Text className="min-w-0 flex-1 text-sm text-foreground">{value}</Text>
        </View>
      ))}
    </ListSection>
  );
}
