import { useEffect, useRef } from "preact/hooks";
import type { Engine } from "../engine/engine";
import { rgb565Palette } from "../engine/lcd";
import { LCD_SIZE } from "../engine/protocol";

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
