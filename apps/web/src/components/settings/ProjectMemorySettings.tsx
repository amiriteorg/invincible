/* oxlint-disable t3code/no-untranslated-copy -- the fork's own copy stays plain English, outside upstream's catalogs (fork/AGENTS.md) */
// A project's memory (apps/server/src/fork/projectMemory.ts): what agents and people saved for every agent working in
// the project. Each checkout's server keeps its own. A note's text came from an agent, so it is shown as plain text.
import { useAtomValue } from "@effect/atom-react";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { ProjectMemoryKind, ProjectMemoryNote } from "@t3tools/contracts/projectMemory";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { mSource } from "gt-react";
import { PlusIcon, Trash2Icon } from "lucide-react";
import { useEffect, useEffectEvent, useState, type FormEvent } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import type { SidebarProjectGroupMember } from "../../sidebarProjectGrouping";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingsRow, SettingsSection } from "./settingsLayout";

const KINDS: ReadonlyArray<{ readonly value: ProjectMemoryKind; readonly label: string }> = [
  { value: "fact", label: "Fact" },
  { value: "decision", label: "Decision" },
  { value: "correction", label: "Correction" },
];
const kindLabel = (kind: ProjectMemoryKind) =>
  KINDS.find((entry) => entry.value === kind)?.label ?? kind;

const failureText = (failure: unknown) =>
  failure instanceof Error ? failure.message : String(failure);

export function ProjectMemorySettings({
  members,
}: {
  readonly members: ReadonlyArray<SidebarProjectGroupMember>;
}) {
  const checkouts = members.filter((member) => !member.isScratch);
  if (checkouts.length === 0) return null;
  return (
    <SettingsSection id="project-memory" title="Memory">
      <p className="px-3 py-2 text-base text-muted-foreground sm:px-4 sm:text-sm">
        Facts, decisions and corrections the agents working here share. Claude Code and Codex are
        given them; any agent can read and save them with t3_project_memory. You can add or remove
        them here.
      </p>
      {checkouts.map((member) => (
        <CheckoutMemory
          key={member.physicalProjectKey}
          member={member}
          labelled={checkouts.length > 1}
        />
      ))}
    </SettingsSection>
  );
}

function CheckoutMemory({
  member,
  labelled,
}: {
  readonly member: SidebarProjectGroupMember;
  readonly labelled: boolean;
}) {
  const environmentId = member.environmentId;
  const projectId = member.id;
  const canRead = useAtomValue(serverEnvironment.listProjectMemory.permissionAtom(environmentId));
  const canEdit = useAtomValue(serverEnvironment.saveProjectMemory.permissionAtom(environmentId));
  const listMemory = useAtomCommand(serverEnvironment.listProjectMemory, { reportFailure: false });
  const saveMemory = useAtomCommand(serverEnvironment.saveProjectMemory, { reportFailure: false });
  const deleteMemory = useAtomCommand(serverEnvironment.deleteProjectMemory, {
    reportFailure: false,
  });
  const nowMs = Date.parse(`${useNowMinute()}:00.000Z`);
  const [notes, setNotes] = useState<ReadonlyArray<ProjectMemoryNote> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [kind, setKind] = useState<ProjectMemoryKind>("fact");
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);

  const read = useEffectEvent((_checkout: string) => {
    void listMemory({ environmentId, input: { projectId } }).then((result) => {
      if (AsyncResult.isFailure(result)) {
        if (!isAtomCommandInterrupted(result))
          setError(failureText(squashAtomCommandFailure(result)));
        return;
      }
      setError(null);
      setNotes(result.value.notes);
    });
  });
  const checkout = `${environmentId}:${projectId}`;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the notes are read through a command, not a query: once when the section opens for this checkout
  useEffect(() => {
    if (canRead) read(checkout);
  }, [canRead, checkout]);

  const add = (event: FormEvent) => {
    event.preventDefault();
    const text = draft.trim();
    if (text === "" || busy) return;
    setBusy(true);
    void saveMemory({ environmentId, input: { projectId, kind, text } }).then((result) => {
      setBusy(false);
      if (AsyncResult.isFailure(result)) {
        if (!isAtomCommandInterrupted(result))
          setError(failureText(squashAtomCommandFailure(result)));
        return;
      }
      const { note } = result.value;
      if (note === null) {
        setError("That note was mostly a secret, so it wasn't kept.");
        return;
      }
      setError(null);
      setDraft("");
      setNotes((was) => [note, ...(was ?? [])]);
    });
  };

  const remove = (note: ProjectMemoryNote) => {
    if (busy) return;
    setBusy(true);
    void deleteMemory({ environmentId, input: { projectId, id: note.id } }).then((result) => {
      setBusy(false);
      if (AsyncResult.isFailure(result)) {
        if (!isAtomCommandInterrupted(result))
          setError(failureText(squashAtomCommandFailure(result)));
        return;
      }
      setError(null);
      setNotes((was) => (was ?? []).filter((one) => one.id !== note.id));
    });
  };

  if (!canRead) return null;
  return (
    <>
      {labelled ? (
        <SettingsRow
          title={member.environmentLabel ?? "Environment"}
          description={member.workspaceRoot}
        />
      ) : null}
      {notes === null ? null : notes.length === 0 ? (
        <p className="px-3 py-2 text-base text-muted-foreground sm:px-4 sm:text-sm">
          No notes yet.
        </p>
      ) : (
        notes.map((note) => (
          <SettingsRow
            key={note.id}
            className="py-2"
            title={
              <span className="flex min-w-0 items-start gap-2">
                <Badge size="sm" variant="outline">
                  {kindLabel(note.kind)}
                </Badge>
                <span className="min-w-0 whitespace-pre-wrap break-words">{note.text}</span>
              </span>
            }
            description={[
              note.threadId === null ? "Saved by a person" : "Saved by an agent",
              formatRelativeTimeLabel(note.at, mSource, nowMs),
              ...(note.redacted ? ["a secret was taken out"] : []),
            ].join(" · ")}
            control={
              <Button
                size="xs"
                variant="ghost"
                disabled={!canEdit || busy}
                aria-label="Remove this note"
                onClick={() => remove(note)}
              >
                <Trash2Icon className="size-3.5" />
              </Button>
            }
          />
        ))
      )}
      {canEdit ? (
        <form className="flex items-center gap-2 px-3 py-2 sm:px-4" onSubmit={add}>
          <Select
            value={kind}
            onValueChange={(value) => {
              if (value !== null) setKind(value);
            }}
          >
            <SelectTrigger aria-label="Note kind" className="w-32" size="sm">
              <SelectValue>{kindLabel(kind)}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {KINDS.map((entry) => (
                <SelectItem key={entry.value} value={entry.value} label={entry.label}>
                  {entry.label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
          <Input
            size="sm"
            className="min-w-0 flex-1"
            aria-label="New note"
            placeholder="Something every agent here should know"
            maxLength={1000}
            value={draft}
            onChange={(event) => setDraft(event.currentTarget.value)}
          />
          <Button size="sm" variant="outline" type="submit" disabled={busy || draft.trim() === ""}>
            <PlusIcon className="size-3.5" />
            Add
          </Button>
        </form>
      ) : null}
      {error === null ? null : (
        <p className="px-3 py-2 text-sm text-destructive sm:px-4" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
