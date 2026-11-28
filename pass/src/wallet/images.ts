// Pass images, drawn in code so no binary asset (and no brand mark) is committed: a neutral lantern glyph. No official
// Government of Alberta wordmark is used or imitated. PNGs are written with Node's own zlib.
import { deflateSync } from "node:zlib";
import { crc32 } from "./crc32.js";

export const navy = [14, 44, 79] as const;
export const amber = [255, 196, 64] as const;

type Rgba = readonly [number, number, number, number];

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

function encodePng(size: number, rgba: Buffer): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8; // bit depth
  header[9] = 6; // RGBA
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// The lantern in unit coordinates: handle, cap, glass body, base and a pale flame.
function lanternColour(x: number, y: number): "glyph" | "flame" | undefined {
  const inRect = (x0: number, y0: number, x1: number, y1: number) => x >= x0 && x <= x1 && y >= y0 && y <= y1;
  const flame = (x - 0.5) ** 2 + ((y - 0.55) * 1.3) ** 2 <= 0.07 ** 2;
  const body = inRect(0.33, 0.35, 0.67, 0.73);
  if (body && flame) return "flame";
  const dist = Math.hypot(x - 0.5, y - 0.3);
  const handle = y <= 0.3 && dist >= 0.1 && dist <= 0.135;
  if (inRect(0.29, 0.29, 0.71, 0.35) || inRect(0.29, 0.73, 0.71, 0.79) || handle) return "glyph";
  if (body) return "glyph";
  return undefined;
}

/** `background` null → transparent. The lantern is amber, its flame the background tone (or white when transparent). */
export function lanternPng(size: number, background: Rgba | null): Buffer {
  const rgba = Buffer.alloc(size * size * 4);
  const samples = 3;
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < samples; sy++) {
        for (let sx = 0; sx < samples; sx++) {
          const x = (px + (sx + 0.5) / samples) / size;
          const y = (py + (sy + 0.5) / samples) / size;
          const part = lanternColour(x, y);
          const c: Rgba | null = part === "glyph" ? [...amber, 255] : part === "flame" ? [255, 250, 230, 255] : background;
          if (c) { r += c[0] * c[3]; g += c[1] * c[3]; b += c[2] * c[3]; a += c[3]; }
        }
      }
      const i = (py * size + px) * 4;
      if (a > 0) { rgba[i] = Math.round(r / a); rgba[i + 1] = Math.round(g / a); rgba[i + 2] = Math.round(b / a); }
      rgba[i + 3] = Math.round(a / (samples * samples));
    }
  }
  return encodePng(size, rgba);
}

const background: Rgba = [navy[0], navy[1], navy[2], 255];

export const appleIcon = (size: number) => lanternPng(size, background);
export const appleLogo = (size: number) => lanternPng(size, null);
export const googleLogo = (size = 660) => lanternPng(size, background);
