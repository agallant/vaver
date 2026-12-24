import { describe, expect, it } from "vitest";
import type { EngineStats } from "./engine";
import { addSample, duration, HISTORY, perfReport, type PerfLog } from "./perf";

const stats = (over: Partial<EngineStats> = {}): EngineStats => ({
  speed: 1, load: 0.3, starved: 0, jitRegions: 10, jitFailed: 0, jitError: "", jitBytes: 4096,
  jitCompileMs: 12.4, uptimeMs: 5000, halted: false, playing: true, ...over,
});

describe("performance log", () => {
  it("keeps extremes and totals since the start, and the last minute of load", () => {
    let log: PerfLog | null = null;
    log = addSample(log, stats({ load: 0.2, speed: 1 }));
    log = addSample(log, stats({ load: 0.8, speed: 0.9, starved: 3 }));
    log = addSample(log, stats({ load: 0.5, speed: 1.01 }));
    expect(log).toEqual({
      loads: [0.2, 0.8, 0.5], samples: 3, peakLoad: 0.8, loadSum: 1.5, lowestSpeed: 0.9, dropouts: 3, behind: 1,
    });
  });

  it("drops the oldest second of load past a minute, but not from the totals", () => {
    let log: PerfLog | null = null;
    for (let i = 0; i < HISTORY + 5; i++) log = addSample(log, stats({ load: i / 100 }));
    expect(log!.loads).toHaveLength(HISTORY);
    expect(log!.loads[0]).toBe(0.05);
    expect(log!.samples).toBe(HISTORY + 5);
    expect(log!.peakLoad).toBe((HISTORY + 4) / 100);
  });

  it("counts a second with dropouts as behind even at full speed", () => {
    expect(addSample(null, stats({ starved: 1 })).behind).toBe(1);
    expect(addSample(null, stats({ speed: 0.99 })).behind).toBe(0);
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
    expect(text).toContain("emulated time 5 s (halted)");
    expect(text).toContain("Speed: 95% now, 95% lowest");
    expect(text).toContain("Audio thread: 75% now, 75% peak, 50% average");
    expect(text).toContain("Dropouts: 2 in the last second, 2 in all; behind in 1 of 2 s");
    expect(text).toContain("Compiled code: 10 blocks, 0 failed, 4 KB, 12 ms compiling; last error: bad op");
    expect(text).toContain("Last minute of load: 25 75");
  });
});
