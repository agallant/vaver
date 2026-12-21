// Preferences, kept in localStorage (small, and needed before IndexedDB has opened).
import { CLOCKS, DEFAULT_MHZ } from "../engine/protocol";

export type Latency = "interactive" | "balanced" | "playback";

export interface Settings {
  /** The clock picked; a firmware that needs more runs at its own minimum. */
  mhz: number;
  latency: Latency;
  /** Show the computer keyboard's note letters on the keys. */
  keyHints: boolean;
  /** The firmware to start with at the next visit (a library id). */
  last: string | null;
  /** The MIDI input that plays the FM-1: "" none, "all", or an input's id. */
  midiInput: string;
  /** 0 to send MIDI as it comes, 1–16 to move channel messages to that channel. */
  midiChannel: number;
}

const KEY = "vaver.settings";
const LATENCIES: readonly Latency[] = ["interactive", "balanced", "playback"];

/** Key letters help where there is a keyboard to type them on (a mouse or trackpad suggests one). */
const hasKeyboard = (): boolean => globalThis.matchMedia?.("(hover: hover) and (pointer: fine)").matches ?? false;

export const DEFAULTS: Settings = {
  mhz: DEFAULT_MHZ,
  latency: "interactive",
  keyHints: false,
  last: null,
  midiInput: "",
  midiChannel: 0,
};

export function parseSettings(raw: string | null): Settings {
  let data: Partial<Settings>;
  try {
    data = raw ? (JSON.parse(raw) as Partial<Settings>) : {};
  } catch {
    data = {};
  }
  return {
    mhz: (CLOCKS as readonly number[]).includes(Number(data.mhz)) ? Number(data.mhz) : DEFAULTS.mhz,
    latency: LATENCIES.includes(data.latency as Latency) ? (data.latency as Latency) : DEFAULTS.latency,
    keyHints: typeof data.keyHints === "boolean" ? data.keyHints : hasKeyboard(),
    last: typeof data.last === "string" ? data.last : null,
    midiInput: typeof data.midiInput === "string" ? data.midiInput : DEFAULTS.midiInput,
    midiChannel: Number.isInteger(data.midiChannel) && data.midiChannel! >= 0 && data.midiChannel! <= 16
      ? data.midiChannel!
      : DEFAULTS.midiChannel,
  };
}

export function loadSettings(): Settings {
  try {
    return parseSettings(localStorage.getItem(KEY));
  } catch {
    return { ...DEFAULTS };
  }
}

export function storeSettings(s: Settings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
    // The engine reads this when it creates the audio output.
    localStorage.setItem("vaver.latency", s.latency);
  } catch {
    // Storage full or unavailable: settings last until the page closes.
  }
}
