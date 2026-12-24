import { useEffect, useRef, useState } from "preact/hooks";
import { LOAD_LIMIT } from "../engine/perf";
import { CLOCKS } from "../engine/protocol";
import { KEYBOARD_HELP } from "../input/keyboard";
import type { Controller } from "./controller";
import { Icon } from "./icons";
import { PerfDetails } from "./Perf";
import { formatSize } from "./Library";
import type { Latency } from "./settings";
import { useStore } from "./store";

function ago(t: number): string {
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  return new Date(t).toLocaleString();
}

export function Settings({ app }: { app: Controller }) {
  const current = useStore(app.store, (s) => s.current);
  const settings = useStore(app.store, (s) => s.settings);
  const stats = useStore(app.store, (s) => s.stats);
  const perf = useStore(app.store, (s) => s.perf);
  const savedAt = useStore(app.store, (s) => s.savedAt);
  const [withFirmware, setWithFirmware] = useState(true);
  const [confirmErase, setConfirmErase] = useState(false);
  const backup = useRef<HTMLInputElement>(null);
  const [storage, setStorage] = useState<{ usage: number; quota: number; persisted: boolean } | null>(null);

  useEffect(() => {
    void (async () => {
      const est = await navigator.storage?.estimate?.().catch(() => null);
      const persisted = (await navigator.storage?.persisted?.().catch(() => false)) ?? false;
      if (est) setStorage({ usage: est.usage ?? 0, quota: est.quota ?? 0, persisted });
    })();
  }, []);

  const clockChanged = current !== null && current.mhz !== settings.mhz;

  return (
    <div class="settings">
      <section aria-labelledby="s-now">
        <h3 id="s-now">Now playing</h3>
        {current ? (
          <>
            <p>
              <strong>{current.name}</strong> {current.version} at {current.mhz} MHz
            </p>
            {stats && (
              <dl class="stats">
                <div><dt>Speed</dt><dd>{Math.round(stats.speed * 100)}%</dd></div>
                <div><dt>Audio thread</dt><dd>{Math.round(stats.load * 100)}% busy</dd></div>
                <div><dt>Compiled blocks</dt><dd>{stats.jitRegions}</dd></div>
              </dl>
            )}
            {stats && perf && <PerfDetails app={app} stats={stats} log={perf} />}
            {stats && stats.load > LOAD_LIMIT && (
              <p class="note warn">This device is struggling to keep up. A lower clock, or a larger audio buffer below, can help.</p>
            )}
            <div class="row">
              <button type="button" class="button ghost" onClick={() => void app.restart()}>Restart firmware</button>
              <button type="button" class="button ghost" onClick={() => app.screenshot()}>Save screenshot</button>
            </div>
          </>
        ) : (
          <p class="hint">Nothing is playing. Pick a firmware in the library.</p>
        )}
      </section>

      <section aria-labelledby="s-saves">
        <h3 id="s-saves">Saved work</h3>
        {current ? (
          <>
            <p class="hint">
              Patterns, patches and settings that {current.name} saves are kept on this device automatically
              ({savedAt ? `last saved ${ago(savedAt)}` : "nothing saved yet"}). Back them up to keep a copy, or to move them to another device,
              fm1-emu or its DAW plugin.
            </p>
            <label class="check">
              <input type="checkbox" checked={withFirmware} onChange={(e) => setWithFirmware(e.currentTarget.checked)} />
              Include the firmware in the backup
            </label>
          </>
        ) : (
          <p class="hint">Restore a .fm1save backup from Vaver or fm1-emu. One that includes its firmware needs nothing else.</p>
        )}
        <div class="row">
          {current && <button type="button" class="button" onClick={() => void app.exportBackup(withFirmware)}>Export backup</button>}
          <button type="button" class={`button${current ? " ghost" : ""}`} onClick={() => backup.current?.click()}>Import backup</button>
          <input
            ref={backup}
            type="file"
            class="visually-hidden"
            tabIndex={-1}
            aria-hidden="true"
            onChange={(e) => {
              const f = e.currentTarget.files?.[0];
              e.currentTarget.value = "";
              if (f) void app.importBackup(f);
            }}
          />
        </div>
        {current && (
          <div class="row">
            {confirmErase ? (
              <>
                <span>Erase everything {current.name} saved?</span>
                <button type="button" class="button danger" onClick={() => { setConfirmErase(false); void app.eraseSave(); }}>Erase</button>
                <button type="button" class="button ghost" onClick={() => setConfirmErase(false)}>Cancel</button>
              </>
            ) : (
              <button type="button" class="button ghost danger-text" onClick={() => setConfirmErase(true)}>Erase saved work…</button>
            )}
          </div>
        )}
      </section>

      <section aria-labelledby="s-sound">
        <h3 id="s-sound">Sound</h3>
        <div class="field">
          <label for="clock">Emulated clock</label>
          <select id="clock" value={settings.mhz} onChange={(e) => app.updateSettings({ mhz: Number(e.currentTarget.value) })}>
            {CLOCKS.map((c) => (
              <option key={c} value={c}>{c} MHz{c === 240 ? " (as the FM-1)" : ""}</option>
            ))}
          </select>
        </div>
        <p class="hint">
          Lower clocks use less battery; a firmware that needs more runs at what it needs.
          {clockChanged && ` ${current.name} runs at ${current.mhz} MHz; restart it after changing the clock.`}
        </p>
        <div class="field">
          <label for="latency">Audio buffer</label>
          <select id="latency" value={settings.latency} onChange={(e) => app.updateSettings({ latency: e.currentTarget.value as Latency })}>
            <option value="interactive">Small (quickest response)</option>
            <option value="balanced">Medium</option>
            <option value="playback">Large (fewest dropouts)</option>
          </select>
        </div>
        <p class="hint">A new buffer size applies when Vaver next opens.</p>
      </section>

      <BankSettings app={app} />

      <MidiSettings app={app} />

      <section aria-labelledby="s-display">
        <h3 id="s-display">Display</h3>
        <label class="check">
          <input type="checkbox" checked={settings.keyHints} onChange={(e) => app.updateSettings({ keyHints: e.currentTarget.checked })} />
          Show computer keyboard letters on the keys
        </label>
      </section>

      <section aria-labelledby="s-storage">
        <h3 id="s-storage">Storage</h3>
        {storage && (
          <p class="hint">
            Using {formatSize(storage.usage)}{storage.quota ? ` of ${formatSize(storage.quota)}` : ""}.{" "}
            {storage.persisted
              ? "The browser will keep Vaver's data."
              : "Browsers can clear data of sites not installed to the home screen; install Vaver, or export backups."}
          </p>
        )}
        {storage && !storage.persisted && (
          <button
            type="button"
            class="button ghost"
            onClick={async () => {
              const ok = await app.persistStorage();
              setStorage({ ...storage, persisted: ok });
              app.toast(ok ? "The browser will keep Vaver's data." : "The browser did not agree. Installing Vaver usually helps.");
            }}
          >
            Ask to keep data
          </button>
        )}
      </section>

      <section aria-labelledby="s-keys">
        <h3 id="s-keys">Keyboard shortcuts</h3>
        <dl class="shortcuts">
          {KEYBOARD_HELP.map(([k, v]) => (
            <div key={k}><dt><kbd>{k}</kbd></dt><dd>{v}</dd></div>
          ))}
        </dl>
      </section>

      <section aria-labelledby="s-about">
        <h3 id="s-about">About</h3>
        <p>
          Vaver plays firmware for the M-VAVE FM-1 on any device, offline. Its emulator core is{" "}
          <a href="https://github.com/joakimeriksson/fm1-emu" target="_blank" rel="noopener">fm1-emu</a> by Joakim Eriksson
          (MIT), which emulates the FM-1's processor, so firmware runs unchanged.
        </p>
        <p class="hint">
          Firmwares belong to their authors and keep their own licences. Vaver is a fan project, not affiliated with
          M-VAVE; M-VAVE and FM-1 are trademarks of their owners.
        </p>
        <p class="hint build">
          Build {__BUILD_LABEL__} · <code>{__BUILD_SHA__.slice(0, 7)}</code> ·{" "}
          <a href="https://github.com/agallant/vaver" target="_blank" rel="noopener">Source</a>
        </p>
      </section>
    </div>
  );
}

function MidiSettings({ app }: { app: Controller }) {
  const settings = useStore(app.store, (s) => s.settings);
  const [ports, setPorts] = useState(() => app.midi.ports);
  const [active, setActive] = useState(false);
  useEffect(() => {
    const off = app.midi.onChange(() => setPorts(app.midi.ports));
    // A device may have come or gone between the first render and this subscription.
    setPorts(app.midi.ports);
    return off;
  }, [app]);
  // The activity light: lit while messages arrive.
  useEffect(() => {
    const timer = setInterval(() => setActive(performance.now() - app.midi.lastMessageAt < 300), 150);
    return () => clearInterval(timer);
  }, [app]);

  if (!app.midi.supported) {
    return (
      <section aria-labelledby="s-midi">
        <h3 id="s-midi">MIDI</h3>
        <p class="hint">This browser has no Web MIDI, so MIDI keyboards cannot play Vaver here. Chrome, Edge and Firefox have it; Safari does not.</p>
      </section>
    );
  }
  const known = settings.midiInput === "" || settings.midiInput === "all" || ports.some((p) => p.id === settings.midiInput);
  return (
    <section aria-labelledby="s-midi">
      <h3 id="s-midi">
        MIDI <span class={`midi-light${active ? " on" : ""}`} aria-hidden="true" />
      </h3>
      <div class="field">
        <label for="midi-input">MIDI input</label>
        <select id="midi-input" value={settings.midiInput} onChange={(e) => app.updateSettings({ midiInput: e.currentTarget.value })}>
          <option value="">None</option>
          <option value="all">All inputs</option>
          {ports.map((p) => (
            <option key={p.id} value={p.id}>{p.name}</option>
          ))}
          {!known && <option value={settings.midiInput}>Last used (not connected)</option>}
        </select>
      </div>
      <div class="field">
        <label for="midi-channel">Send on channel</label>
        <select id="midi-channel" value={settings.midiChannel} onChange={(e) => app.updateSettings({ midiChannel: Number(e.currentTarget.value) })}>
          <option value={0}>As played</option>
          {Array.from({ length: 16 }, (_, i) => (
            <option key={i + 1} value={i + 1}>{i + 1}</option>
          ))}
        </select>
      </div>
      <p class="hint">
        MIDI goes into the FM-1's MIDI IN, so each firmware reads it its own way; its manual says which channels it listens
        on. M-VAVE's own firmware listens on channel 2.
      </p>
      {settings.midiInput && !app.midi.granted && (
        <button type="button" class="button ghost" onClick={() => void app.connectMidi(true)}>Connect MIDI</button>
      )}
    </section>
  );
}

function BankSettings({ app }: { app: Controller }) {
  const banks = useStore(app.store, (s) => s.banks);
  const bankId = useStore(app.store, (s) => s.bankId);
  const current = useStore(app.store, (s) => s.current);
  const [open, setOpen] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  // Only M-VAVE's own firmware is known to keep DX7 voices in the package's patch area; in
  // another firmware the same flash may hold its own saved work.
  const stock = current !== null && /^catalog:mvave/.test(current.id);
  const input = useRef<HTMLInputElement>(null);
  return (
    <section aria-labelledby="s-banks">
      <h3 id="s-banks">DX7 banks</h3>
      <p class="hint">
        Firmwares with DX7-style voices (M-VAVE's own) can load a 32-voice bank from a .syx file into their patch
        memory, in place of the voices there. It stays in the firmware's saved data until you load another. Banks you
        add stay in this library.
      </p>
      {banks.length > 0 && (
        <ul class="banks">
          {banks.map((b) => (
            <li key={b.id} class={b.id === bankId ? "current" : ""}>
              <div class="bank-row">
                <button type="button" class="link-button bank-name" aria-expanded={open === b.id} onClick={() => setOpen(open === b.id ? null : b.id)}>
                  {b.name}
                </button>
                {current && (
                  <button
                    type="button"
                    class={b.id === bankId ? "button ghost" : "button"}
                    aria-label={`${b.id === bankId ? "Load again" : "Load"} ${b.name} into ${current.name}`}
                    onClick={() => setConfirm(b.id)}
                  >
                    {b.id === bankId ? "Load again" : "Load"}
                  </button>
                )}
                <button type="button" class="icon-button" aria-label={`Download ${b.name}`} onClick={() => app.exportBank(b)}>
                  <Icon name="download" size={18} />
                </button>
                <button type="button" class="icon-button" aria-label={`Remove ${b.name}`} onClick={() => void app.removeBank(b.id)}>
                  <Icon name="trash" size={18} />
                </button>
              </div>
              {confirm === b.id && current && (
                <div class="note warn bank-confirm" role="alert">
                  <p>
                    {stock
                      ? `Loading “${b.name}” restarts ${current.name} with these 32 voices in place of the ones in its patch memory, changes you saved to them included.`
                      : `Only M-VAVE's own firmware is known to use DX7 banks. Loading one into ${current.name} writes its patch area and may overwrite what it has saved. Export a backup first.`}
                  </p>
                  <div class="row">
                    <button type="button" class={stock ? "button" : "button danger"} onClick={() => { setConfirm(null); void app.useBank(b.id); }}>
                      {stock ? "Load" : "Load anyway"}
                    </button>
                    <button type="button" class="button ghost" onClick={() => setConfirm(null)}>Cancel</button>
                  </div>
                </div>
              )}
              {open === b.id && (
                <ol class="voices">
                  {b.names.map((n, i) => <li key={i}>{n}</li>)}
                </ol>
              )}
            </li>
          ))}
        </ul>
      )}
      <div class="row">
        <button type="button" class="button ghost" onClick={() => input.current?.click()}>Add a .syx bank</button>
        <input
          ref={input}
          type="file"
          class="visually-hidden"
          tabIndex={-1}
          aria-hidden="true"
          onChange={(e) => {
            const f = e.currentTarget.files?.[0];
            e.currentTarget.value = "";
            if (f) void app.addBank(f);
          }}
        />
      </div>
    </section>
  );
}
