// Downloading a firmware package. Most come from the FM-1 Firmware Hub, which serves them with
// CORS; a few from their authors' own sites. Adapted from fm1-emu's web/fwsc.js (MIT).
import { MAX_PACKAGE } from "../storage/flash";
import { HUB, type CatalogEntry } from "./catalog";
import { httpsUrl, packageUrl, packageVersion } from "./fwsc";

export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

export interface Fetched {
  bytes: Uint8Array;
  url: string;
  /** Set when the Hub's newer package was used in place of the catalog's. */
  version?: string;
}

export type Progress = (received: number, total: number) => void;

/** A response's bytes, refused past MAX_PACKAGE without reading the rest. */
export async function readLimited(r: Response, url: string, progress?: Progress): Promise<Uint8Array> {
  const tooLarge = () => new Error(`${url} is larger than ${MAX_PACKAGE >> 20} MB, so it is not an FM-1 firmware.`);
  const total = Number(r.headers.get("content-length")) || 0;
  if (total > MAX_PACKAGE) {
    r.body?.cancel().catch(() => {});
    throw tooLarge();
  }
  const reader = r.body?.getReader();
  if (!reader) {
    const bytes = new Uint8Array(await r.arrayBuffer());
    if (bytes.length > MAX_PACKAGE) throw tooLarge();
    return bytes;
  }
  const parts: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.length;
    if (n > MAX_PACKAGE) {
      reader.cancel().catch(() => {});
      throw tooLarge();
    }
    parts.push(value);
    progress?.(n, total);
  }
  const bytes = new Uint8Array(n);
  let at = 0;
  for (const p of parts) {
    bytes.set(p, at);
    at += p.length;
  }
  return bytes;
}

async function hubPackage(hubId: string, fetchFn: FetchFn): Promise<{ url: string; version: string | null } | null> {
  try {
    const r = await fetchFn(`${HUB}catalog.json`);
    if (!r.ok) return null;
    const data = (await r.json()) as { firmwares?: { id?: unknown; pkg?: unknown; version?: unknown }[] };
    const h = data.firmwares?.find((f) => f?.id === hubId);
    const url = h && httpsUrl(h.pkg, HUB);
    if (!h || !url) return null;
    return { url, version: packageVersion(hubId, String(h.pkg)) ?? (h.version == null ? null : String(h.version)) };
  } catch {
    return null;
  }
}

function describe(error: unknown, url: string): Error {
  if (error instanceof TypeError) {
    return new Error(`Could not download ${url}. Check your connection; some sites also block downloads from other apps, in which case download the .fwsc yourself and open it.`);
  }
  return error instanceof Error ? error : new Error(String(error));
}

async function get(url: string, fetchFn: FetchFn, progress?: Progress): Promise<Uint8Array | null> {
  let r: Response;
  try {
    r = await fetchFn(url);
  } catch (e) {
    throw describe(e, url);
  }
  if (!r.ok) return null;
  return readLimited(r, url, progress);
}

/** Fetch a catalog entry's package, following it to the Hub's newer one or an installer page. */
export async function fetchPackage(entry: CatalogEntry, fetchFn: FetchFn = fetch, progress?: Progress): Promise<Fetched> {
  if (entry.embedded && entry.installer) {
    const r = await fetchFn(entry.installer).catch((e: unknown) => { throw describe(e, entry.installer!); });
    if (!r.ok) throw new Error(`${entry.installer}: ${r.status}`);
    const m = (await r.text()).match(new RegExp(`${entry.embedded}\\s*=\\s*["']([A-Za-z0-9+/=]+)["']`));
    if (!m?.[1]) throw new Error(`${entry.installer} no longer holds the firmware.`);
    const bin = atob(m[1]);
    if (bin.length > MAX_PACKAGE) throw new Error("The embedded firmware is too large.");
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return { bytes, url: entry.installer };
  }
  // A source that fails (offline host, too large) is one failed attempt: try the rest, and
  // report the first failure only if none of them has the package.
  let failure: Error | null = null;
  const attempt = async (url: string): Promise<Uint8Array | null> => {
    try {
      return await get(url, fetchFn, progress);
    } catch (e) {
      failure ??= e instanceof Error ? e : new Error(String(e));
      return null;
    }
  };
  const pkg = entry.package && packageUrl(entry.package);
  if (pkg) {
    const bytes = await attempt(pkg);
    if (bytes) return { bytes, url: pkg };
  }
  if (entry.hub) {
    const now = await hubPackage(entry.hub, fetchFn);
    if (now && now.url !== pkg) {
      const bytes = await attempt(now.url);
      if (bytes) return { bytes, url: now.url, ...(now.version ? { version: now.version } : {}) };
    }
  }
  if (entry.manifest) {
    try {
      const m = (await (await fetchFn(entry.manifest)).json()) as { package?: string; file?: string };
      const url = httpsUrl(m.package ?? m.file, entry.manifest);
      const bytes = url ? await attempt(url) : null;
      if (url && bytes) return { bytes, url };
    } catch {
      // fall through to the installer page
    }
  }
  if (entry.installer) {
    const found = await fromInstaller(entry.installer, fetchFn, progress);
    if (found) return found;
  }
  if (failure) throw failure;
  throw new Error(`${entry.name}'s package is no longer where the catalog says. Try again later, or download it from ${entry.repo} and open the file.`);
}

/** The first .fwsc an installer page (or a script it loads) names that downloads. */
async function fromInstaller(installer: string, fetchFn: FetchFn, progress?: Progress): Promise<Fetched | null> {
  const names = (text: string) =>
    [...text.matchAll(/[\w./-]+\.fwsc/g)].map((m) => m[0]).filter((n) => !/(^|\/)FM-1\.fwsc$/i.test(n));
  let page: string;
  try {
    page = await (await fetchFn(installer)).text();
  } catch {
    return null;
  }
  let found = names(page);
  let base = installer;
  if (!found.length) {
    for (const m of page.matchAll(/src="([^"]+\.m?js)"/g)) {
      const src = httpsUrl(m[1], installer);
      if (!src) continue;
      try {
        found = names(await (await fetchFn(src)).text());
      } catch {
        continue;
      }
      if (found.length) {
        base = src;
        break;
      }
    }
  }
  for (const n of found) {
    const url = httpsUrl(n, base);
    if (!url) continue;
    const bytes = await get(url, fetchFn, progress).catch(() => null);
    if (bytes) return { bytes, url };
  }
  return null;
}

/** Fetch any https URL as a package (a "?package=" link, or one pasted in). */
export async function fetchUrl(url: string, fetchFn: FetchFn = fetch, progress?: Progress): Promise<Fetched> {
  const safe = httpsUrl(url);
  if (!safe) throw new Error("Only https:// links can be opened.");
  const bytes = await get(safe, fetchFn, progress);
  if (!bytes) throw new Error(`${safe} could not be downloaded.`);
  return { bytes, url: safe };
}
