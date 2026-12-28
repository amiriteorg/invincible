/* oxlint-disable t3code/no-untranslated-copy -- the fork's Bots UI stays English until its words join the catalogs (FORK.md) */
import { useAtomValue } from "@effect/atom-react";
import { BOT_STOP_ANSWER, botAnswer, botAsks, type BotAsk } from "@t3tools/client-runtime/bots";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { workflowQuestionKey, type BotsListResult, type EnvironmentId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { useState } from "react";
import { ScrollView, View } from "react-native";

import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { useProject } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";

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
      {ask.choices.map((choice) => (
        <Button
          key={choice}
          fullWidth
          tone="secondary"
          label={choice}
          disabled={disabled}
          loading={sending === choice}
          onPress={() => void send(choice)}
        />
      ))}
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
          <Button
            fullWidth
            tone="primary"
            label="Answer"
            disabled={disabled || words.trim() === ""}
            loading={sending === ""}
            onPress={() => void send(null)}
          />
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
  readonly bots: BotsListResult["bots"];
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
  if (!list.data) return null;
  return (
    <ScrollView
      style={{ maxHeight: 320, flexGrow: 0 }}
      contentContainerClassName="gap-2 px-3.5 py-2 empty:hidden"
      keyboardShouldPersistTaps="handled"
      nestedScrollEnabled
    >
      <BotAsks environmentId={environmentId} bots={list.data.bots} />
    </ScrollView>
  );
}
