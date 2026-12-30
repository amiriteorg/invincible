/* oxlint-disable t3code/no-untranslated-copy -- the fork's Bots UI stays English until its words join the catalogs (FORK.md) */
// A bot's routines (fork/workflows/BOTS.md, "Routines"). A suggestion can quote an issue or another bot, so its whole
// text is shown before it can be approved, and always as plain text.
import { useAtomValue } from "@effect/atom-react";
import {
  ROUTINE_FORMS,
  routineCaution,
  type RoutineForm,
  routinesAbout,
} from "@t3tools/client-runtime/bots";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  BOT_ROUTINE_MAX_CHARS,
  BOT_ROUTINE_TITLE_MAX_CHARS,
  type BotRoutine,
  type BotRoutineSuggestion,
} from "@t3tools/contracts/bots";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { ChevronDownIcon, PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useId, useState } from "react";

import { textDirection } from "~/textDirection";

import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Alert, AlertDescription } from "../ui/alert";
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
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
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
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Skeleton } from "../ui/skeleton";
import { Textarea } from "../ui/textarea";

interface BotRef {
  readonly environmentId: EnvironmentId;
  readonly project: string;
  readonly name: string;
}

/** The save and the removal, each resolving to why it didn't happen, or null when it did. */
function useRoutineChanges({ environmentId, project, name }: BotRef) {
  const save = useAtomCommand(serverEnvironment.saveBotRoutine, { reportFailure: false });
  const remove = useAtomCommand(serverEnvironment.removeBotRoutine, { reportFailure: false });
  const refusal = (result: Awaited<ReturnType<typeof save | typeof remove>>) => {
    if (!AsyncResult.isFailure(result)) return null;
    if (isAtomCommandInterrupted(result)) return "It was cut short. Try again.";
    const failure = squashAtomCommandFailure(result);
    return failure instanceof Error ? failure.message : String(failure);
  };
  return {
    save: async (routine: Pick<BotRoutine, "title" | "text"> & { readonly id?: string }) =>
      refusal(await save({ environmentId, input: { project, name, ...routine } })),
    remove: async (id: string) =>
      refusal(await remove({ environmentId, input: { project, name, id } })),
  };
}

type RoutineChanges = ReturnType<typeof useRoutineChanges>;

function RoutineText({ text }: { readonly text: string }) {
  return (
    <p
      dir={textDirection(text)}
      className="whitespace-pre-wrap break-words text-foreground text-sm leading-relaxed"
    >
      {text}
    </p>
  );
}

function Suggestion({
  bot,
  routine,
  replaced,
  canChange,
  changes,
  onEdit,
}: {
  readonly bot: string;
  readonly routine: BotRoutineSuggestion;
  /** The approved routine it would take the place of. */
  readonly replaced: BotRoutine | undefined;
  readonly canChange: boolean;
  readonly changes: RoutineChanges;
  readonly onEdit: () => void;
}) {
  const titleId = useId();
  const [changing, setChanging] = useState<"approve" | "decline" | "done" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const caution = routineCaution(routine);
  const change = async (kind: "approve" | "decline") => {
    if (changing !== null) return;
    setChanging(kind);
    setError(null);
    const { id, title, text } = routine;
    const refused = await (kind === "approve"
      ? changes.save({ id, title, text })
      : changes.remove(id));
    setChanging(refused === null ? "done" : null);
    setError(refused);
  };
  // Answered, it is gone at once, even while the list that no longer has it can't be read.
  if (changing === "done") return null;
  return (
    <article
      aria-labelledby={titleId}
      className="space-y-2.5 rounded-xl border border-info/40 bg-card p-3.5"
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <h4 id={titleId} className="min-w-0 break-words font-medium text-foreground text-sm">
          {routine.title}
        </h4>
        <Badge size="sm" variant="info">
          Suggested
        </Badge>
      </div>
      <RoutineText text={routine.text} />
      {replaced === undefined ? null : (
        <Collapsible>
          <CollapsibleTrigger
            render={<Button size="xs" variant="outline" className="group max-w-full" />}
          >
            <ChevronDownIcon className="group-data-panel-open:rotate-180" />
            <span className="truncate">{`Replaces “${replaced.title}”`}</span>
          </CollapsibleTrigger>
          <CollapsiblePanel>
            <div className="mt-2 border-l-2 pl-3 opacity-80">
              <RoutineText text={replaced.text} />
            </div>
          </CollapsiblePanel>
        </Collapsible>
      )}
      {caution === null ? null : (
        <p className="text-warning-foreground text-xs leading-relaxed">{caution}</p>
      )}
      {error === null ? null : (
        <p role="alert" className="text-destructive-foreground text-xs">
          {error}
        </p>
      )}
      {canChange ? (
        <div className="flex flex-wrap gap-1.5">
          <Button
            size="sm"
            aria-label={`Approve ${routine.title}`}
            disabled={changing !== null}
            onClick={() => void change("approve")}
          >
            {changing === "approve" ? "Approving…" : "Approve"}
          </Button>
          <Button
            size="sm"
            variant="outline"
            aria-label={`Edit ${routine.title} before approving it`}
            disabled={changing !== null}
            onClick={onEdit}
          >
            Edit first
          </Button>
          <Button
            size="sm"
            variant="ghost-destructive"
            aria-label={`Turn down ${routine.title}`}
            title={`@${bot} won't suggest it again`}
            disabled={changing !== null}
            onClick={() => void change("decline")}
          >
            {changing === "decline" ? "Turning down…" : "Turn down"}
          </Button>
        </div>
      ) : null}
    </article>
  );
}

function Approved({
  routine,
  canChange,
  onEdit,
  onRemove,
}: {
  readonly routine: BotRoutine;
  readonly canChange: boolean;
  readonly onEdit: () => void;
  readonly onRemove: () => void;
}) {
  return (
    <Collapsible render={<li />}>
      <div className="flex items-center gap-1 pr-2">
        <CollapsibleTrigger className="group flex min-w-0 flex-1 items-center gap-2 px-3.5 py-2.5 text-left text-foreground text-sm outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
          <ChevronDownIcon
            aria-hidden
            className="size-3.5 shrink-0 -rotate-90 text-muted-foreground group-data-panel-open:rotate-0"
          />
          <span className="min-w-0 break-words">{routine.title}</span>
        </CollapsibleTrigger>
        {canChange ? (
          <>
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={`Edit ${routine.title}`}
              onClick={onEdit}
            >
              <PencilIcon />
            </Button>
            <Button
              size="icon-xs"
              variant="ghost-destructive"
              aria-label={`Remove ${routine.title}`}
              onClick={onRemove}
            >
              <Trash2Icon />
            </Button>
          </>
        ) : null}
      </div>
      <CollapsiblePanel>
        <div className="pr-3.5 pb-3 pl-9">
          <RoutineText text={routine.text} />
        </div>
      </CollapsiblePanel>
    </Collapsible>
  );
}

interface Draft {
  readonly form: RoutineForm;
  readonly routine: BotRoutine | null;
}

function RoutineDialog({
  draft,
  changes,
  onClose,
}: {
  readonly draft: Draft;
  readonly changes: RoutineChanges;
  readonly onClose: () => void;
}) {
  const id = useId();
  const [title, setTitle] = useState(draft.routine?.title ?? "");
  const [text, setText] = useState(draft.routine?.text ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const copy = ROUTINE_FORMS[draft.form];
  const ready = title.trim() !== "" && text.trim() !== "";
  const submit = async () => {
    if (saving || !ready) return;
    setSaving(true);
    setError(null);
    const refused = await changes.save({
      ...(draft.routine === null ? {} : { id: draft.routine.id }),
      title: title.trim(),
      text: text.trim(),
    });
    setSaving(false);
    if (refused === null) onClose();
    else setError(refused);
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>{copy.title}</DialogTitle>
          <DialogDescription>The bot follows it as your words, when it fits.</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            id={`${id}-form`}
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-title`}>When it applies</Label>
              <Input
                id={`${id}-title`}
                placeholder="Checking the docs' links"
                maxLength={BOT_ROUTINE_TITLE_MAX_CHARS}
                value={title}
                onChange={(event) => setTitle(event.target.value)}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-text`}>What to do</Label>
              <Textarea
                id={`${id}-text`}
                rows={8}
                maxLength={BOT_ROUTINE_MAX_CHARS}
                value={text}
                onChange={(event) => setText(event.target.value)}
              />
            </div>
            {error === null ? null : (
              <Alert variant="error">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
          </form>
        </DialogPanel>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" disabled={saving} />}>Cancel</DialogClose>
          <Button type="submit" form={`${id}-form`} disabled={saving || !ready}>
            {saving ? copy.saving : copy.save}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function RemoveDialog({
  bot,
  routine,
  changes,
  onClose,
}: {
  readonly bot: string;
  readonly routine: BotRoutine;
  readonly changes: RoutineChanges;
  readonly onClose: () => void;
}) {
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirm = async () => {
    if (removing) return;
    setRemoving(true);
    setError(null);
    const refused = await changes.remove(routine.id);
    setRemoving(false);
    if (refused === null) onClose();
    else setError(refused);
  };
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open && !removing) onClose();
      }}
    >
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>Remove this routine?</AlertDialogTitle>
          <AlertDialogDescription>
            {`@${bot} is no longer given “${routine.title}”, from its next task or chat message.`}
          </AlertDialogDescription>
          {error === null ? null : (
            <Alert variant="error" size="compact">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" disabled={removing} />}>
            Cancel
          </AlertDialogClose>
          <Button variant="destructive" disabled={removing} onClick={() => void confirm()}>
            {removing ? "Removing…" : "Remove"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}

/** How a bot does what it is asked for often: what it suggests, for the owner to answer, and what they approved. */
export function BotRoutines({
  personal,
  ...bot
}: BotRef & {
  /** One of the owner's own, which has no tasks to suggest one from. */
  readonly personal: boolean;
}) {
  const { environmentId, project, name } = bot;
  const { data, error, refresh } = useEnvironmentQuery(
    serverEnvironment.botRoutines({ environmentId, input: { project, name } }),
  );
  const canChange = useAtomValue(serverEnvironment.saveBotRoutine.permissionAtom(environmentId));
  const changes = useRoutineChanges(bot);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [removing, setRemoving] = useState<BotRoutine | null>(null);
  return (
    <section aria-label="Routines" className="space-y-3">
      <div className="space-y-1">
        <div className="flex min-h-7 items-center justify-between gap-3">
          <h3 className="font-semibold text-foreground text-sm">Routines</h3>
          {canChange && data !== null ? (
            <Button
              size="xs"
              variant="outline"
              onClick={() => setDraft({ form: "new", routine: null })}
            >
              <PlusIcon />
              Add
            </Button>
          ) : null}
        </div>
        <p className="text-muted-foreground text-sm">{routinesAbout(personal)}</p>
      </div>
      {error === null ? null : (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <p className="min-w-0 break-words text-destructive-foreground text-sm">{error}</p>
          <Button size="xs" variant="outline" onClick={refresh}>
            Try again
          </Button>
        </div>
      )}
      {data === null ? (
        error === null ? (
          <Skeleton className="h-11" />
        ) : null
      ) : (
        <>
          {data.suggested.map((routine) => (
            <Suggestion
              key={routine.id}
              bot={name}
              routine={routine}
              replaced={data.approved.find(({ id }) => id === routine.replaces)}
              canChange={canChange}
              changes={changes}
              onEdit={() => setDraft({ form: "suggested", routine })}
            />
          ))}
          {data.approved.length === 0 ? null : (
            <ul className="divide-y overflow-hidden rounded-xl border bg-card">
              {data.approved.map((routine) => (
                <Approved
                  key={routine.id}
                  routine={routine}
                  canChange={canChange}
                  onEdit={() => setDraft({ form: "approved", routine })}
                  onRemove={() => setRemoving(routine)}
                />
              ))}
            </ul>
          )}
        </>
      )}
      {draft === null ? null : (
        <RoutineDialog
          key={draft.routine?.id ?? "new"}
          draft={draft}
          changes={changes}
          onClose={() => setDraft(null)}
        />
      )}
      {removing === null ? null : (
        <RemoveDialog
          bot={name}
          routine={removing}
          changes={changes}
          onClose={() => setRemoving(null)}
        />
      )}
    </section>
  );
}
