import { EnvironmentId, MessageId, RunId } from "@t3tools/contracts";
import { type LegendListRef } from "@legendapp/list/react";
import { createRef, type ComponentProps } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { MessagesTimeline } from "./MessagesTimeline";

// The fork's copy of upstream's "keeps following a streaming turn after a heading is expanded at
// the bottom" (MessagesTimeline.browser.test.tsx), which flaked once in CI 3 px short. Same scenario
// and check; a failure names its scroll numbers, to tell a slow smooth scroll from a follow that
// stops short. Upstream's copy stays as upstream's (fork/AGENTS.md), so data comes only from this one.

type TimelineProps = ComponentProps<typeof MessagesTimeline>;
type Entry = TimelineProps["timelineEntries"][number];

const ENVIRONMENT_ID = EnvironmentId.make("environment-local");
const CREATED_AT = "2026-03-17T19:12:28.000Z";

function baseProps(): Omit<TimelineProps, "timelineEntries"> {
  return {
    isWorking: false,
    listRef: createRef<LegendListRef | null>(),
    latestRun: null,
    turnDiffSummaries: [],
    runs: [],
    routeThreadKey: `environment-local:thread-${Math.random().toString(36).slice(2)}`,
    onOpenThread: () => {},
    onForkFromRun: async () => {},
    supportsConversationRollback: false,
    onRevertToTurnCount: () => {},
    isRevertingCheckpoint: false,
    onImageExpand: () => {},
    activeThreadEnvironmentId: ENVIRONMENT_ID,
    markdownCwd: undefined,
    resolvedTheme: "light",
    timestampFormat: "locale",
    workspaceRoot: undefined,
    anchorMessageId: null,
    onAnchorReady: () => {},
    onAnchorSizeChanged: () => {},
    contentInsetEndAdjustment: 0,
    emptyPlaceholderInset: 0,
    liveFollowEnabled: true,
    onIsAtEndChange: () => {},
  };
}

function message(
  text: string,
  overrides: Partial<Extract<Entry, { kind: "message" }>["message"]>,
  id: string,
): Entry {
  return {
    id: `entry-${id}`,
    kind: "message",
    createdAt: CREATED_AT,
    message: {
      id: MessageId.make(id),
      role: "user",
      text,
      runId: null,
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
      streaming: false,
      ...overrides,
    },
  };
}

function work(id: string, entry: Record<string, unknown>): Entry {
  return {
    id,
    kind: "work",
    createdAt: CREATED_AT,
    entry: { id, createdAt: CREATED_AT, ...entry },
  } as Entry;
}

// DO NOT MERGE: repeats the scenario and records legend-list's own state at a short stop, for CI's Linux runner.
const REPEATS = 80;
const stops: Array<Record<string, unknown>> = [];
let finished = 0;

describe("MessagesTimeline follow at the end (fork diagnostics)", () => {
  it.each(Array.from({ length: REPEATS }, (_, run) => run))("follow run %i", async (run) => {
    const props = { ...baseProps(), isWorking: true };
    const runId = RunId.make("live-run");
    const container = document.createElement("div");
    container.style.cssText =
      "height: min(600px, 100vh); width: 900px; display: flex; flex-direction: column;";
    const entries = [
      ...Array.from({ length: 12 }, (_, index) =>
        message(`Earlier context ${index}`, {}, `context-${index}`),
      ),
      message("Progress details\n\n".repeat(50), { role: "assistant", runId }, "progress"),
      work("work-step", { runId, label: "Ran check", tone: "tool" }),
      message("Done", { role: "assistant", runId }, "final"),
    ];
    await using screen = await render(<MessagesTimeline {...props} timelineEntries={entries} />, {
      container,
    });
    const heading = screen.getByRole("button", { name: /^Worked for/ });
    await expect.element(heading).toHaveStyle({ pointerEvents: "auto" });
    const list = props.listRef.current!;
    const viewport = list.getScrollableNode()!;
    const distanceFromEnd = () =>
      viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop;
    let attempt = 0;
    let phase = "initial";
    const events: Array<string> = [];
    viewport.addEventListener("scroll", () =>
      events.push(`${phase}#${attempt} scroll ${viewport.scrollTop.toFixed(1)}`),
    );
    const unlisten = list
      .getState()
      .listen("isFollowingEnd", (value) => events.push(`${phase}#${attempt} following=${value}`));
    const snapshot = () => {
      const state = list.getState();
      const keys = [...state.sizes.keys()].slice(-4);
      return {
        dom: {
          scrollTop: viewport.scrollTop,
          scrollHeight: viewport.scrollHeight,
          clientHeight: viewport.clientHeight,
          distance: distanceFromEnd(),
        },
        legend: {
          distanceFromEnd: state.distanceFromEnd,
          contentLength: state.contentLength,
          scroll: state.scroll,
          scrollLength: state.scrollLength,
          isFollowingEnd: state.isFollowingEnd,
          isAtEnd: state.isAtEnd,
          isWithinThreshold: state.isWithinMaintainScrollAtEndThreshold,
          end: state.end,
          items: state.data.length,
          lastSizes: keys.map((key) => `${key}=${state.sizes.get(key)}`),
        },
      };
    };
    const reached = async () => {
      attempt = 0;
      try {
        await vi.waitFor(() => {
          attempt += 1;
          expect(distanceFromEnd()).toBeLessThan(2);
        });
        return true;
      } catch {
        return false;
      }
    };
    try {
      if (!(await reached())) {
        stops.push({ run, phase, at: snapshot(), events: events.slice(-12) });
        return;
      }
      await heading.click();
      phase = "streamed";
      await screen.rerender(
        <MessagesTimeline
          {...props}
          timelineEntries={[
            ...entries,
            message("Streamed reply\n\n".repeat(40), { role: "assistant", runId }, "streamed"),
          ]}
        />,
      );
      if (!(await reached())) {
        const at = snapshot();
        phase = "after";
        const recovered = await reached();
        stops.push({
          run,
          phase: "streamed",
          at,
          recovered,
          later: snapshot(),
          events: events.slice(-16),
        });
      }
    } finally {
      unlisten();
      finished += 1;
    }
  });

  it("reports the short stops", () => {
    console.log(
      `follow diagnostics: ${finished} runs, ${stops.length} short: ${JSON.stringify(stops)}`,
    );
    expect(stops, JSON.stringify(stops, null, 1)).toEqual([]);
  });
});
