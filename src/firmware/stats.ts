// GitHub stats for the catalog's firmwares (stars, when each repository was made, its latest
// release), for sorting the library. A daily workflow (.github/workflows/catalog-stats.yaml)
// publishes them; the app keeps the last copy it read, so the sorts work offline.
import type { CatalogEntry } from "./catalog";

export const STATS_URL = "https://raw.githubusercontent.com/agallant/vaver/catalog-stats/stats.json";

export interface RepoStats {
  stars: number;
  /** When the repository was made, YYYY-MM-DD. */
  created: string;
  /** Its latest release (or push, without releases), YYYY-MM-DD. */
  updated: string;
}

export type CatalogStats = Record<string, RepoStats>;

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The stats in a stats.json, or null if it isn't one. Entries that don't parse are left out. */
export function parseStats(data: unknown): CatalogStats | null {
  const repos = (data as { repos?: unknown } | null)?.repos;
  if (!repos || typeof repos !== "object" || Array.isArray(repos)) return null;
  const out: CatalogStats = {};
  for (const [key, v] of Object.entries(repos)) {
    if (!Array.isArray(v) || v.length < 3) continue;
    const [stars, created, updated] = v as unknown[];
    if (typeof stars !== "number" || !Number.isInteger(stars) || stars < 0) continue;
    if (typeof created !== "string" || !DAY.test(created) || typeof updated !== "string" || !DAY.test(updated)) continue;
    out[key.toLowerCase()] = { stars, created, updated };
  }
  return out;
}

/** "owner/name" (lower case) of a GitHub repository URL. */
export function repoKey(url: string | undefined): string | null {
  const m = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:[/#?].*)?$/.exec(url ?? "");
  return m ? `${m[1]}/${m[2]}`.toLowerCase() : null;
}

export function statsFor(entry: CatalogEntry, stats: CatalogStats | null): RepoStats | undefined {
  const key = stats && repoKey(entry.repo);
  return key ? stats[key] : undefined;
}

/** How the library can sort. "match" is the search's order; "suggested" the catalog's own. */
export type SortKey = "popular" | "updated" | "new" | "name" | "match" | "suggested";

export const SORT_LABELS: Record<SortKey, string> = {
  popular: "Popular",
  updated: "Recently updated",
  new: "Newest",
  name: "A–Z",
  match: "Best match",
  suggested: "Suggested",
};

/** The sorts on offer: the GitHub ones only with stats, "Best match" only while searching. */
export function sortOptions(hasStats: boolean, searching: boolean): SortKey[] {
  const keys: SortKey[] = hasStats ? ["popular", "updated", "new", "name"] : ["suggested", "name"];
  return searching ? ["match", ...keys] : keys;
}

const byName = (a: CatalogEntry, b: CatalogEntry) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" });

/**
 * Entries in `key`'s order. "match" and "suggested" keep the order they came in. Entries without
 * stats go after those with them; Vaver's own firmware leads the Popular list.
 */
export function sortCatalog(entries: CatalogEntry[], key: SortKey, stats: CatalogStats | null): CatalogEntry[] {
  if (key === "match" || key === "suggested") return entries;
  if (key === "name") return [...entries].sort(byName);
  const value = (e: CatalogEntry): number | string | undefined => {
    const s = statsFor(e, stats);
    if (!s) return undefined;
    return key === "popular" ? s.stars : key === "updated" ? s.updated : s.created;
  };
  const keyed = entries.map((e) => ({ e, v: value(e) }));
  keyed.sort((a, b) => {
    if (key === "popular" && a.e.featured !== b.e.featured) return a.e.featured ? -1 : 1;
    if (a.v === undefined || b.v === undefined) return a.v === b.v ? byName(a.e, b.e) : a.v === undefined ? 1 : -1;
    if (a.v !== b.v) return a.v < b.v ? 1 : -1;
    return byName(a.e, b.e);
  });
  return keyed.map((k) => k.e);
}

/** ["★ 42", "updated Mar 2026"], the stats shown on a catalog row. */
export function statsParts(s: RepoStats): [string, string] {
  const [y, m] = s.updated.split("-").map(Number);
  const month = new Date(Date.UTC(y!, m! - 1, 1)).toLocaleDateString(undefined, { month: "short", year: "numeric", timeZone: "UTC" });
  return [`★ ${s.stars}`, `updated ${month}`];
}

/** Read the published stats file (checked, as read, for keeping), or throw. */
export async function fetchStats(signal?: AbortSignal): Promise<{ stats: CatalogStats; data: unknown }> {
  const r = await fetch(STATS_URL, { signal, cache: "no-cache" });
  if (!r.ok) throw new Error(`Catalog stats: ${r.status}`);
  const data: unknown = await r.json();
  const stats = parseStats(data);
  if (!stats) throw new Error("Catalog stats: not a stats file");
  return { stats, data };
}
