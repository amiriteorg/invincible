import { useLocation, useNavigate, type AnyRouter } from "@tanstack/react-router";

import { isAppModalPage, isShellLessPage } from "../sidebar/mainAppLocation";
import { isBotsSidePath } from "./botsPath";

/** The app has two sides, each with its own sidebar: Code for work on projects, Bots for the bots. */
export type AppSide = "code" | "bots";

const FIRST_PAGE: Readonly<Record<AppSide, string>> = {
  code: "/",
  bots: "/workflows?view=bots",
};

// Settings and Usage open over a page of either side and keep it, so theirs is the last page's.
let lastSide: AppSide = "code";
let lastPage: Partial<Record<AppSide, string>> = {};

const appSideOf = (pathname: string): AppSide | null =>
  isAppModalPage(pathname) || isShellLessPage(pathname)
    ? null
    : isBotsSidePath(pathname)
      ? "bots"
      : "code";

/** Remembers where each side was left, so switching back returns there. */
export function startAppSideTracking(router: AnyRouter): () => void {
  lastSide = "code";
  lastPage = {};
  const record = () => {
    const { pathname, href } = router.state.location;
    const side = appSideOf(pathname);
    if (side === null) return;
    lastSide = side;
    lastPage[side] = href;
  };
  record();
  return router.subscribe("onResolved", record);
}

export function useAppSide(): AppSide {
  return useLocation({ select: ({ pathname }) => appSideOf(pathname) }) ?? lastSide;
}

/** Goes to where a side was left, or to its first page when it's the one already open. */
export function useSwitchAppSide() {
  const navigate = useNavigate();
  const side = useAppSide();
  return (next: AppSide) =>
    void navigate({
      href: next === side ? FIRST_PAGE[next] : (lastPage[next] ?? FIRST_PAGE[next]),
    });
}
