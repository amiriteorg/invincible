/* oxlint-disable t3code/no-untranslated-copy -- the fork's own copy stays plain English until its words join the catalogs (FORK.md) */
// A thread's Critic on the phone (apps/server/src/fork/turnCritic.ts): turn it on with what done means, change that,
// or turn it off. Its model and rounds stay as set on the web, or another vendor's model and 3 rounds.
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { TurnCriticConfig } from "@t3tools/contracts/turnCritic";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import type { AppBarMenuItem } from "../components/ui/AppBar.types";
import * as Dialog from "../components/ui/Dialog";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";

const DEFAULT_CONFIG: TurnCriticConfig = { goal: "", maxRounds: 3, model: null };

/** The title menu's Critic item, or null for a client that can't operate the thread. */
export function useTurnCriticMenuItem(
  environmentId: EnvironmentId,
  threadId: ThreadId | null,
  canOperate: boolean,
): AppBarMenuItem | null {
  const getCritic = useAtomCommand(serverEnvironment.getTurnCritic, {
    label: "critic read",
    reportFailure: true,
  });
  const setCritic = useAtomCommand(serverEnvironment.setTurnCritic, {
    label: "critic save",
    reportFailure: true,
  });
  const clearCritic = useAtomCommand(serverEnvironment.clearTurnCritic, {
    label: "critic turn off",
    reportFailure: true,
  });
  if (threadId === null || !canOperate) return null;

  const askGoal = (config: TurnCriticConfig, on: boolean) =>
    Dialog.prompt({
      title: on ? "What done means" : "Turn on the critic",
      message: on
        ? "The critic judges each turn against this and your request. Leave it empty to judge the request alone."
        : `After each finished turn, a second model reviews the work and can send it back to the agent, up to ${config.maxRounds} times per message. Say what done means, or leave it empty.`,
      placeholder: "What done means (optional)",
      initialValue: config.goal,
      confirmText: on ? "Save" : "Turn on",
      onConfirm: (value) => {
        void setCritic({
          environmentId,
          input: { threadId, config: { ...config, goal: value.trim().slice(0, 2000) } },
        });
      },
    });

  const open = async () => {
    const result = await getCritic({ environmentId, input: { threadId } });
    if (AsyncResult.isFailure(result)) return;
    const critic = result.value.critic;
    if (critic === null) {
      void askGoal(DEFAULT_CONFIG, false);
      return;
    }
    void Dialog.choose(
      critic.config.goal === "" ? "The critic is on" : `The critic is on: ${critic.config.goal}`,
      [
        { text: "Change what done means", onPress: () => void askGoal(critic.config, true) },
        {
          text: "Turn off",
          style: "destructive",
          onPress: () => void clearCritic({ environmentId, input: { threadId } }),
        },
      ],
    );
  };

  return { id: "turn-critic", title: "Critic…", icon: "eye", onPress: () => void open() };
}
