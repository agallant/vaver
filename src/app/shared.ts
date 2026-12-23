// Files and links that reach Vaver from the system: opened with it (file handlers) or shared to it
// (share target, kept by public/share-target.js until the page takes them).

/** What a received file is, by its name. */
export function kindOf(name: string): "firmware" | "bank" {
  return /\.syx$/i.test(name) ? "bank" : "firmware";
}

/** The first https link in prose (a message, a title), without the punctuation around it. */
export function linkIn(text: string): string | null {
  const match = /https:\/\/[^\s<>"']+/i.exec(text);
  if (!match) return null;
  try {
    return new URL(match[0].replace(/[.,;:!?)\]]+$/, "")).href;
  } catch {
    return null;
  }
}

/** The link a share carries: its url field exactly as shared, else the first one in its text. */
export function sharedLink(fields: { url?: string; text?: string; title?: string }): string | null {
  const url = fields.url?.trim();
  if (url) {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === "https:") return parsed.href;
    } catch {
      // Not a link of its own: look in the text.
    }
  }
  return linkIn([fields.text, fields.title, url].filter(Boolean).join(" "));
}

/** What a share held, and a way to remove it once it is safely received. */
export interface Shared {
  files: File[];
  link: string | null;
  /** Remove this share (only it: another may be arriving meanwhile). */
  done(): Promise<void>;
}

/** Read the share with this id. It stays stored until `done()`, so a page closed midway can read it again. */
export async function takeShared(base: string, id: string): Promise<Shared> {
  const scope = new URL(base, location.href).href;
  const files: File[] = [];
  const fields: Record<string, string> = {};
  if (typeof caches === "undefined" || !/^[\w-]+$/.test(id)) return { files, link: null, done: async () => {} };
  const cache = await caches.open(`vaver-shared:${scope}`);
  const prefix = new URL(`shared/${id}/`, scope).href;
  const keys = (await cache.keys()).filter((k) => k.url.startsWith(prefix));
  keys.sort((a, b) => a.url.localeCompare(b.url, undefined, { numeric: true }));
  for (const request of keys) {
    const response = await cache.match(request);
    if (!response) continue;
    const name = request.url.slice(prefix.length);
    if (name.startsWith("file-")) {
      const fileName = decodeURIComponent(response.headers.get("x-name") ?? "shared.fwsc");
      files.push(new File([await response.blob()], fileName));
    } else {
      fields[name] = await response.text();
    }
  }
  const done = async (): Promise<void> => {
    for (const request of keys) await cache.delete(request);
  };
  return { files, link: sharedLink(fields), done };
}
