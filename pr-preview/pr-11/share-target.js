// Takes files and links shared to Vaver (the manifest's share_target) and hands them to the page.
// The service worker loads this with importScripts, ahead of its own routes. Each copy of the app
// (the live site, each preview) has its own scope, so it only answers its own share address.
self.addEventListener("fetch", (event) => {
  const scope = self.registration.scope;
  const url = new URL(event.request.url);
  if (event.request.method !== "POST" || url.pathname !== new URL("share-target", scope).pathname) return;
  event.respondWith(
    (async () => {
      try {
        const form = await event.request.formData();
        const cache = await caches.open(`vaver-shared:${scope}`);
        for (const key of await cache.keys()) await cache.delete(key);
        let n = 0;
        for (const file of form.getAll("files")) {
          if (typeof file === "string") continue;
          const headers = { "x-name": encodeURIComponent(file.name) };
          await cache.put(new URL(`shared/file-${n++}`, scope), new Response(file, { headers }));
        }
        const text = ["url", "text", "title"].map((k) => form.get(k)).filter((v) => typeof v === "string").join(" ");
        if (text.trim()) await cache.put(new URL("shared/text", scope), new Response(text));
      } catch {
        // Nothing was kept; the app opens as usual.
      }
      return Response.redirect(new URL("./?share-target", scope).href, 303);
    })(),
  );
});
