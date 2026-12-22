import { describe, expect, it } from "vitest";
import { DEFAULTS, parseSettings } from "./settings";

describe("parseSettings", () => {
  it("falls back to defaults for missing or bad values", () => {
    expect(parseSettings(null)).toEqual(DEFAULTS);
    expect(parseSettings("{bad")).toEqual(DEFAULTS);
    expect(parseSettings(JSON.stringify({ mhz: 999, latency: "nope", keyHints: "yes", last: 3, midiInput: 1, midiChannel: 17 }))).toEqual(DEFAULTS);
  });

  it("keeps valid values", () => {
    const s = { mhz: 160, latency: "playback", keyHints: false, last: "catalog:felucca", midiInput: "all", midiChannel: 2 };
    expect(parseSettings(JSON.stringify(s))).toEqual(s);
  });
});
