import type { IconProps } from "@tabler/icons-react-native";
import { forwardRef } from "react";
import { Path, Svg } from "react-native-svg";

/**
 * Invincible's I-beam as one of Tabler's line icons, for the bots: the shape T3SidebarTabBarView.swift draws in the iPhone's
 * tab bar.
 */
export const IBeamIcon = forwardRef<Svg, IconProps>(function IBeamIcon(
  { color, size = 24, strokeWidth = 2, ...props },
  ref,
) {
  return (
    <Svg {...props} ref={ref} width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M5 3.5H19V8H14.25V16H19V20.5H5V16H9.75V8H5Z"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinejoin="round"
      />
    </Svg>
  );
});
