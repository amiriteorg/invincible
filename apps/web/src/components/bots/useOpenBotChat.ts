/* oxlint-disable t3code/no-untranslated-copy -- the fork's Bots UI stays English until its words join the catalogs (FORK.md) */
import { botTitle } from "@t3tools/client-runtime/bot-sides";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useNavigate } from "@tanstack/react-router";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useState } from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { stackedThreadToast, toastManager } from "../ui/toast";

/** Opens a bot's chat, made the first time. One that exists opens at once, while the server checks its agent. */
export function useOpenBotChat() {
  const navigate = useNavigate();
  const openBotChat = useAtomCommand(serverEnvironment.openBotChat, { reportFailure: false });
  const [opening, setOpening] = useState<string | null>(null);
  const open = async (bot: {
    readonly environmentId: EnvironmentId;
    readonly project: string;
    readonly name: string;
    readonly chatThreadId?: string | null;
    /** What its composer starts with, for the owner to send or change. */
    readonly say?: string | undefined;
  }) => {
    if (opening !== null) return;
    const { environmentId, project, name, chatThreadId = null, say } = bot;
    const show = (threadId: string) =>
      void navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId, threadId: ThreadId.make(threadId) },
      });
    if (chatThreadId !== null) show(chatThreadId);
    else setOpening(`${environmentId}:${name}`);
    const result = await openBotChat({ environmentId, input: { project, name } });
    setOpening(null);
    if (AsyncResult.isFailure(result)) {
      if (chatThreadId === null && !isAtomCommandInterrupted(result)) {
        const failure = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: `Could not open ${botTitle(name)}'s chat`,
            description: failure instanceof Error ? failure.message : String(failure),
          }),
        );
      }
      return;
    }
    const { threadId } = result.value;
    if (say !== undefined) {
      useComposerDraftStore
        .getState()
        .setPrompt(scopeThreadRef(environmentId, ThreadId.make(threadId)), say);
    }
    if (threadId !== chatThreadId) show(threadId);
  };
  return { open, opening };
}
