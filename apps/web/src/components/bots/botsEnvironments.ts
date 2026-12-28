import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentPresentations, environmentSummaries } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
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
