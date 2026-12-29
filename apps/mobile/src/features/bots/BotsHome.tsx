/* oxlint-disable t3code/no-untranslated-copy -- the fork's Bots UI stays English until its words join the catalogs (FORK.md) */
import { useAtomValue } from "@effect/atom-react";
import { botStartersOf } from "@t3tools/client-runtime/bots";
import {
  botSections,
  botsOverviewUnsupported,
  botStanding,
  botTitle,
  type BotSection,
  type BotSectionItem,
  type BotTone,
} from "@t3tools/client-runtime/bot-sides";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { readWorkflowQuestion } from "@t3tools/client-runtime/workflows";
import { StackActions, useNavigation } from "@react-navigation/native";
import { useMessages } from "gt-react-native";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { type ReactNode, useState } from "react";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListSection } from "../../components/ui/ListSection";
import { Menu } from "../../components/ui/Menu";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { WorkflowsLabsSection } from "../../fork/WorkflowsLabsSection";
import { cn } from "../../lib/cn";
import { useProjects, useQuietThreadShell, useServerConfigs } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentsWithScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOpenThread } from "../threads/thread-inspector-navigation";
import { BotAvatar } from "./BotAvatar";

const TONE_TEXT: Readonly<Record<BotTone, string>> = {
  "needs-you": "font-t3-medium text-warning-foreground",
  working: "font-t3-medium text-primary",
  new: "font-t3-medium text-primary",
  stopped: "font-t3-medium text-danger-foreground",
  quiet: "text-foreground-muted",
};

const failureText = (result: AsyncResult.AsyncResult<unknown, unknown>) => {
  const error = squashAtomCommandFailure(result as never);
  return error instanceof Error ? error.message : String(error);
};

/** Opens a bot's chat, made the first time. One that exists opens at once, while the server checks its agent. */
export function useOpenBotChat() {
  const openThread = useOpenThread();
  const openBotChat = useAtomCommand(serverEnvironment.openBotChat, { reportFailure: false });
  const [opening, setOpening] = useState<string | null>(null);
  const open = async (bot: {
    readonly environmentId: EnvironmentId;
    readonly project: string;
    readonly name: string;
    readonly chatThreadId: string | null;
  }) => {
    if (opening !== null) return;
    const { environmentId, project, name, chatThreadId } = bot;
    if (chatThreadId !== null) openThread({ environmentId, threadId: chatThreadId });
    else setOpening(`${environmentId}:${name}`);
    const result = await openBotChat({ environmentId, input: { project, name } });
    setOpening(null);
    if (AsyncResult.isFailure(result)) {
      if (chatThreadId === null) {
        Dialog.alert(`Could not open ${botTitle(name)}'s chat`, failureText(result));
      }
      return;
    }
    if (result.value.threadId !== chatThreadId) {
      openThread({ environmentId, threadId: result.value.threadId });
    }
  };
  return { open, opening };
}

function BotRow(props: {
  readonly section: BotSection;
  readonly bot: BotSectionItem;
  readonly separated: boolean;
  readonly opening: boolean;
  readonly onOpen: () => void;
  readonly onAbout: () => void;
}) {
  const { bot, section } = props;
  const chat = useQuietThreadShell(
    bot.chatThreadId === null
      ? null
      : {
          environmentId: section.environmentId,
          threadId: ThreadId.make(bot.chatThreadId),
        },
  );
  const standing = botStanding(bot, chat);
  const title = botTitle(bot.name);
  return (
    <View
      className={cn("flex-row items-center", props.separated && "border-t border-border-subtle")}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${title}, ${standing.text}`}
        accessibilityHint="Opens its chat"
        className="min-w-0 flex-1 flex-row items-center gap-3 py-3 pl-4 active:opacity-70"
        onPress={props.onOpen}
      >
        <BotAvatar name={bot.name} size={40} />
        <View className="min-w-0 flex-1 gap-0.5">
          <Text className="font-t3-bold text-base text-foreground" numberOfLines={1}>
            {title}
          </Text>
          <Text className={cn("text-sm", TONE_TEXT[standing.tone])} numberOfLines={2}>
            {standing.text}
          </Text>
        </View>
        {props.opening ? <AppActivityIndicator colorClassName="accent-icon" /> : null}
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`About ${title}`}
        accessibilityHint="What it does, what it has done, and its settings"
        className="size-12 items-center justify-center active:opacity-60"
        onPress={props.onAbout}
      >
        <SymbolView
          name="info.circle"
          size={18}
          tintColorClassName="accent-icon-subtle"
          type="monochrome"
        />
      </Pressable>
    </View>
  );
}

/** Asks which server when there are several: a bot works only while the one it lives on is up. */
function OnServer(props: {
  readonly servers: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
  }>;
  readonly children: (onPress: () => void) => ReactNode;
  readonly onPick: (environmentId: EnvironmentId) => void;
}) {
  const only = props.servers.length === 1 ? props.servers[0] : undefined;
  if (only !== undefined) return props.children(() => props.onPick(only.environmentId));
  return (
    <Menu
      title="Which server should it live on?"
      actions={props.servers.map(({ environmentId, label }) => ({
        id: environmentId,
        title: label,
      }))}
      onPressAction={({ nativeEvent }) => {
        const picked = props.servers.find(
          ({ environmentId }) => environmentId === nativeEvent.event,
        );
        if (picked !== undefined) props.onPick(picked.environmentId);
      }}
    >
      {props.children(() => undefined)}
    </Menu>
  );
}

/** The phone's Bots side: what needs you, your own bots, your projects' bots, and new ones to add. */
export function BotsHome(props: { readonly header: ReactNode }) {
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const m = useMessages();
  const { environments, isReady } = useEnvironments();
  const projects = useProjects();
  const configs = useServerConfigs();
  const openThread = useOpenThread();
  const chat = useOpenBotChat();
  const openBotHome = useAtomCommand(serverEnvironment.openBotHome, { reportFailure: false });
  const [adding, setAdding] = useState(false);
  const [showOthers, setShowOthers] = useState(false);
  const [preparing, setPreparing] = useState<string | null>(null);
  const connected = environments.filter(({ connection }) => connection.phase === "connected");
  const connecting = environments.some(
    ({ connection: { phase } }) => phase === "connecting" || phase === "reconnecting",
  );
  const idsKey = JSON.stringify(connected.map(({ environmentId }) => environmentId));
  const overviews = useAtomValue(serverEnvironment.botsOverviewAcross(idsKey));
  const live = useAtomValue(serverEnvironment.workflowsLiveAcross(idsKey));
  const operable = useEnvironmentsWithScope(connected, AuthOrchestrationOperateScope);

  const servers = connected.map((environment) => {
    const { environmentId } = environment;
    const result = overviews.find((entry) => entry.environmentId === environmentId)?.result;
    const runs = live.find((entry) => entry.environmentId === environmentId)?.result;
    const error = result?._tag === "Failure" ? formatEnvironmentQueryError(result.cause, m) : null;
    return {
      environmentId,
      label: environment.label,
      overview: result === undefined ? null : Option.getOrNull(AsyncResult.value(result)),
      error,
      outdated: error !== null && botsOverviewUnsupported(error),
      snapshot: runs === undefined ? null : Option.getOrNull(AsyncResult.value(runs)),
    };
  });
  const listed = servers.flatMap(({ overview, snapshot, ...server }) =>
    overview === null ? [] : [{ ...server, overview, questions: snapshot?.questions ?? [] }],
  );
  const sections = botSections(listed);
  const personal = sections.filter((section) => section.personal && section.bots.length > 0);
  const work = sections.filter((section) => !section.personal);
  const botOfRun = new Map(
    sections.flatMap((section) =>
      section.bots.flatMap((bot) =>
        bot.activeRuns.map((run) => [`${section.environmentId}:${run.runId}`, bot.name] as const),
      ),
    ),
  );
  const asks = servers.flatMap(({ environmentId, snapshot }) =>
    (snapshot?.questions ?? []).map((question) => {
      const bot = botOfRun.get(`${environmentId}:${question.runId}`);
      const run = snapshot?.runs.find(({ runId }) => runId === question.runId);
      return {
        key: `${environmentId}:${question.runId}:${question.name}`,
        environmentId,
        runId: question.runId,
        bot: bot ?? null,
        who: bot === undefined ? (run?.workflow ?? "A run") : botTitle(bot),
        text: readWorkflowQuestion(question).title.replace(/^@\S+ asks: /u, ""),
      };
    }),
  );
  const homes = listed.filter(({ environmentId }) => operable.has(environmentId));
  const taken = new Set(sections.flatMap(({ bots }) => bots.map(({ name }) => name)));
  const starters = botStartersOf("personal").filter(({ name }) => !taken.has(name));
  const withBots = new Set(
    sections.map(({ environmentId, project }) => `${environmentId}:${project}`),
  );
  const others = projects.filter(
    (project) =>
      project.archivedAt == null &&
      connected.some(({ environmentId }) => environmentId === project.environmentId) &&
      !withBots.has(`${project.environmentId}:${project.workspaceRoot}`) &&
      !isScratchProject(project, configs.get(project.environmentId)?.scratchWorkspaceRoot),
  );
  const labelOf = (environmentId: EnvironmentId) =>
    connected.length > 1
      ? connected.find((environment) => environment.environmentId === environmentId)?.label
      : undefined;

  const manage = (environmentId: EnvironmentId, project: string) =>
    navigation.dispatch(StackActions.push("Bots", { environmentId, project }));
  const about = (section: BotSection, name: string) =>
    navigation.dispatch(
      StackActions.push("Bot", {
        environmentId: section.environmentId,
        project: section.project,
        name,
      }),
    );
  const addPersonal = async (environmentId: EnvironmentId, starter: string | null) => {
    if (preparing !== null) return;
    setPreparing(starter ?? "");
    const result = await openBotHome({ environmentId, input: {} });
    setPreparing(null);
    if (AsyncResult.isFailure(result)) {
      Dialog.alert("Could not add a bot", failureText(result));
      return;
    }
    navigation.dispatch(
      StackActions.push("BotForm", {
        environmentId,
        project: result.value.project,
        ...(starter === null ? {} : { starter }),
      }),
    );
  };

  const waiting = servers.some(({ overview, error }) => overview === null && error === null);
  const failed = servers.filter(({ error, outdated }) => error !== null && !outdated);
  const outdated = servers.filter((server) => server.outdated);
  const showStarters = homes.length > 0 && (adding || personal.length === 0);

  return (
    <ScreenScrollView
      contentInsetAdjustmentBehavior="automatic"
      contentContainerClassName="gap-6 px-5 pt-3"
      contentContainerStyle={{ paddingBottom: insets.bottom + 96 }}
    >
      {props.header}
      {isReady && connected.length === 0 ? (
        <EmptyState
          variant="plain"
          title={connecting ? "Connecting…" : "No server connected"}
          detail="Bots live on your servers. They show here when one connects."
        />
      ) : null}
      {asks.length === 0 ? null : (
        <ListSection title="Needs you">
          {asks.map((ask, index) => (
            <Pressable
              key={ask.key}
              accessibilityRole="button"
              accessibilityLabel={`${ask.who} asks: ${ask.text}`}
              className={cn(
                "flex-row items-center gap-3 px-4 py-3 active:opacity-70",
                index > 0 && "border-t border-border-subtle",
              )}
              onPress={() =>
                navigation.navigate("WorkflowRun", {
                  environmentId: ask.environmentId,
                  runId: ask.runId,
                })
              }
            >
              <BotAvatar name={ask.bot ?? ask.who} size={32} />
              <View className="min-w-0 flex-1 gap-0.5">
                <Text className="font-t3-medium text-sm text-warning-foreground" numberOfLines={1}>
                  {`${ask.who} asks`}
                </Text>
                <Text className="text-base text-foreground" numberOfLines={3}>
                  {ask.text}
                </Text>
              </View>
              <SymbolView
                name="chevron.right"
                size={14}
                tintColorClassName="accent-chevron"
                type="monochrome"
              />
            </Pressable>
          ))}
        </ListSection>
      )}
      {personal.map((section) => (
        <ListSection
          key={section.key}
          title={section.server === null ? "Your bots" : `Your bots on ${section.server}`}
        >
          {section.bots.map((bot, index) => (
            <BotRow
              key={bot.name}
              section={section}
              bot={bot}
              separated={index > 0}
              opening={chat.opening === `${section.environmentId}:${bot.name}`}
              onOpen={() => void chat.open({ ...section, ...bot })}
              onAbout={() => about(section, bot.name)}
            />
          ))}
        </ListSection>
      ))}
      {personal.length > 0 && !adding && homes.length > 0 ? (
        <ListSection>
          <ListActionRow label="Add a bot" icon="plus" onPress={() => setAdding(true)} />
        </ListSection>
      ) : null}
      {showStarters ? (
        <ListSection
          title={personal.length === 0 ? "Start with one of these" : "Add a bot"}
          footer="Each has its own chat, remembers what you tell it, and can come back on a schedule."
        >
          {starters.map((starter, index) => (
            <OnServer
              key={starter.name}
              servers={homes}
              onPick={(environmentId) => void addPersonal(environmentId, starter.name)}
            >
              {(onPress) => (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Add ${starter.title}`}
                  accessibilityHint={starter.blurb}
                  className={cn(
                    "flex-row items-center gap-3 px-4 py-3 active:opacity-70",
                    index > 0 && "border-t border-border-subtle",
                  )}
                  onPress={onPress}
                >
                  <BotAvatar name={starter.name} size={40} />
                  <View className="min-w-0 flex-1 gap-0.5">
                    <Text className="font-t3-bold text-base text-foreground">{starter.title}</Text>
                    <Text className="text-sm text-foreground-muted">{starter.blurb}</Text>
                  </View>
                  {preparing === starter.name ? (
                    <AppActivityIndicator colorClassName="accent-icon" />
                  ) : (
                    <SymbolView
                      name="plus"
                      size={16}
                      tintColorClassName="accent-primary-text"
                      type="monochrome"
                    />
                  )}
                </Pressable>
              )}
            </OnServer>
          ))}
          <OnServer
            servers={homes}
            onPick={(environmentId) => void addPersonal(environmentId, null)}
          >
            {(onPress) => (
              <ListActionRow
                label="Write your own"
                icon="square.and.pencil"
                loading={preparing === ""}
                onPress={onPress}
              />
            )}
          </OnServer>
        </ListSection>
      ) : null}
      {work.map((section) => (
        <ListSection
          key={section.key}
          title={section.server === null ? section.title : `${section.title} · ${section.server}`}
          trailing={
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Manage ${section.title}'s bots`}
              hitSlop={12}
              className="px-2 active:opacity-60"
              onPress={() => manage(section.environmentId, section.project)}
            >
              <Text className="text-sm text-primary-text">Manage</Text>
            </Pressable>
          }
        >
          {section.bots.map((bot, index) => (
            <BotRow
              key={bot.name}
              section={section}
              bot={bot}
              separated={index > 0}
              opening={chat.opening === `${section.environmentId}:${bot.name}`}
              onOpen={() => void chat.open({ ...section, ...bot })}
              onAbout={() => about(section, bot.name)}
            />
          ))}
          {section.room === null || section.room.environment !== undefined ? null : (
            <View className={section.bots.length > 0 ? "border-t border-border-subtle" : undefined}>
              <ListActionRow
                label="Room"
                description="All of this project's bots in one chat"
                icon="person.2"
                onPress={() =>
                  openThread({
                    environmentId: section.environmentId,
                    threadId: section.room!.threadId,
                  })
                }
              />
            </View>
          )}
        </ListSection>
      ))}
      {failed.map((server) => (
        <Text key={server.environmentId} className="px-2 text-sm text-danger-foreground">
          {`${server.label}: ${server.error}`}
        </Text>
      ))}
      {waiting && sections.length === 0 ? (
        <View className="items-center py-6">
          <AppActivityIndicator colorClassName="accent-icon" />
        </View>
      ) : null}
      {others.length === 0 ? null : (
        <ListSection
          footer={
            showOthers && outdated.length > 0
              ? `Update ${outdated.map(({ label }) => label).join(" and ")} to see its bots listed here.`
              : undefined
          }
        >
          <ListActionRow
            label={showOthers ? "Hide other projects" : "Add bots to a project"}
            icon="folder"
            onPress={() => setShowOthers(!showOthers)}
          />
          {showOthers
            ? others.map((project) => (
                <View
                  key={`${project.environmentId}:${project.id}`}
                  className="border-t border-border-subtle"
                >
                  <ListActionRow
                    label={project.title}
                    {...(labelOf(project.environmentId) === undefined
                      ? {}
                      : { description: labelOf(project.environmentId) })}
                    onPress={() => manage(project.environmentId, project.workspaceRoot)}
                  />
                </View>
              ))
            : null}
        </ListSection>
      )}
      <WorkflowsLabsSection onlyWhenOff />
    </ScreenScrollView>
  );
}
