// The firmware catalog: a snapshot that ships with the app (public/catalog.json, generated from
// fm1-emu's tested list by scripts/catalog.mjs), refreshed from the FM-1 Firmware Hub's live
// catalog when there is a connection. The Hub replaces a firmware's package when a new version
// comes out, and lists new firmwares the day they are published.
import { httpsUrl, packageVersion } from "./fwsc";
import { ownFirmware } from "./own";

export const HUB = "https://thefirmwarehub.com/";

export interface CatalogEntry {
  id: string;
  name: string;
  version: string;
  author: string;
  license: string;
  about: string;
  repo: string;
  /** The package's URL; missing for "bring your own" entries (M-VAVE's stock firmware). */
  package?: string;
  /** The Hub's id for it. */
  hub?: string;
  /** The lowest clock it keeps time at, measured on the package whose hash starts with minMhzPackage. */
  minMhz?: number;
  minMhzPackage?: string;
  /** A page that links the package (when its URL moves). */
  installer?: string;
  /** A JSON file naming the package (`package` or `file`, relative to it). */
  manifest?: string;
  /** The variable the installer page keeps the package in, base64. */
  embedded?: string;
  /** You supply the package yourself (it cannot be fetched). */
  byo?: boolean;
  /** Where to get it, for byo entries. */
  download?: string;
  /** Its release page, for installing it on an FM-1 (Vaver's own firmware). */
  install?: string;
  /** Listed on the Hub, not yet checked in the emulator. */
  untested?: boolean;
  /** Leads the Popular sort (Vaver's own firmware). */
  featured?: boolean;
}

export interface Catalog {
  firmwares: CatalogEntry[];
  /** Hub ids known not to run (with why). */
  skipped: Record<string, string>;
  /** The firmware a first visit starts with. */
  default: string;
}

interface HubFirmware {
  id?: unknown;
  name?: unknown;
  version?: unknown;
  author?: unknown;
  lic?: unknown;
  what?: unknown;
  repo?: unknown;
  site?: unknown;
  pkg?: unknown;
}

const str = (v: unknown): string => (v == null ? "" : String(v));

/** Fold the Hub's live catalog into ours: newer packages, and firmwares we do not list yet. */
export function mergeHub(catalog: Catalog, hub: unknown): Catalog {
  const list = (hub as { firmwares?: unknown })?.firmwares;
  if (!Array.isArray(list)) return catalog;
  const byHub = new Map<string, HubFirmware>();
  for (const h of list as HubFirmware[]) if (h && typeof h.id === "string") byHub.set(h.id, h);

  const known = new Set<string>();
  const firmwares = catalog.firmwares.map((f) => {
    known.add(f.id);
    if (f.hub) known.add(f.hub);
    const h = f.hub ? byHub.get(f.hub) : undefined;
    const pkg = h ? httpsUrl(h.pkg, HUB) : null;
    if (!h || !pkg || pkg === f.package) return f;
    const version = packageVersion(f.hub!, str(h.pkg)) ?? (str(h.version) || f.version);
    return { ...f, package: pkg, version };
  });

  for (const h of byHub.values()) {
    const id = h.id as string;
    const pkg = httpsUrl(h.pkg, HUB);
    if (!pkg || known.has(id) || catalog.skipped[id]) continue;
    const repo = typeof h.repo === "string" && /^[\w.-]+\/[\w.-]+$/.test(h.repo)
      ? `https://github.com/${h.repo}`
      : httpsUrl(h.site) ?? `${HUB}#fw-${encodeURIComponent(id)}`;
    firmwares.push({
      id,
      name: str(h.name) || id,
      version: packageVersion(id, str(h.pkg)) ?? str(h.version),
      author: str(h.author),
      license: str(h.lic) || "see the repository",
      about: str(h.what),
      repo,
      package: pkg,
      hub: id,
      untested: true,
    });
  }
  return { ...catalog, firmwares };
}

/** The clock a firmware needs, if it was measured on this very package. */
export function minMhzFor(entry: CatalogEntry | undefined, hash: string): number {
  return entry?.minMhz && entry.minMhzPackage && hash.startsWith(entry.minMhzPackage) ? entry.minMhz : 0;
}

const fold = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "");

/** Entries matching every word of `query`, by name first, then author, then description. */
export function searchCatalog(entries: CatalogEntry[], query: string): CatalogEntry[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length) return entries;
  const scored: { entry: CatalogEntry; score: number }[] = [];
  for (const entry of entries) {
    const name = fold(entry.name);
    const author = fold(entry.author);
    const about = fold(entry.about);
    let score = 0;
    let all = true;
    for (const w of words) {
      if (name.startsWith(w)) score += 6;
      else if (name.includes(w)) score += 4;
      else if (author.includes(w)) score += 2;
      else if (about.includes(w)) score += 1;
      else { all = false; break; }
    }
    if (all) scored.push({ entry, score });
  }
  return scored.sort((a, b) => b.score - a.score).map((s) => s.entry);
}

/** Read the bundled catalog, with Vaver's own firmware first. */
export async function loadBundledCatalog(base: string, page: string = location.href): Promise<Catalog> {
  const r = await fetch(`${base}catalog.json`);
  if (!r.ok) throw new Error(`catalog.json: ${r.status}`);
  const data = (await r.json()) as Partial<Catalog>;
  const own = ownFirmware(base, page);
  const ids = new Set(own.map((f) => f.id));
  const listed = Array.isArray(data.firmwares) ? data.firmwares.filter((f) => !ids.has(f.id)) : [];
  return {
    firmwares: [...own, ...listed],
    skipped: data.skipped ?? {},
    default: data.default ?? "felucca",
  };
}

/** Read the Hub's live catalog (CORS-enabled), or throw. */
export async function fetchHubCatalog(signal?: AbortSignal): Promise<unknown> {
  const r = await fetch(`${HUB}catalog.json`, { signal, cache: "no-cache" });
  if (!r.ok) throw new Error(`Hub catalog: ${r.status}`);
  return r.json();
}
