// Files and links that reach Vaver from the system: opened with it (file handlers) or shared to it
// (share target, kept by public/share-target.js until the page takes them).

/** What a received file is, by its name. */
export function kindOf(name: string): "firmware" | "bank" {
  return /\.syx$/i.test(name) ? "bank" : "firmware";
}

/** The first https link in shared text, if any. */
export function linkIn(text: string): string | null {
  const match = /https:\/\/[^\s<>"']+/i.exec(text);
  if (!match) return null;
  try {
    return new URL(match[0].replace(/[.,;:!?)\]]+$/, "")).href;
  } catch {
    return null;
  }
}

/** Take what was shared to this copy of the app, leaving nothing behind. */
export async function takeShared(base: string): Promise<{ files: File[]; link: string | null }> {
  const scope = new URL(base, location.href).href;
  const name = `vaver-shared:${scope}`;
  const files: File[] = [];
  let link: string | null = null;
  if (typeof caches === "undefined" || !(await caches.has(name))) return { files, link };
  const cache = await caches.open(name);
  for (const request of await cache.keys()) {
    const response = await cache.match(request);
    if (!response) continue;
    if (request.url.endsWith("/shared/text")) {
      link = linkIn(await response.text());
    } else {
      const fileName = decodeURIComponent(response.headers.get("x-name") ?? "shared.fwsc");
      files.push(new File([await response.blob()], fileName));
    }
  }
  await caches.delete(name);
  return { files, link };
}
