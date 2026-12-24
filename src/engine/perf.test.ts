import { describe, expect, it } from "vitest";
import type { EngineStats } from "./engine";
import { addSample, averageLoad, duration, HISTORY_MS, perfReport, type PerfLog } from "./perf";

const stats = (over: Partial<EngineStats> = {}): EngineStats => ({
  run: 1, interval: 1000, speed: 1, load: 0.3, starved: 0, jitRegions: 10, jitFailed: 0, jitError: "",
  jitBytes: 4096, jitCompileMs: 12.4, uptimeMs: 5000, halted: false, playing: true, ...over,
});

describe("performance log", () => {
  it("keeps extremes and totals since the start, and the last minute of load", () => {
    let log: PerfLog | null = null;
    log = addSample(log, stats({ load: 0.2, speed: 1 }));
    log = addSample(log, stats({ load: 0.8, speed: 0.9, starved: 3 }));
    log = addSample(log, stats({ load: 0.5, speed: 1.01 }));
    expect(log).toMatchObject({
      points: [{ load: 0.2, ms: 1000 }, { load: 0.8, ms: 1000 }, { load: 0.5, ms: 1000 }],
      ms: 3000, peakLoad: 0.8, lowestSpeed: 0.9, dropouts: 3, behindMs: 1000,
    });
    expect(averageLoad(log)).toBeCloseTo(0.5);
  });

  it("weighs each sample by the time it covers", () => {
    // A long gap (a hidden tab, a busy page) covers three seconds in one sample.
    const log = addSample(addSample(null, stats({ load: 0.2 })), stats({ load: 0.6, interval: 3000, speed: 0.5 }));
    expect(log.ms).toBe(4000);
    expect(averageLoad(log)).toBeCloseTo(0.5);
    expect(log.behindMs).toBe(3000);
  });

  it("keeps a minute of load for the chart, but everything in the totals", () => {
    let log: PerfLog | null = null;
    for (let i = 0; i < 65; i++) log = addSample(log, stats({ load: i / 100 }));
    expect(log!.points).toHaveLength(HISTORY_MS / 1000);
    expect(log!.points[0]!.load).toBe(0.05);
    expect(log!.ms).toBe(65_000);
    expect(log!.peakLoad).toBe(0.64);
    // Longer samples: fewer points cover the minute.
    log = null;
    for (let i = 0; i < 40; i++) log = addSample(log, stats({ interval: 2000 }));
    expect(log!.points).toHaveLength(30);
  });

  it("starts again for a new run, and goes on for the same one", () => {
    const first = addSample(addSample(null, stats({ starved: 2 })), stats());
    expect(addSample(first, stats()).dropouts).toBe(2);
    expect(addSample(first, stats({ run: 2 }))).toMatchObject({ run: 2, ms: 1000, dropouts: 0, points: [{ load: 0.3 }] });
  });

  it("counts a second with dropouts as behind even at full speed", () => {
    expect(addSample(null, stats({ starved: 1 })).behindMs).toBe(1000);
    expect(addSample(null, stats({ speed: 0.99 })).behindMs).toBe(0);
  });

  it("writes durations briefly", () => {
    expect(duration(12_400)).toBe("12 s");
    expect(duration(187_000)).toBe("3 min 07 s");
    expect(duration(3_720_000)).toBe("1 h 02 min");
  });

  it("writes a report with what matters for a bug report", () => {
    const log = addSample(addSample(null, stats({ load: 0.25 })), stats({ load: 0.75, starved: 2, speed: 0.95 }));
    const text = perfReport(
      { firmware: "OGS 1.2", hash: "abcdef0123456789", mhz: 240, build: "main 1234567", device: "TestBrowser", latency: "balanced" },
      stats({ load: 0.75, starved: 2, speed: 0.95, jitError: "bad op", halted: true }),
      log,
    );
    expect(text).toContain("Firmware: OGS 1.2 (abcdef012345) at 240 MHz");
    expect(text).toContain("Vaver: main 1234567, audio buffer balanced");
    expect(text).toContain("Measured: 2 s; emulated time 5 s (halted)");
    expect(text).toContain("Speed: 95% now, 95% lowest");
    expect(text).toContain("Audio thread: 75% now, 75% peak, 50% average");
    expect(text).toContain("Dropouts: 2 in the last second, 2 in all; behind for 1 s of 2 s");
    expect(text).toContain("Compiled code: 10 blocks, 0 failed, 4 KB, 12 ms compiling; last error: bad op");
    expect(text).toContain("Last minute of load (about one a second): 25 75");
  });
});
