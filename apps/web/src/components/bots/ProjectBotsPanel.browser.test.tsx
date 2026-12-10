import {
  AuthSourceControlWriteScope,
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
  sendResponse: { runId: "run-room-1", kind: "message", posted: true } as {
    readonly runId: string;
    readonly kind: "message" | "stop" | "usage";
    readonly posted?: boolean;
    readonly postError?: string;
  },
  deferSend: null as (() => void) | null,
  holdSend: false,
  canWriteSourceControl: true,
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
    {
      environmentId,
      id: ProjectId.make("proj-2"),
      title: "Other Repo",
      workspaceRoot: "/repos/other",
      archivedAt: null,
      pinned: false,
      scripts: [],
    } as never,
  ],
}));

vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: (_envId: unknown, scope: unknown) =>
    scope === AuthSourceControlWriteScope ? state.canWriteSourceControl : true,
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
        if (state.holdSend) {
          return new Promise((resolve) => {
            state.deferSend = () =>
              resolve(
                state.fail !== null
                  ? AsyncResult.failure(Cause.fail(new Error(state.fail)))
                  : AsyncResult.success(state.sendResponse),
              );
          });
        }
        return Promise.resolve(AsyncResult.success(state.sendResponse));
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
  state.sendResponse = { runId: "run-room-1", kind: "message", posted: true };
  state.holdSend = false;
  state.deferSend = null;
  state.canWriteSourceControl = true;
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
  it("preserves text typed during a slow room send, sends fresh idempotencyKey, refuses NFKC [bot report, clears draft on project switch, and gates branch/pr by source-control:write", async () => {
    reset({
      ...populatedList,
      bots: [
        {
          ...populatedList.bots[0]!,
          record: {
            ...populatedList.bots[0]!.record!,
            agent: {
              ...populatedList.bots[0]!.record!.agent,
              options: [{ id: "reasoningEffort", value: "high" }],
            },
          },
        },
      ],
    });
    state.canWriteSourceControl = false;
    state.holdSend = true;
    await using _ = await desktop();
    const onSelectProject = vi.fn();

    await using screen = await render(
      <ProjectBotsPanel
        environmentId={environmentId}
        project={projectPath}
        onSelectProject={onSelectProject}
        onOpenRun={vi.fn()}
        onOpenDefinitions={vi.fn()}
      />,
    );

    const composer = screen.getByRole("textbox", { name: "Room message" });
    // NFKC fullwidth + zero-width [bot report prefix is refused before sending.
    await composer.fill("\u200B［bot report］ @docs: loop");
    await screen.getByRole("button", { name: "Send", exact: true }).click();
    await expect
      .element(screen.getByText('Room messages cannot start with "[bot report".'))
      .toBeVisible();
    expect(state.calls.length).toBe(0);

    // Send first message over a slow connection, then immediately draft a second message.
    await composer.fill("@docs first message");
    await screen.getByRole("button", { name: "Send", exact: true }).click();
    expect(state.calls.length).toBe(1);
    const firstInput = state.calls[0]!.input as {
      readonly project: string;
      readonly text: string;
      readonly idempotencyKey?: string;
    };
    expect(firstInput.project).toBe(projectPath);
    expect(firstInput.text).toBe("@docs first message");
    expect(typeof firstInput.idempotencyKey).toBe("string");
    expect(firstInput.idempotencyKey!.length).toBeGreaterThan(0);

    // Composer cleared on submit and remains editable while in flight.
    await expect.element(composer).toHaveValue("");
    await composer.fill("@docs typed while first in flight");

    // First send completes -> newly typed draft must NOT be erased.
    state.deferSend?.();
    await expect.element(screen.getByText("Sent to room.")).toBeVisible();
    await expect.element(composer).toHaveValue("@docs typed while first in flight");

    // Switching projects clears the room draft so it cannot be sent to the wrong project.
    await screen.getByRole("combobox", { name: "Project" }).click();
    await screen.getByRole("option", { name: "Other Repo" }).click();
    expect(onSelectProject).toHaveBeenCalledWith("/repos/other");
    await expect.element(composer).toHaveValue("");

    // Without source-control:write, Add bot disables branch & PR delivery options.
    await screen.getByRole("button", { name: "Add bot" }).click();
    await screen.getByRole("combobox", { name: "Deliver" }).click();
    await expect
      .element(screen.getByRole("option", { name: /Push branch/ }))
      .toHaveAttribute("aria-disabled", "true");
    await expect
      .element(screen.getByRole("option", { name: /Open pull request/ }))
      .toHaveAttribute("aria-disabled", "true");
    await screen.getByRole("option", { name: /Answer in room/ }).click();
    await screen.getByRole("button", { name: "Cancel" }).click();
  });

  it("refuses Codex and auto-uncaps Antigravity in Add bot, and preserves agent.options on Edit", async () => {
    reset({
      ...populatedList,
      bots: [
        {
          ...populatedList.bots[0]!,
          record: {
            ...populatedList.bots[0]!.record!,
            agent: {
              ...populatedList.bots[0]!.record!.agent,
              options: [{ id: "reasoningEffort", value: "high" }],
            },
          },
        },
      ],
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

    // Editing an existing bot without switching agent/model retains saved agent.options.
    await screen.getByRole("button", { name: "Edit" }).click();
    await screen.getByRole("button", { name: "Save changes" }).click();
    expect(state.calls.at(-1)).toEqual({
      kind: "setBot",
      input: {
        name: "docs",
        record: {
          project: projectPath,
          agent: {
            instanceId: "claudeAgent",
            model: "claude-sonnet-4-5",
            ceiling: true,
            options: [{ id: "reasoningEffort", value: "high" }],
          },
          instructions: "Keep documentation accurate and concise.",
          base: "main",
          deliver: "pr",
          budget: { taskUsd: 1, dayUsd: 5 },
          listen: true,
        },
      },
    });

    // Adding an Antigravity bot disables Codex and switches per-task cap to "none".
    await screen.getByRole("button", { name: "Add bot" }).click();
    await screen.getByRole("textbox", { name: "Name" }).fill("triage");
    await screen.getByRole("combobox", { name: "Agent" }).click();
    await expect
      .element(screen.getByRole("option", { name: /Codex \(unsupported\)/ }))
      .toHaveAttribute("aria-disabled", "true");
    await screen.getByRole("option", { name: "Antigravity" }).click();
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

  it("shows View run and a warning without restoring draft when room started but post failed", async () => {
    reset(populatedList);
    state.sendResponse = {
      runId: "run-room-partial",
      kind: "message",
      posted: false,
      postError: "room thread locked",
    };
    const onOpenRun = vi.fn();
    await using _ = await desktop();

    await using screen = await render(
      <ProjectBotsPanel
        environmentId={environmentId}
        project={projectPath}
        onSelectProject={vi.fn()}
        onOpenRun={onOpenRun}
        onOpenDefinitions={vi.fn()}
      />,
    );

    const composer = screen.getByRole("textbox", { name: "Room message" });
    await composer.fill("@docs check partial");
    await screen.getByRole("button", { name: "Send", exact: true }).click();

    await expect.element(composer).toHaveValue("");
    await expect.element(screen.getByText(/run-room-partial/)).toBeVisible();
    await expect.element(screen.getByText(/room thread locked/)).toBeVisible();
    await screen.getByRole("button", { name: "View run" }).click();
    expect(onOpenRun).toHaveBeenCalledWith("run-room-partial");

    // Failed pre-start send restores draft and reuses the exact same idempotencyKey on retry.
    state.calls = [];
    state.fail = "temporary outage";
    await composer.fill("@docs retry key");
    await screen.getByRole("button", { name: "Send", exact: true }).click();
    await expect.element(composer).toHaveValue("@docs retry key");
    state.fail = null;
    state.sendResponse = { runId: "run-room-retried", kind: "message", posted: true };
    await screen.getByRole("button", { name: "Send", exact: true }).click();
    expect(state.calls.length).toBe(2);
    const firstKey = (state.calls[0]!.input as { readonly idempotencyKey: string }).idempotencyKey;
    const retryKey = (state.calls[1]!.input as { readonly idempotencyKey: string }).idempotencyKey;
    expect(retryKey).toBe(firstKey);
  });
});
