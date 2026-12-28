/**
 * How a bot looks: Invincible's I-beam in one of the brand kit's twelve finishes. The web and the phone draw it from here,
 * so a bot looks the same on both.
 */

/** From light to dark, then the accent. */
type Palette = readonly [string, string, string, string, string, string];

const OPAL: Palette = ["#F6FCFF", "#96E3F7", "#AF8BE9", "#654FAD", "#302A65", "#F6C5EC"];
const GLACIER: Palette = ["#F0FFFF", "#90F1EF", "#70B9EC", "#3979AC", "#284975", "#C5ECFF"];
const EMBER: Palette = ["#FFFAE5", "#FFD390", "#F99D7F", "#B45258", "#71384B", "#FFC4AD"];
const IRIS: Palette = ["#FFF2FF", "#F3B8FF", "#C087F0", "#8755C9", "#493378", "#D6BEFF"];
const VERDIGRIS: Palette = ["#F7FFEE", "#AAECD0", "#64C9AB", "#358680", "#214F62", "#D6F4B6"];
const GRAPHITE: Palette = ["#F9FBFF", "#DBDDEA", "#A7AEC6", "#636B83", "#37394B", "#C1D2E0"];

/** Each stop: how far along the light, and which of the palette's colors. */
const MATERIALS = {
  satin: [
    [0, 0],
    [0.19, 1],
    [0.45, 2],
    [0.7, 3],
    [1, 5],
  ],
  chrome: [
    [0, 2],
    [0.12, 0],
    [0.23, 1],
    [0.37, 2],
    [0.48, 3],
    [0.495, 4],
    [0.51, 5],
    [0.57, 0],
    [0.74, 2],
    [0.89, 3],
    [1, 1],
  ],
  glass: [
    [0, 3],
    [0.14, 1],
    [0.36, 0],
    [0.57, 5],
    [0.76, 2],
    [0.92, 1],
    [1, 4],
  ],
} as const;

/** Where the light comes from and goes to, as shares of the I-beam's box. */
const LIGHTS = {
  upperLeft: { x1: 0.08, y1: 0, x2: 0.87, y2: 1 },
  upperRight: { x1: 0.9, y1: 0, x2: 0.12, y2: 1 },
  lowerLeft: { x1: 0.08, y1: 1, x2: 0.9, y2: 0 },
  lowerRight: { x1: 0.94, y1: 1, x2: 0.1, y2: 0 },
} as const;

const LIT_EDGES =
  "M22 14H78L75.5 16.4H24.4V27.6L22 30Z M41 30H43.2V70L41 72Z M22 70H41L38.8 72.4H24.4V83.6L22 86Z";
const SHADED_EDGES = "M78 14V30H59L56.9 32.2V27.8H75.8V16.4Z M78 70V86H22L24.4 83.6H75.6V72.3Z";
const SHINES = [
  ["M24.7 17H75.1V20Q49 19 24.7 29Z", 0.48],
  ["M44 32H55Q48 43 44 59Z", 0.4],
  ["M25 73H74Q57 74 25 81Z", 0.35],
] as const;

export const I_BEAM_VIEW_BOX = "14 14 72 72";
export const I_BEAM_PATH = "M22 14H78V30H59V70H78V86H22V70H41V30H22Z";

export interface BotMark {
  readonly light: (typeof LIGHTS)[keyof typeof LIGHTS];
  readonly stops: ReadonlyArray<{ readonly offset: number; readonly color: string }>;
  readonly facets: ReadonlyArray<{
    readonly d: string;
    readonly color: string;
    readonly opacity: number;
  }>;
}

function finish(
  palette: Palette,
  material: keyof typeof MATERIALS,
  light: keyof typeof LIGHTS,
): BotMark {
  const fromRight = light === "upperRight" || light === "lowerRight";
  const [lit, shaded] = material === "satin" ? [0.52, 0.35] : [0.85, 0.63];
  return {
    light: LIGHTS[light],
    stops: MATERIALS[material].map(([offset, color]) => ({ offset, color: palette[color] })),
    facets: [
      { d: LIT_EDGES, color: palette[fromRight ? 5 : 0], opacity: lit },
      { d: SHADED_EDGES, color: palette[fromRight ? 3 : 4], opacity: shaded },
      ...(material === "glass"
        ? SHINES.map(([d, opacity]) => ({ d, color: palette[0], opacity }))
        : []),
    ],
  };
}

export const BOT_FINISHES = {
  opal: finish(OPAL, "chrome", "upperLeft"),
  glacier: finish(GLACIER, "satin", "upperRight"),
  ember: finish(EMBER, "satin", "upperLeft"),
  iris: finish(IRIS, "chrome", "upperRight"),
  verdigris: finish(VERDIGRIS, "satin", "lowerLeft"),
  graphite: finish(GRAPHITE, "satin", "upperLeft"),
  pearl: finish(OPAL, "glass", "lowerRight"),
  ice: finish(GLACIER, "glass", "lowerLeft"),
  copper: finish(EMBER, "chrome", "lowerRight"),
  violet: finish(IRIS, "glass", "upperLeft"),
  lagoon: finish(VERDIGRIS, "glass", "upperRight"),
  mercury: finish(GRAPHITE, "chrome", "lowerLeft"),
} as const;

type BotFinish = keyof typeof BOT_FINISHES;

/** The kit's roles: coding is iris, research glacier, checking verdigris, running things ember; the assistant wears Invincible's own. */
const READY_MADE: Readonly<Record<string, BotFinish>> = {
  assistant: "opal",
  chief: "mercury",
  researcher: "glacier",
  watcher: "ice",
  planner: "copper",
  writer: "violet",
  guide: "pearl",
  fix: "iris",
  review: "verdigris",
  tests: "lagoon",
  docs: "violet",
  deps: "copper",
  security: "graphite",
  triage: "ice",
  release: "ember",
  brief: "ember",
};

const REST = (Object.keys(BOT_FINISHES) as ReadonlyArray<BotFinish>).filter(
  (name) => name !== "opal",
);

/** The finish a bot wears: its role's, or for a bot of the owner's making one its name always gives it. */
export function botMark(name: string): BotMark {
  if (Object.hasOwn(READY_MADE, name)) return BOT_FINISHES[READY_MADE[name]!];
  let hash = 7;
  for (const character of name) hash = (hash * 31 + character.codePointAt(0)!) >>> 0;
  return BOT_FINISHES[REST[hash % REST.length]!];
}
