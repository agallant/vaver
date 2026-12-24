// The FM-1's screen: RGB565 pixels as the firmware draws them, turned into images.
import { LCD_SIZE } from "./protocol";

let palette: Uint32Array | null = null;

/** RGB565 to RGBA bytes (as little-endian words), for every colour at once. */
export function rgb565Palette(): Uint32Array {
  if (palette) return palette;
  palette = new Uint32Array(65536);
  for (let p = 0; p < 65536; p++) {
    const r = ((p >> 11) & 0x1f) * 255 / 31;
    const g = ((p >> 5) & 0x3f) * 255 / 63;
    const b = (p & 0x1f) * 255 / 31;
    palette[p] = 0xff000000 | (Math.round(b) << 16) | (Math.round(g) << 8) | Math.round(r);
  }
  return palette;
}

/** The screen as RGBA pixels, each screen pixel a `scale` × `scale` square (sharp, not smoothed). */
export function screenPixels(lcd: Uint16Array, scale: number): Uint8ClampedArray<ArrayBuffer> {
  const size = LCD_SIZE * scale;
  const out = new Uint32Array(size * size);
  const colours = rgb565Palette();
  for (let y = 0; y < LCD_SIZE; y++) {
    const row = new Uint32Array(size);
    for (let x = 0; x < LCD_SIZE; x++) row.fill(colours[lcd[y * LCD_SIZE + x]!]!, x * scale, (x + 1) * scale);
    for (let k = 0; k < scale; k++) out.set(row, (y * scale + k) * size);
  }
  return new Uint8ClampedArray(out.buffer);
}

/** The bytes of a base64 data: URL. */
export function dataUrlBytes(url: string): Uint8Array<ArrayBuffer> {
  const bin = atob(url.slice(url.indexOf(",") + 1));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}
