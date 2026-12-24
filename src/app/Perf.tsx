import { useState } from "preact/hooks";
import { duration, HISTORY, LOAD_LIMIT, percent, type PerfLog } from "../engine/perf";
import type { EngineStats } from "../engine/engine";
import type { Controller } from "./controller";

const W = 240;
const H = 64;
const y = (load: number): number => H - Math.min(load, 1) * H;

/** The audio thread's load over the last minute, with the level where sound breaks up. */
function LoadChart({ loads }: { loads: number[] }) {
  const [at, setAt] = useState<number | null>(null);
  const step = W / (HISTORY - 1);
  // The newest second sits at the right edge; the line grows in from there.
  const x0 = W - (loads.length - 1) * step;
  const points = loads.map((l, i) => `${(x0 + i * step).toFixed(1)},${y(l).toFixed(1)}`).join(" ");
  const pick = (e: PointerEvent): void => {
    const box = (e.currentTarget as SVGElement).getBoundingClientRect();
    const i = Math.round(((e.clientX - box.left) / box.width * W - x0) / step);
    setAt(i >= 0 && i < loads.length ? i : null);
  };
  const ago = at === null ? 0 : loads.length - 1 - at;
  return (
    <figure class="perf-chart">
      <figcaption>
        <span>Audio thread, last minute</span>
        <span class="perf-readout" aria-live="off">
          {at === null ? "" : `${percent(loads[at]!)} · ${ago ? `${ago} s ago` : "now"}`}
        </span>
      </figcaption>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={`Audio thread load over the last ${loads.length} seconds, from ${percent(Math.min(...loads))} to ${percent(Math.max(...loads))}.`}
        onPointerMove={pick}
        onPointerDown={pick}
        onPointerLeave={() => setAt(null)}
      >
        <line class="perf-grid" x1="0" x2={W} y1={y(0.5)} y2={y(0.5)} />
        <line class="perf-limit" x1="0" x2={W} y1={y(LOAD_LIMIT)} y2={y(LOAD_LIMIT)} />
        <polyline class="perf-line" points={points} />
        {at !== null && (
          <line class="perf-cursor" x1={x0 + at * step} x2={x0 + at * step} y1="0" y2={H} />
        )}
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
      <LoadChart loads={log.loads} />
      <dl class="stats">
        <div><dt>Lowest speed</dt><dd>{percent(log.lowestSpeed)}</dd></div>
        <div><dt>Peak load</dt><dd>{percent(log.peakLoad)}</dd></div>
        <div><dt>Average load</dt><dd>{percent(log.loadSum / log.samples)}</dd></div>
        <div><dt>Dropouts</dt><dd>{stats.starved} now · {log.dropouts} in all</dd></div>
        <div><dt>Fell behind</dt><dd>{log.behind} of {log.samples} s</dd></div>
        <div><dt>Emulated time</dt><dd>{duration(stats.uptimeMs)}{stats.halted ? " (halted)" : ""}</dd></div>
        <div><dt>Compiled code</dt><dd>{Math.round(stats.jitBytes / 1024)} KB in {Math.round(stats.jitCompileMs)} ms</dd></div>
        <div><dt>Not compiled</dt><dd>{stats.jitFailed} blocks</dd></div>
      </dl>
      {stats.jitError && <p class="hint">Last compiler error: <code>{stats.jitError}</code></p>}
      <div class="row">
        <button type="button" class="button ghost small" onClick={() => void app.copyPerfReport()}>Copy report</button>
      </div>
    </details>
  );
}
