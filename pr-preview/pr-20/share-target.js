// Takes files and links shared to Vaver (the manifest's share_target) and hands them to the page.
// The service worker loads this with importScripts, ahead of its own routes. Each copy of the app
// (the live site, each preview) has its own scope, so it only answers its own share address.
//
// Each share is kept under an id of its own, which the page is sent to and reads back, so shares
// that arrive close together don't overwrite each other. A share that can't be kept whole is
// dropped and reported, rather than half-received.
const KEEP_MS = 60 * 60 * 1000; // shares no page took within the hour are cleared

self.addEventListener("fetch", (event) => {
  const scope = self.registration.scope;
  const url = new URL(event.request.url);
  if (event.request.method !== "POST" || url.pathname !== new URL("share-target", scope).pathname) return;
  event.respondWith(
    (async () => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      const at = (name) => new URL(`shared/${id}/${name}`, scope);
      let cache = null;
      try {
        cache = await caches.open(`vaver-shared:${scope}`);
        for (const key of await cache.keys()) {
          const old = /\/shared\/(\d+)-/.exec(key.url);
          if (old && Date.now() - Number(old[1]) > KEEP_MS) await cache.delete(key);
        }
        const form = await event.request.formData();
        let n = 0;
        for (const file of form.getAll("files")) {
          if (typeof file === "string") continue;
          await cache.put(at(`file-${n++}`), new Response(file, { headers: { "x-name": encodeURIComponent(file.name) } }));
        }
        for (const field of ["url", "text", "title"]) {
          const value = form.get(field);
          if (typeof value === "string" && value.trim()) await cache.put(at(field), new Response(value));
        }
        return Response.redirect(new URL(`./?share-target=${id}`, scope).href, 303);
      } catch {
        if (cache) for (const key of await cache.keys().catch(() => [])) if (key.url.includes(`/shared/${id}/`)) await cache.delete(key).catch(() => {});
        return Response.redirect(new URL("./?share-target=failed", scope).href, 303);
      }
    })(),
  );
});
