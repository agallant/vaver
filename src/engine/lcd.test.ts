import { describe, expect, it } from "vitest";
import { dataUrlBytes, rgb565Palette, screenPixels } from "./lcd";
import { LCD_SIZE } from "./protocol";

describe("screen images", () => {
  it("turns RGB565 into RGBA", () => {
    const p = rgb565Palette();
    const rgba = (c: number) => [p[c]! & 0xff, (p[c]! >> 8) & 0xff, (p[c]! >> 16) & 0xff, p[c]! >>> 24];
    expect(rgba(0xf800)).toEqual([255, 0, 0, 255]);
    expect(rgba(0x07e0)).toEqual([0, 255, 0, 255]);
    expect(rgba(0x001f)).toEqual([0, 0, 255, 255]);
    expect(rgba(0xffff)).toEqual([255, 255, 255, 255]);
  });

  it("scales each screen pixel to a sharp square", () => {
    const lcd = new Uint16Array(LCD_SIZE * LCD_SIZE);
    lcd[0] = 0xf800; // top left red
    lcd[LCD_SIZE + 1] = 0x001f; // (1, 1) blue
    const scale = 3;
    const size = LCD_SIZE * scale;
    const px = screenPixels(lcd, scale);
    expect(px.length).toBe(size * size * 4);
    const at = (x: number, y: number) => Array.from(px.subarray((y * size + x) * 4, (y * size + x) * 4 + 4));
    for (const [x, y] of [[0, 0], [2, 0], [0, 2], [2, 2]] as const) expect(at(x, y)).toEqual([255, 0, 0, 255]);
    expect(at(3, 0)).toEqual([0, 0, 0, 255]);
    for (const [x, y] of [[3, 3], [5, 5]] as const) expect(at(x, y)).toEqual([0, 0, 255, 255]);
    expect(at(6, 6)).toEqual([0, 0, 0, 255]);
  });

  it("reads the bytes of a data URL", () => {
    expect(Array.from(dataUrlBytes("data:image/png;base64,iVBORw=="))).toEqual([0x89, 0x50, 0x4e, 0x47]);
  });
});
