// What a firmware's run has looked like so far, for the performance readouts: the last minute of
// the audio thread's load, and the extremes and totals since the firmware started.
import type { EngineStats } from "./engine";

/** Seconds of load history kept (one sample a second). */
export const HISTORY = 60;
/** Above this share of the audio thread, the sound starts to break up. */
export const LOAD_LIMIT = 0.9;

export interface PerfLog {
  /** The audio thread's load, one sample a second, oldest first; at most HISTORY. */
  loads: number[];
  samples: number;
  peakLoad: number;
  /** The sum of every load sampled, for the average. */
  loadSum: number;
  lowestSpeed: number;
  /** Audio blocks the firmware left unfilled, since it started. */
  dropouts: number;
  /** Seconds in which it fell behind real time (under 98%) or left blocks unfilled. */
  behind: number;
}

/** The log with one more second's stats in it; a null log starts a new one. */
export function addSample(log: PerfLog | null, s: EngineStats): PerfLog {
  const loads = log ? log.loads.slice(log.loads.length >= HISTORY ? 1 : 0) : [];
  loads.push(s.load);
  return {
    loads,
    samples: (log?.samples ?? 0) + 1,
    peakLoad: Math.max(log?.peakLoad ?? 0, s.load),
    loadSum: (log?.loadSum ?? 0) + s.load,
    lowestSpeed: Math.min(log?.lowestSpeed ?? Infinity, s.speed),
    dropouts: (log?.dropouts ?? 0) + s.starved,
    behind: (log?.behind ?? 0) + (s.speed < 0.98 || s.starved > 0 ? 1 : 0),
  };
}

export const percent = (x: number): string => `${Math.round(x * 100)}%`;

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
    `Sampled: ${log.samples} s; emulated time ${duration(s.uptimeMs)}${s.halted ? " (halted)" : ""}`,
    `Speed: ${percent(s.speed)} now, ${percent(log.lowestSpeed)} lowest`,
    `Audio thread: ${percent(s.load)} now, ${percent(log.peakLoad)} peak, ${percent(log.loadSum / log.samples)} average`,
    `Dropouts: ${s.starved} in the last second, ${log.dropouts} in all; behind in ${log.behind} of ${log.samples} s`,
    `Compiled code: ${s.jitRegions} blocks, ${s.jitFailed} failed, ${kb(s.jitBytes)}, ${Math.round(s.jitCompileMs)} ms compiling` +
      (s.jitError ? `; last error: ${s.jitError}` : ""),
    `Last minute of load: ${log.loads.map((l) => Math.round(l * 100)).join(" ")}`,
  ].join("\n");
}
