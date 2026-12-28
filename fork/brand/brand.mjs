// The fork's app icon, drawn for every platform from one source: the owner's IW monogram (28 Dec 2026), its left bar the I
// and what follows the W, black on a white tile or white on black. Plain Node, no packages: fork/icons.mjs and
// fork/mobile/icons.mjs draw with it.
import * as NodeZlib from "node:zlib";

/** The monogram's corners, in the 220 x 100 box it fills: every slant falls 8 for 5 across. */
const CORNERS = [
  [0, 0],
  [35, 0],
  [35, 76],
  [82.5, 0],
  [127.5, 0],
  [127.5, 76],
  [175, 0],
  [220, 0],
  [157.5, 100],
  [92.5, 100],
  [92.5, 56],
  [65, 100],
  [0, 100],
];
const [WIDTH, HEIGHT] = [220, 100];
/** It as a vector, for the brand mark in the apps: the web's and the phone's wordmark, the widget. */
export const MARK_PATH = `M${CORNERS.map((corner) => corner.join(" ")).join("L")}Z`;
export const MARK_VIEWBOX = `0 0 ${WIDTH} ${HEIGHT}`;
/** The monogram's width as a share of the tile's side; at SMALL_MAX pixels and below it needs more of the tile to be read. */
export const MARK_SCALE = 0.64;
const SMALL_MAX = 48;
const SMALL_SCALE = 0.8;
export const BLACK = [0, 0, 0];
export const WHITE = [255, 255, 255];
/** The tile's corner radius, as a share of its side (Apple's squircle, near enough for the masks). */
export const RADIUS = 0.2237;

/** A rounded square's share of a pixel: inset by `inset` of the size, corner radius `radius` of its side. */
function shapeAlpha(x, y, size, inset, radius) {
  if (inset === 0 && radius === 0) return 1;
  const lo = inset * size;
  const hi = size - lo;
  const r = radius * (hi - lo);
  let hits = 0;
  for (let i = 0; i < 4; i++)
    for (let j = 0; j < 4; j++) {
      const px = x + (i + 0.5) / 4;
      const py = y + (j + 0.5) / 4;
      if (px < lo || px > hi || py < lo || py > hi) continue;
      const cx = Math.min(Math.max(px, lo + r), hi - r);
      const cy = Math.min(Math.max(py, lo + r), hi - r);
      if ((px - cx) ** 2 + (py - cy) ** 2 <= r * r || (cx === px && cy === py)) hits++;
    }
  return hits / 16;
}

/** Each pixel's share under the monogram, `width` pixels wide and centred in a `size` square. */
function coverage(size, width) {
  const ROWS = 16;
  const unit = width / WIDTH;
  const left = (size - width) / 2;
  const top = (size - HEIGHT * unit) / 2;
  const out = new Float32Array(size * size);
  for (let row = 0; row < size * ROWS; row++) {
    const y = ((row + 0.5) / ROWS - top) / unit;
    const crossings = [];
    CORNERS.forEach(([x0, y0], i) => {
      const [x1, y1] = CORNERS[(i + 1) % CORNERS.length];
      if (y0 <= y !== y1 <= y)
        crossings.push(left + (x0 + ((y - y0) / (y1 - y0)) * (x1 - x0)) * unit);
    });
    crossings.sort((a, b) => a - b);
    for (let i = 0; i < crossings.length; i += 2) {
      const [from, to] = [crossings[i], crossings[i + 1]];
      for (let x = Math.max(0, Math.floor(from)); x < Math.min(size, to); x++)
        out[Math.floor(row / ROWS) * size + x] += (Math.min(to, x + 1) - Math.max(from, x)) / ROWS;
    }
  }
  return out;
}

/**
 * An icon's RGBA pixels (bytes). `shape`: the tile's inset and corner radius (both 0: the full square, for a system that
 * cuts its own). `ground`: the tile's colour, or none. `color`: the monogram's, or none. `scale`: the monogram's width as
 * a share of the tile's side.
 */
export function drawIcon(
  size,
  {
    shape = { inset: 0, radius: 0 },
    ground = WHITE,
    color = BLACK,
    scale = size <= SMALL_MAX ? SMALL_SCALE : MARK_SCALE,
  } = {},
) {
  const mark = color && coverage(size, size * (1 - 2 * shape.inset) * scale);
  const px = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const p = y * size + x;
      const tile = ground ? shapeAlpha(x, y, size, shape.inset, shape.radius) : 0;
      const over = mark ? Math.min(1, mark[p]) : 0;
      const alpha = over + tile * (1 - over);
      if (alpha === 0) continue;
      for (let c = 0; c < 3; c++)
        px[p * 4 + c] = Math.round(
          ((color?.[c] ?? 0) * over + (ground?.[c] ?? 0) * tile * (1 - over)) / alpha,
        );
      px[p * 4 + 3] = Math.round(alpha * 255);
    }
  return px;
}

const CRC = Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
const crc = (b) => {
  let c = 0xffffffff;
  for (const v of b) c = CRC[(c ^ v) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "latin1");
  data.copy(out, 8);
  out.writeUInt32BE(crc(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

/** A PNG of RGBA pixels: RGB when every pixel is opaque. */
export function png(size, px) {
  const channels = px.every((v, i) => i % 4 !== 3 || v === 255) ? 3 : 4;
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0);
  head.writeUInt32BE(size, 4);
  head[8] = 8;
  head[9] = channels === 3 ? 2 : 6;
  const stride = size * channels + 1;
  const rows = Buffer.alloc(size * stride);
  for (let p = 0; p < size * size; p++)
    px.copy(
      rows,
      Math.floor(p / size) * stride + 1 + (p % size) * channels,
      p * 4,
      p * 4 + channels,
    );
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", head),
    chunk("IDAT", NodeZlib.deflateSync(rows, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** A PNG's size, whether it has alpha, and its pixels as RGBA (8-bit RGB or RGBA, not interlaced). */
export function decode(bytes) {
  let at = 8;
  let head;
  const data = [];
  while (at < bytes.length) {
    const length = bytes.readUInt32BE(at);
    const type = bytes.toString("latin1", at + 4, at + 8);
    if (type === "IHDR") head = bytes.subarray(at + 8, at + 8 + length);
    if (type === "IDAT") data.push(bytes.subarray(at + 8, at + 8 + length));
    at += 12 + length;
  }
  const [width, height] = [head.readUInt32BE(0), head.readUInt32BE(4)];
  const channels = { 2: 3, 6: 4 }[head[9]];
  if (head[8] !== 8 || channels === undefined || head[12] !== 0)
    throw new Error(`not an 8-bit RGB or RGBA PNG without interlacing`);
  const raw = NodeZlib.inflateSync(Buffer.concat(data));
  const stride = width * channels;
  const px = Buffer.alloc(width * height * 4, 255);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? line[x - channels] : 0;
      const b = prev[x];
      const c = x >= channels ? prev[x - channels] : 0;
      const p = a + b - c;
      const paeth =
        Math.abs(p - a) <= Math.abs(p - b) && Math.abs(p - a) <= Math.abs(p - c)
          ? a
          : Math.abs(p - b) <= Math.abs(p - c)
            ? b
            : c;
      line[x] += [0, a, b, (a + b) >> 1, paeth][filter];
    }
    for (let x = 0; x < width; x++)
      line.copy(px, (y * width + x) * 4, x * channels, (x + 1) * channels);
    prev = line;
  }
  return { width, height, alpha: channels === 4, px };
}
