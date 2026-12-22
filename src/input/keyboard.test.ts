import { describe, expect, it } from "vitest";
import { buttonId, FIRST_KEY, KEY_COUNT } from "../engine/protocol";
import { C4, hintFor, keyToId } from "./keyboard";

describe("keyboard map", () => {
  it("plays notes from C4", () => {
    expect(keyToId("a", false)).toBe(C4);
    expect(keyToId("W", true)).toBe(C4 + 1);
    expect(keyToId("'", false)).toBe(C4 + 17);
    expect(C4 + 17).toBeLessThan(FIRST_KEY + KEY_COUNT);
  });

  it("maps buttons", () => {
    expect(keyToId(" ", false)).toBe(buttonId("PLAY"));
    expect(keyToId(" ", true)).toBe(buttonId("REC"));
    expect(keyToId("z", false)).toBe(buttonId("OCT-"));
    expect(keyToId("0", false)).toBe(buttonId("SEQ"));
    expect(keyToId("q", false)).toBe(-1);
  });

  it("gives hints only for mapped keys", () => {
    expect(hintFor(C4)).toBe("A");
    expect(hintFor(FIRST_KEY)).toBeNull();
  });
});
