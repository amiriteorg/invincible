import { botMark, I_BEAM_PATH, I_BEAM_VIEW_BOX } from "@t3tools/client-runtime/bot-mark";
import { useId } from "react";

import { cn } from "~/lib/utils";

const SIZES = { xs: "size-4", sm: "size-7", default: "size-10" } as const;

/** A bot's I-beam, in the finish its name gives it. */
export function BotAvatar({
  name,
  size = "default",
}: {
  readonly name: string;
  readonly size?: keyof typeof SIZES;
}) {
  const id = useId();
  const { light, stops, facets } = botMark(name);
  return (
    <svg
      aria-hidden
      className={cn("shrink-0", SIZES[size])}
      viewBox={I_BEAM_VIEW_BOX}
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <linearGradient id={id} {...light}>
          {stops.map(({ offset, color }) => (
            <stop key={offset} offset={offset} stopColor={color} />
          ))}
        </linearGradient>
      </defs>
      <path d={I_BEAM_PATH} fill={`url(#${id})`} />
      {facets.map(({ d, color, opacity }) => (
        <path key={d} d={d} fill={color} opacity={opacity} />
      ))}
    </svg>
  );
}
