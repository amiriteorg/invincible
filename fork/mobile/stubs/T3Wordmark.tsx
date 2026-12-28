// Stands in for upstream's T3Wordmark (fork/mobile/metro.cjs): the app's monogram (fork/brand/brand.mjs), with
// upstream's props, so its callers (the header's title, the work log's own tools) draw the fork's mark.
import type { ColorValue } from "react-native";
import Svg, { Path } from "react-native-svg";
import { withUniwind } from "uniwind";

import { DISPLAY_NAME } from "../../ids.ts";

const ThemedPath = withUniwind(Path);

/** fork/brand/brand.mjs's MARK_PATH, in MARK_VIEWBOX. */
const MONOGRAM =
  "M0 0L35 0L35 76L82.5 0L127.5 0L127.5 76L175 0L220 0L157.5 100L92.5 100L92.5 56L65 100L0 100Z";

export function T3Wordmark(props: {
  readonly height: number;
  readonly color?: ColorValue;
  readonly colorClassName?: string;
}) {
  const aspectRatio = 220 / 100;
  return (
    <Svg
      accessibilityLabel={DISPLAY_NAME}
      height={props.height}
      width={props.height * aspectRatio}
      viewBox="0 0 220 100"
    >
      <ThemedPath
        d={MONOGRAM}
        color={props.color}
        colorClassName={props.colorClassName}
        fill="currentColor"
      />
    </Svg>
  );
}
