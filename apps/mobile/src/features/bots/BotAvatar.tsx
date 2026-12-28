import { botMark, I_BEAM_PATH, I_BEAM_VIEW_BOX } from "@t3tools/client-runtime/bot-mark";
import { useId } from "react";
import { Defs, LinearGradient, Path, Stop, Svg } from "react-native-svg";

/** A bot's I-beam, in the finish its name gives it. */
export function BotAvatar(props: { readonly name: string; readonly size: number }) {
  const id = useId();
  const { light, stops, facets } = botMark(props.name);
  return (
    <Svg
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      width={props.size}
      height={props.size}
      viewBox={I_BEAM_VIEW_BOX}
    >
      <Defs>
        <LinearGradient id={id} {...light}>
          {stops.map(({ offset, color }) => (
            <Stop key={offset} offset={offset} stopColor={color} />
          ))}
        </LinearGradient>
      </Defs>
      <Path d={I_BEAM_PATH} fill={`url(#${id})`} />
      {facets.map(({ d, color, opacity }) => (
        <Path key={d} d={d} fill={color} opacity={opacity} />
      ))}
    </Svg>
  );
}
