/* oxlint-disable t3code/no-untranslated-copy -- the fork's Bots UI stays English until its words join the catalogs (FORK.md) */
import { useAtomValue } from "@effect/atom-react";
import { BOT_STOP_ANSWER, botAnswer, botAsks, type BotAsk } from "@t3tools/client-runtime/bots";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BotsListResult } from "@t3tools/contracts/bots";
import { workflowQuestionKey } from "@t3tools/contracts/workflow";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useState } from "react";
import { ScrollView, View } from "react-native";

import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { useProject } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { useChatBot } from "./useChatBot";

function BotAskCard(props: { readonly environmentId: EnvironmentId; readonly ask: BotAsk }) {
  const { environmentId, ask } = props;
  const canAnswer = useAtomValue(
    serverEnvironment.answerWorkflowQuestion.permissionAtom(environmentId),
  );
  const answer = useAtomCommand(serverEnvironment.answerWorkflowQuestion, { reportFailure: false });
  const [words, setWords] = useState("");
  const [sending, setSending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const disabled = !canAnswer || sending !== null;
  const send = async (picked: string | null) => {
    if (disabled) return;
    setSending(picked ?? "");
    setError(null);
    const result = await answer({ environmentId, input: botAnswer(ask, picked, words) });
    // An accepted answer keeps the buttons off until the question leaves the list, so it isn't sent twice.
    if (!AsyncResult.isFailure(result)) return;
    setSending(null);
    const failure = squashAtomCommandFailure(result);
    setError(failure instanceof Error ? failure.message : String(failure));
  };
  return (
    <View className="gap-2.5 rounded-2xl border border-separator bg-grouped-card px-4 py-3">
      <Text className="font-t3-medium text-sm text-warning-foreground" accessibilityRole="header">
        {`@${ask.bot} needs an answer`}
      </Text>
      <Text className="text-base text-foreground">{ask.text}</Text>
      {ask.task === null ? null : (
        <Text className="text-sm text-foreground-muted" numberOfLines={2}>
          {`Task: ${ask.task}`}
        </Text>
      )}
      <View className="flex-row flex-wrap gap-2 empty:hidden">
        {ask.choices.map((choice) => (
          <Button
            key={choice}
            size="compact"
            tone="secondary"
            label={choice}
            disabled={disabled}
            loading={sending === choice}
            onPress={() => void send(choice)}
          />
        ))}
      </View>
      {ask.reply ? (
        <>
          <TextInput
            accessibilityLabel={`Answer @${ask.bot}`}
            className="rounded-xl border border-separator bg-screen px-3 py-2 text-base text-foreground"
            placeholder="Answer in your own words"
            multiline
            editable={!disabled}
            value={words}
            onChangeText={setWords}
          />
          {words.trim() === "" ? null : (
            <Button
              fullWidth
              tone="primary"
              label="Answer"
              disabled={disabled}
              loading={sending === ""}
              onPress={() => void send(null)}
            />
          )}
        </>
      ) : null}
      {ask.stop ? (
        <Button
          fullWidth
          tone="text"
          label="Stop the task"
          disabled={disabled}
          loading={sending === BOT_STOP_ANSWER}
          onPress={() => void send(BOT_STOP_ANSWER)}
        />
      ) : null}
      {error === null ? null : (
        <Text className="text-sm text-danger-foreground" accessibilityLiveRegion="polite">
          {error}
        </Text>
      )}
    </View>
  );
}

/** What this project's bots wait on, each answered where it stands, as on web; nothing while none does. */
export function BotAsks(props: {
  readonly environmentId: EnvironmentId;
  readonly bots: ReadonlyArray<Pick<BotsListResult["bots"][number], "name" | "activeRuns">>;
}) {
  const live = useEnvironmentQuery(
    serverEnvironment.workflowsLive({ environmentId: props.environmentId, input: {} }),
  );
  return botAsks(props.bots, live.data?.questions ?? []).map((ask) => (
    <BotAskCard
      key={workflowQuestionKey(ask.question)}
      environmentId={props.environmentId}
      ask={ask}
    />
  ));
}

/** The same above a room's composer, so a bot is answered in the chat it was asked in. */
export function RoomBotAsks(props: {
  readonly thread: Pick<EnvironmentThreadShell, "environmentId" | "projectId">;
}) {
  const { environmentId, projectId } = props.thread;
  const project = useProject({ environmentId, projectId });
  const list = useEnvironmentQuery(
    project === null
      ? null
      : serverEnvironment.botsList({ environmentId, input: { project: project.workspaceRoot } }),
  );
  return list.data ? (
    <AsksAboveComposer environmentId={environmentId} bots={list.data.bots} />
  ) : null;
}

/** The same above the composer of a bot's own chat: what its tasks wait on, wherever they were asked. */
export function ChatBotAsks({
  thread,
}: {
  readonly thread: Pick<EnvironmentThreadShell, "environmentId" | "id">;
}) {
  const bot = useChatBot(thread);
  return bot === undefined ? null : (
    <AsksAboveComposer environmentId={thread.environmentId} bots={[bot]} />
  );
}

function AsksAboveComposer(props: Parameters<typeof BotAsks>[0]) {
  return (
    <ScrollView
      style={{ maxHeight: 320, flexGrow: 0 }}
      contentContainerClassName="gap-2 px-3.5 py-2 empty:hidden"
      keyboardShouldPersistTaps="handled"
      nestedScrollEnabled
    >
      <BotAsks {...props} />
    </ScrollView>
  );
}
