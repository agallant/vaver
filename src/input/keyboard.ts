// The computer keyboard as the FM-1's panel.
import { buttonId, FIRST_KEY } from "../engine/protocol";

/** Two rows of a piano from C4: A W S E D F T G Y H U J K O L P ; ' */
export const PIANO_KEYS = "awsedftgyhujkolp;'";
export const C4 = FIRST_KEY + 7;

/** Button ids by key (lower case). Space is PLAY, Shift + Space REC. */
const BUTTON_KEYS: Record<string, number> = {
  z: buttonId("OCT-"),
  x: buttonId("OCT+"),
  "1": buttonId("FX"),
  "2": buttonId("SEL"),
  "3": buttonId("ENV"),
  "4": buttonId("LFO"),
  "5": buttonId("EDIT"),
  "6": buttonId("GLO"),
  "7": buttonId("HOME"),
  "8": buttonId("SAVE"),
  "9": buttonId("ARP"),
  "0": buttonId("SEQ"),
  " ": buttonId("PLAY"),
};

/** Encoder turns by key: [encoder, clicks]. */
export const ENCODER_KEYS: Record<string, [number, number]> = {
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
  ArrowLeft: [1, -1],
  ArrowRight: [1, 1],
  "[": [6, -1],
  "]": [6, 1],
};

/** The panel id a key press means, or -1. */
export function keyToId(key: string, shift: boolean): number {
  const k = key.length === 1 ? key.toLowerCase() : key;
  if (k === " " && shift) return buttonId("REC");
  const note = PIANO_KEYS.indexOf(k);
  if (note >= 0) return C4 + note;
  return BUTTON_KEYS[k] ?? -1;
}

/** The letter that plays a key id, for the hints drawn on the keys. */
export function hintFor(id: number): string | null {
  const i = id - C4;
  return i >= 0 && i < PIANO_KEYS.length ? PIANO_KEYS[i]!.toUpperCase() : null;
}

/** For the help screen. */
export const KEYBOARD_HELP: [string, string][] = [
  ["A W S E D F T G Y H U J …", "Keys, from C4"],
  ["Z / X", "OCT− / OCT+"],
  ["1 – 0", "FX, SEL, ENV, LFO, EDIT, GLO, HOME, SAVE, ARP, SEQ"],
  ["Space", "PLAY"],
  ["Shift + Space", "REC"],
  ["↑ / ↓", "SELECT"],
  ["← / →", "ALGORITHM"],
  ["[ / ]", "PRESETS"],
  ["Shift + click", "Hold a button or key down (click it again to let go)"],
  ["Esc", "Let go of everything held"],
];
