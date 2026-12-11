import { useAtomValue } from "@effect/atom-react";
import {
  botsCeilingSignature,
  botSpendSummary,
  botsUnsupportedByServer,
  formatBotUsd,
  stopBotCommand,
} from "@t3tools/client-runtime/bots";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  ThreadId,
  type BotListItem,
  type BotRecord,
  type EnvironmentId,
  type ServerProvider,
} from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { AsyncResult } from "effect/reactivity";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import {
  BotIcon,
  ExternalLinkIcon,
  MessageSquarePlusIcon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  SendIcon,
  SquareIcon,
  Trash2Icon,
} from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";

import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { m } from "~/i18n/messages";
import { randomUUID } from "~/lib/utils";
import { useProjects } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { providersIgnoringCheckedAtAtom, serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { BotFormDialog } from "./BotFormDialog";
import { roomPostWarningCopy, validateBotRoomMessage } from "@t3tools/client-runtime/bot-room";

const DELIVER_LABELS = {
  answer: msg({ context: "what a bot delivers: an answer in the room" })`Answer`,
  branch: msg({ context: "what a bot delivers: a pushed git branch" })`Branch`,
  pr: msg({ context: "what a bot delivers: a pull request, abbreviated" })`PR`,
};

function commandFailureText(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure);
}

function providerLabel(providers: ReadonlyArray<ServerProvider>, instanceId: string): string {
  const found = providers.find((provider) => String(provider.instanceId) === instanceId);
  return found?.displayName ?? instanceId;
}

function runStatusVariant(status: string): "info" | "warning" | "outline" {
  if (status === "waiting") return "warning";
  if (status === "running") return "info";
  return "outline";
}

function BotCard({
  item,
  providers,
  canOperate,
  stopping,
  onEdit,
  onDelete,
  onStop,
  onOpenRun,
}: {
  readonly item: BotListItem;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly canOperate: boolean;
  readonly stopping: boolean;
  readonly onEdit: (record: BotRecord) => void;
  readonly onDelete: (name: string) => void;
  readonly onStop: (name: string) => void;
  readonly onOpenRun: (runId: string) => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const { name, record, problems, spentToday, dayReached, activeRuns } = item;
  const taskCap =
    record === null
      ? null
      : record.budget.taskUsd === "none"
        ? gt`No task cap`
        : gt`${{ cap: formatBotUsd(record.budget.taskUsd) }} / task`;

  return (
    <div className="rounded-xl border bg-card p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-mono text-sm font-semibold text-foreground">@{name}</span>
            {record ? (
              <>
                <Badge size="sm" variant="secondary">
                  {resolve(DELIVER_LABELS[record.deliver])}
                </Badge>
                <Badge size="sm" variant="outline">
                  {record.base}
                </Badge>
                <Badge size="sm" variant={record.listen ? "info" : "outline"}>
                  {record.listen
                    ? gt({
                        context: "a bot hears every room message, not only its @mentions",
                      })`Listening`
                    : gt`@mention only`}
                </Badge>
              </>
            ) : (
              <Badge size="sm" variant="error">
                <T>Invalid record</T>
              </Badge>
            )}
            {dayReached !== null ? (
              <Badge size="sm" variant="warning">
                {dayReached.unknown ? gt`Unpriced spend today` : gt`Daily cap reached`}
              </Badge>
            ) : null}
          </div>
          {record ? (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
              <span>
                {providerLabel(providers, record.agent.instanceId)} ·{" "}
                <span className="font-mono">{record.agent.model}</span>
              </span>
              {taskCap ? <span>{taskCap}</span> : null}
              <span
                className={dayReached !== null ? "font-medium text-warning-foreground" : undefined}
              >
                <T>
                  Today: <Var>{botSpendSummary(spentToday, record.budget.dayUsd, resolve)}</Var>
                </T>
              </span>
            </div>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {activeRuns.length > 0 ? (
            <Button
              size="xs"
              variant="destructive-outline"
              disabled={!canOperate || stopping}
              onClick={() => onStop(name)}
            >
              <SquareIcon />
              <T context="verb: stop this bot's running tasks">Stop</T>
            </Button>
          ) : null}
          {record ? (
            <Button
              size="xs"
              variant="outline"
              disabled={!canOperate}
              onClick={() => onEdit(record)}
            >
              <PencilIcon />
              <T context="verb: edit this bot">Edit</T>
            </Button>
          ) : null}
          <Button
            size="xs"
            variant="ghost-destructive"
            disabled={!canOperate}
            aria-label={gt`Delete @${{ name }}`}
            onClick={() => onDelete(name)}
          >
            <Trash2Icon />
          </Button>
        </div>
      </div>

      {record ? (
        <p className="mt-2.5 line-clamp-2 text-xs leading-relaxed text-muted-foreground">
          {record.instructions}
        </p>
      ) : problems.length > 0 ? (
        <ul className="mt-2.5 list-disc space-y-0.5 pl-4 text-xs text-destructive-foreground">
          {problems.map((problem) => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
      ) : null}

      {activeRuns.length > 0 ? (
        <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t pt-2.5">
          <span className="text-xs font-medium text-muted-foreground">
            <T context="label before a bot's running tasks">Active:</T>
          </span>
          {activeRuns.map((run) => (
            <Button
              key={run.runId}
              size="xs"
              variant="outline"
              onClick={() => onOpenRun(run.runId)}
            >
              <Badge size="sm" variant={runStatusVariant(run.status)}>
                {run.status}
              </Badge>
              <span className="max-w-52 truncate">{run.title}</span>
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function ProjectBotsPanel({
  environmentId,
  project,
  onSelectProject,
  onOpenRun,
  onOpenDefinitions,
}: {
  readonly environmentId: EnvironmentId;
  readonly project: string | null;
  readonly onSelectProject: (project: string) => void;
  readonly onOpenRun: (runId: string) => void;
  readonly onOpenDefinitions: () => void;
}) {
  const gt = useGT();
  const allProjects = useProjects();
  const routed = project !== null && project.trim() !== "" ? project : null;
  // Without a project in the route the panel takes the first active one and keeps it: an archive
  // elsewhere must not retarget an open draft. Only picking a project changes it.
  const [fallback, setFallback] = useState<string | null>(null);
  const firstActive =
    allProjects.find((entry) => entry.environmentId === environmentId && entry.archivedAt == null)
      ?.workspaceRoot ?? null;
  if (routed === null && fallback === null && firstActive !== null) setFallback(firstActive);
  const selectedProject = routed ?? fallback ?? firstActive;
  const envProjects = allProjects.filter(
    (entry) =>
      entry.environmentId === environmentId &&
      (entry.archivedAt == null || entry.workspaceRoot === selectedProject),
  );
  const selectedProjectEntry = envProjects.find((entry) => entry.workspaceRoot === selectedProject);

  const providers = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const canOperate = useAtomValue(serverEnvironment.setBot.permissionAtom(environmentId));

  const query = useEnvironmentQuery(
    selectedProject === null
      ? null
      : serverEnvironment.botsList({
          environmentId,
          input: { project: selectedProject },
        }),
  );

  // bots.list's ceilingInstanceIds come from the server's provider config, so a change there makes the list stale.
  const ceilingSignature = botsCeilingSignature(
    useAtomValue(serverEnvironment.configValueAtom(environmentId)),
  );
  const seenCeilingSignature = useRef(ceilingSignature);
  const refreshList = query.refresh;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refetches bots.list when the server's provider config, which it derives ceilingInstanceIds from, changes
  useEffect(() => {
    if (seenCeilingSignature.current === ceilingSignature) return;
    seenCeilingSignature.current = ceilingSignature;
    refreshList();
  }, [ceilingSignature, refreshList]);

  const deleteBot = useAtomCommand(serverEnvironment.deleteBot);
  const openBotRoom = useAtomCommand(serverEnvironment.openBotRoom);
  const sendBotMessage = useAtomCommand(serverEnvironment.sendBotMessage);

  const [dialogTarget, setDialogTarget] = useState<
    { readonly mode: "add" } | { readonly mode: "edit"; readonly record: BotRecord } | null
  >(null);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [openingRoom, setOpeningRoom] = useState(false);
  const [composerText, setComposerText] = useState("");
  const [sending, setSending] = useState(false);
  const [stoppingTarget, setStoppingTarget] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [failedMessage, setFailedMessage] = useState<{
    readonly text: string;
    readonly idempotencyKey: string;
  } | null>(null);
  const [lastSent, setLastSent] = useState<{
    readonly summary: string;
    readonly runId: string;
  } | null>(null);
  const composerTextRef = useRef("");
  const pendingSendKeyRef = useRef<{ readonly text: string; readonly key: string } | null>(null);

  if (selectedProject === null) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-6">
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <BotIcon />
            </EmptyMedia>
            <EmptyTitle>
              <T>No projects on this environment</T>
            </EmptyTitle>
            <EmptyDescription>
              <T>Add a project from the sidebar to configure bots and open a project room.</T>
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      </div>
    );
  }

  const data = query.data;
  const activeRunCount = data?.bots.reduce((total, item) => total + item.activeRuns.length, 0) ?? 0;

  const dispatchRoomText = (
    text: string,
    label: string,
    clearComposer: boolean,
    options?: {
      readonly idempotencyKey?: string;
      readonly clearFailedOnSuccess?: boolean;
    },
  ) => {
    const validated = validateBotRoomMessage(text, m);
    if (!validated.ok) {
      if (text.trim() !== "") setActionError(validated.reason);
      return;
    }
    const trimmed = validated.trimmed;
    const idempotencyKey =
      options?.idempotencyKey ??
      (clearComposer && pendingSendKeyRef.current?.text === trimmed
        ? pendingSendKeyRef.current.key
        : `room-${randomUUID()}`);
    if (clearComposer) {
      pendingSendKeyRef.current = { text: trimmed, key: idempotencyKey };
      composerTextRef.current = "";
      setComposerText("");
    }
    setActionError(null);
    setSending(true);
    void sendBotMessage({
      environmentId,
      input: { project: selectedProject, text: trimmed, idempotencyKey },
    }).then((result) => {
      setSending(false);
      setStoppingTarget(null);
      if (AsyncResult.isFailure(result)) {
        if (clearComposer) {
          if (composerTextRef.current === "") {
            composerTextRef.current = trimmed;
            setComposerText(trimmed);
          } else if (!isAtomCommandInterrupted(result)) {
            setFailedMessage({ text: trimmed, idempotencyKey });
          }
        }
        if (isAtomCommandInterrupted(result)) return;
        setActionError(commandFailureText(squashAtomCommandFailure(result)));
        return;
      }
      if (clearComposer || options?.clearFailedOnSuccess) {
        if (pendingSendKeyRef.current?.key === idempotencyKey) {
          pendingSendKeyRef.current = null;
        }
      }
      // A retried message whose run started but didn't reach the room stays, with its key, for another retry rather
      // than a fresh send that would start a second run; posting it clears it.
      if (options?.clearFailedOnSuccess && result.value.posted !== false) {
        setFailedMessage(null);
      }
      setLastSent({ summary: label, runId: result.value.runId });
      if (result.value.posted === false && result.value.postError !== undefined) {
        setActionError(roomPostWarningCopy(result.value.runId, result.value.postError, m));
      }
      query.refresh();
    });
  };

  const handleRetryFailedMessage = () => {
    if (failedMessage === null || sending) return;
    dispatchRoomText(failedMessage.text, m(msg("Sent to room")), false, {
      idempotencyKey: failedMessage.idempotencyKey,
      clearFailedOnSuccess: true,
    });
  };

  const handleOpenRoom = () => {
    if (openingRoom) return;
    setActionError(null);
    setOpeningRoom(true);
    void openBotRoom({
      environmentId,
      input: { project: selectedProject },
    }).then((result) => {
      setOpeningRoom(false);
      if (AsyncResult.isFailure(result)) {
        if (isAtomCommandInterrupted(result)) return;
        setActionError(commandFailureText(squashAtomCommandFailure(result)));
        return;
      }
      query.refresh();
    });
  };

  const handleConfirmDelete = () => {
    if (deleteTarget === null || deleting) return;
    setActionError(null);
    setDeleting(true);
    void deleteBot({
      environmentId,
      input: { project: selectedProject, name: deleteTarget },
    }).then((result) => {
      setDeleting(false);
      if (AsyncResult.isFailure(result)) {
        if (isAtomCommandInterrupted(result)) return;
        setActionError(commandFailureText(squashAtomCommandFailure(result)));
        return;
      }
      setDeleteTarget(null);
      query.refresh();
    });
  };

  const handleStop = (botName: string | null) => {
    if (sending) return;
    setStoppingTarget(botName ?? "__all__");
    const command = stopBotCommand(botName);
    dispatchRoomText(
      command,
      botName === null
        ? m(msg("Sent stop @all to room"))
        : m(msg`Sent stop @${{ name: botName }} to room`),
      false,
    );
  };

  const insertMention = (token: string) => {
    const trimmed = composerTextRef.current.trimStart();
    if (trimmed.startsWith(`${token} `)) return;
    const next = trimmed === "" ? `${token} ` : `${token} ${trimmed}`;
    composerTextRef.current = next;
    setComposerText(next);
  };

  const handleComposerKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      if (canSendNew && composerText.trim() !== "") {
        dispatchRoomText(composerText, m(msg("Sent to room")), true);
      }
    }
  };

  const canCompose =
    canOperate &&
    data !== null &&
    data.room !== null &&
    data.workflowsEnabled &&
    data.roomWorkflowRegistered;
  const canSend = canCompose && !sending;
  // A failed message waits for Retry or Discard before another is sent, so a second failure can't replace it.
  const canSendNew = canSend && failedMessage === null;

  return (
    <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-5 p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            {envProjects.length > 1 ? (
              <Select
                value={selectedProject}
                onValueChange={(value) => {
                  if (value !== null) {
                    setActionError(null);
                    setFailedMessage(null);
                    setLastSent(null);
                    composerTextRef.current = "";
                    setComposerText("");
                    pendingSendKeyRef.current = null;
                    onSelectProject(value);
                  }
                }}
              >
                <SelectTrigger
                  size="sm"
                  className="w-auto max-w-80 shrink-0"
                  aria-label={gt`Project`}
                >
                  <SelectValue>{selectedProjectEntry?.title ?? selectedProject}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {envProjects.map((entry) => (
                    <SelectItem key={entry.id} value={entry.workspaceRoot}>
                      {entry.title}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            ) : (
              <h2 className="shrink-0 truncate text-base font-semibold text-foreground">
                {selectedProjectEntry?.title ?? selectedProject}
              </h2>
            )}
            <span className="min-w-0 truncate font-mono text-xs text-muted-foreground">
              {selectedProject}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => query.refresh()}
              disabled={query.isPending}
              aria-label={gt`Refresh bots`}
            >
              <RefreshCwIcon />
              <T>Refresh</T>
            </Button>
            <Button
              size="sm"
              disabled={!canOperate || data === null || !data.workflowsEnabled}
              onClick={() => setDialogTarget({ mode: "add" })}
            >
              <PlusIcon />
              <T>Add bot</T>
            </Button>
          </div>
        </div>

        {query.error && botsUnsupportedByServer(query.error) ? (
          <Alert variant="warning" size="compact">
            <AlertTitle>
              <T>This server doesn't support bots yet</T>
            </AlertTitle>
            <AlertDescription>
              <T>Update the server on its computer to use bots here.</T>
            </AlertDescription>
          </Alert>
        ) : query.error ? (
          <Alert variant="error" size="compact">
            <AlertTitle>
              <T>Could not load bots</T>
            </AlertTitle>
            <AlertDescription>{query.error}</AlertDescription>
          </Alert>
        ) : null}

        {data?.unregistered !== undefined ? (
          <Alert variant="warning" size="compact">
            <AlertDescription>{data.unregistered}</AlertDescription>
          </Alert>
        ) : null}

        {actionError || failedMessage ? (
          <Alert variant="error" size="compact">
            <AlertDescription>
              {actionError ??
                gt`A room message failed to send. Retry or discard it before sending another.`}
            </AlertDescription>
            {failedMessage !== null ? (
              <AlertAction>
                <Button
                  size="xs"
                  variant="outline"
                  type="button"
                  disabled={!canSend}
                  onClick={handleRetryFailedMessage}
                >
                  <T>Retry failed message</T>
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  type="button"
                  onClick={() => {
                    void writeTextToClipboard(failedMessage.text).catch(() => undefined);
                  }}
                >
                  <T>Copy failed message</T>
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  type="button"
                  onClick={() => {
                    setFailedMessage(null);
                    setActionError(null);
                  }}
                >
                  <T>Discard failed message</T>
                </Button>
              </AlertAction>
            ) : null}
          </Alert>
        ) : null}

        {data !== null && !data.workflowsEnabled ? (
          <Alert variant="warning">
            <AlertTitle>
              <T>Workflows are turned off on this server</T>
            </AlertTitle>
            <AlertDescription>
              <p>
                <T>
                  Turn on Workflows in{" "}
                  <Link to="/settings/labs" className="underline underline-offset-2">
                    Settings → Labs
                  </Link>{" "}
                  to configure and run bots.
                </T>
              </p>
            </AlertDescription>
          </Alert>
        ) : null}

        {data !== null &&
        data.workflowsEnabled &&
        (!data.botWorkflowRegistered || !data.roomWorkflowRegistered) ? (
          <Alert variant="warning">
            <AlertTitle>
              <T>Bot workflows are not loaded yet</T>
            </AlertTitle>
            <AlertDescription>
              <p>
                <T>
                  Copy <code className="font-mono">bot.ts</code> and{" "}
                  <code className="font-mono">lib/</code> into this server&apos;s workflows
                  directory so room messages can run bots.
                </T>
              </p>
            </AlertDescription>
            <AlertAction>
              <Button size="xs" variant="outline" onClick={onOpenDefinitions}>
                <T>Open definitions</T>
              </Button>
            </AlertAction>
          </Alert>
        ) : null}

        {data !== null ? (
          <>
            <section className="rounded-xl border bg-card p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm font-semibold text-foreground">
                    <T context="a project's shared chat room for its bots">Room</T>
                  </h3>
                  {data.room === null ? (
                    <Badge size="sm" variant="outline">
                      {data.roomClaimedBy ? gt`Opening…` : gt`Not opened`}
                    </Badge>
                  ) : (
                    <Badge size="sm" variant={data.room.keeper ? "secondary" : "success"}>
                      {data.room.keeper
                        ? gt({ context: "an agent that routes a room's messages" })`Keeper`
                        : gt`No keeper`}
                    </Badge>
                  )}
                  <span className="text-xs text-muted-foreground">
                    {data.room === null
                      ? gt`Opens a pinned Room thread with zero keeper LLM turns.`
                      : data.room.keeper
                        ? gt`Keeper routes messages and replies in the room.`
                        : gt`Messages and bot reports post directly to the room with zero keeper turns.`}
                  </span>
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  {data.room === null ? (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={
                        !canOperate ||
                        openingRoom ||
                        !data.workflowsEnabled ||
                        data.roomClaimedBy !== null
                      }
                      onClick={handleOpenRoom}
                    >
                      <MessageSquarePlusIcon />
                      {openingRoom ? gt`Opening…` : gt`Open room`}
                    </Button>
                  ) : (
                    <>
                      {activeRunCount > 0 ? (
                        <Button
                          size="xs"
                          variant="destructive-outline"
                          disabled={!canSend}
                          onClick={() => handleStop(null)}
                        >
                          <SquareIcon />
                          {stoppingTarget === "__all__" ? gt`Stopping…` : gt`Stop all`}
                        </Button>
                      ) : null}
                      <Button
                        size="xs"
                        variant="outline"
                        render={
                          <Link
                            to="/$environmentId/$threadId"
                            params={{
                              environmentId,
                              threadId: ThreadId.make(data.room.threadId),
                            }}
                          />
                        }
                      >
                        <T>Open room thread</T>
                        <ExternalLinkIcon />
                      </Button>
                    </>
                  )}
                </div>
              </div>

              {data.room !== null ? (
                <div className="mt-3.5 space-y-2.5 border-t pt-3.5">
                  {data.bots.length > 0 ? (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-xs text-muted-foreground">
                        <T context="label before buttons that insert @mentions">Mention:</T>
                      </span>
                      <Button
                        size="xs"
                        variant="outline"
                        type="button"
                        onClick={() => insertMention("@all")}
                      >
                        @all
                      </Button>
                      {data.bots
                        .filter((item) => item.record !== null)
                        .map((item) => (
                          <Button
                            key={item.name}
                            size="xs"
                            variant="outline"
                            type="button"
                            onClick={() => insertMention(`@${item.name}`)}
                          >
                            @{item.name}
                          </Button>
                        ))}
                    </div>
                  ) : null}

                  <Textarea
                    rows={2}
                    placeholder={gt`Message the room (@name, @all, or stop @name)…`}
                    value={composerText}
                    disabled={!canCompose}
                    onChange={(event) => {
                      const next = event.target.value;
                      composerTextRef.current = next;
                      if (failedMessage === null) setActionError(null);
                      setComposerText(next);
                    }}
                    onKeyDown={handleComposerKeyDown}
                    aria-label={gt`Room message`}
                  />

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs text-muted-foreground">
                      {lastSent ? (
                        <span className="inline-flex items-center gap-2">
                          <span>{lastSent.summary}.</span>
                          <Button
                            size="xs"
                            variant="link"
                            type="button"
                            onClick={() => onOpenRun(lastSent.runId)}
                          >
                            <T>View run</T>
                          </Button>
                        </span>
                      ) : (
                        <span>
                          <T>Press ⌘/Ctrl + Enter to send.</T>
                        </span>
                      )}
                    </div>
                    <Button
                      size="sm"
                      type="button"
                      disabled={!canSendNew || composerText.trim() === ""}
                      onClick={() => dispatchRoomText(composerText, m(msg("Sent to room")), true)}
                    >
                      <SendIcon />
                      {sending ? gt`Sending…` : gt({ context: "verb: send a message" })`Send`}
                    </Button>
                  </div>
                </div>
              ) : null}
            </section>

            <section className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-semibold text-foreground">
                    <T>Bots</T>
                  </h3>
                  <Badge size="sm" variant="secondary">
                    {data.bots.length}
                  </Badge>
                  {activeRunCount > 0 ? (
                    <Badge size="sm" variant="info">
                      {gt({ context: "count of a project's running bot tasks" })`${{
                        count: activeRunCount,
                      }} active`}
                    </Badge>
                  ) : null}
                </div>
              </div>

              {data.bots.length === 0 ? (
                <div className="rounded-xl border border-dashed py-10">
                  <Empty>
                    <EmptyHeader>
                      <EmptyMedia variant="icon">
                        <BotIcon />
                      </EmptyMedia>
                      <EmptyTitle>
                        <T>No bots in this project yet</T>
                      </EmptyTitle>
                      <EmptyDescription>
                        <T>
                          Add a bot to run scoped tasks on branches, PRs, or answers from the room.
                        </T>
                      </EmptyDescription>
                    </EmptyHeader>
                  </Empty>
                </div>
              ) : (
                <div className="grid gap-3">
                  {data.bots.map((item) => (
                    <BotCard
                      key={item.name}
                      item={item}
                      providers={providers}
                      canOperate={canOperate}
                      stopping={stoppingTarget === item.name || stoppingTarget === "__all__"}
                      onEdit={(record) => setDialogTarget({ mode: "edit", record })}
                      onDelete={(name) => setDeleteTarget(name)}
                      onStop={(name) => handleStop(name)}
                      onOpenRun={onOpenRun}
                    />
                  ))}
                </div>
              )}
            </section>
          </>
        ) : query.isPending ? (
          <p className="text-sm text-muted-foreground" role="status">
            <T>Loading bots…</T>
          </p>
        ) : null}
      </div>

      {dialogTarget !== null ? (
        <BotFormDialog
          environmentId={environmentId}
          project={selectedProject}
          providers={providers}
          ceilingInstanceIds={data?.ceilingInstanceIds}
          existing={dialogTarget.mode === "edit" ? dialogTarget.record : null}
          onClose={() => setDialogTarget(null)}
          onSaved={() => query.refresh()}
        />
      ) : null}

      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open && !deleting) setDeleteTarget(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {deleteTarget ? gt`Delete @${{ name: deleteTarget }}?` : gt`Delete bot?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>
                This removes the bot&apos;s configuration from this project. Active runs will not be
                cancelled automatically; stop them first if needed.
              </T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" disabled={deleting} />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button variant="destructive" disabled={deleting} onClick={handleConfirmDelete}>
              {deleting ? gt`Deleting…` : gt`Delete bot`}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </div>
  );
}
