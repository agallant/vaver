import { describe, expect, it } from "vitest";
import {
  changedSectors, exportSave, FLASH_SIZE, packSectors, parseSave, SECTOR_SIZE, unpackSectors, validateSectors,
} from "./flash";

function flashWith(changes: Record<number, number>): Uint8Array {
  const f = new Uint8Array(FLASH_SIZE).fill(0xff);
  for (const [at, v] of Object.entries(changes)) f[Number(at)] = v;
  return f;
}

describe("changedSectors", () => {
  it("finds only the sectors that differ", () => {
    const base = flashWith({});
    const flash = flashWith({ 5: 1, [SECTOR_SIZE * 3 + 100]: 2, [SECTOR_SIZE * 3 + 200]: 3 });
    const sectors = changedSectors(base, flash);
    expect(sectors.map((s) => s.at)).toEqual([0, SECTOR_SIZE * 3]);
    expect(sectors[1]!.data[100]).toBe(2);
  });

  it("works on unaligned views", () => {
    const backing = new Uint8Array(FLASH_SIZE + 1).fill(0xff);
    const base = backing.subarray(1);
    const flash = flashWith({ [FLASH_SIZE - 1]: 0 });
    expect(changedSectors(base, flash).map((s) => s.at)).toEqual([FLASH_SIZE - SECTOR_SIZE]);
  });
});

describe("packed sectors", () => {
  it("round-trips", () => {
    const sectors = [{ at: SECTOR_SIZE * 2, data: new Uint8Array(SECTOR_SIZE).fill(7) }];
    const packed = packSectors(sectors);
    expect(packed.length).toBe(4 + SECTOR_SIZE);
    expect(packed[0]).toBe(0);
    expect(packed[1]).toBe(0x20);
    expect(unpackSectors(packed)).toEqual(sectors);
  });

  it("rejects bad sectors", () => {
    expect(() => validateSectors([{ at: 1, data: new Uint8Array(SECTOR_SIZE) }])).toThrow();
    expect(() => validateSectors([{ at: 0, data: new Uint8Array(10) }])).toThrow();
    const s = { at: 0, data: new Uint8Array(SECTOR_SIZE) };
    expect(() => validateSectors([s, s])).toThrow();
  });
});

describe(".fm1save backups", () => {
  const hash = "a".repeat(64);
  const sectors = [{ at: 0, data: new Uint8Array(SECTOR_SIZE).fill(9) }];

  it("round-trips with and without the package", () => {
    const pkg = new Uint8Array([1, 2, 3, 250]);
    const withPkg = parseSave(exportSave({ hash, name: "Felucca 1.7", package: pkg, sectors }));
    expect(withPkg).toEqual({ hash, name: "Felucca 1.7", package: pkg, sectors });
    expect(parseSave(exportSave({ hash, name: "x", package: null, sectors })).package).toBeNull();
  });

  it("uses fm1-emu's format", () => {
    const json = JSON.parse(exportSave({ hash, name: "x", package: null, sectors }));
    expect(json.format).toBe("fm1-emulator-save");
    expect(json.version).toBe(1);
  });

  it("rejects other files", () => {
    expect(() => parseSave("not json")).toThrow(/not a Vaver or fm1-emu backup/);
    expect(() => parseSave(JSON.stringify({ format: "other" }))).toThrow();
    expect(() => parseSave("null")).toThrow(/not a Vaver or fm1-emu backup/);
    expect(() => parseSave("[]")).toThrow(/not a Vaver or fm1-emu backup/);
    const nullSector = { format: "fm1-emulator-save", version: 1, name: "x", hash: "a".repeat(64), sectors: [null] };
    expect(() => parseSave(JSON.stringify(nullSector))).toThrow(/not a Vaver or fm1-emu backup/);
    expect(() => parseSave(JSON.stringify({ format: "fm1-emulator-save", version: 1, name: "x", hash: "nope", sectors: [] }))).toThrow(/valid firmware/);
  });
});
