/* oxlint-disable t3code/no-untranslated-copy -- fork-only mobile Start run stays English outside upstream catalogs (FORK.md) */
// Fork: start a workflow run by hand from the phone, as the CLI and `t3_workflow` do (FORK.md).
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
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { WorkflowField, WorkflowSummary } from "@t3tools/contracts/workflow";
import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { type ComponentProps, useState } from "react";
import { Pressable, TextInput, View } from "react-native";

import { SymbolView } from "../components/ui/AppSymbol";
import { AppText as Text } from "../components/ui/AppText";
import { ControlPill } from "../components/ui/ControlPill";
import { Menu } from "../components/ui/Menu";
import { uuidv4 } from "../lib/uuid";
import { useProjects } from "../state/entities";
import { serverEnvironment } from "../state/server";
import { useEnvironmentsWithScope } from "../state/session";
import { useAtomCommand } from "../state/use-atom-command";

export interface WorkflowStartTarget {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly workflows: ReadonlyArray<WorkflowSummary>;
}

/** Each connected server's workflows, any of which this session may start now. */
export function WorkflowStartSection(props: {
  readonly targets: ReadonlyArray<WorkflowStartTarget>;
  readonly showServerNames: boolean;
}) {
  const withWorkflows = props.targets.filter((target) => target.workflows.length > 0);
  const operable = useEnvironmentsWithScope(withWorkflows, AuthOrchestrationOperateScope);
  const shown = withWorkflows.filter((target) => operable.has(target.environmentId));
  if (shown.length === 0) return null;
  return (
    <View className="gap-1 pt-4">
      <Text className="px-5 pb-1 font-t3-medium text-xs text-foreground-muted">Start a run</Text>
      {shown.map((target) =>
        startableWorkflows(target.workflows).map((workflow) => (
          <WorkflowStartRow
            key={`${target.environmentId}:${workflow.name}`}
            environmentId={target.environmentId}
            serverLabel={props.showServerNames ? target.label : null}
            workflow={workflow}
          />
        )),
      )}
    </View>
  );
}

function WorkflowStartRow(props: {
  readonly environmentId: EnvironmentId;
  readonly serverLabel: string | null;
  readonly workflow: WorkflowSummary;
}) {
  const [open, setOpen] = useState(false);
  // Closing the row keeps what was typed; starting the run clears it.
  const [begun, setBegun] = useState(false);
  const hint = workflowStartHint(props.workflow);
  return (
    <View className="px-5">
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={`Start ${props.workflow.name}`}
        className="flex-row items-center gap-3 py-2.5"
        onPress={() => {
          setOpen(!open);
          setBegun(true);
        }}
      >
        <View className="min-w-0 flex-1">
          <Text className="text-base text-foreground" numberOfLines={1}>
            {props.workflow.name}
          </Text>
          <Text className="text-xs text-foreground-muted" numberOfLines={1}>
            {props.serverLabel === null ? hint : `${props.serverLabel} · ${hint}`}
          </Text>
        </View>
        <Text className="text-sm text-primary">{open ? "Close" : "Start"}</Text>
      </Pressable>
      {begun ? (
        <View className={open ? undefined : "hidden"}>
          <WorkflowStartForm
            environmentId={props.environmentId}
            workflow={props.workflow}
            onStarted={() => {
              setOpen(false);
              setBegun(false);
            }}
          />
        </View>
      ) : null}
    </View>
  );
}

function WorkflowStartForm(props: {
  readonly environmentId: EnvironmentId;
  readonly workflow: WorkflowSummary;
  readonly onStarted: () => void;
}) {
  const navigation = useNavigation();
  const projects = useProjects().filter((project) => project.environmentId === props.environmentId);
  const providers = useAtomValue(serverEnvironment.providersValueAtom(props.environmentId)) ?? [];
  const fields = props.workflow.fields ?? [];
  const optional = fields.filter((field) => !field.required);
  const [values, setValues] = useState(() => initialWorkflowValues(fields, projects));
  const [showOptional, setShowOptional] = useState(false);
  // The input as JSON while it is edited so; null while the form is shown.
  const [json, setJson] = useState<string | null>(null);
  const asJson = json !== null || fields.length === 0;
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  // One key per opened form: a retry after a lost answer is the same run, not a second one.
  const [idempotencyKey] = useState(() => `client:${uuidv4()}`);
  const start = useAtomCommand(serverEnvironment.startWorkflowRun, {
    label: "workflow start",
    reportFailure: false,
  });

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
      environmentId: props.environmentId,
      input: { workflow: props.workflow.name, input: parsed.input, idempotencyKey },
    }).then((result) => {
      setStarting(false);
      if (AsyncResult.isFailure(result)) {
        if (isAtomCommandInterrupted(result)) return;
        const failure = squashAtomCommandFailure(result);
        setError(failure instanceof Error ? failure.message : String(failure));
        return;
      }
      props.onStarted();
      if (AsyncResult.isSuccess(result)) {
        navigation.navigate("WorkflowRun", {
          environmentId: props.environmentId,
          runId: result.value.runId,
        });
      }
    });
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
      key={field.name}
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

  return (
    <View className="gap-3 pb-3">
      {asJson ? (
        <FieldInput
          accessibilityLabel={`Input for ${props.workflow.name}, JSON`}
          placeholder="Input as JSON"
          multiline
          value={json ?? ""}
          readOnly={starting}
          onChangeText={(text) => {
            setError(null);
            setJson(text);
          }}
        />
      ) : (
        <>
          {fields.filter((field) => field.required).map(fieldRow)}
          {optional.length === 0 ? null : (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: showOptional }}
              className="min-h-[44px] justify-center"
              onPress={() => setShowOptional(!showOptional)}
            >
              <Text className="text-sm text-primary">
                {showOptional ? "Fewer options" : "More options"}
              </Text>
            </Pressable>
          )}
          {showOptional ? optional.map(fieldRow) : null}
        </>
      )}
      {error === null ? null : <Text className="text-sm text-danger-foreground">{error}</Text>}
      <View className="flex-row items-center justify-between">
        {fields.length === 0 ? (
          <View />
        ) : (
          <Pressable
            accessibilityRole="button"
            className="min-h-[44px] justify-center"
            disabled={starting}
            onPress={asJson ? showForm : () => setJson(workflowJsonOf(fields, values))}
          >
            <Text className="text-sm text-primary">
              {asJson ? "Show the form" : "Edit as JSON"}
            </Text>
          </Pressable>
        )}
        <ControlPill
          variant="primary"
          label={starting ? "Starting…" : "Start run"}
          disabled={starting}
          onPress={submit}
        />
      </View>
    </View>
  );
}

function WorkflowFieldRow(props: {
  readonly field: WorkflowField;
  readonly options: ReadonlyArray<WorkflowFieldOption> | null;
  readonly value: string;
  readonly disabled: boolean;
  readonly onChange: (value: string) => void;
}) {
  const { field, options, value } = props;
  const label = workflowFieldLabel(field.name);
  const picked =
    options?.find((option) => option.value === value)?.label ?? (value === "" ? "Choose…" : value);
  return (
    <View className="gap-1.5">
      <Text className="font-t3-medium text-sm text-foreground">{label}</Text>
      {options === null ? (
        <FieldInput
          accessibilityLabel={label}
          accessibilityHint={field.description}
          placeholder={field.kind === "json" ? "JSON" : undefined}
          keyboardType={field.kind === "number" ? "numbers-and-punctuation" : "default"}
          multiline={field.kind !== "number" && (field.required || field.kind === "json")}
          value={value}
          readOnly={props.disabled}
          onChangeText={props.onChange}
        />
      ) : props.disabled ? (
        <Text className="py-3 text-sm text-foreground-muted">{picked}</Text>
      ) : (
        <Menu
          title={label}
          actions={options.map((option, index) => ({
            id: String(index),
            title: option.label,
            state: option.value === value ? ("on" as const) : ("off" as const),
          }))}
          onPressAction={({ nativeEvent }) => {
            const option = options[Number(nativeEvent.event)];
            if (option !== undefined) props.onChange(option.value);
          }}
        >
          <View
            accessible
            accessibilityRole="button"
            accessibilityLabel={`${label}: ${picked}`}
            accessibilityHint={field.description}
            className="min-h-[44px] flex-row items-center gap-2 rounded-xl border border-border-subtle px-3"
          >
            <Text className="min-w-0 flex-1 text-sm text-foreground" numberOfLines={1}>
              {picked}
            </Text>
            <SymbolView
              name="chevron.down"
              size={12}
              tintColorClassName="accent-icon-subtle"
              type="monochrome"
            />
          </View>
        </Menu>
      )}
      {field.description === undefined ? null : (
        <Text className="text-xs text-foreground-muted">{field.description}</Text>
      )}
    </View>
  );
}

function FieldInput(props: ComponentProps<typeof TextInput>) {
  return (
    <TextInput
      autoCapitalize="none"
      autoCorrect={false}
      textAlignVertical={props.multiline ? "top" : "center"}
      placeholderTextColorClassName="accent-foreground-muted"
      className={`${props.multiline ? "min-h-20 py-2" : "min-h-[44px]"} rounded-xl border border-border-subtle px-3 font-sans text-sm text-foreground`}
      {...props}
    />
  );
}
