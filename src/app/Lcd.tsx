import { useEffect, useRef } from "preact/hooks";
import type { Engine } from "../engine/engine";
import { LCD_SIZE } from "../engine/protocol";

let palette: Uint32Array | null = null;

/** RGB565 to the canvas's RGBA bytes (little-endian words), for every colour at once. */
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

interface Props {
  engine: Engine;
  running: boolean;
  label: string;
}

/** The firmware's 240 × 240 screen, drawn at whole pixels. */
export function Lcd({ engine, running, label }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const el = canvas.current;
    const ctx = el?.getContext("2d", { alpha: false });
    if (!el || !ctx) return;
    const image = ctx.createImageData(LCD_SIZE, LCD_SIZE);
    const pixels = new Uint32Array(image.data.buffer);
    const colours = rgb565Palette();
    let latest: Uint16Array | null = null;
    let queued = 0;
    const draw = () => {
      queued = 0;
      const lcd = latest;
      if (!lcd) return;
      latest = null;
      for (let i = 0; i < lcd.length; i++) pixels[i] = colours[lcd[i]!]!;
      ctx.putImageData(image, 0, 0);
    };
    const off = engine.onFrame((frame) => {
      if (!frame.lcd) return;
      latest = frame.lcd;
      queued ||= requestAnimationFrame(draw);
    });
    return () => {
      off();
      if (queued) cancelAnimationFrame(queued);
    };
  }, [engine]);

  useEffect(() => {
    if (running) return;
    const ctx = canvas.current?.getContext("2d", { alpha: false });
    if (!ctx) return;
    ctx.fillStyle = "#07080a";
    ctx.fillRect(0, 0, LCD_SIZE, LCD_SIZE);
  }, [running]);

  return (
    <div class="lcd">
      <canvas ref={canvas} width={LCD_SIZE} height={LCD_SIZE} role="img" aria-label={label} />
    </div>
  );
}
