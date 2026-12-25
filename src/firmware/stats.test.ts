import { describe, expect, it } from "vitest";
import type { CatalogEntry } from "./catalog";
import { parseStats, repoKey, sortCatalog, sortOptions, statsFor, statsParts, type CatalogStats } from "./stats";
import { ownFirmware } from "./own";
// The collector the daily workflow runs (plain JavaScript, tested here).
import { batchQuery, readBatch, reposIn, repoKey as scriptRepoKey } from "../../scripts/catalog-stats.mjs";

const entry = (id: string, name: string, repo: string, extra: Partial<CatalogEntry> = {}): CatalogEntry => ({
  id, name, version: "1", author: "", license: "", about: "", repo, ...extra,
});

describe("parseStats", () => {
  it("reads [stars, created, updated] per repository, lower-cased, and leaves out what doesn't parse", () => {
    const stats = parseStats({
      generated: "2026-12-25",
      repos: {
        "A/One": [12, "2025-01-02", "2026-11-30"],
        "b/two": [-1, "2025-01-02", "2026-11-30"],
        "c/three": [3, "yesterday", "2026-11-30"],
        "d/four": "nope",
      },
    });
    expect(stats).toEqual({ "a/one": { stars: 12, created: "2025-01-02", updated: "2026-11-30" } });
  });

  it("is null for anything that isn't a stats file", () => {
    expect(parseStats(null)).toBeNull();
    expect(parseStats({ repos: [] })).toBeNull();
    expect(parseStats("x")).toBeNull();
  });
});

describe("repoKey", () => {
  it("names a GitHub repository, whatever follows it, and nothing else", () => {
    expect(repoKey("https://github.com/Hugelton/Felucca")).toBe("hugelton/felucca");
    expect(repoKey("https://github.com/agallant/vaver/tree/main/firmware/donkey")).toBe("agallant/vaver");
    expect(repoKey("https://github.com/a/b.git")).toBe("a/b");
    expect(repoKey("https://thefirmwarehub.com/#fw-x")).toBeNull();
    expect(repoKey(undefined)).toBeNull();
  });
});

describe("sortCatalog", () => {
  const stats: CatalogStats = {
    "a/old-popular": { stars: 90, created: "2024-03-01", updated: "2025-01-01" },
    "a/new-quiet": { stars: 2, created: "2026-12-01", updated: "2026-12-20" },
    "a/mid": { stars: 40, created: "2025-06-01", updated: "2026-10-01" },
  };
  const list = [
    entry("mid", "Mid", "https://github.com/a/mid"),
    entry("nostats", "Aardvark", "https://thefirmwarehub.com/#fw-x"),
    entry("quiet", "Quiet", "https://github.com/a/new-quiet"),
    entry("popular", "Popular", "https://github.com/a/old-popular"),
    entry("own", "Donkey", "https://github.com/agallant/vaver/tree/main/firmware/donkey", { featured: true }),
  ];
  const ids = (key: Parameters<typeof sortCatalog>[1]) => sortCatalog(list, key, stats).map((e) => e.id);

  it("puts the most starred first, after Vaver's own firmware, and entries without stats last", () => {
    expect(ids("popular")).toEqual(["own", "popular", "mid", "quiet", "nostats"]);
  });

  it("sorts by latest release and by creation, newest first", () => {
    expect(ids("updated")).toEqual(["quiet", "mid", "popular", "nostats", "own"]);
    expect(ids("new")).toEqual(["quiet", "mid", "popular", "nostats", "own"]);
  });

  it("sorts by name, and keeps the given order for Best match and Suggested", () => {
    expect(ids("name")).toEqual(["nostats", "own", "mid", "popular", "quiet"]);
    expect(ids("match")).toEqual(list.map((e) => e.id));
    expect(ids("suggested")).toEqual(list.map((e) => e.id));
  });

  it("doesn't change the list it was given", () => {
    const before = list.map((e) => e.id);
    sortCatalog(list, "popular", stats);
    expect(list.map((e) => e.id)).toEqual(before);
  });
});

describe("sortOptions and statsParts", () => {
  it("offers the GitHub sorts only with stats, and Best match only while searching", () => {
    expect(sortOptions(true, false)).toEqual(["popular", "updated", "new", "name"]);
    expect(sortOptions(false, false)).toEqual(["suggested", "name"]);
    expect(sortOptions(true, true)[0]).toBe("match");
  });

  it("shows stars and the month of the latest release", () => {
    const [stars, updated] = statsParts({ stars: 42, created: "2025-01-01", updated: "2026-03-15" });
    expect(stars).toBe("★ 42");
    expect(updated).toMatch(/^updated .*2026/);
  });

  it("finds an entry's stats by its repository", () => {
    const s = { stars: 1, created: "2025-01-01", updated: "2025-01-01" };
    expect(statsFor(entry("x", "X", "https://github.com/A/B"), { "a/b": s })).toBe(s);
    expect(statsFor(entry("x", "X", "https://github.com/A/B"), null)).toBeUndefined();
  });
});

describe("the stats collector", () => {
  it("takes the repositories of the catalog and of the Hub, once each", () => {
    const keys = reposIn(
      { firmwares: [{ repo: "https://github.com/A/B" }, { repo: "https://example.com/x" }] },
      { firmwares: [{ repo: "a/b" }, { repo: "c/d" }, { site: "https://github.com/e/f" }, { repo: "bad name/x" }] },
    );
    expect(keys).toEqual(["a/b", "agallant/vaver", "c/d", "e/f"]);
    expect(scriptRepoKey('a/b") { x }')).toBeNull();
  });

  it("takes the repository of the app's own firmware, which neither catalog lists", () => {
    const own = ownFirmware("https://example.com/vaver/", "https://example.com/vaver/");
    expect(own.length).toBeGreaterThan(0);
    for (const f of own) expect(reposIn({}, null)).toContain(repoKey(f.repo));
  });

  it("asks for each repository under its own alias, and reads the answers back", () => {
    const keys = ["a/b", "c/d", "e/f"];
    const q = batchQuery(keys);
    expect(q).toContain('r0: repository(owner: "a", name: "b")');
    expect(q).toContain('r2: repository(owner: "e", name: "f")');
    const out = readBatch(keys, {
      r0: { stargazerCount: 5, createdAt: "2025-01-02T03:04:05Z", pushedAt: "2026-01-01T00:00:00Z", latestRelease: { publishedAt: "2026-02-03T00:00:00Z" } },
      r1: { stargazerCount: 0, createdAt: "2025-05-05T00:00:00Z", pushedAt: "2025-06-06T00:00:00Z", latestRelease: null },
      r2: null,
    });
    expect(out).toEqual({ "a/b": [5, "2025-01-02", "2026-02-03"], "c/d": [0, "2025-05-05", "2025-06-06"] });
    // What the collector writes is what the app reads.
    expect(parseStats({ repos: out })).toEqual({
      "a/b": { stars: 5, created: "2025-01-02", updated: "2026-02-03" },
      "c/d": { stars: 0, created: "2025-05-05", updated: "2025-06-06" },
    });
  });
});
