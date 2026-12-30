/* oxlint-disable t3code/no-untranslated-copy -- the fork's Bots UI stays English until its words join the catalogs (FORK.md) */
// A bot's routines, as web's page has them (BotRoutines.tsx): a suggestion's whole text is shown before it can be approved.
import { useAtomValue } from "@effect/atom-react";
import { routineCaution, type RoutineForm, routinesAbout } from "@t3tools/client-runtime/bots";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BotRoutine, BotRoutineSuggestion } from "@t3tools/contracts/bots";
import { StackActions, useNavigation } from "@react-navigation/native";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ListSection } from "../../components/ui/ListSection";
import { cn } from "../../lib/cn";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";

interface BotRef {
  readonly environmentId: EnvironmentId;
  readonly project: string;
  readonly name: string;
}

/** The save and the removal, each resolving to why it didn't happen, or null when it did. */
export function useRoutineChanges({ environmentId, project, name }: BotRef) {
  const save = useAtomCommand(serverEnvironment.saveBotRoutine, { reportFailure: false });
  const remove = useAtomCommand(serverEnvironment.removeBotRoutine, { reportFailure: false });
  const refusal = (result: Awaited<ReturnType<typeof save | typeof remove>>) => {
    if (!AsyncResult.isFailure(result)) return null;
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

function Suggestion(props: {
  readonly routine: BotRoutineSuggestion;
  /** The approved routine it would take the place of. */
  readonly replaced: BotRoutine | undefined;
  readonly canChange: boolean;
  readonly disabled: boolean;
  readonly changes: RoutineChanges;
  readonly onEdit: () => void;
}) {
  const { routine, replaced, changes } = props;
  const [comparing, setComparing] = useState(false);
  const [changing, setChanging] = useState<"approve" | "decline" | "done" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const caution = routineCaution(routine);
  const disabled = props.disabled || changing !== null;
  const change = async (kind: "approve" | "decline") => {
    if (disabled) return;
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
    <View className="gap-2.5 rounded-2xl border border-separator bg-grouped-card px-4 py-3">
      <Text className="font-t3-medium text-sm text-primary-text">Suggested routine</Text>
      <Text className="font-t3-medium text-base text-foreground" accessibilityRole="header">
        {routine.title}
      </Text>
      <Text className="text-base text-foreground">{routine.text}</Text>
      {replaced === undefined ? null : (
        <>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: comparing }}
            hitSlop={12}
            className="self-start active:opacity-60"
            onPress={() => setComparing((shown) => !shown)}
          >
            <Text className="text-sm text-primary-text">{`Replaces “${replaced.title}”`}</Text>
          </Pressable>
          {comparing ? (
            <Text className="border-l-2 border-separator pl-3 text-sm text-foreground-muted">
              {replaced.text}
            </Text>
          ) : null}
        </>
      )}
      {caution === null ? null : <Text className="text-sm text-warning-foreground">{caution}</Text>}
      {error === null ? null : (
        <Text className="text-sm text-danger-foreground" accessibilityLiveRegion="polite">
          {error}
        </Text>
      )}
      {props.canChange ? (
        <View className="flex-row flex-wrap gap-2">
          <Button
            size="compact"
            tone="primary"
            label="Approve"
            accessibilityLabel={`Approve ${routine.title}`}
            disabled={disabled}
            loading={changing === "approve"}
            onPress={() => void change("approve")}
          />
          <Button
            size="compact"
            label="Edit first"
            accessibilityLabel={`Edit ${routine.title} before approving it`}
            disabled={disabled}
            onPress={props.onEdit}
          />
          <Button
            size="compact"
            tone="text"
            label="Turn down"
            accessibilityLabel={`Turn down ${routine.title}`}
            accessibilityHint="The bot won't suggest it again"
            disabled={disabled}
            loading={changing === "decline"}
            onPress={() => void change("decline")}
          />
        </View>
      ) : null}
    </View>
  );
}

function Approved(props: {
  readonly routine: BotRoutine;
  readonly separated: boolean;
  readonly canChange: boolean;
  readonly disabled: boolean;
  readonly onEdit: () => void;
  readonly onRemove: () => void;
}) {
  const { title, text } = props.routine;
  const [open, setOpen] = useState(false);
  return (
    <View className={cn(props.separated && "border-t border-border-subtle")}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={title}
        accessibilityState={{ expanded: open }}
        className="min-h-[44px] flex-row items-center gap-3 px-4 py-2.5 active:bg-subtle"
        onPress={() => setOpen((shown) => !shown)}
      >
        <Text className="min-w-0 flex-1 text-base text-foreground">{title}</Text>
        <SymbolView
          name={open ? "chevron.up" : "chevron.down"}
          size={14}
          tintColorClassName="accent-chevron"
          type="monochrome"
          weight="semibold"
        />
      </Pressable>
      {open ? (
        <View className="gap-3 px-4 pb-3">
          <Text className="text-base text-foreground">{text}</Text>
          {props.canChange ? (
            <View className="flex-row flex-wrap gap-2">
              <Button
                size="compact"
                label="Edit"
                accessibilityLabel={`Edit ${title}`}
                disabled={props.disabled}
                onPress={props.onEdit}
              />
              <Button
                size="compact"
                tone="danger"
                label="Remove"
                accessibilityLabel={`Remove ${title}`}
                disabled={props.disabled}
                onPress={props.onRemove}
              />
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

/** How a bot does what it is asked for often: what it suggests, for the owner to answer, and what they approved. */
export function BotRoutines({
  personal,
  connected,
  ...bot
}: BotRef & {
  /** One of the owner's own, which has no tasks to suggest one from. */
  readonly personal: boolean;
  readonly connected: boolean;
}) {
  const { environmentId, project, name } = bot;
  const navigation = useNavigation();
  const { data, error, refresh } = useEnvironmentQuery(
    serverEnvironment.botRoutines({ environmentId, input: { project, name } }),
  );
  const canChange = useAtomValue(serverEnvironment.saveBotRoutine.permissionAtom(environmentId));
  const changes = useRoutineChanges(bot);
  const edit = (form: RoutineForm, routine: BotRoutine | null) =>
    navigation.dispatch(
      StackActions.push("BotRoutine", {
        environmentId,
        project,
        name,
        form,
        ...(routine === null
          ? {}
          : { routine: { id: routine.id, title: routine.title, text: routine.text } }),
      }),
    );
  const remove = ({ id, title }: BotRoutine) =>
    Dialog.confirm({
      title: "Remove this routine?",
      message: `@${name} is no longer given “${title}”, from its next task or chat message.`,
      confirmText: "Remove",
      destructive: true,
      onConfirm: () => {
        void changes.remove(id).then((refused) => {
          if (refused !== null) Dialog.alert("Could not remove it", refused);
        });
      },
    });
  return (
    <>
      {data?.suggested.map((routine) => (
        <Suggestion
          key={routine.id}
          routine={routine}
          replaced={data.approved.find(({ id }) => id === routine.replaces)}
          canChange={canChange}
          disabled={!connected}
          changes={changes}
          onEdit={() => edit("suggested", routine)}
        />
      ))}
      <ListSection title="Routines" footer={routinesAbout(personal)}>
        {error === null ? null : (
          <View className="flex-row items-center gap-3 px-4 py-2.5">
            <Text className="min-w-0 flex-1 text-sm text-danger-foreground">{error}</Text>
            <Button size="compact" label="Try again" onPress={refresh} />
          </View>
        )}
        {data === null ? (
          error === null ? (
            <Text className="px-4 py-3 text-sm text-foreground-muted">Loading its routines…</Text>
          ) : null
        ) : (
          data.approved.map((routine, index) => (
            <Approved
              key={routine.id}
              routine={routine}
              separated={index > 0 || error !== null}
              canChange={canChange}
              disabled={!connected}
              onEdit={() => edit("approved", routine)}
              onRemove={() => remove(routine)}
            />
          ))
        )}
        {data === null ? null : canChange ? (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ disabled: !connected }}
            disabled={!connected}
            className={cn(
              "min-h-[44px] justify-center px-4 py-2.5 active:bg-subtle disabled:opacity-45",
              (data.approved.length > 0 || error !== null) && "border-t border-border-subtle",
            )}
            onPress={() => edit("new", null)}
          >
            <Text className="text-base text-primary-text">Add a routine</Text>
          </Pressable>
        ) : data.approved.length === 0 ? (
          <Text className="px-4 py-3 text-sm text-foreground-muted">None yet.</Text>
        ) : null}
      </ListSection>
    </>
  );
}
