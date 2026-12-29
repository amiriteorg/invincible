/* oxlint-disable t3code/no-untranslated-copy -- the fork's words, in English until it translates them (FORK.md) */
import { useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { resolveThreadListRowStatus } from "@t3tools/client-runtime/state/thread-status";
import { filterVisibleThreadListThreads } from "@t3tools/client-runtime/state/thread-list";
import { attemptChanges, lastRunMs } from "@t3tools/client-runtime/thread-compare";
import { threadSpend } from "@t3tools/client-runtime/thread-spend";
import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import { formatModelSlugName } from "@t3tools/shared/model";
import { formatDuration } from "@t3tools/shared/orchestrationTiming";
import * as Atom from "effect/reactivity/Atom";
import { useMessages } from "gt-react-native";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../components/ui/AppText";
import { FitSheet } from "../components/ui/FitSheet";
import { SheetHeader } from "../components/ui/SheetHeader";
import { threadRowStatusLabel } from "../features/threads/thread-list-items";
import { useOpenThread } from "../features/threads/thread-inspector-navigation";
import { useFormattingLocale } from "../i18n/formattingLocale";
import { orchestrationEnvironment } from "../state/orchestration";
import { useEnvironmentQuery } from "../state/query";
import { environmentThreadShells } from "../state/threads";
import { vcsEnvironment } from "../state/vcs";

type Thread = EnvironmentThreadShell;

const groupMembersAtom = Atom.family((groupId: string) =>
  Atom.make((get) =>
    filterVisibleThreadListThreads(get(environmentThreadShells.threadShellsAtom), {
      delegatedUnderParent: get(environmentThreadShells.delegatedUnderParentAtom),
    }).filter((thread) => thread.group?.id === groupId),
  ),
);

/** A thread group's threads side by side, such as the attempts one prompt fanned out to. */
export function ThreadGroupCompareSheet({ route }: StaticScreenProps<ThreadGroup>) {
  const group = route.params;
  const navigation = useNavigation();
  const members = useAtomValue(groupMembersAtom(group.id));
  return (
    <FitSheet
      header={
        <SheetHeader
          title={`Compare ${group.name}`}
          subtitle="Lines changed in each worktree, last run and cost at API list prices"
          onClose={() => navigation.goBack()}
        />
      }
    >
      <View className="gap-2 pb-4">
        {members.map((thread) => (
          <CompareCard key={`${thread.environmentId}:${thread.id}`} thread={thread} />
        ))}
      </View>
    </FitSheet>
  );
}

function CompareCard({ thread }: { readonly thread: Thread }) {
  const m = useMessages();
  const locale = useFormattingLocale();
  const navigation = useNavigation();
  const openThread = useOpenThread();
  const status = useEnvironmentQuery(
    thread.worktreePath === null
      ? null
      : vcsEnvironment.status({
          environmentId: thread.environmentId,
          input: { cwd: thread.worktreePath },
        }),
  ).data;
  const usage = useEnvironmentQuery(
    orchestrationEnvironment.threadUsage({
      environmentId: thread.environmentId,
      input: { threadId: thread.id },
    }),
  ).data;
  const statusLabel = threadRowStatusLabel(resolveThreadListRowStatus(thread), {
    goalActive: thread.goal?.status === "active",
    unread: false,
  })?.label;
  const statusText =
    statusLabel == null ? "Done" : typeof statusLabel === "string" ? statusLabel : m(statusLabel);
  const totals = thread.worktreePath === null ? null : attemptChanges(status);
  const changes =
    thread.worktreePath === null
      ? "Shared checkout"
      : totals === null
        ? "Checking changes"
        : `+${totals.insertions.toLocaleString(locale)} −${totals.deletions.toLocaleString(locale)}`;
  const runMs = lastRunMs(thread);
  const spent = threadSpend(usage, locale);
  const details = [
    changes,
    runMs === null ? null : `last run ${formatDuration(runMs)}`,
    spent === null ? null : spent.estimate ? `about ${spent.text}` : spent.text,
  ].filter((part) => part !== null);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityHint="Opens the thread."
      className="gap-1 rounded-xl bg-subtle px-4 py-3"
      onPress={() => {
        navigation.goBack();
        openThread({ environmentId: thread.environmentId, threadId: thread.id });
      }}
      style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
    >
      <Text className="text-base font-t3-medium" numberOfLines={1}>
        {thread.title}
      </Text>
      <Text className="text-sm text-foreground-muted" numberOfLines={1}>
        {`${formatModelSlugName(thread.modelSelection.model)} · ${statusText}`}
      </Text>
      <Text className="text-sm tabular-nums text-foreground-muted">{details.join(" · ")}</Text>
    </Pressable>
  );
}
