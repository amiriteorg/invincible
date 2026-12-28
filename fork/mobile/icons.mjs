// Draws the phone app's icons into fork/mobile/icon/ from the owner's IW monogram (fork/brand/brand.mjs), as
// fork/icons.mjs draws the desktop's; a file whose pixels are those already is left as it is. withFork (config.ts)
// points the app's every icon, splash and notification image here.
// usage: node fork/mobile/icons.mjs [--check]  (--check writes nothing, and fails when a file isn't what this draws)
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { MARK_SCALE, RADIUS, WHITE, decode, drawIcon, png } from "../brand/brand.mjs";

export { decode, png };
export const DIR = NodePath.join(import.meta.dirname, "icon");
/** Android's adaptive icon is 108 dp, of which a launcher shows the middle 72 (cut to its shape). */
const ADAPTIVE = 72 / 108;
/** Android 12's splash icon: a 288 dp canvas cut to a 192 dp circle, which the app's tile (144 dp) sits well inside. */
const SPLASH = { size: 1152, shape: { inset: 0.25, radius: RADIUS } };

/** Each file: its side in pixels and how brand.mjs draws it (drawIcon's options). */
export const ICONS = {
  // The iPhone's icon, and Android 7's: black on white, edge to edge (the system rounds it). No alpha in it.
  "light.png": { size: 1024 },
  // Dark: white on the system's own dark ground. Tinted: the same, which the system tints.
  "dark.png": { size: 1024, ground: null, color: WHITE },
  "tinted.png": { size: 1024, ground: null, color: WHITE },
  // The adaptive icon's layers (432 px is 108 dp at xxxhdpi): the monogram as wide a share of what shows as of the
  // iPhone's tile.
  "android-foreground.png": { size: 432, ground: null, scale: MARK_SCALE * ADAPTIVE },
  "android-background.png": { size: 432, color: null },
  "android-monochrome.png": {
    size: 432,
    ground: null,
    color: WHITE,
    scale: MARK_SCALE * ADAPTIVE,
  },
  // Android 12's splash, light and dark alike: the app's tile, as the launcher shows it.
  "android-splash-light.png": SPLASH,
  "android-splash-dark.png": SPLASH,
  // A notification's small icon (24 dp), white and nearly as wide as it.
  "notification.png": { size: 96, ground: null, color: WHITE, scale: 0.92 },
  // The iPhone's launch: the list's own ground and nothing on it, as the app's was.
  "blank.png": { size: 64, ground: null, color: null },
};

/** A file's pixels, RGBA, row by row. */
export function draw({ size, ...options }) {
  return drawIcon(size, options);
}

if (import.meta.main) {
  const check = process.argv.includes("--check");
  let wrong = 0;
  for (const [name, spec] of Object.entries(ICONS)) {
    const px = draw(spec);
    const file = NodePath.join(DIR, name);
    if (NodeFS.existsSync(file) && decode(NodeFS.readFileSync(file)).px.equals(px)) continue;
    if (check) console.log(`${name}: not what fork/mobile/icons.mjs draws`);
    else NodeFS.writeFileSync(file, png(spec.size, px));
    wrong++;
  }
  if (check) console.log(wrong === 0 ? "every icon as drawn" : `${wrong} differ`);
  else console.log(`${wrong} of ${Object.keys(ICONS).length} icons written`);
  process.exit(check && wrong > 0 ? 1 : 0);
}
