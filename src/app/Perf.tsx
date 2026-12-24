import { useState } from "preact/hooks";
import { averageLoad, duration, HISTORY_MS, LOAD_LIMIT, percent, type LoadPoint, type PerfLog } from "../engine/perf";
import type { EngineStats } from "../engine/engine";
import type { Controller } from "./controller";

const W = 240;
const H = 64;
const y = (load: number): number => H - Math.min(load, 1) * H;

/** The audio thread's load over the last minute, with the level where sound breaks up. */
function LoadChart({ points }: { points: LoadPoint[] }) {
  // The point picked itself, not its place: the places shift as seconds come and go.
  const [picked, setPicked] = useState<LoadPoint | null>(null);
  const found = picked ? points.indexOf(picked) : -1;
  const at = found < 0 ? null : found;
  // Its second dropped off the history: forget it for good.
  if (picked && found < 0) setPicked(null);
  const setAt = (i: number | null): void => setPicked(i === null ? null : points[i]!);
  // How long ago each point ended: the newest sits at the right edge, a minute back at the left.
  const newest = points[points.length - 1]?.end ?? 0;
  const ages = points.map((p) => newest - p.end);
  const x = (i: number): number => W - (ages[i]! / HISTORY_MS) * W;
  const line = points.map((p, i) => `${x(i).toFixed(1)},${y(p.load).toFixed(1)}`).join(" ");
  const pick = (e: PointerEvent): void => {
    const box = (e.currentTarget as SVGElement).getBoundingClientRect();
    const px = ((e.clientX - box.left) / box.width) * W;
    let best: number | null = null;
    points.forEach((_, i) => {
      if (best === null || Math.abs(x(i) - px) < Math.abs(x(best) - px)) best = i;
    });
    setAt(best);
  };
  const loads = points.map((p) => p.load);
  return (
    <figure class="perf-chart">
      <figcaption>
        <span>Audio thread, last minute</span>
        <span class="perf-readout" aria-live="off">
          {at === null ? "" : `${percent(points[at]!.load)} · ${ages[at]! >= 500 ? `${Math.round(ages[at]! / 1000)} s ago` : "now"}`}
        </span>
      </figcaption>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={`Audio thread load over the last minute, from ${percent(Math.min(...loads))} to ${percent(Math.max(...loads))}.`}
        onPointerMove={pick}
        onPointerDown={pick}
        onPointerLeave={() => setAt(null)}
      >
        <line class="perf-grid" x1="0" x2={W} y1={y(0.5)} y2={y(0.5)} />
        <line class="perf-limit" x1="0" x2={W} y1={y(LOAD_LIMIT)} y2={y(LOAD_LIMIT)} />
        <polyline class="perf-line" points={line} />
        {at !== null && <line class="perf-cursor" x1={x(at)} x2={x(at)} y1="0" y2={H} />}
      </svg>
      <div class="perf-axis" aria-hidden="true"><span>1 min ago</span><span>90% = sound breaks up</span><span>now</span></div>
    </figure>
  );
}

/** Readouts for firmware development: timing, dropouts and the compiler, with a report to copy. */
export function PerfDetails({ app, stats, log }: { app: Controller; stats: EngineStats; log: PerfLog }) {
  return (
    <details class="perf">
      <summary>Performance details</summary>
      <LoadChart points={log.points} />
      <dl class="stats">
        <div><dt>Lowest speed</dt><dd>{percent(log.lowestSpeed)}</dd></div>
        <div><dt>Peak load</dt><dd>{percent(log.peakLoad)}</dd></div>
        <div><dt>Average load</dt><dd>{percent(averageLoad(log))}</dd></div>
        <div><dt>Dropouts</dt><dd>{stats.starved} now · {log.dropouts} in all</dd></div>
        <div><dt>Fell behind</dt><dd>{duration(log.behindMs)} of {duration(log.ms)}</dd></div>
        <div><dt>Emulated time</dt><dd>{duration(stats.uptimeMs)}{stats.halted ? " (halted)" : ""}</dd></div>
        <div><dt>Compiled code</dt><dd>{Math.round(stats.jitBytes / 1024)} KB in {Math.round(stats.jitCompileMs)} ms</dd></div>
        <div><dt>Not compiled</dt><dd>{stats.jitFailed} blocks</dd></div>
      </dl>
      {stats.jitError && <p class="hint">Last compiler error: <code>{stats.jitError}</code></p>}
      <div class="row">
        <button type="button" class="button ghost" onClick={() => void app.copyPerfReport()}>Copy report</button>
      </div>
    </details>
  );
}
