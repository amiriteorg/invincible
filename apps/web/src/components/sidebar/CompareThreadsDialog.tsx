/* oxlint-disable t3code/no-untranslated-copy -- the fork's words, in English until it translates them (FORK.md) */
import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { resolveThreadListRowStatus } from "@t3tools/client-runtime/state/thread-status";
import { attemptChanges, lastRunMs } from "@t3tools/client-runtime/thread-compare";
import { threadSpend } from "@t3tools/client-runtime/thread-spend";
import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import { formatModelSlugName } from "@t3tools/shared/model";
import { formatDuration } from "@t3tools/shared/orchestrationTiming";
import { Link } from "@tanstack/react-router";
import { filterVisibleThreadListThreads } from "@t3tools/client-runtime/state/thread-list";
import { useGT } from "gt-react";
import { Columns2Icon } from "lucide-react";
import * as Atom from "effect/reactivity/Atom";
import { create } from "zustand";

import { useFormattingLocale } from "../../i18n/I18nProvider";
import { randomUUID } from "../../lib/utils";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQueryData } from "../../state/query";
import { environmentThreadShells } from "../../state/threads";
import { vcsEnvironment } from "../../state/vcs";
import { buildThreadRouteParams } from "../../threadRoutes";
import { DialogWindow } from "../DialogWindow";
import { MenuItem } from "../ui/menu";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { resolveThreadStatusPresentation } from "./SidebarThreadRow";

type Thread = EnvironmentThreadShell;

const useRequest = create<{ request: { group: ThreadGroup; key: string } | null }>(() => ({
  request: null,
}));

/** Opens the side-by-side view of a thread group, such as the threads one prompt fanned out to. */
function openCompareThreadsDialog(group: ThreadGroup) {
  useRequest.setState({ request: { group, key: randomUUID() } });
}

/** A group menu's entry for the comparison, there once the group has two threads to compare. */
export function CompareThreadsMenuItem(props: { group: ThreadGroup; members: number }) {
  return (
    <MenuItem disabled={props.members < 2} onClick={() => openCompareThreadsDialog(props.group)}>
      <Columns2Icon />
      Compare threads
    </MenuItem>
  );
}

const groupMembersAtom = Atom.family((groupId: string) =>
  Atom.make((get) =>
    filterVisibleThreadListThreads(get(environmentThreadShells.threadShellsAtom), {
      delegatedUnderParent: get(environmentThreadShells.delegatedUnderParentAtom),
    }).filter((thread) => thread.group?.id === groupId),
  ),
);

export function CompareThreadsDialogHost() {
  const request = useRequest((s) => s.request);
  if (!request) return null;
  const close = () => {
    if (useRequest.getState().request === request) useRequest.setState({ request: null });
  };
  return (
    <DialogWindow key={request.key} onWindowClosed={close}>
      <CompareThreadsDialog group={request.group} close={close} />
    </DialogWindow>
  );
}

function CompareThreadsDialog({ group, close }: { group: ThreadGroup; close: () => void }) {
  const members = useAtomValue(groupMembersAtom(group.id));
  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogPopup className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>Compare {group.name}</DialogTitle>
          <DialogDescription>
            Each thread's model and status, the lines it changed in its worktree against its base,
            how long its last run took, and what its turns cost at API list prices.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <table className="w-full text-sm">
            <thead className="text-left text-muted-foreground text-xs">
              <tr>
                <th className="py-1.5 pe-3 font-medium">Thread</th>
                <th className="py-1.5 pe-3 font-medium">Model</th>
                <th className="py-1.5 pe-3 font-medium">Status</th>
                <th className="py-1.5 pe-3 text-end font-medium">Changes</th>
                <th className="py-1.5 pe-3 text-end font-medium">Last run</th>
                <th className="py-1.5 text-end font-medium">Cost</th>
              </tr>
            </thead>
            <tbody>
              {members.map((thread) => (
                <CompareRow
                  key={`${thread.environmentId}:${thread.id}`}
                  thread={thread}
                  close={close}
                />
              ))}
            </tbody>
          </table>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

function CompareRow({ thread, close }: { thread: Thread; close: () => void }) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const status = useEnvironmentQueryData(
    thread.worktreePath === null
      ? null
      : vcsEnvironment.status({
          environmentId: thread.environmentId,
          input: { cwd: thread.worktreePath },
        }),
  );
  const usage = useEnvironmentQueryData(
    orchestrationEnvironment.threadUsage({
      environmentId: thread.environmentId,
      input: { threadId: thread.id },
    }),
  );
  const presentation = resolveThreadStatusPresentation(gt, {
    status: resolveThreadListRowStatus(thread),
    goal: thread.goal?.status === "active",
    woke: false,
    unread: false,
  });
  const totals = thread.worktreePath === null ? null : attemptChanges(status);
  const spent = threadSpend(usage, locale);
  const runMs = lastRunMs(thread);
  return (
    <tr className="border-t">
      <td className="max-w-56 py-2 pe-3">
        <Link
          to="/$environmentId/$threadId"
          params={buildThreadRouteParams(scopeThreadRef(thread.environmentId, thread.id))}
          onClick={close}
          className="block truncate underline-offset-4 hover:underline"
        >
          {thread.title}
        </Link>
      </td>
      <td className="py-2 pe-3">{formatModelSlugName(thread.modelSelection.model)}</td>
      <td className={`py-2 pe-3 ${presentation?.className ?? "text-muted-foreground"}`}>
        {presentation?.label ?? "Done"}
      </td>
      <td className="py-2 pe-3 text-end tabular-nums">
        {thread.worktreePath === null ? (
          <span className="text-muted-foreground">Shared checkout</span>
        ) : totals === null ? (
          <span className="text-muted-foreground">…</span>
        ) : (
          <>
            <span
              className={
                totals.insertions ? "text-diff-addition-foreground" : "text-muted-foreground"
              }
            >
              +{totals.insertions.toLocaleString(locale)}
            </span>{" "}
            <span
              className={
                totals.deletions ? "text-diff-deletion-foreground" : "text-muted-foreground"
              }
            >
              −{totals.deletions.toLocaleString(locale)}
            </span>
          </>
        )}
      </td>
      <td className="py-2 pe-3 text-end tabular-nums">
        {runMs === null ? (
          <span className="text-muted-foreground">None yet</span>
        ) : (
          formatDuration(runMs)
        )}
      </td>
      <td className="py-2 text-end tabular-nums">
        {spent === null ? (
          <span className="text-muted-foreground">None yet</span>
        ) : spent.estimate ? (
          `~${spent.text}`
        ) : (
          spent.text
        )}
      </td>
    </tr>
  );
}
