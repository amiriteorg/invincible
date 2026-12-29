/* oxlint-disable t3code/no-untranslated-copy -- the fork's own copy stays plain English, outside upstream's catalogs (fork/AGENTS.md) */
// A project's memory (apps/server/src/fork/projectMemory.ts): what agents and people saved for every agent working in
// the project. Each checkout's server keeps its own, so each checkout gets its own section.
import { useAtomValue } from "@effect/atom-react";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { ProjectMemoryKind, ProjectMemoryNote } from "@t3tools/contracts/projectMemory";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { mSource } from "gt-react-native";
import { useEffect, useEffectEvent, useState } from "react";
import { Pressable } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "./components/SettingsSection";

const KIND_LABELS: Readonly<Record<ProjectMemoryKind, string>> = {
  fact: "Fact",
  decision: "Decision",
  correction: "Correction",
};

const failureText = (failure: unknown) =>
  failure instanceof Error ? failure.message : String(failure);

export function ProjectMemorySection(props: {
  readonly member: EnvironmentProject;
  /** The checkout's environment, when the project has more than one. */
  readonly environment: string | undefined;
}) {
  const environmentId = props.member.environmentId;
  const projectId = props.member.id;
  const canRead = useAtomValue(serverEnvironment.listProjectMemory.permissionAtom(environmentId));
  const canEdit = useAtomValue(serverEnvironment.saveProjectMemory.permissionAtom(environmentId));
  const listMemory = useAtomCommand(serverEnvironment.listProjectMemory, { reportFailure: false });
  const saveMemory = useAtomCommand(serverEnvironment.saveProjectMemory, { reportFailure: false });
  const deleteMemory = useAtomCommand(serverEnvironment.deleteProjectMemory, {
    reportFailure: false,
  });
  const [notes, setNotes] = useState<ReadonlyArray<ProjectMemoryNote> | null>(null);
  const [busy, setBusy] = useState(false);

  const failed = (result: AsyncResult.Failure<unknown, unknown>) => {
    if (!isAtomCommandInterrupted(result))
      void Dialog.alert("Project memory", failureText(squashAtomCommandFailure(result)));
  };

  const read = useEffectEvent((_checkout: string) => {
    void listMemory({ environmentId, input: { projectId } }).then((result) => {
      if (AsyncResult.isFailure(result)) return;
      setNotes(result.value.notes);
    });
  });
  const checkout = `${environmentId}:${projectId}`;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the notes are read through a command, not a query: once when the screen opens for this checkout
  useEffect(() => {
    if (canRead) read(checkout);
  }, [canRead, checkout]);

  const save = (kind: ProjectMemoryKind, value: string) => {
    const text = value.trim().slice(0, 1000);
    if (text === "") return;
    setBusy(true);
    void saveMemory({ environmentId, input: { projectId, kind, text } }).then((result) => {
      setBusy(false);
      if (AsyncResult.isFailure(result)) return failed(result);
      const { note } = result.value;
      if (note === null) {
        void Dialog.alert("Not kept", "That note was mostly a secret, so it wasn't kept.");
        return;
      }
      setNotes((was) => [note, ...(was ?? [])]);
    });
  };

  const add = () =>
    void Dialog.choose("Add a note", [
      ...(Object.keys(KIND_LABELS) as Array<ProjectMemoryKind>).map((kind) => ({
        text: KIND_LABELS[kind],
        onPress: () =>
          void Dialog.prompt({
            title: KIND_LABELS[kind],
            message: "Something every agent working in this project should know.",
            placeholder: "Note",
            initialValue: "",
            confirmText: "Save",
            onConfirm: (value) => save(kind, value),
          }),
      })),
      { text: "Cancel", style: "cancel" as const },
    ]);

  const remove = (note: ProjectMemoryNote) => {
    setBusy(true);
    void deleteMemory({ environmentId, input: { projectId, id: note.id } }).then((result) => {
      setBusy(false);
      if (AsyncResult.isFailure(result)) return failed(result);
      setNotes((was) => (was ?? []).filter((one) => one.id !== note.id));
    });
  };

  if (!canRead || notes === null) return null;
  return (
    <SettingsSection
      title={
        props.environment === undefined
          ? "Memory"
          : `Memory · ${props.environment === "" ? "Environment" : props.environment}`
      }
      footer="Claude Code and Codex are given these. Any agent can read and save them with t3_project_memory."
    >
      {notes.map((note) => (
        <ListRowLayout
          key={note.id}
          label={KIND_LABELS[note.kind]}
          description={note.text}
          meta={
            <Text textRole="footnote" className="text-foreground-muted">
              {[
                note.threadId === null ? "Saved by a person" : "Saved by an agent",
                formatRelativeTimeLabel(note.at, mSource),
                ...(note.redacted ? ["a secret was taken out"] : []),
              ].join(" · ")}
            </Text>
          }
          accessory={
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Remove this note"
              disabled={!canEdit || busy}
              onPress={() => remove(note)}
              className="rounded-full border border-border bg-card px-3 py-1.5 disabled:opacity-40"
            >
              <Text className="font-t3-medium text-xs text-danger-foreground">Remove</Text>
            </Pressable>
          }
        />
      ))}
      {canEdit ? (
        <ListActionRow icon="plus" label="Add a note" disabled={busy} onPress={add} />
      ) : null}
    </SettingsSection>
  );
}
