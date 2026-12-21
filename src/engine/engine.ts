// The page's side of the emulator: the AudioContext, the worklet that runs the FM-1, booting
// firmwares, input, and the frames and saves that come back.
import wasmUrl from "./core/fm1_web.wasm?url";
import workletUrl from "./worklet.ts?worker&url";
import { changedSectors, packSectors, type Sector } from "../storage/flash";
import { LED_COUNT, POT_REST, type FrameMessage, type FromWorklet, type ToWorklet } from "./protocol";

export interface BootRequest {
  hash: string;
  name: string;
  bytes: Uint8Array;
  sectors: Sector[];
  mhz: number;
  syx?: Uint8Array | null;
}

export interface EngineStats {
  /** Emulated time per wall-clock time, over the last second (1 = real time). */
  speed: number;
  /** Share of the audio thread's time spent emulating (above ~0.9 the sound breaks up). */
  load: number;
  /** Audio blocks left unfilled in the last second. */
  starved: number;
  jitRegions: number;
  halted: boolean;
  playing: boolean;
}

export type EngineState = "idle" | "starting" | "booting" | "running" | "error";

export interface EngineEvents {
  state(state: EngineState, detail?: string): void;
  /** The firmware wrote flash: these sectors differ from its fresh package. */
  saved(hash: string, sectors: Sector[]): void;
  stats(stats: EngineStats): void;
}

type FrameListener = (frame: FrameMessage) => void;

interface Session {
  seq: number;
  hash: string;
  name: string;
  base: Uint8Array | null;
}

interface AudioSessionNavigator {
  audioSession?: { type: string };
}

export class Engine {
  private ctx: AudioContext | null = null;
  private node: AudioWorkletNode | null = null;
  private wasm: Promise<ArrayBuffer> | null = null;
  private seq = 0;
  private session: Session | null = null;
  private frameListeners = new Set<FrameListener>();
  private down = new Uint8Array(LED_COUNT);
  private requests = new Map<number, (flash: Uint8Array | null) => void>();
  private nextRequest = 1;
  private bootWaiters = new Map<number, { resolve: () => void; reject: (e: Error) => void }>();
  private statWindow = { started: 0, busy: 0, emulated: 0, starved: 0 };
  private _state: EngineState = "idle";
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
      const latencyHint = (localStorage.getItem("vaver.latency") as AudioContextLatencyCategory | null) ?? "interactive";
      this.ctx = new AudioContext({ sampleRate: 44100, latencyHint });
    }
    const resumed = this.ctx.state === "running" ? Promise.resolve() : this.ctx.resume();
    if (!this.node) {
      const ctx = this.ctx;
      await ctx.audioWorklet.addModule(workletUrl);
      const node = new AudioWorkletNode(ctx, "fm1", { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
      node.port.onmessage = (e: MessageEvent<FromWorklet>) => this.receive(e.data);
      node.connect(ctx.destination);
      this.node = node;
    }
    await resumed;
  }

  private send(message: ToWorklet, transfer: Transferable[] = []): void {
    this.node?.port.postMessage(message, transfer);
  }

  async boot(req: BootRequest): Promise<void> {
    this.setState("starting");
    try {
      this.preload();
      const [wasm] = await Promise.all([this.wasm!, this.unlock()]);
      this.releaseAll();
      const seq = ++this.seq;
      this.session = { seq, hash: req.hash, name: req.name, base: null };
      this.statWindow = { started: performance.now(), busy: 0, emulated: 0, starved: 0 };
      this.setState("booting");
      const pkg = req.bytes.slice().buffer;
      const sectors = req.sectors.length ? packSectors(req.sectors).buffer : null;
      const syx = req.syx ? req.syx.slice().buffer : null;
      const booted = new Promise<void>((resolve, reject) => this.bootWaiters.set(seq, { resolve, reject }));
      const transfer: Transferable[] = [pkg];
      if (sectors) transfer.push(sectors);
      if (syx) transfer.push(syx);
      this.send({ type: "boot", seq, wasm: wasm.slice(0), package: pkg, sectors, syx, mhz: req.mhz, jit: true }, transfer);
      await booted;
      if (this.pot !== POT_REST) this.send({ type: "pot", value: this.pot });
      this.setState("running");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.setState("error", message);
      throw error instanceof Error ? error : new Error(message);
    }
  }

  /** Stop the firmware (keeping the audio output). */
  stop(): void {
    this.releaseAll();
    this.send({ type: "stop" });
    this.session = null;
    this.setState("idle");
  }

  /**
   * The firmware's flash now, once it has stopped writing (null if it never does). With
   * `pause`, the emulator stops after taking it, ready to switch firmware.
   */
  snapshot(pause = false): Promise<Uint8Array | null> {
    const s = this.session;
    if (!s || !this.node) return Promise.resolve(null);
    const request = this.nextRequest++;
    return new Promise((resolve) => {
      this.requests.set(request, resolve);
      this.send({ type: "snapshot", seq: s.seq, request, pause });
    });
  }

  /** Save now: the firmware's flash as it is, kept as sectors. */
  async saveNow(pause = false): Promise<boolean> {
    const s = this.session;
    const flash = await this.snapshot(pause);
    if (!s || !flash || !s.base) return false;
    this.events.saved(s.hash, changedSectors(s.base, flash));
    return true;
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

  releaseAll(): void {
    for (let id = 0; id < LED_COUNT; id++) if (this.down[id]) this.key(id, false);
  }

  onFrame(listener: FrameListener): () => void {
    this.frameListeners.add(listener);
    return () => this.frameListeners.delete(listener);
  }

  private onVisibility(): void {
    if (!this.ctx) return;
    if (document.visibilityState === "hidden") {
      this.releaseAll();
      if (this.session) void this.saveNow();
      void this.ctx.suspend();
    } else if (this.session) {
      void this.ctx.resume();
    }
  }

  private receive(m: FromWorklet): void {
    const s = this.session;
    switch (m.type) {
      case "frame": {
        if (!s || m.seq !== s.seq) return;
        for (const l of this.frameListeners) l(m);
        this.accumulate(m);
        return;
      }
      case "booted": {
        if (s && m.seq === s.seq) s.base = m.base;
        this.bootWaiters.get(m.seq)?.resolve();
        this.bootWaiters.delete(m.seq);
        return;
      }
      case "snapshot": {
        if (m.request !== undefined) {
          const resolve = this.requests.get(m.request);
          this.requests.delete(m.request);
          resolve?.(m.flash ?? null);
          return;
        }
        // An automatic save, after the firmware wrote flash and went quiet.
        if (s && m.seq === s.seq && s.base && m.flash) this.events.saved(s.hash, changedSectors(s.base, m.flash));
        return;
      }
      case "flash-changed":
        return;
      case "error": {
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
    const w = this.statWindow;
    w.busy += m.busy;
    w.emulated += m.emulated;
    w.starved += m.starved;
    const t = performance.now();
    const elapsed = t - w.started;
    if (elapsed < 1000) return;
    this.events.stats({
      speed: w.emulated / elapsed,
      load: w.busy / elapsed,
      starved: w.starved,
      jitRegions: m.jit.regions,
      halted: m.halted,
      playing: m.playing,
    });
    this.statWindow = { started: t, busy: 0, emulated: 0, starved: 0 };
  }
}
