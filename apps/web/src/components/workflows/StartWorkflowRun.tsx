/* oxlint-disable t3code/no-untranslated-copy -- the fork's Start run stays English until its words join the catalogs (FORK.md) */
// Fork: start a workflow run by hand, as the CLI and `t3_workflow` do (FORK.md).
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  initialWorkflowValues,
  parseWorkflowStartInput,
  startableWorkflows,
  type WorkflowFieldOption,
  workflowFieldLabel,
  workflowFieldOptions,
  workflowInputOf,
  workflowJsonOf,
  workflowStartHint,
  workflowValuesOf,
} from "@t3tools/client-runtime/workflow-start";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { WorkflowField, WorkflowSummary } from "@t3tools/contracts/workflow";
import { useAtomValue } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { ChevronRightIcon, PlayIcon } from "lucide-react";
import { useState } from "react";

import { randomUUID } from "../../lib/utils";
import { useProjects } from "../../state/entities";
import { useEnvironmentProvidersIgnoringCheckedAt } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";

export function StartWorkflowRun({
  environmentId,
  workflows,
  onStarted,
}: {
  readonly environmentId: EnvironmentId;
  readonly workflows: ReadonlyArray<WorkflowSummary>;
  readonly onStarted: (runId: string) => void;
}) {
  const canStart = useAtomValue(serverEnvironment.startWorkflowRun.permissionAtom(environmentId));
  const [open, setOpen] = useState(false);
  const choices = startableWorkflows(workflows);
  if (!canStart || choices.length === 0) return null;
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        <PlayIcon />
        Start run
      </Button>
      {open ? (
        <StartWorkflowRunDialog
          environmentId={environmentId}
          choices={choices}
          onClose={() => setOpen(false)}
          onStarted={onStarted}
        />
      ) : null}
    </>
  );
}

function StartWorkflowRunDialog({
  environmentId,
  choices,
  onClose,
  onStarted,
}: {
  readonly environmentId: EnvironmentId;
  readonly choices: ReadonlyArray<WorkflowSummary>;
  readonly onClose: () => void;
  readonly onStarted: (runId: string) => void;
}) {
  const projects = useProjects().filter((project) => project.environmentId === environmentId);
  const providers = useEnvironmentProvidersIgnoringCheckedAt().get(environmentId) ?? [];
  const [name, setName] = useState(choices[0]!.name);
  const chosen = choices.find((workflow) => workflow.name === name) ?? choices[0]!;
  const fields = chosen.fields ?? [];
  const optional = fields.filter((field) => !field.required);
  const [values, setValues] = useState(() => initialWorkflowValues(fields, projects));
  // The input as JSON while it is edited so; null while the form is shown.
  const [json, setJson] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  // One key for the dialog's life: a retry after a lost answer is the same run, not a second one.
  const [idempotencyKey] = useState(() => `client:${randomUUID()}`);
  const start = useAtomCommand(serverEnvironment.startWorkflowRun, {
    label: "workflow start",
    reportFailure: false,
  });
  const [showOptional, setShowOptional] = useState(false);
  const asJson = json !== null || fields.length === 0;

  const choose = (next: string) => {
    setName(next);
    setError(null);
    setJson(null);
    setShowOptional(false);
    setValues(
      initialWorkflowValues(
        choices.find((workflow) => workflow.name === next)?.fields ?? [],
        projects,
      ),
    );
  };
  const showForm = () => {
    const shown = workflowValuesOf(fields, json ?? "");
    if (shown === null) {
      setError("The form can't show this JSON. Fix it, or start the run from here.");
      return;
    }
    setValues(shown);
    if (optional.some((field) => shown[field.name] !== undefined)) setShowOptional(true);
    setJson(null);
    setError(null);
  };
  const fieldRow = (field: WorkflowField) => (
    <WorkflowFieldRow
      key={`${chosen.name}:${field.name}`}
      field={field}
      options={workflowFieldOptions(field, { projects, providers })}
      value={values[field.name] ?? ""}
      disabled={starting}
      onChange={(value) => {
        setError(null);
        setValues({ ...values, [field.name]: value });
      }}
    />
  );

  const submit = () => {
    if (starting) return;
    const parsed = asJson ? parseWorkflowStartInput(json ?? "") : workflowInputOf(fields, values);
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }
    setStarting(true);
    setError(null);
    void start({
      environmentId,
      input: { workflow: chosen.name, input: parsed.input, idempotencyKey },
    }).then((result) => {
      setStarting(false);
      if (AsyncResult.isFailure(result)) {
        if (isAtomCommandInterrupted(result)) return;
        const failure = squashAtomCommandFailure(result);
        setError(failure instanceof Error ? failure.message : String(failure));
        return;
      }
      if (AsyncResult.isSuccess(result)) onStarted(result.value.runId);
      onClose();
    });
  };

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !starting) onClose();
      }}
    >
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>Start a workflow run</DialogTitle>
          <DialogDescription>Runs the workflow's newest version now.</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="start-workflow-name">Workflow</Label>
              <Select value={chosen.name} onValueChange={(value) => value && choose(value)}>
                <SelectTrigger id="start-workflow-name">
                  <SelectValue>{chosen.name}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {choices.map((workflow) => (
                    <SelectItem key={workflow.name} value={workflow.name}>
                      {workflow.name}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
              <p className="text-xs text-muted-foreground">{workflowStartHint(chosen)}</p>
            </div>
            {asJson ? (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="start-workflow-input">Input (JSON)</Label>
                <Textarea
                  id="start-workflow-input"
                  placeholder="{}"
                  rows={8}
                  disabled={starting}
                  value={json ?? ""}
                  onChange={(event) => {
                    setError(null);
                    setJson(event.target.value);
                  }}
                />
              </div>
            ) : (
              <>
                {fields.filter((field) => field.required).map(fieldRow)}
                {optional.length === 0 ? null : (
                  <Collapsible open={showOptional} onOpenChange={setShowOptional}>
                    <CollapsibleTrigger className="flex items-center gap-1 text-muted-foreground text-xs hover:text-foreground data-panel-open:[&_svg]:rotate-90">
                      <ChevronRightIcon className="size-3.5" />
                      More options
                    </CollapsibleTrigger>
                    <CollapsiblePanel>
                      <div className="flex flex-col gap-4 pt-3">{optional.map(fieldRow)}</div>
                    </CollapsiblePanel>
                  </Collapsible>
                )}
              </>
            )}
            {error === null ? null : (
              <Alert variant="error" size="compact">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
          </div>
        </DialogPanel>
        <DialogFooter>
          {fields.length === 0 ? null : (
            <Button
              type="button"
              variant="ghost"
              className="sm:me-auto"
              disabled={starting}
              onClick={asJson ? showForm : () => setJson(workflowJsonOf(fields, values))}
            >
              {asJson ? "Show the form" : "Edit as JSON"}
            </Button>
          )}
          <Button type="button" variant="outline" disabled={starting} onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" onClick={submit} disabled={starting}>
            {starting ? "Starting…" : "Start run"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function WorkflowFieldRow({
  field,
  options,
  value,
  disabled,
  onChange,
}: {
  readonly field: WorkflowField;
  readonly options: ReadonlyArray<WorkflowFieldOption> | null;
  readonly value: string;
  readonly disabled: boolean;
  readonly onChange: (value: string) => void;
}) {
  const id = `start-workflow-field-${field.name}`;
  const described = field.description === undefined ? undefined : `${id}-about`;
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{workflowFieldLabel(field.name)}</Label>
      {options !== null ? (
        <Select
          value={value}
          disabled={disabled}
          onValueChange={(next) => {
            if (next !== null) onChange(next);
          }}
        >
          <SelectTrigger id={id} aria-describedby={described}>
            <SelectValue>
              {options.find((option) => option.value === value)?.label ??
                (value === "" ? "Choose…" : value)}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {options.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      ) : field.kind === "number" || (field.kind !== "json" && !field.required) ? (
        <Input
          id={id}
          aria-describedby={described}
          inputMode={field.kind === "number" ? "decimal" : undefined}
          disabled={disabled}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      ) : (
        <Textarea
          id={id}
          aria-describedby={described}
          placeholder={field.kind === "json" ? "JSON" : undefined}
          disabled={disabled}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
      {field.description === undefined ? null : (
        <p id={described} className="text-xs text-muted-foreground">
          {field.description}
        </p>
      )}
    </div>
  );
}
