import { render } from "preact";
import { registerSW } from "virtual:pwa-register";
import { App } from "./app/App";
import { Controller } from "./app/controller";
import "./styles.css";

const app = new Controller(import.meta.env.BASE_URL);
render(<App app={app} />, document.getElementById("app")!);
void app.init();

// Updates: take a new version at once while nothing is playing; otherwise offer a reload, so a
// performance is never cut off.
const updateSW = registerSW({
  onNeedRefresh() {
    const apply = () => void updateSW(true);
    if (app.engine.state === "idle" && !app.state.current) apply();
    else app.store.set({ updateReady: apply });
  },
  onRegisteredSW(_url, registration) {
    // Look for a new version when the app comes back to the foreground.
    if (!registration) return;
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && navigator.onLine) void registration.update().catch(() => {});
    });
  },
});
