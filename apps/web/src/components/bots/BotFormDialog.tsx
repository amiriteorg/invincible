import {
  botDraftToRecordInput,
  botProviderSupport,
  draftFromBotRecord,
  emptyBotDraft,
  type BotFormDraft,
  type BotProviderSupportOptions,
} from "@t3tools/client-runtime/bots";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthSourceControlWriteScope,
  type BotDeliver,
  type BotRecord,
  type EnvironmentId,
  type ServerProvider,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg, T, useGT, useMessages } from "gt-react";
import { InfoIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { m } from "~/i18n/messages";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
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
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";

const DELIVER_OPTIONS: ReadonlyArray<{
  readonly value: BotDeliver;
  readonly label: string;
  readonly hint: string;
}> = [
  {
    value: "answer",
    label: msg("Answer in room"),
    hint: msg("Reply directly in the room without pushing code."),
  },
  {
    value: "branch",
    label: msg("Push branch"),
    hint: msg("Commit changes and push a branch for review."),
  },
  {
    value: "pr",
    label: msg("Open pull request"),
    hint: msg("Push a branch and open a pull request."),
  },
];

function defaultModelFor(provider: ServerProvider | undefined): string {
  if (!provider) return "";
  return provider.models.find((model) => model.isDefault)?.slug ?? provider.models[0]?.slug ?? "";
}

function pickInitialProvider(
  providers: ReadonlyArray<ServerProvider>,
  supportOptions?: BotProviderSupportOptions,
): ServerProvider | undefined {
  const supported = providers.filter(
    (provider) => provider.enabled && botProviderSupport(provider, supportOptions).supported,
  );
  return (
    supported.find((provider) => botProviderSupport(provider, supportOptions).holdsCeiling) ??
    supported[0] ??
    providers.find((provider) => botProviderSupport(provider, supportOptions).supported)
  );
}

function modelPlaceholderFor(
  provider: ServerProvider | undefined,
  supportOptions?: BotProviderSupportOptions,
): string {
  if (!provider) return "model-slug";
  const support = botProviderSupport(provider, supportOptions);
  if (support.kind === "antigravity") return "gemini-3-pro";
  if (provider.driver === "claudeAgent") return "claude-sonnet-4-5";
  return "model-slug";
}

function providerDisplayName(provider: ServerProvider): string {
  return provider.displayName ?? String(provider.instanceId);
}

function FormField({
  id,
  label,
  hint,
  children,
}: {
  readonly id: string;
  readonly label: string;
  readonly hint?: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="grid content-start gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

export function BotFormDialog({
  environmentId,
  project,
  providers,
  ceilingInstanceIds,
  existing,
  onClose,
  onSaved,
}: {
  readonly environmentId: EnvironmentId;
  readonly project: string;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly ceilingInstanceIds?: ReadonlyArray<string> | undefined;
  readonly existing: BotRecord | null;
  readonly onClose: () => void;
  readonly onSaved: () => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const supportOptions: BotProviderSupportOptions | undefined =
    ceilingInstanceIds !== undefined ? { ceilingInstanceIds } : undefined;
  const initialProvider = pickInitialProvider(providers, supportOptions);
  const [draft, setDraft] = useState<BotFormDraft>(() =>
    existing
      ? draftFromBotRecord(existing)
      : emptyBotDraft({
          instanceId: initialProvider ? String(initialProvider.instanceId) : "",
          model: defaultModelFor(initialProvider),
          holdsCeiling: initialProvider
            ? botProviderSupport(initialProvider, supportOptions).holdsCeiling
            : true,
        }),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canWriteSourceControl = useEnvironmentScope(environmentId, AuthSourceControlWriteScope);
  const setBot = useAtomCommand(serverEnvironment.setBot);

  const selectedProvider = providers.find(
    (provider) => String(provider.instanceId) === draft.instanceId,
  );
  const support = selectedProvider
    ? botProviderSupport(selectedProvider, supportOptions, resolve)
    : draft.instanceId.trim() !== ""
      ? botProviderSupport(
          { driver: "acpRegistry", instanceId: draft.instanceId },
          supportOptions,
          resolve,
        )
      : null;

  const sortedProviders = [
    ...providers.filter((provider) => botProviderSupport(provider, supportOptions).supported),
    ...providers.filter((provider) => !botProviderSupport(provider, supportOptions).supported),
  ];
  const models = selectedProvider?.models ?? [];
  const hasModelInList = models.some((model) => model.slug === draft.model);

  const update = (patch: Partial<BotFormDraft>) => {
    setError(null);
    setDraft((current) => ({ ...current, ...patch }));
  };

  const selectProvider = (nextInstanceId: string) => {
    const nextProvider = providers.find(
      (provider) => String(provider.instanceId) === nextInstanceId,
    );
    const nextSupport = nextProvider ? botProviderSupport(nextProvider, supportOptions) : null;
    update({
      instanceId: nextInstanceId,
      model: defaultModelFor(nextProvider),
      taskUsdMode: nextSupport?.holdsCeiling ? "capped" : "none",
    });
  };

  const submit = () => {
    if (saving) return;
    const built = botDraftToRecordInput(draft, project, selectedProvider, supportOptions, m);
    if (!built.ok) {
      setError(built.error);
      return;
    }
    if (
      !canWriteSourceControl &&
      (built.record.deliver === "branch" || built.record.deliver === "pr")
    ) {
      setError(
        m(
          msg(
            "Source-control write permission is required to save bots that push branches or open pull requests.",
          ),
        ),
      );
      return;
    }
    setSaving(true);
    setError(null);
    void setBot({
      environmentId,
      input: { name: built.name, record: built.record },
    }).then((result) => {
      setSaving(false);
      if (AsyncResult.isFailure(result)) {
        if (isAtomCommandInterrupted(result)) return;
        const failure = squashAtomCommandFailure(result);
        setError(failure instanceof Error ? failure.message : String(failure));
        return;
      }
      onSaved();
      onClose();
    });
  };

  const deliverOption =
    DELIVER_OPTIONS.find((option) => option.value === draft.deliver) ?? DELIVER_OPTIONS[0]!;

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !saving) onClose();
      }}
    >
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>{existing ? gt`Edit @${{ name: existing.name }}` : gt`Add bot`}</DialogTitle>
          <DialogDescription>
            {existing
              ? gt`Changes take effect on the next task this bot starts.`
              : gt`Give a bot a role, agent, delivery mode, and daily cap for this project.`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            id="bot-record-form"
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            <FormField
              id="bot-name"
              label={gt({ context: "a bot's name" })`Name`}
              hint={
                existing
                  ? gt`Bot names cannot be changed while editing; delete and add a new bot to rename.`
                  : gt`Lowercase slug used for @mentions (for example, "docs" or "triage").`
              }
            >
              <Input
                id="bot-name"
                placeholder="docs"
                value={draft.name}
                disabled={existing !== null}
                onChange={(event) => update({ name: event.target.value })}
                maxLength={32}
                autoFocus={existing === null}
              />
            </FormField>

            <div className="grid gap-4 sm:grid-cols-2">
              <FormField id="bot-agent" label={gt`Agent`}>
                <Select
                  value={draft.instanceId || null}
                  onValueChange={(value) => {
                    if (value !== null) selectProvider(value);
                  }}
                >
                  <SelectTrigger id="bot-agent" aria-label={gt`Agent`}>
                    <SelectValue placeholder={gt`Choose an agent`}>
                      {selectedProvider
                        ? providerDisplayName(selectedProvider)
                        : draft.instanceId || gt`Choose an agent`}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {!selectedProvider && draft.instanceId ? (
                      <SelectItem value={draft.instanceId}>{draft.instanceId}</SelectItem>
                    ) : null}
                    {sortedProviders.map((provider) => {
                      const info = botProviderSupport(provider, supportOptions);
                      const label = providerDisplayName(provider);
                      return (
                        <SelectItem
                          key={provider.instanceId}
                          value={String(provider.instanceId)}
                          disabled={!info.supported}
                        >
                          {info.supported ? label : gt`${{ label }} (unsupported)`}
                        </SelectItem>
                      );
                    })}
                  </SelectPopup>
                </Select>
              </FormField>

              <FormField id="bot-model" label={gt`Model`}>
                {models.length > 0 ? (
                  <Select
                    value={draft.model || null}
                    onValueChange={(value) => {
                      if (value !== null) update({ model: value });
                    }}
                  >
                    <SelectTrigger id="bot-model" aria-label={gt`Model`}>
                      <SelectValue placeholder={gt`Choose a model`}>
                        {models.find((model) => model.slug === draft.model)?.name ??
                          (draft.model || gt`Choose a model`)}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      {!hasModelInList && draft.model ? (
                        <SelectItem value={draft.model}>{draft.model}</SelectItem>
                      ) : null}
                      {models.map((model) => (
                        <SelectItem key={model.slug} value={model.slug}>
                          {model.name}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                ) : (
                  <Input
                    id="bot-model"
                    placeholder={modelPlaceholderFor(selectedProvider, supportOptions)}
                    value={draft.model}
                    onChange={(event) => update({ model: event.target.value })}
                  />
                )}
              </FormField>
            </div>

            {support?.note ? (
              <Alert variant="info" size="compact">
                <InfoIcon />
                <AlertDescription>{support.note}</AlertDescription>
              </Alert>
            ) : null}

            <div className="grid gap-4 sm:grid-cols-2">
              <FormField
                id="bot-deliver"
                label={gt({ context: "what a bot hands back when its task is done" })`Deliver`}
                hint={resolve(deliverOption.hint)}
              >
                <Select
                  value={draft.deliver}
                  onValueChange={(value) => {
                    if (value === "answer" || value === "branch" || value === "pr") {
                      update({ deliver: value });
                    }
                  }}
                >
                  <SelectTrigger
                    id="bot-deliver"
                    aria-label={gt({
                      context: "what a bot hands back when its task is done",
                    })`Deliver`}
                  >
                    <SelectValue>{resolve(deliverOption.label)}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {DELIVER_OPTIONS.map((option) => {
                      const requiresWrite = option.value === "branch" || option.value === "pr";
                      const disabled = requiresWrite && !canWriteSourceControl;
                      return (
                        <SelectItem key={option.value} value={option.value} disabled={disabled}>
                          {disabled
                            ? gt`${{ label: resolve(option.label) }} (requires source-control write)`
                            : resolve(option.label)}
                        </SelectItem>
                      );
                    })}
                  </SelectPopup>
                </Select>
              </FormField>

              <FormField
                id="bot-base"
                label={gt`Base branch`}
                hint={gt`Worktrees branch from ${{ ref: "origin/<base>" }}.`}
              >
                <Input
                  id="bot-base"
                  placeholder="main"
                  value={draft.base}
                  onChange={(event) => update({ base: event.target.value })}
                />
              </FormField>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <FormField
                id="bot-task-usd"
                label={gt`Per-task cap (USD)`}
                hint={
                  support && !support.holdsCeiling
                    ? gt`Fixed to "none" for this agent.`
                    : gt`Default $1.00. Switch to "none" to run uncapped.`
                }
              >
                {support && !support.holdsCeiling ? (
                  <Input id="bot-task-usd" value="none" disabled />
                ) : (
                  <div className="flex items-center gap-2">
                    <Select
                      value={draft.taskUsdMode}
                      onValueChange={(value) => {
                        if (value === "capped" || value === "none") {
                          update({ taskUsdMode: value });
                        }
                      }}
                    >
                      <SelectTrigger aria-label={gt`Per-task cap mode`}>
                        <SelectValue>
                          {draft.taskUsdMode === "capped"
                            ? gt({ context: "a bot's per-task spend cap is set" })`Capped`
                            : gt({ context: "a bot's per-task spend cap: no cap" })`None`}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectPopup>
                        <SelectItem value="capped">
                          <T context="a bot's per-task spend cap is set">Capped</T>
                        </SelectItem>
                        <SelectItem value="none">
                          <T context="a bot's per-task spend cap: no cap">None</T>
                        </SelectItem>
                      </SelectPopup>
                    </Select>
                    {draft.taskUsdMode === "capped" ? (
                      <Input
                        id="bot-task-usd"
                        inputMode="decimal"
                        placeholder="1"
                        value={draft.taskUsd}
                        onChange={(event) => update({ taskUsd: event.target.value })}
                        aria-label={gt`Per-task cap in USD`}
                      />
                    ) : null}
                  </div>
                )}
              </FormField>

              <FormField
                id="bot-day-usd"
                label={gt`Daily cap (USD)`}
                hint={gt`UTC day spend ceiling.`}
              >
                <Input
                  id="bot-day-usd"
                  inputMode="decimal"
                  placeholder="5"
                  value={draft.dayUsd}
                  onChange={(event) => update({ dayUsd: event.target.value })}
                />
              </FormField>
            </div>

            <div className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2.5">
              <div className="min-w-0">
                <Label htmlFor="bot-listen">
                  <T>Listen to room</T>
                </Label>
                <p className="text-xs text-muted-foreground">
                  <T>Respond to @all and plain room messages. Turn off for @name-only bots.</T>
                </p>
              </div>
              <Switch
                id="bot-listen"
                checked={draft.listen}
                onCheckedChange={(checked) => update({ listen: Boolean(checked) })}
              />
            </div>

            <FormField
              id="bot-instructions"
              label={gt`Instructions`}
              hint={gt`Describe the bot's scope, boundaries, and what good work looks like.`}
            >
              <Textarea
                id="bot-instructions"
                rows={3}
                placeholder={gt`Keep documentation accurate, concise, and verified against the source.`}
                value={draft.instructions}
                onChange={(event) => update({ instructions: event.target.value })}
              />
            </FormField>
          </form>
        </DialogPanel>
        {error ? (
          <div className="px-6 pb-3">
            <Alert variant="error" size="compact">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          </div>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={saving} onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button type="submit" form="bot-record-form" disabled={saving}>
            {saving ? gt`Saving…` : existing ? gt`Save changes` : gt`Add bot`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
