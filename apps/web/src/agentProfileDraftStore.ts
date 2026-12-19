import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { createMemoryStorage, resolveStorage } from "./lib/storage";

/** Drafts kept: an abandoned one's choice is dropped once this many newer ones are made. */
const KEPT = 50;

interface AgentProfileDraftState {
  /** The agent profile each new-thread draft starts with, by draft id, oldest first. */
  readonly byDraft: Readonly<Record<string, string>>;
  readonly choose: (draftId: string, profileId: string | null) => void;
}

/** Fork: the agent profile a new thread's draft starts with, beside upstream's draft store (FORK.md). */
export const useAgentProfileDraftStore = create<AgentProfileDraftState>()(
  persist(
    (set) => ({
      byDraft: {},
      choose: (draftId, profileId) =>
        set((state) => {
          const { [draftId]: _previous, ...others } = state.byDraft;
          const kept = Object.entries(others).slice(-(KEPT - 1));
          return {
            byDraft: Object.fromEntries(
              profileId === null ? kept : [...kept, [draftId, profileId]],
            ),
          };
        }),
    }),
    {
      name: "invincible:agent-profile-drafts:v1",
      storage: createJSONStorage(() => {
        try {
          return resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined);
        } catch {
          return createMemoryStorage();
        }
      }),
      partialize: (state) => ({ byDraft: state.byDraft }),
    },
  ),
);
