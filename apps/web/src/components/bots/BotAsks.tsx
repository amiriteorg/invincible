/* oxlint-disable t3code/no-untranslated-copy -- the fork's Bots UI stays English until its words join the catalogs (FORK.md) */
import { useAtomValue } from "@effect/atom-react";
import { BOT_STOP_ANSWER, botAnswer, botAsks, type BotAsk } from "@t3tools/client-runtime/bots";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BotListItem } from "@t3tools/contracts/bots";
import { workflowQuestionKey } from "@t3tools/contracts/workflow";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { BotIcon } from "lucide-react";
import { useState } from "react";

import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { useBotsServers } from "./useBotsServers";

function BotAskCard({
  environmentId,
  ask,
}: {
  readonly environmentId: EnvironmentId;
  readonly ask: BotAsk;
}) {
  const canAnswer = useAtomValue(
    serverEnvironment.answerWorkflowQuestion.permissionAtom(environmentId),
  );
  const answer = useAtomCommand(serverEnvironment.answerWorkflowQuestion, { reportFailure: false });
  const [words, setWords] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const disabled = !canAnswer || sending;
  const send = async (picked: string | null) => {
    if (disabled) return;
    setSending(true);
    setError(null);
    const result = await answer({ environmentId, input: botAnswer(ask, picked, words) });
    // An accepted answer keeps the buttons off until the question leaves the list, so it isn't sent twice.
    if (!AsyncResult.isFailure(result)) return;
    setSending(false);
    if (isAtomCommandInterrupted(result)) return;
    const failure = squashAtomCommandFailure(result);
    setError(failure instanceof Error ? failure.message : String(failure));
  };
  return (
    <section
      aria-label={`@${ask.bot} needs an answer`}
      className="rounded-xl border border-warning/40 bg-card p-3.5 text-sm"
    >
      <p className="flex items-center gap-1.5 font-medium">
        <BotIcon aria-hidden className="size-4 text-warning-foreground" />
        <span>@{ask.bot} needs an answer</span>
      </p>
      <p className="mt-1.5 max-h-48 overflow-y-auto whitespace-pre-wrap">{ask.text}</p>
      {ask.task === null ? null : (
        <p className="mt-1 truncate text-muted-foreground text-xs">Task: {ask.task}</p>
      )}
      <form
        className="mt-3 flex flex-wrap items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (ask.reply && words.trim() !== "") void send(null);
        }}
      >
        {ask.choices.map((choice) => (
          <Button
            key={choice}
            type="button"
            size="sm"
            variant="outline"
            disabled={disabled}
            onClick={() => void send(choice)}
          >
            {choice}
          </Button>
        ))}
        {ask.reply ? (
          <>
            <Input
              size="sm"
              className="min-w-48 flex-1"
              aria-label={`Answer @${ask.bot}`}
              placeholder="Answer in your own words"
              value={words}
              disabled={disabled}
              onChange={(event) => setWords(event.target.value)}
            />
            <Button type="submit" size="sm" disabled={disabled || words.trim() === ""}>
              {sending ? "Sending…" : "Answer"}
            </Button>
          </>
        ) : null}
        {ask.stop ? (
          <Button
            type="button"
            size="sm"
            variant="ghost-destructive"
            disabled={disabled}
            onClick={() => void send(BOT_STOP_ANSWER)}
          >
            Stop the task
          </Button>
        ) : null}
      </form>
      {error !== null ? (
        <p role="alert" className="mt-2 text-destructive-foreground text-xs">
          {error}
        </p>
      ) : null}
    </section>
  );
}

/** What this project's bots wait on, each answered where it stands; nothing while none does. */
export function BotAsks({
  environmentId,
  bots,
}: {
  readonly environmentId: EnvironmentId;
  readonly bots: ReadonlyArray<Pick<BotListItem, "name" | "activeRuns">>;
}) {
  const live = useEnvironmentQuery(serverEnvironment.workflowsLive({ environmentId, input: {} }));
  const asks = botAsks(bots, live.data?.questions ?? []);
  if (asks.length === 0) return null;
  return (
    <div className="grid gap-2">
      {asks.map((ask) => (
        <BotAskCard
          key={workflowQuestionKey(ask.question)}
          environmentId={environmentId}
          ask={ask}
        />
      ))}
    </div>
  );
}

/** The same above a room's composer, so a bot is answered in the chat it was asked in. */
export function RoomBotAsks({
  environmentId,
  project,
}: {
  readonly environmentId: EnvironmentId;
  readonly project: string;
}) {
  const list = useEnvironmentQuery(
    serverEnvironment.botsList({ environmentId, input: { project } }),
  );
  return (
    <div className="mb-2 max-h-80 overflow-y-auto empty:hidden">
      <BotAsks environmentId={environmentId} bots={list.data?.bots ?? []} />
    </div>
  );
}

/** The same above the composer of a bot's own chat: what its tasks wait on, wherever they were asked. */
export function ChatBotAsks({
  environmentId,
  threadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: string;
}) {
  const { sections } = useBotsServers();
  const bots = sections
    .flatMap((section) => section.bots)
    .filter(({ chatThreadId }) => chatThreadId === threadId);
  return (
    <div className="mb-2 max-h-80 overflow-y-auto empty:hidden">
      <BotAsks environmentId={environmentId} bots={bots} />
    </div>
  );
}
