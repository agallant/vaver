# The emulator core

`fm1_web.wasm` is [fm1-emu](https://github.com/joakimeriksson/fm1-emu)'s `fm1-web` crate, built for
the browser: an emulation of the FM-1's JieLi AC791N (two pi32v2 cores, timers, flash, screen,
key matrix, encoders, audio and MIDI UART) with a JIT that compiles hot code to WebAssembly.
It runs firmware packages (`.fwsc`) unchanged.

- Source: fm1-emu at the commit in `COMMIT`
- Licence: MIT, Copyright (c) 2026 Joakim Eriksson (`LICENSE`)
- Rebuild: `scripts/build-core.sh [<commit>]` (needs Rust and the `wasm32-unknown-unknown` target)

`../worklet.ts` and `../../firmware/fwsc.ts` adapt parts of fm1-emu's `web/worklet.js` and
`web/fwsc.js`, under the same licence.
