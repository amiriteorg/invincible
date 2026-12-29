import { describe, expect, it } from "vite-plus/test";

import type { ServerProvider } from "@t3tools/contracts/server";
import type { WorkflowField } from "@t3tools/contracts/workflow";

import {
  initialWorkflowValues,
  parseWorkflowStartInput,
  startableWorkflows,
  workflowFieldLabel,
  workflowFieldOptions,
  workflowInputOf,
  workflowJsonOf,
  workflowStartHint,
  workflowValuesOf,
} from "./workflowStart.ts";

describe("parseWorkflowStartInput", () => {
  it("starts with an empty object when nothing is typed", () => {
    expect(parseWorkflowStartInput("  \n")).toEqual({ ok: true, input: {} });
  });

  it("passes any JSON value through for the server to check", () => {
    expect(parseWorkflowStartInput('{"issue": 12}')).toEqual({ ok: true, input: { issue: 12 } });
    expect(parseWorkflowStartInput("[1, 2]")).toEqual({ ok: true, input: [1, 2] });
    expect(parseWorkflowStartInput('"text"')).toEqual({ ok: true, input: "text" });
  });

  it("refuses text that isn't JSON, saying so", () => {
    const parsed = parseWorkflowStartInput("{issue: 12}");
    expect(parsed.ok).toBe(false);
    expect(!parsed.ok && parsed.error).toMatch(/^The input isn't valid JSON: /);
  });
});

describe("startableWorkflows", () => {
  it("lists every workflow by name, without changing what it was given", () => {
    const given = [
      { name: "triage", version: 2, triggers: ["every 1h"] },
      { name: "bot", version: 4, triggers: [] },
    ];
    expect(startableWorkflows(given).map((workflow) => workflow.name)).toEqual(["bot", "triage"]);
    expect(given[0]!.name).toBe("triage");
  });
});

describe("workflowStartHint", () => {
  it("says what else starts a workflow", () => {
    expect(workflowStartHint({ name: "bot", version: 1, triggers: [] })).toBe("Started by hand");
    expect(
      workflowStartHint({ name: "triage", version: 1, triggers: ["every 1h", "webhook issues"] }),
    ).toBe("Also: every 1h, webhook issues");
  });
});

describe("a workflow's form", () => {
  const FIELDS: ReadonlyArray<WorkflowField> = [
    { name: "project", kind: "project", required: true },
    { name: "report", kind: "text", required: true },
    { name: "fix", kind: "choice", choices: ["ask", "never"], required: false },
    { name: "rounds", kind: "number", required: false },
    { name: "approve", kind: "boolean", required: false },
    { name: "verifier", kind: "model", required: false },
    { name: "seats", kind: "json", required: false },
  ];
  const FILLED = {
    project: "/code/shop",
    report: " It's down\n",
    fix: "never",
    rounds: "0",
    approve: "false",
    verifier: '["codex","gpt-5"]',
    seats: '[{"role": "Skeptic"}]',
  };
  const INPUT = {
    project: "/code/shop",
    report: " It's down\n",
    fix: "never",
    rounds: 0,
    approve: false,
    verifier: { instanceId: "codex", model: "gpt-5" },
    seats: [{ role: "Skeptic" }],
  };

  it("starts with what was filled in, each value as its kind, and leaves the rest out", () => {
    expect(workflowInputOf(FIELDS, FILLED)).toEqual({ ok: true, input: INPUT });
    expect(workflowInputOf(FIELDS, { project: "/code/shop", report: "Down", fix: "" })).toEqual({
      ok: true,
      input: { project: "/code/shop", report: "Down" },
    });
  });

  it("says which value is missing or wrong", () => {
    const errorOf = (values: Record<string, string>) => {
      const read = workflowInputOf(FIELDS, { ...FILLED, ...values });
      return read.ok ? null : read.error;
    };
    expect(errorOf({ report: "  " })).toBe("Report is needed.");
    expect(errorOf({ rounds: "two" })).toBe("Rounds must be a number.");
    expect(errorOf({ seats: "[{" })).toBe("Seats isn't valid JSON.");
    expect(errorOf({ verifier: "codex" })).toMatch(/^Verifier must be an agent and a model/);
    expect(errorOf({ verifier: "codex gpt-5" })).toBeNull();
  });

  it("goes to JSON and back without losing anything", () => {
    const json = workflowJsonOf(FIELDS, FILLED);
    expect(JSON.parse(json)).toEqual(INPUT);
    expect(workflowInputOf(FIELDS, workflowValuesOf(FIELDS, json)!)).toEqual({
      ok: true,
      input: INPUT,
    });
    expect(workflowValuesOf(FIELDS, "")).toEqual({});
  });

  it("stays in JSON when the form couldn't show all of it", () => {
    for (const json of [
      "{",
      "[]",
      "null",
      '{"unknown": 1}',
      '{"rounds": "2"}',
      '{"report": ""}',
      '{"fix": "sometimes"}',
      '{"verifier": {"instanceId": "codex", "model": "gpt-5", "options": []}}',
    ]) {
      expect(workflowValuesOf(FIELDS, json), json).toBeNull();
    }
  });

  it("offers this server's projects and models, and a way to leave an optional value out", () => {
    const projects = [
      { title: "shop", workspaceRoot: "/code/shop" },
      { title: "shop", workspaceRoot: "/old/shop" },
    ];
    const providers = [
      {
        instanceId: "codex",
        enabled: true,
        installed: true,
        displayName: "Codex",
        models: [{ slug: "gpt-5", name: "GPT-5" }],
      },
      { instanceId: "off", enabled: false, installed: true, models: [{ slug: "x", name: "X" }] },
    ] as unknown as ReadonlyArray<ServerProvider>;
    const optionsOf = (name: string) =>
      workflowFieldOptions(
        FIELDS.find((field) => field.name === name)!,
        { projects, providers },
      );
    expect(optionsOf("project")?.map((option) => option.label)).toEqual([
      "shop (/code/shop)",
      "shop (/old/shop)",
    ]);
    expect(optionsOf("verifier")).toEqual([
      { value: "", label: "Default" },
      { value: '["codex","gpt-5"]', label: "Codex · GPT-5" },
    ]);
    expect(optionsOf("report")).toBeNull();
    expect(initialWorkflowValues(FIELDS, projects)).toEqual({});
    expect(initialWorkflowValues(FIELDS, projects.slice(0, 1))).toEqual({ project: "/code/shop" });
    expect(workflowFieldLabel("branchPrefix")).toBe("Branch prefix");
  });
});
