import { describe, expect, it } from "vitest";
import type { EngineStats } from "./engine";
import { addSample, averageLoad, duration, FrameMeter, HISTORY_MS, perfReport, type PerfLog } from "./perf";

// Each sample ends where the one before it did, plus its own interval, unless it says when.
let clock = 0;
const stats = (over: Partial<EngineStats> = {}): EngineStats => {
  clock = over.at ?? clock + (over.interval ?? 1000);
  return {
    run: 1, interval: 1000, speed: 1, load: 0.3, starved: 0, jitRegions: 10, jitFailed: 0, jitError: "",
    jitBytes: 4096, jitCompileMs: 12.4, uptimeMs: 5000, halted: false, playing: true, ...over, at: clock,
  };
};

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

  it("ages the chart by the clock, so seconds from before a gap don't look recent", () => {
    let log: PerfLog | null = null;
    for (let i = 0; i < 30; i++) log = addSample(log, stats({ load: 0.2 }));
    // Hidden for 45 s: nothing measured, but the time went by.
    log = addSample(log, stats({ at: clock + 45_000 + 1000, load: 0.7 }));
    for (let i = 0; i < 9; i++) log = addSample(log, stats({ load: 0.7 }));
    // What is left reaches a minute back: 10 s after the gap, the 45 s gap, the last 5 s before it.
    expect(log!.points.filter((p) => p.load === 0.2)).toHaveLength(5);
    expect(log!.points.at(-1)!.end - log!.points[0]!.end).toBeLessThan(HISTORY_MS);
    expect(log!.ms).toBe(40_000);
  });

  it("drops seconds that ended more than a minute ago, even with nothing to replace them", () => {
    const first = addSample(null, stats({ at: 1000 }));
    const later = addSample(first, stats({ at: 122_000 }));
    expect(later.points).toHaveLength(1);
    expect(later.points[0]!.end).toBe(122_000);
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

describe("FrameMeter", () => {
  const f = (busy: number, emulated = 33, starved = 0) => ({ busy, emulated, starved });

  it("starts measuring at the first frame after a restart, leaving out its timing", () => {
    const meter = new FrameMeter();
    // The first frame's timing reaches back before the start (a boot) and is dropped; its
    // dropouts are the new run's own and count.
    expect(meter.frame(5_000, f(900, 900, 4))).toBeNull();
    let out = null;
    for (let t = 5_100; !out; t += 100) out = meter.frame(t, f(50, 100));
    expect(out).toMatchObject({ ms: 1000, busy: 500, emulated: 1000, starved: 4 });
  });

  it("starts again after a gap, such as audio suspended while hidden, keeping its dropouts", () => {
    const meter = new FrameMeter();
    meter.frame(0, f(0));
    meter.frame(100, f(50, 100));
    // Hidden for a minute: the next frame starts a new stretch instead of counting a minute.
    expect(meter.frame(60_100, f(50, 100, 2))).toBeNull();
    let out = null;
    for (let t = 60_200; !out; t += 100) out = meter.frame(t, f(50, 100));
    expect(out).toMatchObject({ ms: 1000, busy: 500, emulated: 1000, starved: 2 });
  });

  it("measures a fresh run after a restart", () => {
    const meter = new FrameMeter();
    meter.frame(0, f(0));
    for (let t = 100; t <= 500; t += 100) meter.frame(t, f(50, 100));
    meter.restart(true);
    expect(meter.frame(600, f(999, 999, 9))).toBeNull();
    let out = null;
    for (let t = 700; !out; t += 100) out = meter.frame(t, f(10, 100));
    expect(out).toMatchObject({ ms: 1000, busy: 100, emulated: 1000, starved: 9 });
  });
});

describe("FrameMeter with queued frames", () => {
  it("counts frames that arrive together in the time the audio thread took for them", () => {
    const meter = new FrameMeter();
    // The page was busy: a marker and 30 frames, 1/30 s apart on the audio thread's clock, all
    // handled in one go. Each says 10 ms of work, so the load is 30%, not inflated.
    const queued = Array.from({ length: 31 }, (_, i) => ({ at: 2_000 + (i * 1000) / 30, busy: 10, emulated: 1000 / 30, starved: 0 }));
    const out = queued.map((m) => meter.frame(m.at, m)).filter((x) => x !== null);
    expect(out).toHaveLength(1);
    expect(out[0]!.ms).toBeCloseTo(1000);
    expect(out[0]!.busy / out[0]!.ms).toBeCloseTo(0.3);
  });
});

describe("FrameMeter and dropouts", () => {
  const f = (starved: number) => ({ busy: 10, emulated: 33, starved });

  it("keeps dropouts not yet reported across a gap", () => {
    const meter = new FrameMeter();
    meter.frame(0, f(0));
    meter.frame(100, f(3));
    expect(meter.frame(5_000, f(2))).toBeNull();
    let out = null;
    for (let t = 5_100; !out; t += 100) out = meter.frame(t, f(0));
    expect(out.starved).toBe(5);
  });

  it("keeps them for a firmware that goes on after a failed switch, not for a new one", () => {
    const run = (fresh: boolean) => {
      const meter = new FrameMeter();
      meter.frame(0, f(0));
      meter.frame(100, f(3));
      meter.restart(fresh);
      meter.frame(200, f(1));
      let out = null;
      for (let t = 300; !out; t += 100) out = meter.frame(t, f(0));
      return out.starved;
    };
    expect(run(false)).toBe(4);
    expect(run(true)).toBe(1);
  });

  it("keeps a new run new when another restart comes before its first frame", () => {
    const meter = new FrameMeter();
    meter.frame(0, f(0));
    meter.frame(100, f(3));
    meter.restart(true);
    meter.restart(false);
    meter.frame(200, f(1));
    let out = null;
    for (let t = 300; !out; t += 100) out = meter.frame(t, f(0));
    expect(out.starved).toBe(1);
  });

  it("keeps dropouts of a running firmware it was told of, even after a fresh restart", () => {
    const meter = new FrameMeter();
    meter.restart(true);
    // A run started, then a boot over it failed before its first frame was measured.
    meter.addDropouts(2);
    meter.restart(false);
    meter.frame(0, f(1));
    let out = null;
    for (let t = 100; !out; t += 100) out = meter.frame(t, f(0));
    expect(out.starved).toBe(3);
  });

  it("drops the firmware before's pending dropouts when the run it started is told of its own", () => {
    const meter = new FrameMeter();
    meter.frame(0, f(0));
    meter.restart(false);
    meter.addDropouts(3); // the firmware before, still pending when the new one booted
    meter.restart(true);
    meter.addDropouts(2); // the new run's, while a boot over it was pending
    meter.restart(false); // that boot failed
    meter.frame(500, f(1));
    let out = null;
    for (let t = 600; !out; t += 100) out = meter.frame(t, f(0));
    expect(out.starved).toBe(3);
  });

  it("counts dropouts from frames it was told of but didn't measure", () => {
    const meter = new FrameMeter();
    meter.frame(0, f(0));
    meter.restart(false);
    meter.addDropouts(2);
    meter.frame(500, f(1));
    let out = null;
    for (let t = 600; !out; t += 100) out = meter.frame(t, f(0));
    expect(out.starved).toBe(3);
  });
});
