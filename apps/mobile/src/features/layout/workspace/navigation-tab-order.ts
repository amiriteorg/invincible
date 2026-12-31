import { msg, type Msg } from "gt-react-native";

// Fork: upstream leaves "workflows" out of the bar; bots, their questions and Start a run are only there.
export const NAVIGATION_TAB_ORDER = [
  "threads",
  "pullRequests",
  "issues",
  "workflows",
  "usage",
] as const;
export type NavigationTab = (typeof NAVIGATION_TAB_ORDER)[number];

/** Fork: upstream's is 4. With Bots, that and Settings crowd a phone's bar; a section left over opens from Settings. */
export const BAR_TAB_CAPACITY: number = 3;

const SHARED_SLOT_TABS = ["pullRequests", "issues"] as const;
export type SharedSlotTab = (typeof SHARED_SLOT_TABS)[number];

export function isSharedSlotTab(value: unknown): value is SharedSlotTab {
  return SHARED_SLOT_TABS.some((tab) => tab === value);
}

/** Fork: the two that share a slot stand together in the order and move as one. */
export function navigationSlot(tab: NavigationTab): NavigationTab {
  return isSharedSlotTab(tab) ? "pullRequests" : tab;
}

export function navigationSlots(order: readonly NavigationTab[]) {
  return order.filter((tab) => tab === navigationSlot(tab));
}

/**
 * Pull requests and issues share one slot in the tab bar. The open one holds it, or else the one
 * opened last; this returns the other, which the bar leaves out.
 */
export function sharedSlotAbsentee(
  selected: NavigationTab,
  last: unknown,
  hidden: readonly unknown[] = [],
): SharedSlotTab {
  let holder = isSharedSlotTab(selected) ? selected : last === "issues" ? last : "pullRequests";
  if (hidden.includes(holder)) holder = holder === "issues" ? "pullRequests" : "issues";
  return holder === "issues" ? "pullRequests" : "issues";
}

export function effectiveHiddenNavigationTabs(
  saved: readonly unknown[] | undefined,
  selected: NavigationTab,
  last: unknown,
) {
  const hidden = resolveHiddenNavigationTabs(saved);
  return [...hidden, sharedSlotAbsentee(selected, last, hidden)];
}

export function navigationCustomizationAvailable(
  registeredSections: number = NAVIGATION_TAB_ORDER.length - 1,
) {
  return registeredSections > BAR_TAB_CAPACITY;
}

export const NAVIGATION_TAB_LABELS: Readonly<Record<NavigationTab, string | Msg>> = {
  threads: msg({ context: "navigation tab, list of chat threads" })`Threads`,
  pullRequests: msg({ context: "navigation tab, pull requests" })`Pulls`,
  issues: msg({ context: "navigation tab, issues from an issue tracker" })`Issues`,
  // Fork: its first view is the bots, so the tab is named for them.
  workflows: "Bots",
  usage: msg({ context: "navigation tab, provider usage limits" })`Usage`,
};

function isNavigationTab(value: unknown): value is NavigationTab {
  return NAVIGATION_TAB_ORDER.some((tab) => tab === value);
}

/** Complete older preferences without losing their order or retaining removed sections. */
export function resolveNavigationTabOrder(saved?: readonly unknown[]): readonly NavigationTab[] {
  if (!saved?.length) return NAVIGATION_TAB_ORDER;
  return [...new Set([...saved.filter(isNavigationTab), ...NAVIGATION_TAB_ORDER])]
    .filter((tab) => tab === navigationSlot(tab))
    .flatMap((tab) => (isSharedSlotTab(tab) ? SHARED_SLOT_TABS : [tab]));
}

export function moveNavigationTab(
  saved: readonly unknown[] | undefined,
  tab: NavigationTab,
  position: number,
): readonly NavigationTab[] {
  const slots = navigationSlots(resolveNavigationTabOrder(saved));
  const to = Math.max(0, Math.min(slots.length - 1, position));
  slots.splice(slots.indexOf(navigationSlot(tab)), 1);
  slots.splice(to, 0, navigationSlot(tab));
  return resolveNavigationTabOrder(slots);
}

export function resolveHiddenNavigationTabs(saved?: readonly unknown[]): readonly NavigationTab[] {
  return [...new Set(saved?.filter(isNavigationTab) ?? [])];
}

export function toggleNavigationTabVisibility(
  saved: readonly unknown[] | undefined,
  tab: NavigationTab,
) {
  const hidden = resolveHiddenNavigationTabs(saved);
  return hidden.includes(tab) ? hidden.filter((candidate) => candidate !== tab) : [...hidden, tab];
}

export function enabledNavigationTabs(saved?: readonly unknown[], hidden?: readonly unknown[]) {
  const excluded = resolveHiddenNavigationTabs(hidden);
  return resolveNavigationTabOrder(saved).filter((tab) => !excluded.includes(tab));
}

export function visibleNavigationTabs(
  saved?: readonly unknown[],
  hidden?: readonly unknown[],
  capacity = BAR_TAB_CAPACITY,
) {
  return enabledNavigationTabs(saved, hidden).slice(0, capacity);
}

export function overflowNavigationTabs(saved?: readonly unknown[], hidden?: readonly unknown[]) {
  return enabledNavigationTabs(saved, hidden).slice(BAR_TAB_CAPACITY);
}

export function selectedNavigationTab(
  saved: readonly unknown[] | undefined,
  selected: NavigationTab,
  settingsOpen: boolean,
  hidden?: readonly unknown[],
  capacity = BAR_TAB_CAPACITY,
): NavigationTab | "settings" {
  return settingsOpen || !visibleNavigationTabs(saved, hidden, capacity).includes(selected)
    ? "settings"
    : selected;
}

export function resolveSelectedNavigationTab(
  saved: readonly unknown[] | undefined,
  hidden: readonly unknown[] | undefined,
  selected: NavigationTab,
) {
  const enabled = enabledNavigationTabs(saved, hidden);
  return enabled.includes(selected) ? selected : enabled[0];
}
