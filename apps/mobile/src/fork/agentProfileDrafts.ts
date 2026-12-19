import { useSyncExternalStore } from "react";

// The agent profile each new-task draft starts with, by draft key. In memory: a queued send keeps
// its own copy in the outbox, and a draft reopened after the app restarts shows no profile.
const chosen = new Map<string, string>();
const listeners = new Set<() => void>();

export function chooseAgentProfile(draftKey: string, profileId: string | null): void {
  if (profileId === null) chosen.delete(draftKey);
  else chosen.set(draftKey, profileId);
  for (const listener of listeners) listener();
}

export function agentProfileForDraft(draftKey: string | null): string | undefined {
  return draftKey === null ? undefined : chosen.get(draftKey);
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export function useAgentProfileForDraft(draftKey: string | null): string | undefined {
  return useSyncExternalStore(subscribe, () => agentProfileForDraft(draftKey));
}
