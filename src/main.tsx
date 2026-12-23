import { render } from "preact";
import { registerSW } from "virtual:pwa-register";
import { App } from "./app/App";
import { Controller } from "./app/controller";
import "./styles.css";

const app = new Controller(import.meta.env.BASE_URL);
render(<App app={app} />, document.getElementById("app")!);
const ready = app.init();

// Files the installed app is opened with, from the system's "Open with" (Chromium on computers).
window.launchQueue?.setConsumer((params) => {
  if (!params.files.length) return;
  void ready
    .then(() => Promise.allSettled(params.files.map((handle) => handle.getFile())))
    .then((results) => {
      // Each file on its own: one that can't be read doesn't hold back the others.
      const files = results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
      const failed = results.flatMap((r, i) =>
        r.status === "rejected" ? [`${params.files[i]!.name}: it could not be read`] : []);
      return app.receive(files, null, failed);
    })
    .catch(() => app.toast("The files could not be opened.", "error"));
});

// Updates: take a new version at once while nothing is playing; otherwise offer a reload, so a
// performance is never cut off.
const updateSW = registerSW({
  onNeedRefresh() {
    const activate = () => void updateSW(true);
    // Reload only once the firmware's latest work is stored; if it cannot be, the offer stays.
    // Through applyUpdate either way, so no firmware can start before the reload.
    app.store.set({ updateReady: () => void app.applyUpdate(activate) });
    if (app.engine.state === "idle" && !app.state.current) void app.applyUpdate(activate);
  },
  onRegisteredSW(_url, registration) {
    // Look for a new version when the app comes back to the foreground.
    if (!registration) return;
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && navigator.onLine) void registration.update().catch(() => {});
    });
  },
});
