/* oxlint-disable t3code/no-untranslated-copy -- the fork's Bots UI stays English until its words join the catalogs (FORK.md) */
import { ROUTINE_FORMS, type RoutineForm } from "@t3tools/client-runtime/bots";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  BOT_ROUTINE_MAX_CHARS,
  BOT_ROUTINE_TITLE_MAX_CHARS,
  type BotRoutine,
} from "@t3tools/contracts/bots";
import { type StaticScreenProps, useNavigation } from "@react-navigation/native";
import { useState } from "react";
import { View } from "react-native";

import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { useRoutineChanges } from "./BotRoutines";

export type BotRoutineParams = {
  readonly environmentId: string;
  readonly project: string;
  readonly name: string;
  readonly form: RoutineForm;
  /** The routine or the suggestion it is opened on. */
  readonly routine?: Pick<BotRoutine, "id" | "title" | "text">;
};

const FIELD =
  "rounded-xl border border-separator bg-grouped-card px-3 py-2 text-base text-foreground";

/** Writes a bot's routine, or edits one, as web's dialog does (BotRoutines.tsx). */
export function BotRoutineSheet({ route }: StaticScreenProps<BotRoutineParams>) {
  const { project, name, form, routine } = route.params;
  const navigation = useNavigation();
  const changes = useRoutineChanges({
    environmentId: EnvironmentId.make(route.params.environmentId),
    project,
    name,
  });
  const [title, setTitle] = useState(routine?.title ?? "");
  const [text, setText] = useState(routine?.text ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const copy = ROUTINE_FORMS[form];
  const close = () => {
    if (navigation.canGoBack()) navigation.goBack();
  };
  const submit = async () => {
    if (saving) return;
    setSaving(true);
    setError(null);
    const refused = await changes.save({
      ...(routine === undefined ? {} : { id: routine.id }),
      title: title.trim(),
      text: text.trim(),
    });
    setSaving(false);
    if (refused !== null) setError(refused);
    // Closed while it saved, the sheet is gone, and going back would close the page under it.
    else if (navigation.isFocused()) close();
  };
  return (
    <View className="flex-1 bg-screen">
      <AppBar
        title={copy.title}
        onClose={close}
        closeAccessibilityLabel="Cancel"
        actions={[
          {
            accessibilityLabel: copy.save,
            icon: "checkmark",
            loading: saving,
            disabled: title.trim() === "" || text.trim() === "",
            onPress: () => void submit(),
          },
        ]}
      />
      <ScreenScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-4 px-5 pt-2 pb-8"
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        automaticallyAdjustKeyboardInsets
        scrollToOverflowEnabled
      >
        <Text className="text-sm text-foreground-muted">
          The bot follows it as your words, when it fits.
        </Text>
        {error === null ? null : (
          <Text accessibilityRole="alert" className="text-sm text-danger-foreground">
            {error}
          </Text>
        )}
        <View className="gap-1">
          <Text className="font-t3-medium text-sm text-foreground">When it applies</Text>
          <TextInput
            accessibilityLabel="When it applies"
            className={FIELD}
            placeholder="Checking the docs' links"
            maxLength={BOT_ROUTINE_TITLE_MAX_CHARS}
            value={title}
            onChangeText={setTitle}
          />
        </View>
        <View className="gap-1">
          <Text className="font-t3-medium text-sm text-foreground">What to do</Text>
          <TextInput
            accessibilityLabel="What to do"
            className={`${FIELD} min-h-[160px]`}
            multiline
            maxLength={BOT_ROUTINE_MAX_CHARS}
            value={text}
            onChangeText={setText}
          />
        </View>
      </ScreenScrollView>
    </View>
  );
}
