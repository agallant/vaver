// The page's side of the emulator: the AudioContext, the worklet that runs the FM-1, booting
// firmwares, input, and the frames and saves that come back.
import wasmUrl from "./core/fm1_web.wasm?url";
import workletUrl from "./worklet.ts?worker&url";
import { Recording } from "./recorder";
import { FrameMeter } from "./perf";
import { changedSectors, packSectors, type Sector } from "../storage/flash";
import { LED_COUNT, POT_REST, type SyxResult, type FrameMessage, type FromWorklet, type ToWorklet } from "./protocol";

export interface BootRequest {
  hash: string;
  name: string;
  bytes: Uint8Array;
  sectors: Sector[];
  mhz: number;
  syx?: Uint8Array | null;
}

export interface EngineStats {
  /** Which run of a firmware these are from: a new boot is a new run, one restored after a failed switch is not. */
  run: number;
  /** The wall-clock milliseconds these figures cover (about a second). */
  interval: number;
  /** When it ended, on the audio thread's clock (ms). */
  at: number;
  /** Emulated time per wall-clock time, over the last second (1 = real time). */
  speed: number;
  /** Share of the audio thread's time spent emulating (above ~0.9 the sound breaks up). */
  load: number;
  /** Audio blocks left unfilled in the last second. */
  starved: number;
  jitRegions: number;
  /** Code regions the compiler gave up on (they run interpreted), and its last error. */
  jitFailed: number;
  jitError: string;
  /** Compiled code size, and time spent compiling, since the firmware started. */
  jitBytes: number;
  jitCompileMs: number;
  /** Emulated milliseconds since the firmware started. */
  uptimeMs: number;
  halted: boolean;
  playing: boolean;
}

export type EngineState = "idle" | "starting" | "booting" | "running" | "error";

export interface EngineEvents {
  state(state: EngineState, detail?: string): void;
  /** The firmware wrote flash: these sectors differ from its fresh package. */
  saved(hash: string, sectors: Sector[]): void;
  /** A boot failed and the firmware the worklet still runs is the running one again. */
  restored(): void;
  stats(stats: EngineStats): void;
  /** A recording has to end by itself: it reached its length limit, or the audio thread died. */
  recordingEnds(reason: "full" | "failed"): void;
}

/** How long stopRecording() waits for the audio thread's last chunk. */
const RECORD_STOP_WAIT_MS = 2000;

type FrameListener = (frame: FrameMessage) => void;

/** A boot that was stopped, or replaced by another, before it finished. */
export class BootCancelled extends Error {
  constructor() {
    super("The firmware was switched before it started.");
    this.name = "BootCancelled";
  }
}

interface Snapshot {
  flash: Uint8Array | null;
  error?: string;
}

/** How long a hidden page keeps running to finish its last save before sound stops. */
const HIDE_SAVE_MS = 2000;

interface Session {
  seq: number;
  hash: string;
  name: string;
  mhz: number;
  base: Uint8Array | null;
}

interface AudioSessionNavigator {
  audioSession?: { type: string };
}

export class Engine {
  private ctx: AudioContext | null = null;
  private node: AudioWorkletNode | null = null;
  private nodeSetup: Promise<void> | null = null;
  private wasm: Promise<ArrayBuffer> | null = null;
  private seq = 0;
  private session: Session | null = null;
  /** The session the worklet has booted and runs: what a failed boot goes back to. */
  private confirmed: Session | null = null;
  /**
   * Boots sent to the worklet that it has neither confirmed nor failed, by seq: one that a newer
   * boot overtook can still finish before the worklet sees the newer one, and then it runs.
   */
  private sent = new Map<number, Session>();
  /** The audio buffer setting the sound runs with (a changed setting applies at the next visit). */
  latency: string | null = null;
  /** The firmware's screen as last drawn (RGB565), with the boot that drew it. */
  private drawn: { seq: number; lcd: Uint16Array } | null = null;
  private frameListeners = new Set<FrameListener>();

  /**
   * The screen of this engine's current session, for screenshots: null while its boot has drawn
   * nothing yet. (The worklet sends the whole screen with the first frame of every boot, and again
   * when it goes back to the one before.) The session changes only once a boot is under way, so
   * callers naming a firmware also check that it is the one running.
   */
  get screen(): Uint16Array | null {
    return this.drawn && this.drawn.seq === this.session?.seq ? this.drawn.lcd : null;
  }
  private releaseListeners = new Set<() => void>();
  private down = new Uint8Array(LED_COUNT);
  private requests = new Map<number, (snapshot: Snapshot) => void>();
  private nextRequest = 1;
  private bootWaiters = new Map<number, { resolve: (syx: SyxResult) => void; reject: (e: Error) => void }>();
  /** Bumped by every boot and stop, so a boot that was overtaken knows to give up. */
  private generation = 0;
  /** Ends the wait of a boot still loading the core or unlocking sound, when it is overtaken. */
  private cancelStart: (() => void) | null = null;
  /** Boots given up after they were sent: the worklet drops each, or goes back from it. */
  private cancelled = new Set<number>();
  private meter = new FrameMeter();
  private _state: EngineState = "idle";
  private recording: Recording | null = null;
  private recordingId = 0;
  private recordingDone: ((wav: Blob | null) => void) | null = null;
  private recordingWait: ReturnType<typeof setTimeout> | null = null;
  private fullNotified = false;
  pot = POT_REST;

  constructor(private readonly events: EngineEvents) {
    document.addEventListener("visibilitychange", () => this.onVisibility());
  }

  get state(): EngineState {
    return this._state;
  }

  get running(): Session | null {
    return this.session;
  }

  /** The firmware the worklet runs now: the one a failed boot of `running` falls back to. */
  get booted(): Session | null {
    return this.confirmed;
  }


  /** Whether sound has been unlocked by a user gesture. */
  get unlocked(): boolean {
    return this.ctx !== null && this.ctx.state === "running";
  }

  private setState(state: EngineState, detail?: string): void {
    this._state = state;
    this.events.state(state, detail);
  }

  /** Fetch the emulator core early, so the first boot does not wait for it. */
  preload(): void {
    this.wasm ??= fetch(wasmUrl).then((r) => {
      if (!r.ok) throw new Error(`The emulator core did not load (${r.status}).`);
      return r.arrayBuffer();
    });
    this.wasm.catch(() => { this.wasm = null; });
  }

  /**
   * Create or resume the audio output. Call from a user gesture (a tap or key press): browsers
   * start sound only then.
   */
  async unlock(): Promise<void> {
    // iOS: play through the silent switch, as an instrument app does.
    const nav = navigator as Navigator & AudioSessionNavigator;
    if (nav.audioSession) {
      try { nav.audioSession.type = "playback"; } catch { /* older Safari */ }
    }
    if (!this.ctx) {
      let latencyHint: AudioContextLatencyCategory = "interactive";
      try {
        latencyHint = (localStorage.getItem("vaver.latency") as AudioContextLatencyCategory | null) ?? "interactive";
      } catch { /* storage blocked: keep the default */ }
      this.ctx = new AudioContext({ sampleRate: 44100, latencyHint });
      this.latency = latencyHint;
    }
    const resumed = this.ctx.state === "running" ? Promise.resolve() : this.ctx.resume();
    // One setup for every caller, so two quick taps do not make two worklets.
    if (!this.nodeSetup) {
      const ctx = this.ctx;
      this.nodeSetup = (async () => {
        await ctx.audioWorklet.addModule(workletUrl);
        const node = new AudioWorkletNode(ctx, "fm1", { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
        node.port.onmessage = (e: MessageEvent<FromWorklet>) => this.receive(e.data);
        // The audio thread died: a recording in progress keeps what it already has, and the next
        // start builds a new node on the same context.
        node.onprocessorerror = () => {
          if (this.recording && !this.recordingDone) this.events.recordingEnds("failed");
          if (this.node !== node) return;
          this.node = null;
          this.nodeSetup = null;
          node.disconnect();
          this.audioThreadDied();
        };
        node.connect(ctx.destination);
        this.node = node;
      })().catch((e: unknown) => {
        this.nodeSetup = null;
        throw e;
      });
    }
    await this.nodeSetup;
    await resumed;
  }

  private send(message: ToWorklet, transfer: Transferable[] = []): void {
    this.node?.port.postMessage(message, transfer);
  }

  /**
   * Boot a firmware; says what became of the DX7 bank, if one was given. Rejects with
   * BootCancelled when stopped or replaced by another boot before it started; the engine is then
   * in the state the stop or the other boot left it in.
   */
  async boot(req: BootRequest): Promise<SyxResult> {
    const generation = ++this.generation;
    this.cancelBoots();
    this.setState("starting");
    try {
      this.preload();
      const overtaken = new Promise<never>((_, reject) => {
        this.cancelStart = () => reject(new BootCancelled());
      });
      overtaken.catch(() => {});
      const [wasm] = await Promise.race([Promise.all([this.wasm!, this.unlock()]), overtaken]);
      if (generation !== this.generation) throw new BootCancelled();
      this.cancelStart = null;
      this.releaseAll();
      const seq = ++this.seq;
      this.session = { seq, hash: req.hash, name: req.name, mhz: req.mhz, base: null };
      this.sent.set(seq, this.session);
      this.resetStats();
      this.setState("booting");
      const pkg = req.bytes.slice().buffer;
      const sectors = req.sectors.length ? packSectors(req.sectors).buffer : null;
      const syx = req.syx ? req.syx.slice().buffer : null;
      const booted = new Promise<SyxResult>((resolve, reject) => this.bootWaiters.set(seq, { resolve, reject }));
      const transfer: Transferable[] = [pkg];
      if (sectors) transfer.push(sectors);
      if (syx) transfer.push(syx);
      this.send({ type: "boot", seq, wasm: wasm.slice(0), package: pkg, sectors, syx, mhz: req.mhz, jit: true }, transfer);
      const syxResult = await booted;
      if (this.pot !== POT_REST) this.send({ type: "pot", value: this.pot });
      this.setState("running");
      return syxResult;
    } catch (error) {
      // Stopped or overtaken: whatever failed belongs to a boot nobody waits for any more.
      if (error instanceof BootCancelled || generation !== this.generation) throw new BootCancelled();
      const message = error instanceof Error ? error.message : String(error);
      // The worklet keeps running the firmware it last booted until a new one has booted (one
      // that was overtaken before it did never will), so that is what runs again.
      const replaced = this.session !== this.confirmed;
      this.session = this.confirmed;
      // With a firmware still running, the failure is the caller's to report; it goes on running.
      if (this.session) this.setState("running");
      else this.setState("error", message);
      if (replaced) {
        this.resetStats();
        this.events.restored();
      }
      throw error instanceof Error ? error : new Error(message);
    }
  }

  /** Start recording the output (it carries on across firmware changes). */
  startRecording(): void {
    if (!this.ctx || !this.node || this.recording) return;
    this.recording = new Recording(this.ctx.sampleRate);
    this.fullNotified = false;
    this.send({ type: "record", on: true, id: ++this.recordingId });
  }

  /** Stop recording; the WAV file of everything recorded, or null if nothing was. */
  stopRecording(): Promise<Blob | null> {
    if (!this.recording) return Promise.resolve(null);
    if (!this.recordingDone) {
      this.send({ type: "record", on: false, id: this.recordingId });
      // The audio thread answers at once; if it never does (it crashed), keep what arrived.
      const rec = this.recording;
      this.recordingWait = setTimeout(() => {
        if (this.recording === rec) this.finishRecording();
      }, RECORD_STOP_WAIT_MS);
    }
    return new Promise((resolve) => {
      const previous = this.recordingDone;
      this.recordingDone = (wav) => {
        previous?.(wav);
        resolve(wav);
      };
    });
  }

  private onAudio(id: number, pcm: Int16Array, last: boolean): void {
    const rec = this.recording;
    // Audio of a recording that already ended (it timed out) is not this one's.
    if (!rec || id !== this.recordingId) return;
    if (!last) {
      if (!rec.add(pcm) && !this.fullNotified) {
        this.fullNotified = true;
        this.events.recordingEnds("full");
      }
      return;
    }
    this.finishRecording();
  }

  /** End the recording with what has arrived, for whoever waits on stopRecording(). */
  private finishRecording(): void {
    const rec = this.recording;
    const done = this.recordingDone;
    if (!rec || !done) return;
    if (this.recordingWait !== null) clearTimeout(this.recordingWait);
    this.recordingWait = null;
    this.recording = null;
    this.recordingDone = null;
    done(rec.seconds > 0 ? rec.toWav() : null);
  }

  /** Stop the firmware (keeping the audio output). */
  /**
   * Cancel a boot that has not yet replaced the running firmware, which keeps running. A boot
   * that already has has to be stopped instead.
   */
  cancelStarting(): void {
    if (this.cancelStart) {
      this.generation++;
      this.cancelBoots();
      this.setState(this.session ? "running" : "idle");
      return;
    }
    // Sent, not yet booted here: the worklet drops it, or, if it has just finished it, goes back
    // to the firmware it replaced (which it keeps until this page commits the boot).
    const sent = this.session;
    if (!sent || sent === this.confirmed || !this.sent.has(sent.seq)) return;
    this.send({ type: "cancel", seq: sent.seq });
    this.sent.delete(sent.seq);
    this.cancelled.add(sent.seq);
    this.generation++;
    this.cancelBoots();
    this.session = this.confirmed;
    this.setState(this.session ? "running" : "idle");
    // The page shows what runs again at once, as after a failed boot.
    this.events.restored();
  }
  stop(): void {
    this.generation++;
    this.cancelBoots();
    this.releaseAll();
    this.send({ type: "stop" });
    this.session = null;
    this.confirmed = null;
    this.drawn = null;
    this.cancelled.clear();
    this.sent.clear();
    for (const resolve of this.requests.values()) resolve({ flash: null, error: "The firmware stopped." });
    this.requests.clear();
    this.setState("idle");
  }

  /** The worklet is gone, with whatever it ran: nothing runs, and a boot in progress fails. */
  private audioThreadDied(): void {
    const message = "The sound engine stopped. Start the firmware again.";
    this.generation++;
    this.cancelStart?.();
    this.cancelStart = null;
    for (const waiter of this.bootWaiters.values()) waiter.reject(new Error(message));
    this.bootWaiters.clear();
    this.session = null;
    this.confirmed = null;
    this.cancelled.clear();
    this.sent.clear();
    for (const resolve of this.requests.values()) resolve({ flash: null, error: message });
    this.requests.clear();
    this.setState("error", message);
  }

  private cancelBoots(): void {
    this.cancelStart?.();
    this.cancelStart = null;
    for (const waiter of this.bootWaiters.values()) waiter.reject(new BootCancelled());
    this.bootWaiters.clear();
  }

  /**
   * The firmware's flash now, once it has stopped writing (null, with the reason, if it never
   * does). With `pause`, the emulator stops after taking it, ready to switch firmware.
   */
  snapshot(pause = false): Promise<Snapshot> {
    const s = this.session;
    if (!s || !this.node) return Promise.resolve({ flash: null, error: "No firmware is playing." });
    const request = this.nextRequest++;
    return new Promise((resolve) => {
      this.requests.set(request, resolve);
      this.send({ type: "snapshot", seq: s.seq, request, pause });
    });
  }

  /**
   * Save now: the firmware's flash as it is, kept as sectors, which are also returned. Rejects
   * when no current snapshot could be taken.
   */
  async saveNow(pause = false): Promise<Sector[]> {
    const s = this.session;
    const { flash, error } = await this.snapshot(pause);
    if (!s || !flash || !s.base) throw new Error(error ?? "The firmware's memory could not be read.");
    const sectors = changedSectors(s.base, flash);
    this.events.saved(s.hash, sectors);
    return sectors;
  }

  /** Carry on after a paused snapshot that was not followed by a switch. */
  resume(): void {
    if (this.session) this.send({ type: "resume" });
  }

  key(id: number, down: boolean): void {
    if (id < 0 || id >= LED_COUNT || (this.down[id] === 1) === down) return;
    this.down[id] = down ? 1 : 0;
    this.send({ type: "key", id, down });
  }

  isDown(id: number): boolean {
    return this.down[id] === 1;
  }

  turn(enc: number, clicks: number): void {
    if (clicks) this.send({ type: "enc", enc, clicks });
  }

  setPot(value: number): void {
    this.pot = Math.max(0, Math.min(1023, Math.round(value)));
    this.send({ type: "pot", value: this.pot });
  }

  midi(bytes: number[]): void {
    this.send({ type: "midi", bytes });
  }

  /** Let go of every key and button (on hide, and when a firmware starts or stops). */
  releaseAll(): void {
    for (let id = 0; id < LED_COUNT; id++) if (this.down[id]) this.key(id, false);
    for (const l of this.releaseListeners) l();
  }

  /** Be told when the engine has let go of everything, so latched controls can show it. */
  onRelease(listener: () => void): () => void {
    this.releaseListeners.add(listener);
    return () => this.releaseListeners.delete(listener);
  }

  onFrame(listener: FrameListener): () => void {
    this.frameListeners.add(listener);
    return () => this.frameListeners.delete(listener);
  }

  private onVisibility(): void {
    if (!this.ctx) return;
    if (document.visibilityState === "hidden") {
      this.releaseAll();
      // Keep running until the last save is taken (it waits for the firmware to stop writing),
      // then stop the sound if the page is still hidden.
      const ctx = this.ctx;
      const saved = this.session ? this.saveNow().catch(() => []) : Promise.resolve();
      const deadline = new Promise((resolve) => setTimeout(resolve, HIDE_SAVE_MS));
      void Promise.race([saved, deadline]).then(() => {
        if (document.visibilityState === "hidden") void ctx.suspend();
      });
    } else if (this.session) {
      void this.ctx.resume();
    }
  }

  private receive(m: FromWorklet): void {
    const s = this.session;
    switch (m.type) {
      case "frame": {
        if (!s || m.seq !== s.seq) {
          // The firmware running while a boot is pending: not shown, but its dropouts still count
          // should the boot fail and it go on.
          if (m.seq === this.confirmed?.seq) this.meter.addDropouts(m.starved);
          return;
        }
        if (m.lcd) this.drawn = { seq: m.seq, lcd: m.lcd };
        for (const l of this.frameListeners) l(m);
        this.accumulate(m);
        return;
      }
      case "booted": {
        // The worklet now runs this boot, even one that was overtaken here; the older ones never will.
        const booted = this.sent.get(m.seq);
        // Given up after it was sent: the worklet goes back from it when the cancel arrives.
        if (this.cancelled.has(m.seq)) return;
        if (booted) {
          booted.base = m.base;
          this.confirmed = booted;
          // Boot time is not the firmware's running time.
          if (booted === this.session) this.resetStats(true);
          for (const seq of this.sent.keys()) if (seq <= m.seq) this.sent.delete(seq);
        }
        this.bootWaiters.get(m.seq)?.resolve(m.syx);
        this.bootWaiters.delete(m.seq);
        // This page has it now: the worklet can let the firmware it replaced go.
        this.send({ type: "commit", seq: m.seq });
        return;
      }
      case "cancelled": {
        this.cancelled.delete(m.seq);
        // The worklet went back to a firmware, its statistics window starting afresh: so does this.
        if (m.restored !== null) this.resetStats();
        // Nothing to go back to: the worklet runs nothing now.
        if (m.restored === null && this.confirmed === null && this.session === null) this.setState("idle");
        return;
      }
      case "snapshot": {
        if (m.request !== undefined) {
          const resolve = this.requests.get(m.request);
          this.requests.delete(m.request);
          resolve?.({ flash: m.flash ?? null, error: m.error });
          return;
        }
        // An automatic save, after the firmware wrote flash and went quiet.
        if (s && m.seq === s.seq && s.base && m.flash) this.events.saved(s.hash, changedSectors(s.base, m.flash));
        return;
      }
      case "flash-changed":
        return;
      case "audio":
        this.onAudio(m.id, m.pcm, m.last === true);
        return;
      case "error": {
        if (m.seq !== undefined) this.sent.delete(m.seq);
        // The emulator crashed: the worklet runs nothing a failed boot could go back to.
        if (m.fatal && m.seq === this.confirmed?.seq) this.confirmed = null;
        // The emulator crashed while recording: end the recording with the audio it has.
        if (m.fatal && this.recording && !this.recordingDone) this.events.recordingEnds("failed");
        const waiter = m.seq !== undefined ? this.bootWaiters.get(m.seq) : undefined;
        if (waiter) {
          this.bootWaiters.delete(m.seq!);
          waiter.reject(new Error(m.message));
          return;
        }
        if (!s || m.seq === undefined || m.seq === s.seq) this.setState("error", m.message);
        return;
      }
    }
  }

  private accumulate(m: FrameMessage): void {
    const w = this.meter.frame(m.at, m);
    if (!w) return;
    this.events.stats({
      speed: w.emulated / w.ms,
      load: w.busy / w.ms,
      starved: w.starved,      jitRegions: m.jit.regions,
      jitFailed: m.jit.failed,
      jitError: m.jit.error,
      jitBytes: m.jit.bytes,
      jitCompileMs: m.jit.compileMs,
      uptimeMs: m.ms,
      run: this.session?.seq ?? 0,
      interval: w.ms,
      at: w.end,
      halted: m.halted,
      playing: m.playing,
    });
  }

  /**
   * Start measuring afresh from the next frame: for a firmware that has just started (`fresh`), or
   * for one going on after a boot that didn't replace it, whose dropouts still count.
   */
  private resetStats(fresh = false): void {
    this.meter.restart(fresh);
  }
}
