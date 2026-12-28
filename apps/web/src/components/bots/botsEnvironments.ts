import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentPresentations, environmentSummaries } from "../../state/presentation";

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
