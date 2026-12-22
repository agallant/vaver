import { describe, expect, it } from "vitest";
import { HeldNotes, rewriteMidi } from "./midi";

describe("rewriteMidi", () => {
  it("passes channel and real-time messages on", () => {
    expect(rewriteMidi([0x90, 60, 100], 0)).toEqual([0x90, 60, 100]);
    expect(rewriteMidi([0xf8], 0)).toEqual([0xf8]);
  });

  it("moves channel messages to the chosen channel", () => {
    expect(rewriteMidi([0x93, 60, 100], 2)).toEqual([0x91, 60, 100]);
    expect(rewriteMidi([0xb0, 7, 64], 16)).toEqual([0xbf, 7, 64]);
    expect(rewriteMidi([0xfa], 5)).toEqual([0xfa]);
  });

  it("drops System Exclusive, active sensing and stray data", () => {
    expect(rewriteMidi([0xf0, 1, 2, 0xf7], 0)).toBeNull();
    expect(rewriteMidi([0xfe], 0)).toBeNull();
    expect(rewriteMidi([60, 100], 0)).toBeNull();
    expect(rewriteMidi([], 0)).toBeNull();
  });
});

describe("HeldNotes", () => {
  it("releases the notes and sustain still on, once", () => {
    const held = new HeldNotes();
    held.track([0x91, 60, 100]);
    held.track([0x91, 64, 100]);
    held.track([0x81, 64, 0]);
    held.track([0x92, 67, 90]);
    held.track([0x92, 67, 0]); // note on at velocity 0 is a release
    held.track([0xb1, 64, 127]);
    expect(held.release()).toEqual([
      [0x81, 60, 0],
      [0xb1, 64, 0],
    ]);
    expect(held.release()).toEqual([]);
  });

  it("forgets notes a pedal-up, all-notes-off or other message settles", () => {
    const held = new HeldNotes();
    held.track([0xb0, 64, 127]);
    held.track([0xb0, 64, 0]);
    held.track([0x93, 50, 80]);
    held.track([0xb3, 123, 0]);
    held.track([0xf8]);
    held.track([0xc0, 5]);
    expect(held.release()).toEqual([]);
  });
});
