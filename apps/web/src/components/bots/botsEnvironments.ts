import { useAtomValue } from "@effect/atom-react";
import { isBotThreadId } from "@t3tools/client-runtime/bot-room";
import { botChatPulse } from "@t3tools/client-runtime/bot-sides";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentPresentations, environmentSummaries } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { environmentThreadShells } from "../../state/threads";
import { workflowEnvironmentIdsAtom } from "../workflows/useWorkflowEnvironmentIds";

/** The connected servers bots can be opened on: those with workflows on, then those that can turn them on. */
const botsEnvironmentIdsAtom = Atom.make((get) => {
  const configs = get(environmentPresentations.serverConfigsAtom);
  const known = get(environmentSummaries.connectedEnvironmentIdsAtom).filter((id) =>
    configs.has(id),
  );
  const on = (id: EnvironmentId) => configs.get(id)?.settings.workflowsEnabled === true;
  return [...known.filter(on), ...known.filter((id) => !on(id))];
});

export function useBotsEnvironmentIds(): ReadonlyArray<EnvironmentId> {
  return useAtomValue(botsEnvironmentIdsAtom);
}

export function readBotsEnvironmentIds(): ReadonlyArray<EnvironmentId> {
  return appAtomRegistry.get(botsEnvironmentIdsAtom);
}

/** How much waits on a person across the servers whose workflows are on, and the first of them something waits on. */
const botsNeedYouAtom = Atom.make((get) => {
  let count = 0;
  let first: EnvironmentId | null = null;
  for (const environmentId of get(workflowEnvironmentIdsAtom)) {
    const counts = get(serverEnvironment.workflowsCounts({ environmentId, input: {} }));
    const needsYou = Option.getOrUndefined(AsyncResult.value(counts))?.needsYou ?? 0;
    if (needsYou > 0) first ??= environmentId;
    count += needsYou;
  }
  return { count, first };
});

export function useBotsNeedYou() {
  return useAtomValue(botsNeedYouAtom);
}

/** What the Bots side has for the owner while they work on code: its tasks' questions, and its chats. */
const botsPulseAtom = Atom.make((get) => {
  let needsYou = get(botsNeedYouAtom).count;
  let unread = false;
  for (const thread of get(environmentThreadShells.quietThreadShellsAtom)) {
    if (!isBotThreadId(thread.id) || thread.archivedAt !== null) continue;
    const pulse = botChatPulse(thread);
    if (pulse === "needs-you") needsYou += 1;
    else if (pulse === "new") unread = true;
  }
  return { needsYou, unread };
}).pipe(Atom.withEquality(Equal.equals));

export function useBotsPulse() {
  return useAtomValue(botsPulseAtom);
}

/** The project's copy on the first of `environmentIds` that has it. */
export function botsMemberOf<Member extends { readonly environmentId: EnvironmentId }>(
  members: ReadonlyArray<Member>,
  environmentIds: ReadonlyArray<EnvironmentId>,
): Member | null {
  for (const id of environmentIds) {
    const member = members.find((candidate) => candidate.environmentId === id);
    if (member !== undefined) return member;
  }
  return null;
}
