import { describe, expect, it } from "vitest";
import { mergeHub, minMhzFor, searchCatalog, type Catalog, type CatalogEntry } from "./catalog";

const entry = (over: Partial<CatalogEntry>): CatalogEntry => ({
  id: "x", name: "X", version: "1", author: "", license: "", about: "", repo: "", ...over,
});

const catalog: Catalog = {
  default: "felucca",
  skipped: { broken: "crashes" },
  firmwares: [
    entry({ id: "felucca", name: "Felucca", version: "1.7.0", hub: "felucca", package: "https://thefirmwarehub.com/fw/felucca-1.7.0.fwsc", author: "Hügelton" }),
    entry({ id: "mvave", name: "M-VAVE stock", byo: true }),
  ],
};

describe("mergeHub", () => {
  it("takes newer packages and lists newcomers as untested", () => {
    const merged = mergeHub(catalog, {
      firmwares: [
        { id: "felucca", pkg: "fw/felucca-1.8.0.fwsc", version: "1.8.0" },
        { id: "newone", name: "New One", pkg: "fw/newone-0.1.fwsc", author: "Ann", repo: "ann/newone", what: "A synth" },
        { id: "broken", pkg: "fw/broken-1.fwsc" },
        { id: "nopkg", name: "No package" },
        { id: "evil", pkg: "javascript:alert(1)" },
      ],
    });
    const felucca = merged.firmwares.find((f) => f.id === "felucca")!;
    expect(felucca.package).toBe("https://thefirmwarehub.com/fw/felucca-1.8.0.fwsc");
    expect(felucca.version).toBe("1.8.0");
    const newOne = merged.firmwares.find((f) => f.id === "newone")!;
    expect(newOne).toMatchObject({ untested: true, version: "0.1", repo: "https://github.com/ann/newone", about: "A synth" });
    expect(merged.firmwares.map((f) => f.id)).toEqual(["felucca", "mvave", "newone"]);
  });

  it("ignores a catalog of another shape", () => {
    expect(mergeHub(catalog, null)).toBe(catalog);
    expect(mergeHub(catalog, { firmwares: "no" })).toBe(catalog);
  });
});

describe("searchCatalog", () => {
  it("matches every word, names first, accents folded", () => {
    const list = [
      entry({ id: "a", name: "Drum box", about: "felucca fork" }),
      entry({ id: "b", name: "Felucca", author: "Hügelton" }),
    ];
    expect(searchCatalog(list, "felucca").map((e) => e.id)).toEqual(["b", "a"]);
    expect(searchCatalog(list, "hugelton").map((e) => e.id)).toEqual(["b"]);
    expect(searchCatalog(list, "drum felucca").map((e) => e.id)).toEqual(["a"]);
    expect(searchCatalog(list, "  ")).toBe(list);
  });
});

describe("minMhzFor", () => {
  it("applies only to the package it was measured on", () => {
    const e = entry({ minMhz: 160, minMhzPackage: "abcd" });
    expect(minMhzFor(e, "abcdef")).toBe(160);
    expect(minMhzFor(e, "ffff")).toBe(0);
    expect(minMhzFor(undefined, "abcd")).toBe(0);
  });
});
