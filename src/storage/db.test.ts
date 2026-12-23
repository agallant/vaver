import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { Db, sha256, type LibraryEntry } from "./db";

const entry = (id: string, hash: string): LibraryEntry => ({
  id, hash, name: id, version: "", author: "", source: "file", size: 3, addedAt: 1, playedAt: 0,
});

describe("Db", () => {
  it("keeps packages until no entry uses them", async () => {
    const db = new Db(indexedDB);
    await db.addToLibrary(entry("a", "h1"), new Uint8Array([1]));
    await db.addToLibrary(entry("b", "h1"), new Uint8Array([1]));
    await db.removeFromLibrary("a");
    expect(await db.getPackage("h1")).toEqual(new Uint8Array([1]));
    await db.removeFromLibrary("b");
    expect(await db.getPackage("h1")).toBeUndefined();
    expect(await db.library()).toEqual([]);
  });

  it("writes an entry kept alongside a new package in the same step", async () => {
    const db = new Db(indexedDB);
    await db.addToLibrary(entry("catalog:x", "new"), new Uint8Array([2]), [entry("file:old", "old")]);
    expect((await db.library()).map((e) => e.id).sort()).toEqual(["catalog:x", "file:old"]);
  });

  it("marks a play only on an entry that is still there for the same package", async () => {
    const db = new Db(indexedDB);
    await db.addToLibrary(entry("p", "h3"), new Uint8Array([3]));
    expect(await db.markPlayed("p", "h3", 7)).toBe(true);
    expect((await db.getEntry("p"))?.playedAt).toBe(7);
    // Replaced by a newer version: the newer entry is left as it is.
    await db.addToLibrary(entry("p", "h4"), new Uint8Array([4]));
    expect(await db.markPlayed("p", "h3", 8)).toBe(false);
    expect(await db.getEntry("p")).toMatchObject({ hash: "h4", playedAt: 0 });
    // Removed: not brought back.
    await db.removeFromLibrary("p");
    expect(await db.markPlayed("p", "h4", 9)).toBe(false);
    expect(await db.getEntry("p")).toBeUndefined();
  });

  it("stores saves and values", async () => {
    const db = new Db(indexedDB);
    await db.putSave({ hash: "h2", sectors: [], revision: 1, updatedAt: 5 });
    expect((await db.getSave("h2"))?.revision).toBe(1);
    await db.deleteSave("h2");
    expect(await db.getSave("h2")).toBeUndefined();
    await db.setValue("k", { a: 1 });
    expect(await db.getValue("k")).toEqual({ a: 1 });
  });

  it("hashes with SHA-256", async () => {
    expect(await sha256(new TextEncoder().encode("abc"))).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });
  it("clears a value only while it is still the one expected", async () => {
    const db = new Db(new IDBFactory());
    await db.setValue("k", "a");
    expect(await db.clearValueIf("k", "b")).toBe(false);
    expect(await db.getValue("k")).toBe("a");
    expect(await db.clearValueIf("k", "a")).toBe(true);
    expect(await db.getValue("k")).toBeUndefined();
  });
  it("updates a value from what is stored, and deletes one", async () => {
    const db = new Db(new IDBFactory());
    expect(await db.updateValue<number[]>("list", (v) => [...(v ?? []), 1])).toEqual([1]);
    expect(await db.updateValue<number[]>("list", (v) => [...(v ?? []), 2])).toEqual([1, 2]);
    await expect(db.updateValue("list", () => { throw new Error("no"); })).rejects.toThrow("no");
    expect(await db.getValue("list")).toEqual([1, 2]);
    await db.deleteValue("list");
    expect(await db.getValue("list")).toBeUndefined();
  });
});
