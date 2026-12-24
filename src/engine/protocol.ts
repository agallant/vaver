// Messages between the page and the emulator's AudioWorklet.

/** The FM-1's panel as the emulator numbers it. */
export const BUTTONS = [
  "OCT-", "OCT+", "FX", "SEL", "ENV", "LFO", "EDIT",
  "GLO", "HOME", "SAVE", "ARP", "SEQ", "PLAY", "REC",
] as const;
export type ButtonName = (typeof BUTTONS)[number];
export const buttonId = (name: ButtonName): number => BUTTONS.indexOf(name);

/** Keys F3 (id 14) to G5 (id 40); C4 is id 21. */
export const FIRST_KEY = 14;
export const KEY_COUNT = 27;
export const LED_COUNT = 41;

/** Encoders, in the emulator's order. */
export const ENCODERS = ["SELECT", "ALGORITHM", "KNOB1", "KNOB2", "KNOB3", "KNOB4", "PRESETS"] as const;
export type EncoderName = (typeof ENCODERS)[number];

/** MASTER is a pot, 0..1023; a freshly booted FM-1 reads 900. */
export const POT_MAX = 1023;
export const POT_REST = 900;

export const LCD_SIZE = 240;

/** Clock speeds offered, in MHz (the chip runs at 240). */
export const CLOCKS = [60, 80, 100, 120, 160, 200, 240] as const;
export const DEFAULT_MHZ = 100;

export interface BootMessage {
  type: "boot";
  seq: number;
  wasm: ArrayBuffer;
  package: ArrayBuffer;
  /** Saved flash sectors: records of a 4-byte little-endian offset and 4096 bytes. */
  sectors: ArrayBuffer | null;
  /** A 32-voice DX7 bank, for firmwares that take one. */
  syx: ArrayBuffer | null;
  mhz: number;
  jit: boolean;
}

export type ToWorklet =
  | BootMessage
  | { type: "key"; id: number; down: boolean }
  | { type: "enc"; enc: number; clicks: number }
  | { type: "pot"; value: number }
  | { type: "midi"; bytes: number[] }
  | { type: "pause" }
  | { type: "resume" }
  | { type: "snapshot"; seq: number; request: number; pause?: boolean }
  | { type: "stop" }
  /**
   * Give up the boot of this seq: dropped if still in progress, or, if it has finished and not
   * been committed, replaced again by the firmware it replaced (answered with "cancelled").
   */
  | { type: "cancel"; seq: number }
  /** The page has taken the boot of this seq: the firmware it replaced can go. */
  | { type: "commit"; seq: number }
  /** Start or stop recording `id` (numbered by the page, independent of firmware boots). */
  | { type: "record"; on: boolean; id: number };

/** What became of a DX7 bank given at boot. */
export type SyxResult = "none" | "loaded" | "unsupported";

export interface JitStats {
  regions: number;
  failed: number;
  error: string;
  bytes: number;
  compileMs: number;
}

export interface FrameMessage {
  type: "frame";
  seq: number;
  /** RGB565, 240 × 240; null when the screen has not changed. */
  lcd: Uint16Array | null;
  leds: Float32Array;
  /** Emulated milliseconds since boot. */
  ms: number;
  halted: boolean;
  playing: boolean;
  /** Wall-clock ms the audio thread spent emulating in the last report interval. */
  busy: number;
  /** Emulated ms in that interval. */
  emulated: number;
  /** Audio blocks the firmware left unfilled in that interval. */
  starved: number;
  /**
   * The audio thread's own clock, in ms, when it sent the frame: the interval ends here. Timing by
   * it, not by when the page gets the frame, keeps frames that queued up while the page was busy
   * from being counted in less time than they took.
   */
  at: number;
  jit: JitStats;
}

export type FromWorklet =
  | FrameMessage
  | { type: "booted"; seq: number; base: Uint8Array; flash: Uint8Array; syx: SyxResult }
  | { type: "flash-changed"; seq: number }
  /** Recorded audio of recording `id`: 16-bit stereo, interleaved; `last` ends it. */
  | { type: "audio"; id: number; pcm: Int16Array; last?: boolean }
  | { type: "snapshot"; seq: number; request?: number; flash?: Uint8Array; unavailable?: boolean; error?: string }
  | { type: "error"; seq?: number; fatal?: boolean; message: string }
  /** A finished boot was given up: `restored` is the seq running again, or null for none. */
  | { type: "cancelled"; seq: number; restored: number | null };
