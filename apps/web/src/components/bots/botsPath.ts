import { isBotThreadId } from "@t3tools/client-runtime/bot-room";

/** Whether an address is on the bots' side of the app: the Workflows page, a bot's chat or a room. */
export function isBotsSidePath(pathname: string): boolean {
  if (/^\/workflows\/?$/u.test(pathname)) return true;
  const threadId = pathname.split("/")[2];
  return threadId !== undefined && isBotThreadId(threadId.replace(/%3A/iu, ":"));
}

/** The projects code work can pick up in: those that hold more than bots' chats, or all of them if none does. */
export function codeProjects<
  Project extends { readonly environmentId: string; readonly id: string },
>(
  projects: ReadonlyArray<Project>,
  threads: ReadonlyArray<{
    readonly environmentId: string;
    readonly projectId: string;
    readonly id: string;
  }>,
): ReadonlyArray<Project> {
  const code = projects.filter((project) => {
    const own = threads.filter(
      (thread) => thread.environmentId === project.environmentId && thread.projectId === project.id,
    );
    return own.length === 0 || own.some((thread) => !isBotThreadId(thread.id));
  });
  return code.length === 0 ? projects : code;
}
