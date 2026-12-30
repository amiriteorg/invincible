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
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { WorkflowQuestion, WorkflowRun } from "@t3tools/contracts/workflow";
import { Link } from "@tanstack/react-router";
import {
  BotIcon,
  MessageSquareIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  Trash2Icon,
} from "lucide-react";
import { useId, useState } from "react";

import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { providersIgnoringCheckedAtAtom, serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../ui/empty";
import { Skeleton } from "../ui/skeleton";
import { RelativeLabel, WorkflowStateWord } from "../workflows/WorkflowRunFeed";
import { BotAsks } from "./BotAsks";
import { BotAvatar } from "./BotAvatar";
import { BotEditor } from "./BotEditor";
import { BotRoutines } from "./BotRoutines";
import { DeleteBotDialog } from "./DeleteBotDialog";
import { useOpenBotChat } from "./useOpenBotChat";

function TaskRow({
  environmentId,
  bot,
  run,
  questions,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: string;
  readonly run: WorkflowRun;
  readonly questions: ReadonlyArray<WorkflowQuestion>;
}) {
  const { title, said, cost, sentPr } = botTaskRow(run, bot);
  return (
    <li>
      <Link
        to="/workflows"
        search={{ env: environmentId, run: run.runId }}
        className="block px-3.5 py-2.5 outline-hidden transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <span className="flex items-baseline gap-3">
          <span className="min-w-0 flex-1 truncate text-foreground text-sm">{title}</span>
          <WorkflowStateWord node={{ run, questions, children: [] }} />
        </span>
        {said === null ? null : (
          <span className="mt-0.5 line-clamp-2 text-muted-foreground text-xs leading-relaxed">
            {said}
          </span>
        )}
        <span className="mt-1 flex flex-wrap gap-x-3 text-muted-foreground text-xs">
          <RelativeLabel value={run.startedAt} />
          {cost === null ? null : <span>{cost}</span>}
          {sentPr ? <span>Opened a pull request</span> : null}
        </span>
      </Link>
    </li>
  );
}

function Tasks({
  environmentId,
  project,
  name,
}: {
  readonly environmentId: EnvironmentId;
  readonly project: string;
  readonly name: string;
}) {
  const history = useEnvironmentQuery(
    serverEnvironment.botHistory({ environmentId, input: { project, name } }),
  );
  const live = useEnvironmentQuery(serverEnvironment.workflowsLive({ environmentId, input: {} }));
  const { data, error } = history;
  return (
    <section aria-label="Tasks" className="space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h3 className="font-semibold text-foreground text-sm">Tasks</h3>
        {data === null || data.month.tasks === 0 ? null : (
          <p className="text-muted-foreground text-xs">
            {`${formatBotSpend(data.month)} in the last 30 days`}
          </p>
        )}
      </div>
      {data === null ? (
        error === null ? (
          <Skeleton className="h-24" />
        ) : (
          <p className="text-muted-foreground text-sm">
            {botsUnsupportedByServer(error) ? "Update this server to see its tasks here." : error}
          </p>
        )
      ) : data.tasks.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          {`None yet. Write @${name} in the project's room, or give it an issue or a pull request from its page.`}
        </p>
      ) : (
        <>
          <ul className="divide-y overflow-hidden rounded-xl border bg-card">
            {data.tasks.map((run) => (
              <TaskRow
                key={run.runId}
                environmentId={environmentId}
                bot={name}
                run={run}
                questions={(live.data?.questions ?? []).filter(({ runId }) => runId === run.runId)}
              />
            ))}
          </ul>
          {data.more ? (
            <p className="text-muted-foreground text-xs">Older tasks are under All runs.</p>
          ) : null}
        </>
      )}
    </section>
  );
}

function Instructions({ text }: { readonly text: string }) {
  const id = useId();
  const [whole, setWhole] = useState(false);
  const [clipped, setClipped] = useState(false);
  const measure = (box: HTMLParagraphElement | null) => {
    if (!box) return;
    const update = () => setClipped(box.scrollHeight > box.clientHeight + 1);
    update();
    return observeResize(box, update);
  };
  return (
    <section aria-label="What it's told" className="space-y-2">
      <h3 className="font-semibold text-foreground text-sm">What it's told</h3>
      <p
        id={id}
        ref={measure}
        className={cn(
          "whitespace-pre-wrap break-words text-foreground text-sm leading-relaxed",
          !whole && "line-clamp-6",
        )}
      >
        {text}
      </p>
      {clipped || whole ? (
        <Button
          size="xs"
          variant="outline"
          aria-expanded={whole}
          aria-controls={id}
          onClick={() => setWhole((shown) => !shown)}
        >
          {whole ? "Show less" : "Show all"}
        </Button>
      ) : null}
    </section>
  );
}

/** One bot: what it is told, what it may do, and what it has done. */
export function BotPage({
  environmentId,
  project,
  name,
  onGone,
}: {
  readonly environmentId: EnvironmentId;
  readonly project: string;
  readonly name: string;
  /** It was deleted here. */
  readonly onGone: () => void;
}) {
  const list = useEnvironmentQuery(
    serverEnvironment.botsList({ environmentId, input: { project } }),
  );
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const canOperate = useAtomValue(serverEnvironment.setBot.permissionAtom(environmentId));
  const pauseBot = useAtomCommand(serverEnvironment.pauseBot);
  const chat = useOpenBotChat();
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const { data } = list;
  const item = data?.bots.find((bot) => bot.name === name);

  if (data === null || item === undefined) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-6">
        {data === null && list.error === null ? (
          <p className="text-muted-foreground text-sm" role="status">
            Loading the bot…
          </p>
        ) : (
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <BotIcon />
              </EmptyMedia>
              <EmptyTitle>
                {data === null ? "Could not load the bot" : `No bot @${name} in this project`}
              </EmptyTitle>
              <EmptyDescription>
                {data === null ? list.error : "It was deleted, or this link is to another server."}
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button
                size="sm"
                variant="outline"
                render={
                  <Link to="/workflows" search={{ view: "bots", env: environmentId, project }} />
                }
              >
                See the project's bots
              </Button>
            </EmptyContent>
          </Empty>
        )}
      </div>
    );
  }

  const { record, problems, dayReached } = item;
  const personal = data.personal === true;
  const paused = item.pausedAt !== undefined;
  const heldBack = botHeldBack({ paused, dayReached: dayReached !== null });
  return (
    <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-7 p-6">
        <header className="flex flex-wrap items-center gap-3">
          <BotAvatar name={name} />
          <div className="min-w-40 flex-1">
            <h2 className="truncate font-semibold text-base text-foreground">{botTitle(name)}</h2>
            <p className="text-muted-foreground text-xs">
              {heldBack === null ? (
                <span className="font-mono">@{name}</span>
              ) : (
                <span className="text-warning-foreground">
                  {paused ? "Paused. It takes no new task until you resume it." : `${heldBack}.`}
                </span>
              )}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {record === null ? null : (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!canOperate || chat.opening !== null}
                  onClick={() => void chat.open({ environmentId, project, name })}
                >
                  <MessageSquareIcon />
                  {chat.opening === null ? "Chat" : "Opening…"}
                </Button>
                {data.pauses === true ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!canOperate}
                    onClick={() =>
                      void pauseBot({ environmentId, input: { project, name, paused: !paused } })
                    }
                  >
                    {paused ? <PlayIcon /> : <PauseIcon />}
                    {paused ? "Resume" : "Pause"}
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!canOperate}
                  onClick={() => setEditing(true)}
                >
                  <PencilIcon />
                  Edit
                </Button>
              </>
            )}
            <Button
              size="icon-sm"
              variant="ghost-destructive"
              disabled={!canOperate}
              aria-label={`Delete @${name}`}
              onClick={() => setDeleting(true)}
            >
              <Trash2Icon />
            </Button>
          </div>
        </header>
        <BotAsks environmentId={environmentId} bots={[item]} />
        {record === null || item.labelProblem !== undefined ? (
          <Alert variant="warning" size="compact">
            <AlertDescription>
              {record === null ? problems.join(" ") : item.labelProblem}
            </AlertDescription>
          </Alert>
        ) : null}
        {record === null ? null : (
          <>
            <Instructions text={record.instructions} />
            {data.routines === true ? (
              <BotRoutines
                environmentId={environmentId}
                project={project}
                name={name}
                personal={personal}
              />
            ) : null}
            <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-6 gap-y-1.5 text-sm">
              {[
                { label: "Agent", value: botAgentLabel(record, providers) },
                ...botFacts(record, { personal }),
                ...(personal && data.countsChats !== true
                  ? []
                  : [
                      {
                        label: "Today",
                        value: botTodaySummary(item, { dayUsd: record.budget.dayUsd, personal }),
                      },
                    ]),
              ].map(({ label, value }) => (
                <div key={label} className="contents">
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className="break-words text-foreground">{value}</dd>
                </div>
              ))}
            </dl>
          </>
        )}
        {record === null || personal || !data.workflowsEnabled ? null : (
          <Tasks environmentId={environmentId} project={project} name={name} />
        )}
      </div>
      {editing ? (
        <BotEditor
          environmentId={environmentId}
          project={project}
          name={name}
          onClose={() => setEditing(false)}
          onDeleted={onGone}
          onSaved={() => setEditing(false)}
        />
      ) : null}
      {deleting ? (
        <DeleteBotDialog
          environmentId={environmentId}
          project={project}
          name={name}
          onClose={() => setDeleting(false)}
          onDeleted={onGone}
        />
      ) : null}
    </div>
  );
}
