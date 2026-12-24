// The emulator on the audio thread. Each 128-frame render quantum runs the emulated FM-1 until
// its audio DMA has produced those frames, so the audio device paces the emulation. About 30
// times a second the page gets the screen and LEDs; keys, knobs and MIDI come back as messages.
//
// Adapted from fm1-emu's web/worklet.js (MIT, Copyright (c) 2026 Joakim Eriksson):
// https://github.com/joakimeriksson/fm1-emu
import type { FromWorklet, JitStats, SyxResult, ToWorklet } from "./protocol";

// The AudioWorklet global scope, which TypeScript's DOM library does not describe.
declare const sampleRate: number;
declare function registerProcessor(name: string, ctor: new () => AudioWorkletProcessorBase): void;
declare class AudioWorkletProcessorBase {
  readonly port: MessagePort;
}
const Processor = (globalThis as unknown as { AudioWorkletProcessor: typeof AudioWorkletProcessorBase })
  .AudioWorkletProcessor;

interface CoreExports {
  memory: WebAssembly.Memory;
  __indirect_function_table: WebAssembly.Table;
  fm1_alloc(len: number): number;
  fm1_boot_fwsc(ptr: number, len: number, syx: number, syxLen: number, mhz: number): number;
  fm1_flash_restore(ptr: number, len: number): number;
  fm1_load_syx(ptr: number, len: number): number;
  fm1_jit(on: number, perRender: number): void;
  fm1_ahead?(frames: number): void;
  fm1_render(frames: number, maxInsns: number): number;
  fm1_out_l(): number;
  fm1_out_r(): number;
  fm1_lcd(): number;
  fm1_lcd_revision(): number;
  fm1_leds(): number;
  fm1_key(id: number, down: number): void;
  fm1_enc(enc: number, clicks: number): void;
  fm1_pot(value: number): void;
  fm1_midi(byte: number): void;
  fm1_ms(): number;
  fm1_starved?(): number;
  fm1_halted(): number;
  fm1_flash(): number;
  fm1_flash_base(): number;
  fm1_flash_len(): number;
  fm1_flash_revision(): number;
  fm1_flash_busy(): number;
}

const now: () => number = globalThis.performance?.now
  ? () => globalThis.performance.now()
  : () => Date.now();

/** The JIT's host side: compile a hot block's module and install its `run` in the table. */
function jitImports(exports: () => CoreExports, stats: JitStats) {
  let next: number | undefined;
  return {
    fm1_jit_compile(ptr: number, len: number, hRead: number, hWrite: number, hOp: number): number {
      const start = now();
      try {
        const x = exports();
        const bytes = new Uint8Array(x.memory.buffer, ptr, len).slice();
        const table = x.__indirect_function_table;
        // The helpers as function imports (importing the table itself would copy it).
        const env = { memory: x.memory, h_read: table.get(hRead), h_write: table.get(hWrite), h_op: table.get(hOp) };
        const run = new WebAssembly.Instance(new WebAssembly.Module(bytes), { env }).exports.run;
        if (next === undefined || next >= table.length) {
          next = table.length;
          table.grow(256);
        }
        const slot = next++;
        table.set(slot, run);
        stats.regions++;
        stats.bytes += len;
        return slot;
      } catch (e) {
        stats.failed++;
        stats.error = String(e);
        return 0;
      } finally {
        stats.compileMs += now() - start;
      }
    },
  };
}

/** Run up to a whole DMA half buffer ahead of the audio device. */
const AHEAD_FRAMES = 1024;
/** Flash is "quiet" (safe to snapshot) once unchanged this long. */
const QUIET_MS = 250;
/** Give up on a requested snapshot of a firmware that never stops writing. */
const SNAPSHOT_GIVE_UP_MS = 1500;

/** Recorded frames sent to the page at a time (a quarter second at 44.1 kHz). */
const RECORD_CHUNK = 11025;

const toPcm = (v: number): number => (v >= 1 ? 32767 : v <= -1 ? -32768 : Math.round(v * 32767));

interface SnapshotRequest {
  request?: number;
  pause?: boolean;
  started: number;
}

class Fm1Processor extends Processor {
  private module: WebAssembly.Module | null = null;
  private x: CoreExports | null = null;
  private seq = 0;
  private bootToken = 0;
  /** The seq of the boot in progress, if any. */
  private bootingSeq: number | null = null;
  private paused = false;
  private mhz = 100;
  private budget = 0;
  private playing = false;
  private jit: JitStats = { regions: 0, failed: 0, error: "", bytes: 0, compileMs: 0 };
  private views: { l: Float32Array; r: Float32Array } | null = null;
  private lcdRevision = -1;
  private reportFrames = 0;
  private busy = 0;
  private lastMs = 0;
  private lastStarved = 0;
  private snapshots: SnapshotRequest[] = [];
  private flashRevision = 0;
  private observedRevision = 0;
  private flashChangedAt = 0;
  private lastSnapshot = 0;
  /**
   * The firmware the last boot replaced, kept (paused, as the switch left it) until the page
   * commits that boot, so that giving the boot up late can go back to it.
   */
  private previous: {
    x: CoreExports; seq: number; mhz: number; jit: JitStats; budget: number; playing: boolean;
    paused: boolean; flashRevision: number; observedRevision: number; lastMs: number; lastStarved: number;
  } | null = null;
  /** While recording: interleaved 16-bit frames, sent on when a quarter second is full. */
  private recording: Int16Array | null = null;
  private recorded = 0;
  private recordId = 0;

  constructor() {
    super();
    this.port.onmessage = (e: MessageEvent<ToWorklet>) => this.receive(e.data);
  }

  private post(message: FromWorklet, transfer: Transferable[] = []): void {
    this.port.postMessage(message, transfer);
  }

  private receive(m: ToWorklet): void {
    if (m.type === "boot") {
      // The running firmware (if any) keeps running until the new one has booted: a boot that
      // fails leaves it in place, and the page goes back to it.
      const token = ++this.bootToken;
      this.bootingSeq = m.seq;
      this.boot(m, token).catch((err: unknown) => {
        if (token !== this.bootToken) return;
        // The page shows the firmware still running again: send its whole display.
        this.lcdRevision = -1;
        this.post({ type: "error", seq: m.seq, message: String(err instanceof Error ? err.message : err) });
      });
      return;
    }
    if (m.type === "cancel") {
      // A boot finishes in one step once its module is instantiated, so one still in progress
      // has not touched the running firmware: dropping it keeps that firmware as it is.
      if (this.bootingSeq === m.seq) {
        ++this.bootToken;
        this.bootingSeq = null;
        this.post({ type: "cancelled", seq: m.seq, restored: this.x ? this.seq : null });
      } else if (this.seq === m.seq && (this.x || this.previous)) {
        // Finished, not yet committed: go back to the firmware it replaced, as it was (also if
        // the boot given up has crashed since).
        this.goBack();
      } else {
        // Already gone (it failed, or was replaced): what runs stays, and the page hears so.
        this.post({ type: "cancelled", seq: m.seq, restored: this.x ? this.seq : null });
      }
      return;
    }
    if (m.type === "commit") {
      if (this.seq === m.seq) this.previous = null;
      return;
    }
    if (m.type === "record") {
      if (m.on) {
        this.flushRecording();
        this.recording = new Int16Array(RECORD_CHUNK * 2);
        this.recorded = 0;
        this.recordId = m.id;
      } else if (m.id === this.recordId) {
        this.flushRecording();
        this.recording = null;
        this.post({ type: "audio", id: m.id, pcm: new Int16Array(0), last: true });
      }
      return;
    }
    if (m.type === "stop") {
      ++this.bootToken;
      this.bootingSeq = null;
      this.previous = null;
      this.x = null;
      this.dropSnapshots();
      return;
    }
    const x = this.x;
    if (!x) {
      if (m.type === "snapshot") this.post({ type: "snapshot", seq: m.seq, request: m.request, unavailable: true });
      return;
    }
    switch (m.type) {
      case "key": x.fm1_key(m.id, m.down ? 1 : 0); break;
      case "enc": x.fm1_enc(m.enc, m.clicks); break;
      case "pot": x.fm1_pot(m.value); break;
      case "midi": for (const b of m.bytes) x.fm1_midi(b & 0xff); break;
      case "pause": this.paused = true; break;
      case "resume":
        // A pause still queued belongs to a switch that was overtaken or failed (every switch that
        // sends resume has settled its own): answer it and drop it, so it cannot pause again.
        this.paused = false;
        this.lcdRevision = -1;
        for (const req of this.snapshots.filter((r) => r.pause)) {
          if (req.request !== undefined) this.post({ type: "snapshot", seq: this.seq, request: req.request, unavailable: true });
        }
        this.snapshots = this.snapshots.filter((r) => !r.pause);
        break;
      case "snapshot":
        if (m.seq !== this.seq) {
          // Asked of a firmware that is no longer running: answer, so the page does not wait.
          this.post({ type: "snapshot", seq: m.seq, request: m.request, unavailable: true, error: "The firmware changed." });
          return;
        }
        this.snapshots.push({ request: m.request, pause: m.pause, started: now() });
        this.flushSnapshots();
        break;
    }
  }

  private async boot(m: Extract<ToWorklet, { type: "boot" }>, token: number): Promise<void> {
    // The module arrives as bytes (a compiled Module does not cross into this scope everywhere),
    // and is compiled once: on a phone that takes a noticeable while.
    if (!this.module) this.module = await WebAssembly.compile(m.wasm);
    const jit: JitStats = { regions: 0, failed: 0, error: "", bytes: 0, compileMs: 0 };
    let instance: CoreExports | null = null;
    const imports = { env: jitImports(() => instance as CoreExports, jit) };
    instance = (await WebAssembly.instantiate(this.module, imports)).exports as unknown as CoreExports;
    if (token !== this.bootToken) return;
    this.bootingSeq = null;
    const x = instance;
    x.fm1_jit(m.jit ? 1 : 0, 16);
    x.fm1_ahead?.(AHEAD_FRAMES);
    const copy = (buf: ArrayBuffer): number => {
      const p = x.fm1_alloc(buf.byteLength);
      new Uint8Array(x.memory.buffer, p, buf.byteLength).set(new Uint8Array(buf));
      return p;
    };
    if (x.fm1_boot_fwsc(copy(m.package), m.package.byteLength, 0, 0, m.mhz) !== 0) {
      throw new Error("This file is not an FM-1 firmware package (.fwsc).");
    }
    if (m.sectors?.byteLength && x.fm1_flash_restore(copy(m.sectors), m.sectors.byteLength) !== 0) {
      throw new Error("The saved data for this firmware could not be restored.");
    }
    let syx: SyxResult = "none";
    if (m.syx?.byteLength) {
      // 0 loaded, 1 not a bank it can use, 2 this firmware has no DX7 patch memory.
      const result = x.fm1_load_syx(copy(m.syx), m.syx.byteLength);
      if (result === 1) throw new Error("This firmware cannot load that DX7 bank.");
      syx = result === 2 ? "unsupported" : "loaded";
    }
    this.previous = this.x ? {
      x: this.x, seq: this.seq, mhz: this.mhz, jit: this.jit, budget: this.budget, playing: this.playing,
      paused: this.paused, flashRevision: this.flashRevision, observedRevision: this.observedRevision,
      lastMs: this.lastMs, lastStarved: this.lastStarved,
    } : null;
    this.x = x;
    this.seq = m.seq;
    this.mhz = m.mhz;
    this.jit = jit;
    // While booting, a quantum may run 20 ms of emulated time (there is no audio to keep yet).
    this.budget = m.mhz * 1e6 * 0.02;
    this.playing = false;
    this.paused = false;
    this.views = null;
    this.lcdRevision = -1;
    this.reportFrames = 0;
    this.busy = 0;
    this.lastMs = 0;
    this.lastStarved = 0;
    this.dropSnapshots();
    this.flashRevision = this.observedRevision = x.fm1_flash_revision();
    this.flashChangedAt = this.lastSnapshot = now();
    const len = x.fm1_flash_len();
    const base = new Uint8Array(x.memory.buffer, x.fm1_flash_base(), len).slice();
    const flash = new Uint8Array(x.memory.buffer, x.fm1_flash(), len).slice();
    this.post({ type: "booted", seq: m.seq, base, flash, syx }, [base.buffer, flash.buffer]);
  }

  /** Give up the firmware booted last for the one it replaced (or none), and say so. */
  private goBack(): void {
    const cancelled = this.seq;
    const p = this.previous;
    this.previous = null;
    this.dropSnapshots();
    if (p) {
      this.x = p.x;
      this.seq = p.seq;
      this.mhz = p.mhz;
      this.jit = p.jit;
      this.budget = p.budget;
      this.playing = p.playing;
      this.paused = p.paused;
      this.flashRevision = p.flashRevision;
      this.observedRevision = p.observedRevision;
      // Its statistics go on from where they were, not from the boot given up.
      this.lastMs = p.lastMs;
      this.lastStarved = p.lastStarved;
      this.reportFrames = 0;
      this.busy = 0;
    } else {
      this.x = null;
    }
    this.views = null;
    this.lcdRevision = -1;
    this.flashChangedAt = this.lastSnapshot = now();
    this.post({ type: "cancelled", seq: cancelled, restored: p ? p.seq : null });
  }

  private observeFlash(x: CoreExports): number {
    const revision = x.fm1_flash_revision();
    if (revision !== this.observedRevision) {
      this.observedRevision = revision;
      this.flashChangedAt = now();
      this.post({ type: "flash-changed", seq: this.seq });
    }
    return revision;
  }

  /** Answer every waiting snapshot request with "unavailable", and forget them. */
  private dropSnapshots(): void {
    for (const req of this.snapshots.splice(0)) {
      if (req.request !== undefined) this.post({ type: "snapshot", seq: this.seq, request: req.request, unavailable: true });
    }
  }

  private flushSnapshots(): void {
    const x = this.x;
    if (!x) return;
    this.observeFlash(x);
    // Paused, the firmware cannot write, and process() does not run to retry later.
    const quiet = this.paused || now() - this.flashChangedAt >= QUIET_MS || x.fm1_halted() !== 0;
    const busy = x.fm1_flash_busy() !== 0;
    const pending = this.snapshots.splice(0);
    for (const req of pending) {
      if (busy || !quiet) {
        if (req.request !== undefined && (this.paused || now() - req.started >= SNAPSHOT_GIVE_UP_MS)) {
          // A firmware that never stops writing must not block switching away: keep its last
          // stable save rather than a possibly half-written sector.
          if (req.pause) this.paused = true;
          this.post({ type: "snapshot", seq: this.seq, request: req.request, unavailable: true,
            error: req.pause ? undefined : "The firmware kept writing; try saving again." });
        } else {
          this.snapshots.push(req);
        }
        continue;
      }
      const flash = new Uint8Array(x.memory.buffer, x.fm1_flash(), x.fm1_flash_len()).slice();
      this.flashRevision = this.observedRevision = x.fm1_flash_revision();
      this.lastSnapshot = now();
      if (req.pause) this.paused = true;
      this.post({ type: "snapshot", seq: this.seq, request: req.request, flash }, [flash.buffer]);
    }
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const x = this.x;
    const out = outputs[0];
    if (!x || this.paused || !out?.[0]) return true;
    const left = out[0];
    const n = left.length;
    const t0 = now();
    let have: number;
    try {
      have = x.fm1_render(n, this.budget);
    } catch (err) {
      this.x = null;
      this.dropSnapshots();
      this.post({ type: "error", seq: this.seq, fatal: true, message: `The emulator stopped: ${String(err)}` });
      return true;
    }
    const buffer = x.memory.buffer;
    const lp = x.fm1_out_l();
    const rp = x.fm1_out_r();
    let views = this.views;
    if (!views || views.l.buffer !== buffer || views.l.length !== n || views.l.byteOffset !== lp || views.r.byteOffset !== rp) {
      views = this.views = { l: new Float32Array(buffer, lp, n), r: new Float32Array(buffer, rp, n) };
    }
    left.set(views.l);
    out[1]?.set(views.r);
    if (this.recording) this.record(views.l, views.r);
    if (have > 0 && !this.playing) {
      // Once audio plays, cap a quantum at 1.5 quanta of emulated time, so a firmware that
      // stalls does not hold the audio thread.
      this.playing = true;
      this.budget = (this.mhz * 1e6 * 1.5 * n) / sampleRate;
    }
    this.reportFrames += n;
    this.busy += now() - t0;
    if (this.reportFrames >= sampleRate / 30) this.report(x);
    return true;
  }

  private record(l: Float32Array, r: Float32Array): void {
    for (let i = 0; i < l.length; i++) {
      const buf = this.recording!;
      const o = this.recorded * 2;
      buf[o] = toPcm(l[i]!);
      buf[o + 1] = toPcm(r[i]!);
      if (++this.recorded === RECORD_CHUNK) this.flushRecording();
    }
  }

  private flushRecording(): void {
    if (!this.recording || this.recorded === 0) return;
    const pcm = this.recorded === RECORD_CHUNK ? this.recording : this.recording.slice(0, this.recorded * 2);
    this.post({ type: "audio", id: this.recordId, pcm }, [pcm.buffer]);
    this.recording = new Int16Array(RECORD_CHUNK * 2);
    this.recorded = 0;
  }

  private report(x: CoreExports): void {
    const revision = this.observeFlash(x);
    if (revision !== this.flashRevision && now() - this.lastSnapshot >= 1000 &&
        now() - this.flashChangedAt >= QUIET_MS && this.snapshots.length === 0) {
      this.snapshots.push({ started: now() });
    }
    this.flushSnapshots();
    const lcdRevision = x.fm1_lcd_revision();
    const lcd = lcdRevision !== this.lcdRevision
      ? new Uint16Array(x.memory.buffer, x.fm1_lcd(), 240 * 240).slice()
      : null;
    this.lcdRevision = lcdRevision;
    const leds = new Float32Array(x.memory.buffer, x.fm1_leds(), 41).slice();
    const ms = x.fm1_ms();
    const starved = x.fm1_starved?.() ?? 0;
    const transfer: Transferable[] = [leds.buffer];
    if (lcd) transfer.push(lcd.buffer);
    this.post({
      type: "frame", seq: this.seq, lcd, leds, ms,
      halted: x.fm1_halted() !== 0, playing: this.playing,
      busy: this.busy, emulated: ms - this.lastMs, starved: starved - this.lastStarved, at: now(),
      jit: { ...this.jit },
    }, transfer);
    this.lastMs = ms;
    this.lastStarved = starved;
    this.busy = 0;
    this.reportFrames = 0;
  }
}

registerProcessor("fm1", Fm1Processor);
