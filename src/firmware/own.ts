// Vaver's own firmware: Donkey (firmware/donkey/), shipped with the app. Its package is the one
// its release attests, served from Vaver's own origin, so it downloads without CORS and plays
// offline once it is on the device. The release page has it for installing on an FM-1.
import type { CatalogEntry } from "./catalog";

export const DONKEY_VERSION = "0.1";
const RELEASE = `https://github.com/agallant/vaver/releases/tag/donkey-v${DONKEY_VERSION}`;

/** Vaver's own firmwares, with their packages at `base` (the app's path) on `page`'s origin. */
export function ownFirmware(base: string, page: string): CatalogEntry[] {
  return [
    {
      id: "donkey",
      name: "Donkey",
      version: DONKEY_VERSION,
      author: "Vaver",
      license: "BSD-3-Clause",
      about:
        "Vaver's own firmware: a polyphonic wavetable synth after the Donkey web synth. Two oscillators on " +
        "morphing wavetables, a multimode filter with drive, two envelopes, two LFOs, a mod matrix, chorus " +
        "and a ping-pong delay, with 16 presets. Turn PRESETS for the sounds and SELECT for the pages.",
      repo: "https://github.com/agallant/vaver/tree/main/firmware/donkey",
      package: new URL(`${base}firmware/donkey-${DONKEY_VERSION}.fwsc`, page).href,
      install: RELEASE,
      featured: true,
    },
  ];
}
