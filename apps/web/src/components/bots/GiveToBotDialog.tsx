/* oxlint-disable t3code/no-untranslated-copy -- the fork's Bots UI stays English until its words join the catalogs (FORK.md) */
import { useAtomValue } from "@effect/atom-react";
import {
  BOT_SENDS,
  botHeldBack,
  botsOverviewUnsupported,
  botsToGive,
  botTitle,
} from "@t3tools/client-runtime/bot-sides";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { BOT_NOTE_MAX_CHARS, type BotDeliver, type BotItemRef } from "@t3tools/contracts/bots";
import { Link, useNavigate } from "@tanstack/react-router";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { BotIcon } from "lucide-react";
import { type ReactNode, useId, useState } from "react";

import { cn, randomUUID } from "~/lib/utils";
import { useProjects } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Alert, AlertDescription } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Label } from "../ui/label";
import { Radio, RadioGroup } from "../ui/radio-group";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Skeleton } from "../ui/skeleton";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { BotAvatar } from "./BotAvatar";
import { BotsOff } from "./BotsOff";

/** The "Give to a bot" action of an issue's or pull request's page: whether this person has it, and its dialog. */
export function useGiveToBot({
  environmentId,
  item,
  label,
}: {
  readonly environmentId: EnvironmentId;
  readonly item: BotItemRef;
  /** The item as its page names it: "acme/web#12". */
  readonly label: string;
}): { readonly allowed: boolean; readonly open: () => void; readonly dialog: ReactNode } {
  const allowed = useAtomValue(serverEnvironment.giveToBot.permissionAtom(environmentId));
  const [open, setOpen] = useState(false);
  return {
    allowed,
    open: () => setOpen(true),
    dialog: open ? (
      <GiveToBotDialog
        environmentId={environmentId}
        item={item}
        label={label}
        onClose={() => setOpen(false)}
      />
    ) : null,
  };
}

const sends = (deliver: BotDeliver | undefined) =>
  deliver === undefined ? null : BOT_SENDS[deliver];

/** The same action as a button of its own, for a page with no menu. */
export function GiveToBotButton(props: Parameters<typeof useGiveToBot>[0]) {
  const { allowed, open, dialog } = useGiveToBot(props);
  if (!allowed) return null;
  return (
    <>
      <SharedTooltipTrigger
        render={
          <Button size="icon-xs" variant="ghost" aria-label="Give to a bot" onClick={open}>
            <BotIcon />
          </Button>
        }
        label="Give to a bot"
      />
      {dialog}
    </>
  );
}

function GiveToBotDialog({
  environmentId,
  item,
  label,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly item: BotItemRef;
  readonly label: string;
  readonly onClose: () => void;
}) {
  const id = useId();
  const navigate = useNavigate();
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
  const [press, setPress] = useState(randomUUID);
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
      if (isAtomCommandInterrupted(result)) return;
      const failure = squashAtomCommandFailure(result);
      setError(failure instanceof Error ? failure.message : String(failure));
      return;
    }
    const { runId } = result.value;
    onClose();
    toastManager.add({
      type: "success",
      title: `${botTitle(bot.name)} is on ${label}`,
      actionProps: {
        children: "Open run",
        onClick: () =>
          void navigate({ to: "/workflows", search: { env: environmentId, run: runId } }),
      },
    });
  };

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !giving) onClose();
      }}
    >
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>Give to a bot</DialogTitle>
          <DialogDescription>
            {`The bot reads ${label} and does what its instructions say, in a checkout of its own.`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {toGive === null ? (
            overview.error === null ? (
              <div className="grid gap-2" aria-busy aria-label="Loading bots">
                <Skeleton className="h-14" />
                <Skeleton className="h-14" />
              </div>
            ) : (
              <Alert variant="error">
                <AlertDescription>{overview.error}</AlertDescription>
              </Alert>
            )
          ) : toGive.state === "off" ? (
            <BotsOff environmentId={environmentId} onTurnedOn={overview.refresh} />
          ) : toGive.state === "ready" ? (
            <form
              id={`${id}-form`}
              className="grid gap-4"
              onSubmit={(event) => {
                event.preventDefault();
                void submit();
              }}
            >
              <RadioGroup
                aria-label="Bot"
                value={bot?.name ?? null}
                onValueChange={(name) => {
                  setChosen(name);
                  setPress(randomUUID());
                }}
              >
                {bots.map(({ name, about, deliver, paused, dayReached }) => {
                  const heldBack = botHeldBack({ paused, dayReached });
                  return (
                    <label
                      key={name}
                      className={cn(
                        "flex items-center gap-3 rounded-lg border px-3 py-2.5 text-sm",
                        name === bot?.name ? "border-ring/60 bg-accent/40" : "border-border",
                        heldBack === null ? "cursor-pointer" : "opacity-64",
                      )}
                    >
                      <BotAvatar name={name} size="sm" />
                      <span className="grid min-w-0 flex-1 gap-0.5">
                        <span className="flex flex-wrap items-center gap-x-2 gap-y-1 font-medium text-foreground">
                          {botTitle(name)}
                          {sends(deliver) === null ? null : (
                            <Badge size="sm" variant="outline">
                              {sends(deliver)}
                            </Badge>
                          )}
                        </span>
                        <span className="line-clamp-2 text-muted-foreground text-xs">
                          {heldBack ?? about}
                        </span>
                      </span>
                      <Radio value={name} disabled={heldBack !== null} />
                    </label>
                  );
                })}
              </RadioGroup>
              <div className="grid gap-1.5">
                <Label htmlFor={`${id}-note`}>Anything to add?</Label>
                <Textarea
                  id={`${id}-note`}
                  aria-describedby={`${id}-hint`}
                  placeholder="Optional"
                  rows={3}
                  maxLength={BOT_NOTE_MAX_CHARS}
                  value={note}
                  onChange={(event) => {
                    setNote(event.target.value);
                    setPress(randomUUID());
                  }}
                />
                <p id={`${id}-hint`} className="text-muted-foreground text-xs">
                  {`The bot follows what you write here. What ${item.kind === "issue" ? "the issue" : "the pull request"} says is only information to it.`}
                </p>
              </div>
              {error === null ? null : (
                <Alert variant="error">
                  <AlertDescription>{error}</AlertDescription>
                </Alert>
              )}
            </form>
          ) : (
            <p className="text-muted-foreground text-sm">
              {toGive.state === "outdated"
                ? "This server is an older version, which can't do this yet. Update it first."
                : `${project?.title ?? "This project"} has no bots yet.`}
            </p>
          )}
        </DialogPanel>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" disabled={giving} />}>Cancel</DialogClose>
          {toGive?.state === "ready" ? (
            <Button type="submit" form={`${id}-form`} disabled={giving || bot === undefined}>
              {giving ? "Giving…" : bot === undefined ? "Give" : `Give to ${botTitle(bot.name)}`}
            </Button>
          ) : toGive?.state === "none" && project !== undefined ? (
            <Button
              render={
                <Link
                  to="/workflows"
                  search={{ view: "bots", env: environmentId, project: project.workspaceRoot }}
                />
              }
            >
              Add a bot
            </Button>
          ) : null}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
