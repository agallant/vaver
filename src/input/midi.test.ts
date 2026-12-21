import { describe, expect, it } from "vitest";
import { rewriteMidi } from "./midi";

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
