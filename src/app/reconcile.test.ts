import { describe, expect, it } from "vitest";
import type { LibraryEntry } from "../storage/db";
import type { Current } from "./controller";
import { entryNow, findVersion, keptStart, rebindStarted, reconcileShown, startedKey } from "./reconcile";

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

describe("findVersion", () => {
  const v = (id: string, hash: string) => ({ id, hash });
  it("plays the version shown while it is still there", () => {
    expect(findVersion([v("catalog:x", "old")], v("catalog:x", "old"))).toEqual(v("catalog:x", "old"));
  });
  it("plays a replaced version as the entry it was kept as", () => {
    const lib = [v("catalog:x", "new"), v("file:old", "old")];
    expect(findVersion(lib, v("catalog:x", "old"))).toEqual(v("file:old", "old"));
  });
  it("plays the newer version that replaced one not kept", () => {
    expect(findVersion([v("catalog:x", "new")], v("catalog:x", "old"))).toEqual(v("catalog:x", "new"));
  });
  it("finds nothing for a removed entry", () => {
    expect(findVersion([v("catalog:y", "y")], v("catalog:x", "old"))).toBeUndefined();
  });
});

describe("entryNow", () => {
  const v = (id: string, hash: string) => ({ id, hash });
  it("keeps an entry that is unchanged", () => {
    expect(entryNow([v("catalog:x", "old")], v("catalog:x", "old"))).toEqual(v("catalog:x", "old"));
  });
  it("moves a replaced version to the entry it was kept as, not to its replacement", () => {
    const lib = [v("catalog:x", "new"), v("file:old", "old")];
    expect(entryNow(lib, v("catalog:x", "old"))).toEqual(v("file:old", "old"));
  });
  it("leaves an entry no longer in the library as it was", () => {
    expect(entryNow([v("catalog:x", "new")], v("catalog:x", "old"))).toEqual(v("catalog:x", "old"));
  });
});

describe("keptStart", () => {
  const kept = { id: "file:old", hash: "old" };
  it("moves a start of the old version to its kept entry", () => {
    expect(keptStart({ id: "catalog:x", hash: "old" }, "catalog:x", kept)).toEqual({ id: "file:old", hash: "old" });
  });
  it("leaves a start of the new version, of another entry, or not yet picked", () => {
    const starts = [{ id: "catalog:x", hash: "new" }, { id: "catalog:y", hash: "old" }, { id: "catalog:x", hash: null }];
    for (const s of starts) expect(keptStart(s, "catalog:x", kept)).toBe(s);
  });
  it("leaves things as they are when nothing is kept or nothing is starting", () => {
    const s = { id: "catalog:x", hash: "old" };
    expect(keptStart(s, "catalog:x", undefined)).toBe(s);
    expect(keptStart(null, "catalog:x", kept)).toBeNull();
  });
});

describe("rebindStarted", () => {
  it("moves the old version's records to its kept entry and leaves the rest", () => {
    const old = { ...cur("x"), hash: "old" };
    const fresh = { ...cur("x"), hash: "new" };
    const other = cur("y");
    const started = startedOf(old, fresh, other);
    rebindStarted(started, "x", { id: "file:old", name: "x (old version)", hash: "old" });
    expect(started.get(startedKey("old", 120))).toEqual({ ...old, id: "file:old", name: "x (old version)" });
    expect(started.get(startedKey("new", 120))).toEqual(fresh);
    expect(started.get(startedKey(other.hash, 120))).toEqual(other);
  });
});
