import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { projectAutoMonogram, projectIconColorClassNames } from "../../lib/projectIcon";

/** A bot's mark: its first letter in the color its name gives it, round where a project's tile is square. */
export function BotAvatar(props: { readonly name: string; readonly size: number }) {
  const glyph = projectAutoMonogram(props.name);
  const colors = projectIconColorClassNames(glyph?.kind === "monogram" ? glyph.color : "blue");
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      className={cn("items-center justify-center rounded-full", colors.background)}
      style={{ width: props.size, height: props.size }}
    >
      <Text
        allowFontScaling={false}
        className={cn("font-t3-bold", colors.text)}
        style={{ fontSize: props.size * 0.45, includeFontPadding: false }}
      >
        {props.name.charAt(0).toUpperCase()}
      </Text>
    </View>
  );
}
