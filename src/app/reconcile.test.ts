import { describe, expect, it } from "vitest";
import type { LibraryEntry } from "../storage/db";
import type { Current } from "./controller";
import { reconcileShown, startedKey } from "./reconcile";

const cur = (id: string): Current => ({ id, name: id, version: "", hash: `h-${id}`, mhz: 120 });
const entry = (id: string) => ({ id, name: id, hash: `h-${id}` }) as unknown as LibraryEntry;
const library = ["R", "A", "B", "C"].map(entry);
const run = (id: string, mhz = 120) => ({ hash: `h-${id}`, mhz });
const startedOf = (...cs: Current[]) => new Map(cs.map((c) => [startedKey(c.hash, c.mhz), c]));

describe("reconcileShown", () => {
  it("leaves what is shown alone when it matches the engine", () => {
    expect(reconcileShown(run("R"), { current: cur("R"), pending: null }, new Map(), library, new Map())).toBeNull();
    expect(reconcileShown(null, { current: null, pending: entry("A") }, new Map(), library, new Map())).toBeNull();
  });

  it("goes back to the firmware an overtaken switch left running", () => {
    // A replaced R, B overtook A and failed; C was cancelled before replacing A, and the next
    // switch failed: A still runs, though the switch that started it never finished.
    const started = startedOf(cur("R"), cur("A"));
    const savedAts = new Map([["h-A", 42]]);
    expect(reconcileShown(run("A"), { current: cur("C"), pending: null }, started, library, savedAts))
      .toEqual({ current: cur("A"), pending: null, savedAt: 42 });
  });

  it("goes back to the clock the firmware still runs at when a restart at another fails", () => {
    const slow = { ...cur("A"), mhz: 96 };
    expect(reconcileShown(run("A", 96), { current: cur("A"), pending: null }, startedOf(slow, cur("A")), library, new Map()))
      .toEqual({ current: slow, pending: null, savedAt: 0 });
  });

  it("offers to start the firmware shown when nothing runs", () => {
    expect(reconcileShown(null, { current: cur("A"), pending: null }, startedOf(cur("A")), library, new Map()))
      .toEqual({ current: null, pending: entry("A"), savedAt: 0 });
  });
});
