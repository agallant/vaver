import { render } from "preact";
import { registerSW } from "virtual:pwa-register";
import { App } from "./app/App";
import { Controller } from "./app/controller";
import "./styles.css";

const app = new Controller(import.meta.env.BASE_URL);
render(<App app={app} />, document.getElementById("app")!);
const ready = app.init();
// Everything that arrived from outside and is still being added (shares are taken in init()). An
// update waits for it, so a reload can't drop a file that is already out of its share or handle.
let inbound: Promise<unknown> = ready.catch(() => {});

// Files the installed app is opened with, from the system's "Open with" (Chromium on computers).
window.launchQueue?.setConsumer((params) => {
  if (!params.files.length) return;
  const job = ready
    .then(() => Promise.allSettled(params.files.map((handle) => handle.getFile())))
    .then((results) => {
      // Each file on its own: one that can't be read doesn't hold back the others.
      const files = results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
      const failed = results.flatMap((r, i) =>
        r.status === "rejected" ? [`${params.files[i]!.name}: it could not be read`] : []);
      return app.receive(files, null, failed);
    })
    .catch(() => app.toast("The files could not be opened.", "error"));
  inbound = Promise.all([inbound, job]);
});

// Updates: take a new version at once while nothing is playing; otherwise offer a reload, so a
// performance is never cut off.
const updateSW = registerSW({
  onNeedRefresh() {
    const activate = () => void updateSW(true);
    // Reload only once the firmware's latest work is stored; if it cannot be, the offer stays.
    // Through applyUpdate either way, so no firmware can start before the reload.
    app.store.set({ updateReady: () => void app.applyUpdate(activate) });
    // Not while received files are still being added: the reload would lose them.
    const whenIdle = (): void => {
      const pending = inbound;
      void pending.then(() => {
        if (pending !== inbound) return whenIdle(); // more arrived meanwhile
        if (app.engine.state !== "idle" || app.state.current) return;
        // Asked again once the work is stored: files that arrive meanwhile put the update off.
        void app.applyUpdate(activate, () => pending === inbound).then((went) => {
          if (!went && pending !== inbound) whenIdle();
        });
      });
    };
    whenIdle();
  },
  onRegisteredSW(_url, registration) {
    // Look for a new version when the app comes back to the foreground.
    if (!registration) return;
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && navigator.onLine) void registration.update().catch(() => {});
    });
  },
});
