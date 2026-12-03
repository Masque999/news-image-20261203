// news-image-20261203: sum up Thursday 3 December 2026's world news in one image.
//
// The program draws the front page itself, pixel by pixel, with no network
// and no dependency beyond the Node standard library: a small framebuffer,
// a 5x7 bitmap font, a few vector pictograms, and a hand-rolled PNG encoder
// (zlib deflate + CRC32). It writes entry.png to MAKEFUN_OUTPUT_DIR
// (or /output), 1024x1024, well under the 1 MiB gate limit, and is fully
// deterministic: two runs write byte-identical files.
//
// Run it:  mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts
//
// The six stories on the page are the day's verified headlines, as first
// reported on 3 December 2026:
//   1. Russian strikes kill at least 25 across Ukraine; a drone damages
//      the German embassy in Kyiv.
//   2. Investor Warren Buffett dies aged 96.
//   3. The US Senate unanimously passes the Epstein Files Transparency
//      Act II, forcing release of more Epstein files.
//   4. Doctors in DR Congo begin testing a vaccine against an Ebola
//      strain that has killed more than 6,000 people.
//   5. Kim Jong Un meets Xi Jinping in Beijing on his first state visit;
//      the two pledge closer ties.
//   6. Nvidia chief Jensen Huang faces the US Congress over advanced
//      chips reaching China.

import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';

// ---------------------------------------------------------------------------
// Canvas: a plain RGB framebuffer, 1024 x 1024.
// ---------------------------------------------------------------------------

const W = 1024;
const H = 1024;

type RGB = [number, number, number];

const NAVY: RGB = [13, 27, 42]; // page background
const PANEL: RGB = [22, 40, 61]; // story panel background
const PANEL_EDGE: RGB = [42, 66, 88]; // panel border
const INK: RGB = [242, 245, 247]; // headline white
const BODY: RGB = [199, 211, 222]; // body grey-blue
const MUTED: RGB = [140, 158, 175]; // footer grey
const GOLD: RGB = [232, 193, 90]; // date gold
const LINE: RGB = [58, 84, 110]; // hairlines

const px = new Uint8Array(W * H * 3);

function setPixel(x: number, y: number, c: RGB): void {
  if (x < 0 || y < 0 || x >= W || y >= H) return;
  const i = (y * W + x) * 3;
  px[i] = c[0];
  px[i + 1] = c[1];
  px[i + 2] = c[2];
}

function fillRect(x: number, y: number, w: number, h: number, c: RGB): void {
  const x0 = Math.max(0, x);
  const y0 = Math.max(0, y);
  const x1 = Math.min(W, x + w);
  const y1 = Math.min(H, y + h);
  for (let yy = y0; yy < y1; yy++) {
    let i = (yy * W + x0) * 3;
    for (let xx = x0; xx < x1; xx++) {
      px[i] = c[0];
      px[i + 1] = c[1];
      px[i + 2] = c[2];
      i += 3;
    }
  }
}

function fillCircle(cx: number, cy: number, r: number, c: RGB): void {
  for (let dy = -r; dy <= r; dy++) {
    const dx = Math.floor(Math.sqrt(r * r - dy * dy));
    fillRect(cx - dx, cy + dy, dx * 2 + 1, 1, c);
  }
}

function ringCircle(cx: number, cy: number, r: number, c: RGB): void {
  for (let a = 0; a < 360; a += 1) {
    const rad = (a * Math.PI) / 180;
    setPixel(Math.round(cx + r * Math.cos(rad)), Math.round(cy + r * Math.sin(rad)), c);
  }
}

// A 2-pixel-thick line (Bresenham, plotting 2x2 blocks).
function thickLine(x0: number, y0: number, x1: number, y1: number, c: RGB): void {
  const dx = Math.abs(x1 - x0);
  const dy = -Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  let x = x0;
  let y = y0;
  for (;;) {
    fillRect(x, y, 2, 2, c);
    if (x === x1 && y === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) {
      err += dy;
      x += sx;
    }
    if (e2 <= dx) {
      err += dx;
      y += sy;
    }
  }
}

function fillTriangle(x0: number, y0: number, x1: number, y1: number, x2: number, y2: number, c: RGB): void {
  const minX = Math.max(0, Math.min(x0, x1, x2));
  const maxX = Math.min(W - 1, Math.max(x0, x1, x2));
  const minY = Math.max(0, Math.min(y0, y1, y2));
  const maxY = Math.min(H - 1, Math.max(y0, y1, y2));
  const d = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number =>
    (cx - bx) * (ay - by) - (ax - bx) * (cy - by);
  const area = d(x0, y0, x1, y1, x2, y2);
  if (area === 0) return;
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const w0 = d(x1, y1, x2, y2, x, y);
      const w1 = d(x2, y2, x0, y0, x, y);
      const w2 = d(x0, y0, x1, y1, x, y);
      const inside = area > 0 ? w0 >= 0 && w1 >= 0 && w2 >= 0 : w0 <= 0 && w1 <= 0 && w2 <= 0;
      if (inside) setPixel(x, y, c);
    }
  }
}

// ---------------------------------------------------------------------------
// PNG encoder: 8-bit RGB, filter 0, zlib level 9, standard CRC32.
// ---------------------------------------------------------------------------

const CRC_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  const crcInput = new Uint8Array(4 + data.length);
  crcInput.set(out.subarray(4, 8 + data.length));
  view.setUint32(8 + data.length, crc32(crcInput));
  return out;
}

function encodePng(): Buffer {
  const raw = new Uint8Array(H * (1 + W * 3));
  for (let y = 0; y < H; y++) {
    raw[y * (1 + W * 3)] = 0; // filter: none
    raw.set(px.subarray(y * W * 3, (y + 1) * W * 3), y * (1 + W * 3) + 1);
  }
  const idat = deflateSync(raw, { level: 9 });
  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, W);
  v.setUint32(4, H);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type: truecolour RGB
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([
    Buffer.from(sig),
    Buffer.from(pngChunk('IHDR', ihdr)),
    Buffer.from(pngChunk('IDAT', new Uint8Array(idat))),
    Buffer.from(pngChunk('IEND', new Uint8Array(0))),
  ]);
}

// ---------------------------------------------------------------------------
// Text: a 5x7 bitmap font. Each glyph is 7 rows; each row is a 5-bit number,
// bit 4 is the leftmost pixel. Only capitals, digits and punctuation are
// needed: every string on the page is set in capitals.
// ---------------------------------------------------------------------------

const FONT: Record<string, number[]> = {
  A: [0x0e, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  B: [0x1e, 0x11, 0x11, 0x1e, 0x11, 0x11, 0x1e],
  C: [0x0e, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0e],
  D: [0x1e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x1e],
  E: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x1f],
  F: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x10],
  G: [0x0e, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0f],
  H: [0x11, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  I: [0x0e, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0e],
  J: [0x07, 0x02, 0x02, 0x02, 0x02, 0x12, 0x0c],
  K: [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11],
  L: [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1f],
  M: [0x11, 0x1b, 0x15, 0x15, 0x11, 0x11, 0x11],
  N: [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
  O: [0x0e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  P: [0x1e, 0x11, 0x11, 0x1e, 0x10, 0x10, 0x10],
  Q: [0x0e, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0d],
  R: [0x1e, 0x11, 0x11, 0x1e, 0x14, 0x12, 0x11],
  S: [0x0f, 0x10, 0x10, 0x0e, 0x01, 0x01, 0x1e],
  T: [0x1f, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
  U: [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  V: [0x11, 0x11, 0x11, 0x11, 0x11, 0x0a, 0x04],
  W: [0x11, 0x11, 0x11, 0x15, 0x15, 0x1b, 0x11],
  X: [0x11, 0x11, 0x0a, 0x04, 0x0a, 0x11, 0x11],
  Y: [0x11, 0x11, 0x0a, 0x04, 0x04, 0x04, 0x04],
  Z: [0x1f, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1f],
  '0': [0x0e, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0e],
  '1': [0x04, 0x0c, 0x04, 0x04, 0x04, 0x04, 0x0e],
  '2': [0x0e, 0x11, 0x01, 0x02, 0x04, 0x08, 0x1f],
  '3': [0x1f, 0x02, 0x04, 0x02, 0x01, 0x11, 0x0e],
  '4': [0x02, 0x06, 0x0a, 0x12, 0x1f, 0x02, 0x02],
  '5': [0x1f, 0x10, 0x1e, 0x01, 0x01, 0x11, 0x0e],
  '6': [0x06, 0x08, 0x10, 0x1e, 0x11, 0x11, 0x0e],
  '7': [0x1f, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
  '8': [0x0e, 0x11, 0x11, 0x0e, 0x11, 0x11, 0x0e],
  '9': [0x0e, 0x11, 0x11, 0x0f, 0x01, 0x02, 0x0c],
  ' ': [0, 0, 0, 0, 0, 0, 0],
  '.': [0, 0, 0, 0, 0, 0x0c, 0x0c],
  ',': [0, 0, 0, 0, 0x0c, 0x04, 0x08],
  ':': [0, 0x0c, 0x0c, 0, 0x0c, 0x0c, 0],
  ';': [0, 0x0c, 0x0c, 0, 0x0c, 0x04, 0x08],
  '-': [0, 0, 0, 0x1f, 0, 0, 0],
  "'": [0x04, 0x04, 0x08, 0, 0, 0, 0],
  '(': [0x02, 0x04, 0x08, 0x08, 0x08, 0x04, 0x02],
  ')': [0x08, 0x04, 0x02, 0x02, 0x02, 0x04, 0x08],
  '/': [0x01, 0x01, 0x02, 0x04, 0x08, 0x10, 0x10],
  '&': [0x0c, 0x12, 0x14, 0x08, 0x15, 0x12, 0x0d],
  '%': [0x19, 0x19, 0x02, 0x04, 0x08, 0x13, 0x13],
  '+': [0, 0x04, 0x04, 0x1f, 0x04, 0x04, 0],
  '?': [0x0e, 0x11, 0x01, 0x02, 0x04, 0, 0x04],
  '!': [0x04, 0x04, 0x04, 0x04, 0x04, 0, 0x04],
  '=': [0, 0, 0x1f, 0, 0x1f, 0, 0],
  '*': [0, 0x04, 0x15, 0x0e, 0x15, 0x04, 0],
  '$': [0x04, 0x0f, 0x14, 0x0e, 0x05, 0x1e, 0x04],
};

const CHAR_W = 6; // glyph cell width in font units (5 + 1 spacing)
const CHAR_H = 7;

function textWidth(text: string, scale: number): number {
  return text.length * CHAR_W * scale - scale;
}

function drawText(text: string, x: number, y: number, scale: number, color: RGB): void {
  const upper = text.toUpperCase();
  for (let ci = 0; ci < upper.length; ci++) {
    const glyph = FONT[upper[ci]!] ?? FONT[' ']!;
    const ox = x + ci * CHAR_W * scale;
    for (let row = 0; row < CHAR_H; row++) {
      const bits = glyph[row]!;
      for (let col = 0; col < 5; col++) {
        if (bits & (1 << (4 - col))) {
          fillRect(ox + col * scale, y + row * scale, scale, scale, color);
        }
      }
    }
  }
}

function drawTextCentered(text: string, cx: number, y: number, scale: number, color: RGB): void {
  drawText(text, Math.round(cx - textWidth(text, scale) / 2), y, scale, color);
}

// Greedy word wrap: returns lines that fit maxWidth pixels at the scale.
function wrapText(text: string, maxWidth: number, scale: number): string[] {
  const words = text.split(' ');
  const lines: string[] = [];
  let cur = '';
  for (const word of words) {
    const trial = cur === '' ? word : cur + ' ' + word;
    if (textWidth(trial, scale) <= maxWidth || cur === '') {
      cur = trial;
    } else {
      lines.push(cur);
      cur = word;
    }
  }
  if (cur !== '') lines.push(cur);
  return lines;
}

// Draw a wrapped block; returns the y just below the last line.
function drawBlock(text: string, x: number, y: number, maxWidth: number, scale: number, color: RGB, maxLines: number): number {
  const lines = wrapText(text, maxWidth, scale).slice(0, maxLines);
  for (let i = 0; i < lines.length; i++) {
    drawText(lines[i]!, x, y + i * (CHAR_H + 3) * scale, scale, color);
  }
  return y + lines.length * (CHAR_H + 3) * scale;
}

// ---------------------------------------------------------------------------
// Pictograms: one small drawn emblem per story, in a 76x76 box.
// ---------------------------------------------------------------------------

function drawBurst(cx: number, cy: number, color: RGB, core: RGB): void {
  for (let a = 0; a < 8; a++) {
    const rad = (a * Math.PI) / 4;
    thickLine(cx, cy, Math.round(cx + 30 * Math.cos(rad)), Math.round(cy + 30 * Math.sin(rad)), color);
  }
  fillCircle(cx, cy, 12, color);
  fillCircle(cx, cy, 6, core);
}

function drawChart(x: number, y: number, w: number, h: number, color: RGB): void {
  // Rising line: (0,h) -> (w*0.35,h*0.6) -> (w*0.65,h*0.7) -> (w,h*0.1), arrowhead.
  const pts: [number, number][] = [
    [x, y + h],
    [x + Math.round(w * 0.35), y + Math.round(h * 0.6)],
    [x + Math.round(w * 0.65), y + Math.round(h * 0.7)],
    [x + w, y + Math.round(h * 0.1)],
  ];
  for (let i = 0; i < pts.length - 1; i++) {
    thickLine(pts[i]![0], pts[i]![1], pts[i + 1]![0], pts[i + 1]![1], color);
  }
  const tip = pts[pts.length - 1]!;
  fillTriangle(tip[0] - 12, tip[1] + 2, tip[0] + 2, tip[1] - 2, tip[0] - 2, tip[1] + 12, color);
}

function drawDocument(x: number, y: number, w: number, h: number, paper: RGB, ink: RGB, seal: RGB): void {
  fillRect(x, y, w, h, paper);
  fillRect(x + 8, y + 10, w - 16, 4, ink);
  fillRect(x + 8, y + 20, w - 16, 4, ink);
  fillRect(x + 8, y + 30, Math.round((w - 16) * 0.6), 4, ink);
  fillCircle(x + w - 14, y + h - 12, 9, seal);
}

function drawCross(cx: number, cy: number, r: number, bg: RGB, fg: RGB): void {
  fillCircle(cx, cy, r, bg);
  fillRect(cx - 5, cy - 16, 10, 32, fg);
  fillRect(cx - 16, cy - 5, 32, 10, fg);
}

function drawFlags(x: number, y: number, c1: RGB, c2: RGB): void {
  fillRect(x, y + 6, 4, 56, INK); // pole 1
  fillRect(x + 34, y + 6, 4, 56, INK); // pole 2
  fillRect(x + 4, y, 30, 20, c1); // flag 1
  fillRect(x + 38, y + 8, 30, 20, c2); // flag 2
  fillCircle(x + 19, y + 10, 3, GOLD); // star 1
  fillCircle(x + 53, y + 18, 3, GOLD); // star 2
}

function drawChip(x: number, y: number, s: number, body: RGB, pin: RGB): void {
  for (let i = 0; i < 3; i++) {
    const off = 8 + i * 18;
    fillRect(x + off, y - 6, 6, 6, pin);
    fillRect(x + off, y + s, 6, 6, pin);
    fillRect(x - 6, y + off, 6, 6, pin);
    fillRect(x + s, y + off, 6, 6, pin);
  }
  fillRect(x, y, s, s, body);
  fillRect(x + 12, y + 12, s - 24, s - 24, NAVY);
  fillCircle(x + s / 2, y + s / 2, 7, GOLD);
}

function drawGlobe(cx: number, cy: number, r: number): void {
  fillCircle(cx, cy, r, [30, 90, 140]);
  ringCircle(cx, cy, r, [120, 180, 220]);
  // Meridians and equator.
  for (let a = 0; a < 360; a += 3) {
    const rad = (a * Math.PI) / 180;
    setPixel(Math.round(cx + r * 0.45 * Math.cos(rad)), Math.round(cy + r * Math.sin(rad)), [120, 180, 220]);
    setPixel(Math.round(cx - r * 0.45 * Math.cos(rad)), Math.round(cy + r * Math.sin(rad)), [120, 180, 220]);
  }
  fillRect(cx - r, cy - 1, r * 2, 2, [120, 180, 220]);
  // Land blobs.
  fillCircle(cx - 14, cy - 16, 10, [76, 175, 120]);
  fillCircle(cx + 16, cy + 12, 12, [76, 175, 120]);
  fillCircle(cx + 8, cy - 22, 6, [76, 175, 120]);
}

// ---------------------------------------------------------------------------
// Stories and page layout.
// ---------------------------------------------------------------------------

interface Story {
  kicker: string;
  headline: string;
  body: string;
  accent: RGB;
  icon: (x: number, y: number) => void;
}

const ORANGE: RGB = [232, 99, 44];
const AMBER: RGB = [217, 164, 65];
const SKY: RGB = [79, 163, 227];
const RED: RGB = [217, 79, 79];
const PURPLE: RGB = [155, 126, 217];
const GREEN: RGB = [76, 175, 125];

const STORIES: Story[] = [
  {
    kicker: 'UKRAINE',
    headline: 'KYIV UNDER ATTACK',
    body: 'Russian strikes kill at least 25 across Ukraine. A drone damages the German embassy in Kyiv.',
    accent: ORANGE,
    icon: (x, y) => drawBurst(x + 38, y + 38, ORANGE, GOLD),
  },
  {
    kicker: 'USA',
    headline: 'BUFFETT DIES AT 96',
    body: 'Legendary investor Warren Buffett dies aged 96, closing a six-decade run atop Berkshire Hathaway.',
    accent: AMBER,
    icon: (x, y) => drawChart(x + 8, y + 12, 60, 52, GREEN),
  },
  {
    kicker: 'USA',
    headline: 'EPSTEIN FILES BILL PASSES',
    body: 'The Senate votes unanimously to force the release of more Jeffrey Epstein files.',
    accent: SKY,
    icon: (x, y) => drawDocument(x + 10, y + 6, 56, 64, INK, [90, 110, 130], RED),
  },
  {
    kicker: 'HEALTH',
    headline: 'EBOLA VACCINE TRIAL',
    body: 'Doctors in DR Congo begin testing a vaccine against an Ebola strain that has killed 6,000+ people.',
    accent: RED,
    icon: (x, y) => drawCross(x + 38, y + 38, 30, RED, INK),
  },
  {
    kicker: 'ASIA',
    headline: 'KIM MEETS XI IN BEIJING',
    body: 'Kim Jong Un meets Xi Jinping on his first state visit. The two pledge closer ties.',
    accent: PURPLE,
    icon: (x, y) => drawFlags(x + 2, y + 8, [200, 60, 50], [170, 40, 40]),
  },
  {
    kicker: 'TECH',
    headline: 'NVIDIA CHIEF GRILLED',
    body: 'Jensen Huang faces the US Congress over advanced AI chips reaching China.',
    accent: GREEN,
    icon: (x, y) => drawChip(x + 12, y + 12, 52, [36, 90, 70], GREEN),
  },
];

function drawHeader(): void {
  fillRect(0, 0, W, 140, [10, 20, 31]);
  drawGlobe(946, 70, 52);
  drawText('THE WORLD IN ONE PICTURE', 32, 30, 5, INK);
  drawText('THURSDAY 3 DECEMBER 2026', 32, 84, 3, GOLD);
  fillRect(0, 140, W, 4, GOLD);
}

function drawPanel(s: Story, x: number, y: number, w: number, h: number): void {
  fillRect(x, y, w, h, PANEL);
  // Border.
  fillRect(x, y, w, 2, PANEL_EDGE);
  fillRect(x, y + h - 2, w, 2, PANEL_EDGE);
  fillRect(x, y, 2, h, PANEL_EDGE);
  fillRect(x + w - 2, y, 2, h, PANEL_EDGE);
  // Accent bar.
  fillRect(x, y, w, 6, s.accent);
  // Kicker + icon.
  drawText(s.kicker, x + 20, y + 22, 2, s.accent);
  s.icon(x + w - 96, y + 18);
  // Headline, wrapped to the space left of the icon.
  const headW = w - 40 - 96;
  const headLines = wrapText(s.headline, headW, 3).slice(0, 2);
  for (let i = 0; i < headLines.length; i++) {
    drawText(headLines[i]!, x + 20, y + 52 + i * 30, 3, INK);
  }
  // Body.
  drawBlock(s.body, x + 20, y + 52 + headLines.length * 30 + 12, w - 40, 2, BODY, 4);
}

function drawFooter(): void {
  fillRect(0, 948, W, 76, [10, 20, 31]);
  fillRect(0, 948, W, 2, LINE);
  drawText('ALSO TODAY: RUBIO WARNS THE UKRAINE WAR COULD SPREAD', 32, 962, 2, MUTED);
  drawText('WORLD PASSES 2C WARMING IN NOVEMBER * UAE QUITS SUDAN PEACE GROUP', 32, 986, 2, MUTED);
}

// ---------------------------------------------------------------------------
// Main: draw the page, encode it, write entry.png.
// ---------------------------------------------------------------------------

function main(): void {
  fillRect(0, 0, W, H, NAVY);
  drawHeader();
  const margin = 16;
  const gap = 14;
  const colW = Math.floor((W - margin * 2 - gap) / 2);
  const rowH = 252;
  const top = 156;
  for (let i = 0; i < STORIES.length; i++) {
    const col = i % 2;
    const row = Math.floor(i / 2);
    drawPanel(STORIES[i]!, margin + col * (colW + gap), top + row * (rowH + gap), colW, rowH);
  }
  drawFooter();

  const outDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  mkdirSync(outDir, { recursive: true });
  const png = encodePng();
  const outPath = join(outDir, 'entry.png');
  writeFileSync(outPath, png);
  const bytes = statSync(outPath).size;
  console.log(`entry.png: ${bytes} bytes, ${W}x${H} pixels`);
  if (bytes > 1048576) console.error('picture cap: entry.png is over 1 MiB');
  if (W > 1024 || H > 1024) console.error('picture cap: entry.png is over 1024x1024');
}

main();
