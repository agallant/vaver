// What a firmware's run has looked like so far, for the performance readouts: the last minute of
// the audio thread's load, and the extremes and totals since the firmware started.
import type { EngineStats } from "./engine";
import type { FrameMessage } from "./protocol";

/** How much load history the chart shows. */
export const HISTORY_MS = 60_000;
/** Above this share of the audio thread, the sound starts to break up. */
export const LOAD_LIMIT = 0.9;

export interface LoadPoint {
  load: number;
  /** The wall-clock milliseconds it covers. */
  ms: number;
  /** When it ended, on the audio thread's clock: how old it is, whatever went unmeasured since. */
  end: number;
}

export interface PerfLog {
  run: number;
  /** The audio thread's load over the last minute, oldest first. */
  points: LoadPoint[];
  /** Wall-clock milliseconds measured since the firmware started. */
  ms: number;
  peakLoad: number;
  /** Load times milliseconds, summed, for the average. */
  loadMs: number;
  lowestSpeed: number;
  /** Audio blocks the firmware left unfilled, since it started. */
  dropouts: number;
  /** Milliseconds in which it fell behind real time (under 98%) or left blocks unfilled. */
  behindMs: number;
}

/** The log with the next stats in it; one from another run (or none) starts a new log. */
export function addSample(log: PerfLog | null, s: EngineStats): PerfLog {
  if (log?.run !== s.run) log = null;
  const points = log ? [...log.points] : [];
  points.push({ load: s.load, ms: s.interval, end: s.at });
  // Keep a minute by the clock, gaps included (a hidden page): drop the oldest while what is left
  // still reaches a minute back.
  const cutoff = s.at - HISTORY_MS;
  // Gone: the oldest ended before the minute, or the next one already reaches back that far.
  while (points.length > 1 && (points[0]!.end <= cutoff || points[1]!.end - points[1]!.ms <= cutoff)) points.shift();
  return {
    run: s.run,
    points,
    ms: (log?.ms ?? 0) + s.interval,
    peakLoad: Math.max(log?.peakLoad ?? 0, s.load),
    loadMs: (log?.loadMs ?? 0) + s.load * s.interval,
    lowestSpeed: Math.min(log?.lowestSpeed ?? Infinity, s.speed),
    dropouts: (log?.dropouts ?? 0) + s.starved,
    behindMs: (log?.behindMs ?? 0) + (s.speed < 0.98 || s.starved > 0 ? s.interval : 0),
  };
}

export const percent = (x: number): string => `${Math.round(x * 100)}%`;

/** The average load over the whole run. */
export const averageLoad = (log: PerfLog): number => (log.ms ? log.loadMs / log.ms : 0);

/** "1 h 02 min", "3 min 07 s", "12 s". */
export function duration(ms: number): string {
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const pad = (n: number): string => String(n).padStart(2, "0");
  if (h) return `${h} h ${pad(m)} min`;
  if (m) return `${m} min ${pad(s % 60)} s`;
  return `${s} s`;
}

export interface ReportContext {
  firmware: string;
  hash: string;
  mhz: number;
  build: string;
  device: string;
  latency: string;
}

/** A plain-text report to paste into a bug report or a firmware's notes. */
export function perfReport(ctx: ReportContext, s: EngineStats, log: PerfLog): string {
  const kb = (b: number): string => `${Math.round(b / 1024)} KB`;
  return [
    "Vaver performance report",
    `Firmware: ${ctx.firmware} (${ctx.hash.slice(0, 12)}) at ${ctx.mhz} MHz`,
    `Vaver: ${ctx.build}, audio buffer ${ctx.latency}`,
    `Device: ${ctx.device}`,
    `Measured: ${duration(log.ms)}; emulated time ${duration(s.uptimeMs)}${s.halted ? " (halted)" : ""}`,
    `Speed: ${percent(s.speed)} now, ${percent(log.lowestSpeed)} lowest`,
    `Audio thread: ${percent(s.load)} now, ${percent(log.peakLoad)} peak, ${percent(averageLoad(log))} average`,
    `Dropouts: ${s.starved} in the last second, ${log.dropouts} in all; behind for ${duration(log.behindMs)} of ${duration(log.ms)}`,
    `Compiled code: ${s.jitRegions} blocks, ${s.jitFailed} failed, ${kb(s.jitBytes)}, ${Math.round(s.jitCompileMs)} ms compiling` +
      (s.jitError ? `; last error: ${s.jitError}` : ""),
    `Last minute of load (about one a second): ${log.points.map((p) => Math.round(p.load * 100)).join(" ")}`,
  ].join("\n");
}

/** Frames come about 30 times a second; a longer gap than this means they stopped for a while. */
export const FRAME_GAP_MS = 250;

/** What the audio thread did over a measured stretch of wall-clock time. */
export interface Measured {
  ms: number;
  /** When it ended, on the audio thread's clock. */
  end: number;
  busy: number;
  emulated: number;
  starved: number;
}

/**
 * Sums the worklet's frames into stretches of at least a second, timed by the audio thread's clock
 * (the frame's `at`), so frames that queued up while the page was busy still count the time they
 * took. A frame's figures cover the time since the frame before it, so a stretch starts at a frame,
 * never at some other moment: the first frame after a restart only marks the start (its timing
 * is from before, such as a boot), and so does the first after a long gap (the audio suspended
 * while hidden, or the audio thread stalled). Dropouts are never dropped this way, only
 * when a new run starts.
 */
export class FrameMeter {
  private started = 0;
  private last = 0;
  private sum = { busy: 0, emulated: 0, starved: 0 };
  private marking = true;
  private fresh = true;

  /**
   * Measure afresh from the next frame. For a new run (`fresh`), dropouts not yet reported are
   * dropped with the rest; otherwise (the same firmware going on) they still count.
   */
  restart(fresh: boolean): void {
    this.marking = true;
    // A new run not yet measured stays new, whatever restarts come before its first frame.
    this.fresh ||= fresh;
  }

  /** Dropouts of the firmware measured, from frames it sent that weren't otherwise measured. */
  addDropouts(n: number): void {
    // They come from a run already under way, so it is no longer new (a confirmed boot makes the
    // next one new again); what was pending before it began is the firmware before it.
    if (this.fresh) this.sum.starved = 0;
    this.sum.starved += n;
    this.fresh = false;
  }

  /** Adds a frame the audio thread sent at `t` ms; returns the stretch once it is a second long. */
  frame(t: number, m: Pick<FrameMessage, "busy" | "emulated" | "starved">): Measured | null {
    const gap = t - this.last;
    this.last = t;
    if (this.marking || gap > FRAME_GAP_MS) {
      // Only the timing of the marking frame is dropped: its dropouts are the run's own (the audio
      // thread counts them afresh at a boot). What came before a new run is dropped.
      const starved = (this.marking && this.fresh ? 0 : this.sum.starved) + m.starved;
      this.sum = { busy: 0, emulated: 0, starved };
      this.started = t;
      this.marking = false;
      this.fresh = false;
      return null;
    }
    this.sum.busy += m.busy;
    this.sum.emulated += m.emulated;
    this.sum.starved += m.starved;
    const ms = t - this.started;
    if (ms < 1000) return null;
    const done = { ms, end: t, ...this.sum };
    this.sum = { busy: 0, emulated: 0, starved: 0 };
    this.started = t;
    return done;
  }
}
