import {
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type BotsListResult,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { page as browserPage } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { ProjectBotsPanel } from "./ProjectBotsPanel";

const environmentId = EnvironmentId.make("laptop");
const projectPath = "/repos/invincible";

const sampleProviders: ReadonlyArray<ServerProvider> = [
  {
    instanceId: ProviderInstanceId.make("claudeAgent"),
    driver: ProviderDriverKind.make("claudeAgent"),
    displayName: "Claude Code",
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-09T00:00:00.000Z",
    slashCommands: [],
    skills: [],
    models: [
      {
        slug: "claude-sonnet-4-5",
        name: "Claude Sonnet 4.5",
        isCustom: false,
        isDefault: true,
        capabilities: null,
      },
      { slug: "claude-opus-4-1", name: "Claude Opus 4.1", isCustom: false, capabilities: null },
    ],
  },
  {
    instanceId: ProviderInstanceId.make("antigravity"),
    driver: ProviderDriverKind.make("antigravity"),
    displayName: "Antigravity",
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-09T00:00:00.000Z",
    slashCommands: [],
    skills: [],
    models: [
      {
        slug: "gemini-3-pro",
        name: "Gemini 3 Pro",
        isCustom: false,
        isDefault: true,
        capabilities: null,
      },
    ],
  },
  {
    instanceId: ProviderInstanceId.make("codex"),
    driver: ProviderDriverKind.make("codex"),
    displayName: "Codex",
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-09T00:00:00.000Z",
    slashCommands: [],
    skills: [],
    models: [
      { slug: "gpt-5", name: "GPT-5", isCustom: false, isDefault: true, capabilities: null },
    ],
  },
];

const state = vi.hoisted(() => ({
  list: null as BotsListResult | null,
  calls: [] as Array<{ readonly kind: string; readonly input: unknown }>,
  fail: null as string | null,
  refresh: vi.fn(),
  canOperate: null as ReturnType<typeof Atom.make<boolean>> | null,
  providersAtom: null as ReturnType<typeof Atom.make<ReadonlyArray<ServerProvider>>> | null,
}));

const canOperate = Atom.make(true);
const providersAtom = Atom.make<ReadonlyArray<ServerProvider>>(sampleProviders);
state.canOperate = canOperate;
state.providersAtom = providersAtom;

vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useProjects: () => [
    {
      environmentId,
      id: ProjectId.make("proj-1"),
      title: "Invincible",
      workspaceRoot: projectPath,
      archivedAt: null,
      pinned: false,
      scripts: [],
    } as never,
  ],
}));

vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    providersIgnoringCheckedAtAtom: (() => state.providersAtom) as never,
    serverEnvironment: {
      ...actual.serverEnvironment,
      botsList: ((target: unknown) => target) as never,
      setBot: { __botCmd: "setBot", permissionAtom: () => state.canOperate } as never,
      deleteBot: { __botCmd: "deleteBot", permissionAtom: () => state.canOperate } as never,
      openBotRoom: { __botCmd: "openBotRoom", permissionAtom: () => state.canOperate } as never,
      sendBotMessage: {
        __botCmd: "sendBotMessage",
        permissionAtom: () => state.canOperate,
      } as never,
    },
  };
});

vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: ((request: unknown) => {
    if (request === null)
      return { data: null, error: null, isPending: false, refresh: state.refresh };
    return { data: state.list, error: null, isPending: false, refresh: state.refresh };
  }) as never,
}));

vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: { readonly __botCmd?: string }) =>
    (value: { readonly input: unknown }) => {
      const kind = command.__botCmd ?? "unknown";
      state.calls.push({ kind, input: value.input });
      if (state.fail !== null) {
        return Promise.resolve(AsyncResult.failure(Cause.fail(new Error(state.fail))));
      }
      if (kind === "sendBotMessage") {
        return Promise.resolve(AsyncResult.success({ runId: "run-room-1" }));
      }
      if (kind === "openBotRoom") {
        return Promise.resolve(
          AsyncResult.success({ threadId: ThreadId.make("room-thread-1"), keeper: false }),
        );
      }
      return Promise.resolve(AsyncResult.success({ ok: true }));
    }) as never,
}));

async function desktop() {
  const width = window.innerWidth;
  const height = window.innerHeight;
  await browserPage.viewport(1280, 800);
  return { [Symbol.asyncDispose]: () => browserPage.viewport(width, height) };
}

function reset(list: BotsListResult) {
  state.list = list;
  state.calls = [];
  state.fail = null;
  state.refresh.mockReset();
}

const populatedList: BotsListResult = {
  project: projectPath,
  projectTag: "project:abcdef012345",
  workflowsEnabled: true,
  botWorkflowRegistered: true,
  roomWorkflowRegistered: true,
  room: { threadId: ThreadId.make("room-thread-1"), keeper: false },
  roomClaimedBy: null,
  day: "2026-12-09",
  bots: [
    {
      name: "docs",
      record: {
        name: "docs",
        project: projectPath,
        agent: { instanceId: "claudeAgent", model: "claude-sonnet-4-5", ceiling: true },
        instructions: "Keep documentation accurate and concise.",
        base: "main",
        deliver: "pr",
        budget: { taskUsd: 1, dayUsd: 5 },
        listen: true,
      },
      problems: [],
      spentToday: { pricedUsd: 1.5, unpriced: false, runs: ["run-1"] },
      dayReached: null,
      activeRuns: [
        {
          runId: "run-active-1",
          status: "waiting",
          title: "@docs: Update README",
          detail: null,
          startedAt: "2026-12-09T00:00:00.000Z",
          updatedAt: "2026-12-09T00:05:00.000Z",
        },
      ],
    },
  ],
};

describe("ProjectBotsPanel", () => {
  it("lists bots, spend, active run links, and routes composer + stop buttons through bots.send", async () => {
    reset(populatedList);
    await using _ = await desktop();
    const onOpenRun = vi.fn();

    await using screen = await render(
      <ProjectBotsPanel
        environmentId={environmentId}
        project={projectPath}
        onSelectProject={vi.fn()}
        onOpenRun={onOpenRun}
        onOpenDefinitions={vi.fn()}
      />,
    );

    await expect.element(screen.getByRole("button", { name: "@docs", exact: true })).toBeVisible();
    await expect
      .element(screen.getByText("Keep documentation accurate and concise."))
      .toBeVisible();
    await expect.element(screen.getByText("Today: $1.50 / $5.00")).toBeVisible();
    await expect.element(screen.getByText("No keeper")).toBeVisible();
    await expect.element(screen.getByText("Open room thread")).toBeVisible();

    await screen.getByRole("button", { name: /@docs: Update README/ }).click();
    expect(onOpenRun).toHaveBeenCalledWith("run-active-1");

    await screen.getByRole("button", { name: "Stop", exact: true }).click();
    expect(state.calls.at(-1)).toEqual({
      kind: "sendBotMessage",
      input: { project: projectPath, text: "stop @docs" },
    });

    await screen.getByRole("button", { name: "Stop all", exact: true }).click();
    expect(state.calls.at(-1)).toEqual({
      kind: "sendBotMessage",
      input: { project: projectPath, text: "stop @all" },
    });

    const composer = screen.getByRole("textbox", { name: "Room message" });
    await composer.fill("[bot report from @docs]");
    await screen.getByRole("button", { name: "Send", exact: true }).click();
    await expect
      .element(screen.getByText('Room messages cannot start with "[bot report".'))
      .toBeVisible();

    await composer.fill("@docs check the sidebar docs");
    await screen.getByRole("button", { name: "Send", exact: true }).click();
    expect(state.calls.at(-1)).toEqual({
      kind: "sendBotMessage",
      input: { project: projectPath, text: "@docs check the sidebar docs" },
    });
    await expect.element(screen.getByText("Sent to room.")).toBeVisible();
  });

  it("opens a keeper-less room and lets the user add an Antigravity bot with taskUsd none while refusing Codex", async () => {
    reset({
      project: projectPath,
      projectTag: "project:abcdef012345",
      workflowsEnabled: true,
      botWorkflowRegistered: true,
      roomWorkflowRegistered: true,
      room: null,
      roomClaimedBy: null,
      day: "2026-12-09",
      bots: [],
    });
    await using _ = await desktop();

    await using screen = await render(
      <ProjectBotsPanel
        environmentId={environmentId}
        project={projectPath}
        onSelectProject={vi.fn()}
        onOpenRun={vi.fn()}
        onOpenDefinitions={vi.fn()}
      />,
    );

    await screen.getByRole("button", { name: "Open room" }).click();
    expect(state.calls).toContainEqual({
      kind: "openBotRoom",
      input: { project: projectPath },
    });

    await screen.getByRole("button", { name: "Add bot" }).click();
    await expect.element(screen.getByRole("dialog")).toBeVisible();

    await screen.getByRole("textbox", { name: "Name" }).fill("triage");

    await screen.getByRole("combobox", { name: "Agent" }).click();
    const codexOption = screen.getByRole("option", { name: /Codex \(unsupported\)/ });
    await expect.element(codexOption).toHaveAttribute("aria-disabled", "true");

    await screen.getByRole("option", { name: "Antigravity" }).click();
    await expect.element(screen.getByText(/runs on your Google sign-in/i)).toBeVisible();
    await expect.element(screen.getByLabelText("Per-task cap (USD)")).toHaveValue("none");

    await screen.getByRole("textbox", { name: "Instructions" }).fill("Triage incoming issues.");
    await screen.getByRole("button", { name: "Add bot", exact: true }).last().click();

    expect(state.calls.at(-1)).toEqual({
      kind: "setBot",
      input: {
        name: "triage",
        record: {
          project: projectPath,
          agent: { instanceId: "antigravity", model: "gemini-3-pro" },
          instructions: "Triage incoming issues.",
          base: "main",
          deliver: "answer",
          budget: { taskUsd: "none", dayUsd: 5 },
          listen: true,
        },
      },
    });
  });

  it("submits Claude Code bots with ceiling: true and confirms bot deletion", async () => {
    reset(populatedList);
    await using _ = await desktop();

    await using screen = await render(
      <ProjectBotsPanel
        environmentId={environmentId}
        project={projectPath}
        onSelectProject={vi.fn()}
        onOpenRun={vi.fn()}
        onOpenDefinitions={vi.fn()}
      />,
    );

    await screen.getByRole("button", { name: "Edit" }).click();
    await screen.getByRole("button", { name: "Save changes" }).click();
    expect(state.calls.at(-1)).toEqual({
      kind: "setBot",
      input: {
        name: "docs",
        record: {
          project: projectPath,
          agent: { instanceId: "claudeAgent", model: "claude-sonnet-4-5", ceiling: true },
          instructions: "Keep documentation accurate and concise.",
          base: "main",
          deliver: "pr",
          budget: { taskUsd: 1, dayUsd: 5 },
          listen: true,
        },
      },
    });

    await screen.getByRole("button", { name: "Delete @docs" }).click();
    await expect.element(screen.getByText("Delete @docs?")).toBeVisible();
    await screen.getByRole("button", { name: "Delete bot" }).click();
    expect(state.calls.at(-1)).toEqual({
      kind: "deleteBot",
      input: { project: projectPath, name: "docs" },
    });
  });
});
