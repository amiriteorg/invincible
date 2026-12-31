/* oxlint-disable t3code/no-untranslated-copy -- the fork's Bots UI stays English until its words join the catalogs (FORK.md) */
import { useAtomValue } from "@effect/atom-react";
import {
  botStanding,
  botTitle,
  type BotSection,
  type BotSectionItem,
} from "@t3tools/client-runtime/bot-sides";
import { botStartersOf, type BotStarter } from "@t3tools/client-runtime/bots";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { Link } from "@tanstack/react-router";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { BotIcon, ChevronDownIcon, InfoIcon, PlusIcon, UsersIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import { useProjects, useQuietThreadShell } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { BotAsks } from "./BotAsks";
import { BotAvatar } from "./BotAvatar";
import { BotEditor } from "./BotEditor";
import { BotsOff } from "./BotsOff";
import { StarterGrid } from "./BotStarters";
import { BOT_TONE_DOT, BOT_TONE_TEXT } from "./botTones";
import { useBotsServers } from "./useBotsServers";
import { useOpenBotChat } from "./useOpenBotChat";

function useStanding(section: BotSection, bot: BotSectionItem) {
  const chat = useQuietThreadShell(
    bot.chatThreadId === null
      ? null
      : { environmentId: section.environmentId, threadId: ThreadId.make(bot.chatThreadId) },
  );
  return botStanding(bot, chat);
}

interface BotEntryProps {
  readonly section: BotSection;
  readonly bot: BotSectionItem;
  readonly opening: boolean;
  readonly onOpen: () => void;
}

/** To a bot's own page, beside the entry that opens its chat. */
function AboutBot({ section, bot }: Pick<BotEntryProps, "section" | "bot">) {
  const { environmentId: env, project } = section;
  return (
    <SharedTooltipTrigger
      render={
        <Button
          size="icon-sm"
          variant="ghost-muted"
          aria-label={`About ${botTitle(bot.name)}`}
          render={<Link to="/workflows" search={{ view: "bots", env, project, bot: bot.name }} />}
        >
          <InfoIcon />
        </Button>
      }
      label="What it does, and its settings"
    />
  );
}

/** One of the owner's own bots. The whole card opens its chat. */
function BotTile({ section, bot, opening, onOpen }: BotEntryProps) {
  const { tone, text } = useStanding(section, bot);
  const dot = BOT_TONE_DOT[tone];
  return (
    <div className="relative">
      <button
        type="button"
        disabled={opening}
        onClick={onOpen}
        className="flex h-full w-full cursor-pointer items-start gap-3 rounded-xl border bg-card p-3.5 pr-11 text-left outline-hidden transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-64"
      >
        <BotAvatar name={bot.name} />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            <span className="truncate font-medium text-foreground text-sm">
              {botTitle(bot.name)}
            </span>
            {dot === undefined ? null : (
              <span aria-hidden className={cn("size-2 shrink-0 rounded-full", dot)} />
            )}
          </span>
          <span className={cn("mt-0.5 line-clamp-2 text-xs leading-relaxed", BOT_TONE_TEXT[tone])}>
            {opening ? "Opening its chat…" : text}
          </span>
        </span>
      </button>
      <div className="absolute top-2 right-2">
        <AboutBot section={section} bot={bot} />
      </div>
    </div>
  );
}

function BotLine({ section, bot, opening, onOpen }: BotEntryProps) {
  const { tone, text } = useStanding(section, bot);
  const dot = BOT_TONE_DOT[tone];
  return (
    <div className="flex items-center pr-2">
      <button
        type="button"
        disabled={opening}
        onClick={onOpen}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 px-3.5 py-2.5 text-left outline-hidden transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-64"
      >
        <BotAvatar name={bot.name} size="sm" />
        <span className="w-32 shrink-0 truncate font-medium text-foreground text-sm">
          {botTitle(bot.name)}
        </span>
        <span className={cn("min-w-0 flex-1 truncate text-xs", BOT_TONE_TEXT[tone])}>
          {opening ? "Opening its chat…" : text}
        </span>
        {dot === undefined ? null : (
          <span aria-hidden className={cn("size-2 shrink-0 rounded-full", dot)} />
        )}
      </button>
      <AboutBot section={section} bot={bot} />
    </div>
  );
}

function Section({
  title,
  detail,
  action,
  children,
}: {
  readonly title: string;
  readonly detail?: string | undefined;
  readonly action?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <section aria-label={title} className="space-y-3">
      <div className="flex min-h-7 flex-wrap items-center justify-between gap-3">
        <div className={detail === undefined ? "min-w-0" : "min-w-0 flex-1 basis-56"}>
          <h2 className="truncate font-semibold text-foreground text-sm">{title}</h2>
          {detail === undefined ? null : <p className="text-muted-foreground text-xs">{detail}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

const byServer = (title: string, section: BotSection) =>
  section.server === null ? title : `${title} on ${section.server}`;

/** The Bots side's first page: what waits for you, your own bots, your projects' bots, and new ones to add. */
export function BotsHome({
  add,
  onAdd,
}: {
  /** The ready-made bots are asked for, not only shown because there are no bots yet. */
  readonly add: boolean;
  readonly onAdd: (add: boolean) => void;
}) {
  const { servers, sections, loading } = useBotsServers();
  const projects = useProjects();
  const chat = useOpenBotChat();
  const openBotHome = useAtomCommand(serverEnvironment.openBotHome, { reportFailure: false });
  const [pickedServer, setPickedServer] = useState<EnvironmentId | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editor, setEditor] = useState<{
    readonly environmentId: EnvironmentId;
    readonly project: string;
    readonly starter?: BotStarter;
  } | null>(null);

  const personal = sections.filter((section) => section.personal && section.bots.length > 0);
  const work = sections.filter((section) => !section.personal);
  const homes = servers.filter(({ overview }) => overview !== null);
  const home = homes.find(({ environmentId }) => environmentId === pickedServer) ?? homes[0];
  const canAdd = useAtomValue(
    serverEnvironment.openBotHome.permissionAtom(home?.environmentId ?? null),
  );
  const taken = new Set(
    personal.flatMap((section) =>
      section.environmentId === home?.environmentId ? section.bots.map(({ name }) => name) : [],
    ),
  );
  const withBots = new Set(
    sections.map(({ environmentId, project }) => `${environmentId}:${project}`),
  );
  const isOff = ({ overview }: (typeof servers)[number]) => overview?.workflowsEnabled === false;
  const withoutBots = projects.filter(
    (project) =>
      project.archivedAt == null &&
      project.isScratch !== true &&
      !withBots.has(`${project.environmentId}:${project.workspaceRoot}`),
  );
  const others = withoutBots.filter((project) =>
    servers.some((server) => server.environmentId === project.environmentId && !isOff(server)),
  );
  const outdated = servers.filter((server) => server.outdated);
  const failed = servers.filter((server) => server.error !== null && !server.outdated);
  const off = servers.filter(
    (server) =>
      isOff(server) &&
      [...withoutBots, ...work].some(({ environmentId }) => environmentId === server.environmentId),
  );
  const showStarters = home !== undefined && (add || personal.length === 0);

  const addBot = async (starter: BotStarter | null) => {
    if (home === undefined || preparing) return;
    setError(null);
    setPreparing(true);
    const result = await openBotHome({ environmentId: home.environmentId, input: {} });
    setPreparing(false);
    if (AsyncResult.isFailure(result)) {
      if (isAtomCommandInterrupted(result)) return;
      const failure = squashAtomCommandFailure(result);
      setError(failure instanceof Error ? failure.message : String(failure));
      return;
    }
    setEditor({
      environmentId: home.environmentId,
      project: result.value.project,
      ...(starter === null ? {} : { starter }),
    });
  };

  const starters = showStarters ? (
    <Section
      title={personal.length === 0 ? "Start with one of these" : "Add a bot"}
      detail="Each has its own chat, remembers what you tell it, and can come back on a schedule."
      action={
        <div className="flex flex-wrap items-center gap-2">
          {homes.length > 1 ? (
            <Select
              value={home.environmentId}
              onValueChange={(value) => {
                if (value !== null) setPickedServer(value);
              }}
            >
              <SelectTrigger size="sm" className="w-auto max-w-56" aria-label="Server it lives on">
                <SelectValue>{home.label}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {homes.map(({ environmentId, label }) => (
                  <SelectItem key={environmentId} value={environmentId}>
                    {label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : null}
          <Button
            size="sm"
            variant="outline"
            disabled={!canAdd || preparing}
            onClick={() => void addBot(null)}
          >
            Write your own
          </Button>
          {personal.length > 0 ? (
            <Button size="sm" variant="ghost" onClick={() => onAdd(false)}>
              Close
            </Button>
          ) : null}
        </div>
      }
    >
      <StarterGrid
        starters={botStartersOf("personal")}
        taken={taken}
        disabled={!canAdd || preparing}
        onPick={(starter) => void addBot(starter)}
      />
    </Section>
  ) : null;

  return (
    <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-8 p-6">
        {servers.map(({ environmentId, questions, overview }) =>
          questions.length === 0 || overview === null ? null : (
            <BotAsks
              key={environmentId}
              environmentId={environmentId}
              bots={overview.projects.flatMap(({ bots }) => bots)}
            />
          ),
        )}
        {error === null ? null : (
          <Alert variant="error" size="compact">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        {add ? starters : null}
        {personal.map((section, index) => (
          <Section
            key={section.key}
            title={byServer("Your bots", section)}
            action={
              index === 0 && !add ? (
                <Button size="sm" variant="outline" onClick={() => onAdd(true)}>
                  <PlusIcon />
                  New bot
                </Button>
              ) : undefined
            }
          >
            <div className="grid gap-2.5 sm:grid-cols-2">
              {section.bots.map((bot) => (
                <BotTile
                  key={bot.name}
                  section={section}
                  bot={bot}
                  opening={chat.opening === `${section.environmentId}:${bot.name}`}
                  onOpen={() => void chat.open({ ...section, ...bot })}
                />
              ))}
            </div>
          </Section>
        ))}
        {add ? null : starters}
        {work.map((section) => (
          <Section
            key={section.key}
            title={byServer(section.title, section)}
            action={
              <Button
                size="sm"
                variant="ghost"
                aria-label={`Manage ${section.title}'s bots`}
                render={
                  <Link
                    to="/workflows"
                    search={{ view: "bots", env: section.environmentId, project: section.project }}
                  />
                }
              >
                Manage
              </Button>
            }
          >
            <div className="divide-y overflow-hidden rounded-xl border bg-card">
              {section.bots.map((bot) => (
                <BotLine
                  key={bot.name}
                  section={section}
                  bot={bot}
                  opening={chat.opening === `${section.environmentId}:${bot.name}`}
                  onOpen={() => void chat.open({ ...section, ...bot })}
                />
              ))}
              {section.room === null || section.room.environment !== undefined ? null : (
                <Link
                  to="/$environmentId/$threadId"
                  params={{
                    environmentId: section.environmentId,
                    threadId: ThreadId.make(section.room.threadId),
                  }}
                  className="flex items-center gap-3 px-3.5 py-2.5 outline-hidden transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  <span className="flex size-7 shrink-0 items-center justify-center text-muted-foreground">
                    <UsersIcon aria-hidden className="size-4" />
                  </span>
                  <span className="w-32 shrink-0 font-medium text-foreground text-sm">Room</span>
                  <span className="min-w-0 flex-1 truncate text-muted-foreground text-xs">
                    All of this project's bots in one chat
                  </span>
                </Link>
              )}
            </div>
          </Section>
        ))}
        {others.length === 0 ? null : (
          <Section
            title={work.length === 0 ? "Bots for your code" : "Another project"}
            detail="A project's bots work on its code, each task in a checkout of its own."
          >
            <Menu>
              <MenuTrigger render={<Button size="sm" variant="outline" />}>
                Add bots to a project
                <ChevronDownIcon />
              </MenuTrigger>
              <MenuPopup align="start">
                {others.map((project) => (
                  <MenuItem
                    key={`${project.environmentId}:${project.id}`}
                    render={
                      <Link
                        to="/workflows"
                        search={{
                          view: "bots",
                          env: project.environmentId,
                          project: project.workspaceRoot,
                        }}
                      />
                    }
                  >
                    {servers.length > 1
                      ? `${project.title}, ${servers.find(({ environmentId }) => environmentId === project.environmentId)?.label}`
                      : project.title}
                  </MenuItem>
                ))}
              </MenuPopup>
            </Menu>
          </Section>
        )}
        {off.map(({ environmentId }) => (
          <div key={environmentId} className="rounded-xl border border-dashed py-6">
            <BotsOff environmentId={environmentId} besideOwn onTurnedOn={() => undefined} />
          </div>
        ))}
        {outdated.length === 0 ? null : (
          <p className="text-muted-foreground text-xs">
            {`Update ${outdated.map(({ label }) => label).join(" and ")} to see its bots here.`}
          </p>
        )}
        {failed.map((server) => (
          <Alert key={server.environmentId} variant="error" size="compact">
            <AlertDescription>{`${server.label}: ${server.error}`}</AlertDescription>
          </Alert>
        ))}
        {loading && sections.length === 0 ? (
          <p role="status" className="text-muted-foreground text-sm">
            Loading bots…
          </p>
        ) : servers.length === 0 ? (
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <BotIcon />
              </EmptyMedia>
              <EmptyTitle>No server connected</EmptyTitle>
              <EmptyDescription>
                Bots live on your servers. They show here when one connects.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : null}
      </div>
      {editor === null ? null : (
        <BotEditor
          key={`${editor.environmentId}:${editor.starter?.name ?? "new"}`}
          environmentId={editor.environmentId}
          project={editor.project}
          starter={editor.starter}
          onClose={() => setEditor(null)}
          onSaved={(name) => {
            void chat.open({
              environmentId: editor.environmentId,
              project: editor.project,
              name,
              say: editor.starter?.say,
            });
          }}
        />
      )}
    </div>
  );
}
