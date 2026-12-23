import { useEffect, useRef, useState } from "preact/hooks";
import type { Controller } from "./controller";
import { Device } from "./Device";
import { Icon } from "./icons";
import { Library } from "./Library";
import { Settings } from "./Settings";
import { Sheet } from "./Sheet";
import { useStore } from "./store";

export function App({ app }: { app: Controller }) {
  const sheet = useStore(app.store, (s) => s.sheet);
  const current = useStore(app.store, (s) => s.current);
  const engine = useStore(app.store, (s) => s.engine);
  const engineDetail = useStore(app.store, (s) => s.engineDetail);
  const keyHints = useStore(app.store, (s) => s.settings.keyHints);
  const online = useStore(app.store, (s) => s.online);
  const hold = useStore(app.store, (s) => s.hold);
  const close = () => app.openSheet(null);
  const running = engine === "running" && current !== null;
  const title = current ? [current.name, current.version].filter(Boolean).join(" ") : "No firmware";

  return (
    <div class="app">
      <header class="topbar">
        <div class="brand" aria-hidden="true">
          <img src={`${import.meta.env.BASE_URL}icons/icon.svg`} alt="" width="28" height="28" />
        </div>
        <button type="button" class="now" onClick={() => app.openSheet("library")} aria-label={`Firmware: ${title}. Open the library`}>
          <span class="now-label">Vaver</span>
          <span class="now-title">
            <span class={`dot ${engine}`} aria-hidden="true" />
            {engine === "booting" || engine === "starting" ? `Starting ${current?.name ?? ""}…` : title}
          </span>
        </button>
        {!online && (
          <span class="offline" title="Offline">
            <Icon name="offline" size={18} />
            <span class="visually-hidden">Offline</span>
          </span>
        )}
        <RecordButton app={app} />
        <button
          type="button"
          class={`chip hold${hold ? " on" : ""}`}
          aria-pressed={hold}
          title="Hold: taps latch buttons and keys until tapped again"
          onClick={() => app.setHold(!hold)}
        >
          Hold
        </button>
        <button type="button" class="icon-button" aria-label="Library" onClick={() => app.openSheet("library")}>
          <Icon name="library" />
        </button>
        <button type="button" class="icon-button" aria-label="Settings" onClick={() => app.openSheet("settings")}>
          <Icon name="settings" />
        </button>
      </header>

      <main class="stage">
        <h1 class="visually-hidden">Vaver, an FM-1 emulator</h1>
        <Device engine={app.engine} running={running} screenLabel={`${title} screen`} keyHints={keyHints} hold={hold} />
        <StartOverlay app={app} />
        {engine === "error" && (
          <div class="overlay" role="alert">
            <div class="overlay-card">
              <p><strong>The firmware stopped.</strong></p>
              <p class="hint">{engineDetail}</p>
              <div class="row">
                <button type="button" class="button" onClick={() => void app.restart()}>Restart</button>
                <button type="button" class="button ghost" onClick={() => app.openSheet("library")}>Library</button>
              </div>
            </div>
          </div>
        )}
      </main>

      {/* A modal sheet makes the rest of the page inert, so notifications go inside it. */}
      <Sheet open={sheet === "library"} title="Firmware" onClose={close} overlay={<Toaster app={app} />}>
        <Library app={app} />
      </Sheet>
      <Sheet open={sheet === "settings"} title="Settings" onClose={close} overlay={<Toaster app={app} />}>
        <Settings app={app} />
      </Sheet>
      {!sheet && <Toaster app={app} />}
      <DropTarget app={app} />
    </div>
  );
}

function RecordButton({ app }: { app: Controller }) {
  const since = useStore(app.store, (s) => s.recordingSince);
  const stopping = useStore(app.store, (s) => s.recordingStopping);
  const unshared = useStore(app.store, (s) => s.unsharedRecording);
  const running = useStore(app.store, (s) => s.engine === "running");
  // Record, Share and discard take Stop's place: a quick second tap on Stop must not reach them.
  const shownAt = useRef(0);
  const settled = () => performance.now() - shownAt.current > 600;
  useEffect(() => {
    shownAt.current = performance.now();
  }, [since, unshared]);
  const [, tick] = useState(0);
  useEffect(() => {
    if (!since) return;
    const timer = setInterval(() => tick((t) => t + 1), 500);
    return () => clearInterval(timer);
  }, [since]);
  if (!since) {
    return (
      <>
        {unshared ? (
          // The recording waits here until shared or discarded; recording again waits for that.
          <span class="chip-pair">
            <button type="button" class="chip" aria-label={`Share recording ${unshared.name}`} onClick={() => {
              if (settled()) void app.shareRecording();
            }}>
              <Icon name="upload" size={16} /> <span aria-hidden="true">Share</span>
            </button>
            <button type="button" class="icon-button" aria-label="Discard the unshared recording" onClick={() => {
              if (settled()) app.discardRecording();
            }}>
              <Icon name="close" size={18} />
            </button>
          </span>
        ) : (
          <button type="button" class="icon-button rec" aria-label="Record to a WAV file" disabled={!running} onClick={() => {
            if (settled()) app.startRecording();
          }}>
            <Icon name="record" />
          </button>
        )}
      </>
    );
  }
  const s = Math.floor((Date.now() - since) / 1000);
  const time = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  return (
    <button type="button" class="chip recording" aria-label={`Stop recording (${time})`} disabled={stopping} onClick={() => void app.stopRecording()}>
      <Icon name="stop" size={16} /> <span aria-hidden="true">{time}</span>
    </button>
  );
}

/** Sound starts only from a tap, so a returning visit waits for one. */
function StartOverlay({ app }: { app: Controller }) {
  const pending = useStore(app.store, (s) => s.pending);
  const engine = useStore(app.store, (s) => s.engine);
  const sheet = useStore(app.store, (s) => s.sheet);
  if (!pending || sheet || engine !== "idle") return null;
  return (
    <div class="overlay start">
      <button type="button" class="start-button" onClick={() => void app.startPending()} autoFocus>
        <Icon name="play" size={34} />
        <span>
          Play <strong>{pending.name}</strong>
          {pending.version && ` ${pending.version}`}
        </span>
      </button>
      <button type="button" class="link-button" onClick={() => app.openSheet("library")}>Choose another firmware</button>
    </div>
  );
}

function Toaster({ app }: { app: Controller }) {
  const toast = useStore(app.store, (s) => s.toast);
  const update = useStore(app.store, (s) => s.updateReady);
  return (
    <div class="toasts" aria-live="polite">
      {update && (
        <div class="toast">
          <span>A new version of Vaver is ready.</span>
          <button type="button" class="button small" onClick={update}>Reload</button>
        </div>
      )}
      {toast && (
        <div class={`toast ${toast.tone}`} role={toast.tone === "error" ? "alert" : "status"}>
          <span>{toast.text}</span>
          {toast.action && (
            <button
              type="button"
              class="button small"
              onClick={() => {
                app.dismissToast();
                toast.action!.run();
              }}
            >
              {toast.action.label}
            </button>
          )}
          <button type="button" class="icon-button small" aria-label="Dismiss" onClick={() => app.dismissToast()}>
            <Icon name="close" size={16} />
          </button>
        </div>
      )}
    </div>
  );
}

/** Drop a .fwsc (or a .fm1save backup) anywhere to open it. */
function DropTarget({ app }: { app: Controller }) {
  const [over, setOver] = useState(false);
  useEffect(() => {
    let depth = 0;
    const hasFiles = (e: DragEvent) => e.dataTransfer?.types.includes("Files") ?? false;
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth++;
      setOver(true);
    };
    const leave = () => {
      depth = Math.max(0, depth - 1);
      if (!depth) setOver(false);
    };
    const overHandler = (e: DragEvent) => {
      if (hasFiles(e)) e.preventDefault();
    };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setOver(false);
      const file = e.dataTransfer?.files[0];
      if (!file) return;
      if (/\.fm1save$/i.test(file.name)) void app.importBackup(file);
      else void app.openFile(file);
    };
    addEventListener("dragenter", enter);
    addEventListener("dragleave", leave);
    addEventListener("dragover", overHandler);
    addEventListener("drop", drop);
    return () => {
      removeEventListener("dragenter", enter);
      removeEventListener("dragleave", leave);
      removeEventListener("dragover", overHandler);
      removeEventListener("drop", drop);
    };
  }, [app]);
  if (!over) return null;
  return (
    <div class="drop" aria-hidden="true">
      <div class="drop-card">
        <Icon name="upload" size={40} />
        <p>Drop a .fwsc firmware or .fm1save backup</p>
      </div>
    </div>
  );
}
