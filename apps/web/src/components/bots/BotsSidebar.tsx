/* oxlint-disable t3code/no-untranslated-copy -- the fork's Bots UI stays English until its words join the catalogs (FORK.md) */
import {
  botStanding,
  botTitle,
  type BotSection,
  type BotSectionItem,
} from "@t3tools/client-runtime/bot-sides";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { Link, useLocation, useParams, useSearch } from "@tanstack/react-router";
import {
  BrainIcon,
  CalendarClockIcon,
  CircleAlertIcon,
  LayoutGridIcon,
  ListChecksIcon,
  type LucideIcon,
  PlusIcon,
  UsersIcon,
} from "lucide-react";
import type { ReactElement, ReactNode } from "react";

import { isElectron } from "~/env";
import { cn } from "~/lib/utils";
import { useQuietThreadShell } from "../../state/entities";
import { SidebarChromeFooter, SidebarChromeHeader } from "../sidebar/SidebarChrome";
import { Badge } from "../ui/badge";
import {
  SidebarContent,
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebarMobile,
} from "../ui/sidebar";
import { useWorkflowEnvironmentIds } from "../workflows/useWorkflowEnvironmentIds";
import { BotAvatar } from "./BotAvatar";
import { useBotsEnvironmentIds, useBotsNeedYou } from "./botsEnvironments";
import { BOT_TONE_DOT, BOT_TONE_TEXT } from "./botTones";
import { useBotsServers } from "./useBotsServers";
import { useOpenBotChat } from "./useOpenBotChat";

function NavItem({
  icon: Icon,
  label,
  active = false,
  trailing,
  link,
}: {
  readonly icon: LucideIcon;
  readonly label: string;
  readonly active?: boolean;
  readonly trailing?: ReactNode;
  readonly link: ReactElement<Record<string, unknown>>;
}) {
  return (
    <SidebarMenuItem>
      <SidebarMenuButton isActive={active} render={link}>
        <Icon />
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {trailing}
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

function BotRow({
  section,
  bot,
  active,
  onOpen,
}: {
  readonly section: BotSection;
  readonly bot: BotSectionItem;
  readonly active: boolean;
  readonly onOpen: () => void;
}) {
  const chat = useQuietThreadShell(
    bot.chatThreadId === null
      ? null
      : { environmentId: section.environmentId, threadId: ThreadId.make(bot.chatThreadId) },
  );
  const { tone, text } = botStanding(bot, chat);
  const dot = BOT_TONE_DOT[tone];
  return (
    <SidebarMenuItem>
      <SidebarMenuButton size="lg" isActive={active} onClick={onOpen}>
        <BotAvatar name={bot.name} size="sm" />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-foreground">{botTitle(bot.name)}</span>
          <span className={cn("truncate font-normal text-xs", BOT_TONE_TEXT[tone])}>{text}</span>
        </span>
        {dot === undefined ? null : (
          <span aria-hidden className={cn("size-2 shrink-0 rounded-full", dot)} />
        )}
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

function SectionGroup({
  section,
  activeThreadId,
  managed,
  onOpenBot,
  onNavigate,
}: {
  readonly section: BotSection;
  readonly activeThreadId: string | undefined;
  readonly managed: boolean;
  readonly onOpenBot: (bot: BotSectionItem) => void;
  readonly onNavigate: () => void;
}) {
  const title = section.personal ? "Your bots" : section.title;
  return (
    <SidebarGroup>
      <Link
        to="/workflows"
        search={{ view: "bots", env: section.environmentId, project: section.project }}
        onClick={onNavigate}
        aria-current={managed ? "page" : undefined}
        aria-label={`Manage ${section.personal ? "your bots" : `${section.title}'s bots`}`}
        className="mb-0.5 flex min-w-0 items-baseline gap-1.5 rounded-md px-(--sidebar-row-content-inset) py-1 text-muted-foreground text-xs outline-hidden ring-ring hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset aria-[current=page]:text-foreground"
      >
        <span className="truncate font-medium">{title}</span>
        {section.server === null ? null : <span className="truncate">{section.server}</span>}
      </Link>
      <SidebarMenu>
        {section.bots.map((bot) => (
          <BotRow
            key={bot.name}
            section={section}
            bot={bot}
            active={bot.chatThreadId !== null && bot.chatThreadId === activeThreadId}
            onOpen={() => onOpenBot(bot)}
          />
        ))}
        {section.room === null || section.room.environment !== undefined ? null : (
          <NavItem
            icon={UsersIcon}
            label="Room"
            active={section.room.threadId === activeThreadId}
            link={
              <Link
                to="/$environmentId/$threadId"
                params={{
                  environmentId: section.environmentId,
                  threadId: ThreadId.make(section.room.threadId),
                }}
                onClick={onNavigate}
              />
            }
          />
        )}
      </SidebarMenu>
    </SidebarGroup>
  );
}

/** The Bots side's sidebar: what waits for you, then every bot, each opening its chat. */
export function BotsSidebar() {
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const { sections, loading } = useBotsServers();
  const { open } = useOpenBotChat();
  const needYou = useBotsNeedYou();
  const servers = useBotsEnvironmentIds();
  const running = useWorkflowEnvironmentIds();
  // Needs you, Runs and Memory show the tasks of projects' bots, which need workflows; your own bots have none.
  const tasksOff = servers.length > 0 && running.length === 0;
  const onPage = useLocation({ select: ({ pathname }) => /^\/workflows\/?$/u.test(pathname) });
  const search: {
    readonly view?: string;
    readonly env?: string;
    readonly project?: string;
    readonly add?: boolean;
    readonly definitions?: boolean;
    readonly file?: string;
  } = useSearch({ strict: false });
  const { threadId } = useParams({ strict: false });
  const activeThreadId = onPage ? undefined : threadId;
  const close = () => {
    if (isMobile) setOpenMobile(false);
  };
  const editing = search.definitions === true || search.file !== undefined;
  const view = onPage && !editing ? (search.view ?? "runs") : null;
  const isManaged = (environmentId: EnvironmentId, project: string) =>
    view === "bots" &&
    search.project === project &&
    (search.env === undefined || search.env === environmentId);
  return (
    <>
      <SidebarChromeHeader isElectron={isElectron} />
      <SidebarContent>
        <SidebarGroup>
          <SidebarMenu>
            <NavItem
              icon={PlusIcon}
              label="New bot"
              link={<Link to="/workflows" search={{ view: "bots", add: true }} onClick={close} />}
            />
            <NavItem
              icon={LayoutGridIcon}
              label="All bots"
              active={view === "bots" && search.project === undefined}
              link={<Link to="/workflows" search={{ view: "bots" }} onClick={close} />}
            />
            {tasksOff ? null : (
              <NavItem
                icon={CircleAlertIcon}
                label="Needs you"
                active={view === "queue"}
                trailing={
                  needYou.count === 0 ? undefined : (
                    <Badge size="sm" variant="warning">
                      {needYou.count}
                    </Badge>
                  )
                }
                link={
                  <Link
                    to="/workflows"
                    search={{
                      view: "queue",
                      ...(needYou.first === null ? {} : { env: needYou.first }),
                    }}
                    onClick={close}
                  />
                }
              />
            )}
            <NavItem
              icon={CalendarClockIcon}
              label="Schedule"
              link={<Link to="/settings/scheduled-tasks" onClick={close} />}
            />
            {tasksOff ? null : (
              <>
                <NavItem
                  icon={ListChecksIcon}
                  label="Runs"
                  active={onPage && (view === "runs" || editing)}
                  link={<Link to="/workflows" search={{}} onClick={close} />}
                />
                <NavItem
                  icon={BrainIcon}
                  label="Memory"
                  active={view === "memory"}
                  link={<Link to="/workflows" search={{ view: "memory" }} onClick={close} />}
                />
              </>
            )}
          </SidebarMenu>
        </SidebarGroup>
        {sections
          .filter(({ bots, room }) => bots.length > 0 || room !== null)
          .map((section) => (
            <SectionGroup
              key={section.key}
              section={section}
              activeThreadId={activeThreadId}
              managed={isManaged(section.environmentId, section.project)}
              onNavigate={close}
              onOpenBot={(bot) => {
                close();
                void open({ ...section, ...bot });
              }}
            />
          ))}
        {loading && sections.length === 0 ? (
          <p role="status" className="px-4 py-2 text-muted-foreground text-xs">
            Loading bots…
          </p>
        ) : null}
      </SidebarContent>
      <SidebarChromeFooter isElectron={isElectron} />
    </>
  );
}
