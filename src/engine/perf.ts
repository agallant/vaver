// What a firmware's run has looked like so far, for the performance readouts: the last minute of
// the audio thread's load, and the extremes and totals since the firmware started.
import type { EngineStats } from "./engine";

/** How much load history the chart shows. */
export const HISTORY_MS = 60_000;
/** Above this share of the audio thread, the sound starts to break up. */
export const LOAD_LIMIT = 0.9;

export interface LoadPoint {
  load: number;
  /** The wall-clock milliseconds it covers. */
  ms: number;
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
  points.push({ load: s.load, ms: s.interval });
  let kept = points.reduce((t, p) => t + p.ms, 0);
  // Keep a minute: drop the oldest while what is left still covers it.
  while (points.length > 1 && kept - points[0]!.ms >= HISTORY_MS) kept -= points.shift()!.ms;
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
