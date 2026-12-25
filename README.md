# Vaver

Vaver plays firmware for the **M-VAVE FM-1** on phones, tablets and computers. It emulates the
FM-1 itself, so the community's firmwares run unchanged: drum machines, grooveboxes, FM and
analog-style synths, generative ambient engines, trackers. Pick one from the catalog, which
follows the [FM-1 Firmware Hub](https://thefirmwarehub.com/), or open a `.fwsc` file of your own.
Everything works offline once loaded.

**Open it: <https://agallant.github.io/vaver/>**

Vaver is a fan project. It is not affiliated with M-VAVE or with the firmwares' authors; M-VAVE
and FM-1 are trademarks of their owners.

## Using it

- **Pick a firmware**: the library button (top right) opens the catalog. Play downloads a
  firmware and starts it; the download button keeps it on the device for offline use without
  starting it. **Open a .fwsc file** plays a package from your device (a build of your own, or one
  downloaded from an author's site), and **From a link** takes any `https://` link to a package.
  On a computer you can also drop a file onto the window.
- **Browsing the catalog**: sort it by **Popular** (GitHub stars), **Recently updated** (latest
  release, or latest push without one), **Newest** or **A–Z**, and narrow it to firmware tested here or new on the Hub. The
  stats come from a daily workflow (`.github/workflows/catalog-stats.yaml`) that publishes them on
  the `catalog-stats` branch; the app keeps the last copy for offline use, and without one it offers
  the catalog's own order and A–Z.
- **Donkey**, Vaver's own firmware (a wavetable synth), is first in the library and ships with
  the app. "Install on your FM-1" opens its release, with the package to install on the real
  thing ([its README](firmware/donkey/README.md)).
- **Developing a firmware**: in Chrome or Edge on a computer, **Watch a build** (in the
  library) plays a `.fwsc` from disk and plays it again each time your build writes a new one.
  The build keeps one library entry ("Your build"), and each new build starts from the last one's
  saved work, so you can keep testing where you were. A new file is taken once it has stopped
  changing for a second. The format doesn't say how long a whole file is, so have your build
  write the file in one go (write it elsewhere, then move it into place) so a half-written one is
  never seen.
- **Performance**: Settings → Now playing → **Performance details** shows the audio thread's
  load over the last minute, the lowest speed, dropouts (audio blocks the firmware left
  unfilled), how many seconds it fell behind, emulated time and what the compiler did. **Copy
  report** puts it all, with the firmware, clock, Vaver build and browser, on the clipboard for a
  bug report.
- **Screenshots**: Settings → Now playing → **Save screenshot** saves the firmware's screen as a
  720 × 720 PNG with sharp pixels, named after the firmware and the time. On a phone or tablet
  it opens the share sheet.
- **From other apps**: installed on Android, Vaver is in the Share menu. Share a `.fwsc`, a
  `.syx` bank or a link to a package from your files, browser or chat app. Installed from Chrome
  or Edge on a computer, Vaver opens `.fwsc` and `.syx` files (Open with). A firmware joins the
  library and waits for a tap to play, so sound never starts by surprise; a bank joins the bank
  library. iPhone and iPad don't offer either, so use **Open a .fwsc file** there.
- **The panel** is laid out as on the FM-1: MASTER, SELECT, PRESETS and ALGORITHM, KNOB1–4, the
  fourteen buttons and the 27 keys. Drag knobs up or down (or scroll), play chords with several
  fingers, and glide across the keys.
- **Hold** (top bar) latches buttons and keys until you tap them again, for the FM-1's button
  combinations (SEL + another button) with one finger. On a computer, Shift + click does the same.
- **Computer keyboard**: A W S E D F T G Y H U J K O L P ; ' play from C4, Z / X are OCT− / OCT+,
  1–0 the function buttons, Space PLAY, Shift + Space REC, ↑ / ↓ SELECT, ← / → ALGORITHM and
  [ / ] PRESETS. Settings lists them all.
- **MIDI**: in browsers with Web MIDI (Chrome, Edge, Firefox; not Safari), pick an input in
  Settings → MIDI and play the firmware from a MIDI keyboard or controller. MIDI goes into the
  FM-1's MIDI IN jack, so each firmware reads it as on the instrument.
- **Recording**: the record button (top bar) records what plays, across firmware changes, up to
  ten minutes. Stopping saves a 16-bit stereo WAV file for a DAW; on phones you can share it
  straight to another app.
- **DX7 banks**: Settings → DX7 banks keeps a library of 32-voice `.syx` banks. **Load** puts one
  into the current firmware's patch memory (M-VAVE's own firmware has one), where it stays, with
  any changes the firmware saves, until another is loaded.
- **Saved work**: whatever a firmware saves (patterns, patches, settings) is kept on the device,
  separately for each firmware. Settings → Saved work exports it as a `.fm1save` backup, in the
  same format as fm1-emu's page and DAW plugin, and imports one back.
- **Sound** starts with your first tap (browsers allow sound only after a user action). On an
  iPhone it plays with the silent switch on.

### Install it

- **iPhone / iPad (Safari)**: Share → Add to Home Screen.
- **Android (Chrome)**: menu → Install app (or Add to Home screen).
- **Desktop (Chrome, Edge)**: the install icon in the address bar.

Installed, Vaver opens full screen and offline, and the browser is far less likely to clear the
firmware and saves it keeps (Safari can clear data of sites that are not on the home screen).
New versions download in the background and apply at the next launch, or straight away if
nothing is playing.

## Developing

You need Node 24 (see `.nvmrc`).

```sh
npm install
npm run dev          # http://localhost:5173
npm run typecheck
npm run lint
npm test
npm run build        # dist/; BASE_PATH=/vaver/ for the GitHub Pages path
```

Pull requests get a preview build with a link and QR code; the PR and deploy pipeline is described
in [.github/setup/README.md](.github/setup/README.md).

### Stack

- **TypeScript**, **Vite** and **Preact**: a small, fast UI without a heavier framework. The
  panel's LEDs and screen are drawn straight to the DOM and a canvas, outside Preact, about 30
  times a second.
- **The emulator core** is [fm1-emu](https://github.com/joakimeriksson/fm1-emu)'s WebAssembly
  build (MIT), which emulates the FM-1's processor and peripherals and compiles hot code to
  WebAssembly. It runs in an AudioWorklet: rendering audio advances the emulated clock, so the
  audio device paces the emulation. The `.wasm` is committed (`src/engine/core/`) with the
  commit it was built from; `scripts/build-core.sh` rebuilds it (needs Rust).
- **vite-plugin-pwa** (Workbox) precaches the app, including the core and the firmware catalog,
  for offline use. Firmware packages and saves live in IndexedDB.
- **Vitest** for unit tests, **ESLint** with typescript-eslint for linting.

### Layout

| Path | What |
| --- | --- |
| `src/engine/` | The AudioWorklet (`worklet.ts`), its messages, and the page's side of it (`engine.ts`) |
| `src/engine/core/` | The emulator core and its provenance |
| `src/firmware/` | The catalog (bundled snapshot + the Hub's live list), downloads, package checks |
| `src/storage/` | IndexedDB, flash sectors, `.fm1save` backups |
| `src/input/` | The computer keyboard |
| `src/app/` | The UI and the controller that ties it together |
| `public/catalog.json` | The catalog snapshot (`scripts/catalog.mjs` refreshes it) |
| `scripts/` | Rebuilding the core, the catalog and the icons |
| `firmware/donkey/` | Donkey, Vaver's own FM-1 firmware: a wavetable synth ([its README](firmware/donkey/README.md)) |

## Roadmap

Each step lands without getting in the way of just picking a firmware and playing.

1. **Firmware development**: input scripts for repeatable tests.
2. **More sources**: other firmware hubs and catalogs.

## Credits and licences

Vaver is under the BSD 3-Clause licence (`LICENSE`), except where noted. The emulator core and the
parts of Vaver adapted from fm1-emu (`src/engine/worklet.ts`, `src/firmware/fwsc.ts`,
`src/firmware/fetch.ts`) are fm1-emu's, MIT, Copyright (c) 2026 Joakim Eriksson
(`src/engine/core/LICENSE`). The catalog snapshot comes from fm1-emu's list of the firmwares it
runs, which follows the FM-1 Firmware Hub. The Donkey firmware (`firmware/donkey/`) is BSD-3-Clause and builds on fm1-base and felucca-bsp
(MPL-2.0), a git submodule. Each firmware belongs to its author and keeps its own
licence; the catalog links to each one's source.

Thanks to the FM-1 community's reverse engineering, the FM-1 Firmware Hub, every firmware author,
and [fm1-mobile-emu](https://github.com/hb3p8/fm1-mobile-emu) for showing how good the FM-1 can
feel on a phone.
