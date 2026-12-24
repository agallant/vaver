import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BootCancelled, type BootRequest, type Engine, type EngineEvents, type EngineStats } from "../engine/engine";
import type { SyxResult } from "../engine/protocol";
import { fakePackage } from "../firmware/fixtures";
import { BANK_DATA, bulkDump } from "../firmware/syx";
import { Db, type LibraryEntry } from "../storage/db";
import { exportSave, type Sector } from "../storage/flash";
import { Controller } from "./controller";

/** Stands in for the sound engine: each boot waits until the test settles it. */
class FakeEngine {
  boots: { req: BootRequest; resolve: (syx: SyxResult) => void; reject: (e: Error) => void }[] = [];
  running: { hash: string; name: string; mhz: number } | null = null;
  booted: { hash: string; name: string; mhz: number } | null = null;
  saves = 0;
  screen: Uint16Array | null = null;
  /** What the firmware's flash holds when it is saved. */
  snapshot: Sector[] = [];
  constructor(readonly events: EngineEvents) {}
  preload(): void {}
  unlock(): Promise<void> { return Promise.resolve(); }
  resume(): void {}
  stop(): void { this.running = this.booted = null; }
  midi(): void {}
  cancelStarting(): void {
    for (const b of this.boots.splice(0)) b.reject(new BootCancelled());
  }
  boot(req: BootRequest): Promise<SyxResult> {
    // A newer boot overtakes one still starting, as the real engine does.
    this.cancelStarting();
    return new Promise<SyxResult>((resolve, reject) => {
      const boot = {
        req,
        resolve: (syx: SyxResult) => {
          this.boots.splice(this.boots.indexOf(boot), 1);
          this.running = this.booted = { hash: req.hash, name: req.name, mhz: req.mhz };
          resolve(syx);
        },
        reject,
      };
      this.boots.push(boot);
    });
  }
  /** Like the real engine: hands the snapshot to the controller (persist) before resolving. */
  saveNow(): Promise<Sector[]> {
    this.saves++;
    if (this.running) this.events.saved(this.running.hash, this.snapshot);
    return Promise.resolve(this.snapshot);
  }
  /** Every boot request so far, settled or not (`boots` holds those still starting). */
  requests: BootRequest[] = [];
}

/** A controller on a fresh database, or on `db` to reopen Vaver on one. */
function setup(db = new Db(new IDBFactory())): { app: Controller; engine: FakeEngine; db: Db } {
  let engine!: FakeEngine;
  const app = new Controller("/", {
    db,
    watchMs: 2 ** 30, // the tests look at a watched build themselves
    engine: (events) => {
      engine = new FakeEngine(events);
      const boot = engine.boot.bind(engine);
      engine.boot = (req) => {
        engine.requests.push(req);
        return boot(req);
      };
      return engine as unknown as Engine;
    },
  });
  return { app, engine, db };
}

const entry = (id: string, hash: string): LibraryEntry => ({
  id, hash, name: id, version: "", author: "", source: "file", size: 1, addedAt: 1, playedAt: 0,
});

async function addFirmware(app: Controller, db: Db, e: LibraryEntry): Promise<void> {
  await db.addToLibrary(e, new Uint8Array([1]));
  app.store.set((s) => ({ library: [...s.library, e] }));
}

/** Wait until `ready` holds, letting promise callbacks and IndexedDB requests run meanwhile. */
async function until(ready: () => boolean | Promise<boolean>, what: string): Promise<void> {
  const end = Date.now() + 2000;
  while (!(await ready())) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 0));
  }
}

/** Wait until a boot is starting (each one leaves `boots` once the test settles it). */
function nextBoot(engine: FakeEngine, hash?: string): Promise<void> {
  return until(() => !!engine.boots[0] && (!hash || engine.boots[0].req.hash === hash), "a boot");
}

/** Wait for a notice that matches. */
function notice(app: Controller, text: RegExp): Promise<void> {
  return until(() => text.test(app.state.toast?.text ?? ""), `a notice like ${text}`);
}

/** Wait until the saved data names this bank (or none), in a save newer than revision `after`. */
function savedBank(db: Db, hash: string, bankId: string | null, after = -1): Promise<void> {
  return until(async () => {
    const save = await db.getSave(hash);
    return (save?.revision ?? 0) > after && (save?.bankId ?? null) === bankId;
  }, "the saved bank");
}

/**
 * For checks that something does NOT happen: give it every chance to (many turns of promise
 * callbacks and IndexedDB requests) before looking.
 */
async function settle(): Promise<void> {
  for (let i = 0; i < 50; i++) await new Promise((r) => setTimeout(r, 0));
}

function bankFile(): File {
  const data = new Uint8Array(BANK_DATA);
  const name = "E.PIANO 1 ";
  for (let i = 0; i < 10; i++) data[118 + i] = name.charCodeAt(i);
  return new File([bulkDump(data) as Uint8Array<ArrayBuffer>], "pianos.syx");
}

beforeEach(() => {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
    removeItem: (k: string) => store.delete(k),
  });
  vi.stubGlobal("addEventListener", () => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Controller: switching firmwares", () => {
  it("a newer switch overtakes a boot still starting, without an error", async () => {
    const { app, engine, db } = setup();
    const a = entry("a", "ha");
    const b = entry("b", "hb");
    await addFirmware(app, db, a);
    await addFirmware(app, db, b);
    const playA = app.play(a);
    await nextBoot(engine);
    expect(engine.boots.map((x) => x.req.hash)).toEqual(["ha"]);
    const playB = app.play(b);
    await nextBoot(engine, "hb");
    // A's boot was cancelled when B's started.
    expect(engine.boots.map((x) => x.req.hash)).toEqual(["hb"]);
    engine.boots[0]!.resolve("none");
    await Promise.all([playA, playB]);
    expect(app.state.current?.id).toBe("b");
    expect(app.state.toast?.tone).not.toBe("error");
  });
});

describe("Controller: performance readouts", () => {
  let clock = 0;
  const sample = (over: Partial<EngineStats> = {}): EngineStats => ({
    run: 1, interval: 1000, speed: 1, load: 0.4, starved: 0, jitRegions: 1, jitFailed: 0, jitError: "", jitBytes: 0,
    jitCompileMs: 0, uptimeMs: 1000, halted: false, playing: true, at: (clock += 1000), ...over,
  });

  it("logs the firmware playing, and starts a new log for each new run", async () => {
    const { app, engine, db } = setup();
    const a = entry("a", "ha");
    const b = entry("b", "hb");
    await addFirmware(app, db, a);
    await addFirmware(app, db, b);
    const playA = app.play(a);
    await nextBoot(engine);
    engine.boots[0]!.resolve("none");
    await playA;
    expect(app.perfReport()).toBeNull();
    engine.events.stats(sample({ load: 0.4, starved: 2 }));
    engine.events.stats(sample({ load: 0.6 }));
    expect(app.state.perf).toMatchObject({ points: [{ load: 0.4 }, { load: 0.6 }], dropouts: 2, ms: 2000 });
    expect(app.perfReport()).toMatch(/Firmware: a .*\(ha\)/);
    const playB = app.play(b);
    await nextBoot(engine, "hb");
    engine.boots[0]!.resolve("none");
    await playB;
    expect(app.state.stats).toBeNull();
    engine.events.stats(sample({ run: 2, load: 0.1 }));
    expect(app.state.perf).toMatchObject({ points: [{ load: 0.1 }], dropouts: 0, ms: 1000 });
  });

  it("goes on with the log of a firmware that plays on after a switch fails", async () => {
    const { app, engine, db } = setup();
    const a = entry("a", "ha");
    const b = entry("b", "hb");
    await addFirmware(app, db, a);
    await addFirmware(app, db, b);
    const playA = app.play(a);
    await nextBoot(engine);
    engine.boots[0]!.resolve("none");
    await playA;
    engine.events.stats(sample({ starved: 3 }));
    const playB = app.play(b);
    await nextBoot(engine, "hb");
    engine.boots.splice(0)[0]!.reject(new Error("It crashed at start."));
    await playB;
    expect(app.state.current?.id).toBe("a");
    // The same run of A: its log goes on.
    engine.events.stats(sample());
    expect(app.state.perf).toMatchObject({ dropouts: 3, ms: 2000 });
  });

  it("saves the report as a file where it cannot be copied", async () => {
    const { app, engine, db } = setup();
    const a = entry("a", "ha");
    await addFirmware(app, db, a);
    const playA = app.play(a);
    await nextBoot(engine);
    engine.boots[0]!.resolve("none");
    await playA;
    engine.events.stats(sample());
    const writeText = vi.fn().mockRejectedValue(new Error("not allowed"));
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    const click = vi.fn();
    vi.stubGlobal("document", { createElement: () => ({ click, remove() {} }), body: { append() {} } });
    vi.stubGlobal("URL", { createObjectURL: () => "blob:x", revokeObjectURL() {} });
    await app.copyPerfReport();
    expect(writeText).toHaveBeenCalledOnce();
    expect(click).toHaveBeenCalledOnce();
    expect(app.state.toast?.text).toMatch(/saved as vaver-performance\.txt/);
  });
});

describe("Controller: screenshots", () => {
  /** Plays firmware "a" with a red screen, catching what is drawn and downloaded. */
  async function screenshotSetup() {
    const { app, engine, db } = setup();
    const a = entry("a", "ha");
    await addFirmware(app, db, a);
    const playing = app.play(a);
    await nextBoot(engine);
    engine.boots[0]!.resolve("none");
    await playing;
    const drawn: { width: number; data: Uint8ClampedArray }[] = [];
    const saved: { download: string; href: string }[] = [];
    vi.stubGlobal("ImageData", class { constructor(readonly data: Uint8ClampedArray, readonly width: number) {} });
    vi.stubGlobal("URL", { createObjectURL: () => "blob:x", revokeObjectURL() {} });
    vi.stubGlobal("document", {
      body: { append() {} },
      createElement: (tag: string) => tag === "canvas"
        ? { getContext: () => ({ putImageData: (img: { width: number; data: Uint8ClampedArray }) => drawn.push(img) }), toDataURL: () => "data:image/png;base64,iVBORw==" }
        : (() => { const link = { download: "", href: "", click() {}, remove() {} }; saved.push(link); return link; })(),
    });
    return { app, engine, db, drawn, saved };
  }

  /** A phone whose share sheet ends with `outcome`. */
  function phone(outcome: () => Promise<void>) {
    const share = vi.fn((_data: ShareData) => outcome());
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: q === "(pointer: coarse)" }));
    vi.stubGlobal("navigator", { ...navigator, canShare: () => true, share });
    return share;
  }

  it("saves the screen as a PNG named after the firmware, or says there is none yet", async () => {
    const { app, engine, drawn, saved } = await screenshotSetup();
    app.screenshot();
    expect(app.state.toast?.text).toMatch(/no screen to capture/);
    expect(saved).toHaveLength(0);
    engine.screen = new Uint16Array(240 * 240).fill(0xf800);
    app.screenshot();
    expect(drawn[0]!.width).toBe(720);
    expect(Array.from(drawn[0]!.data.subarray(0, 4))).toEqual([255, 0, 0, 255]);
    expect(saved[0]!.download).toMatch(/^a-\d{4}-\d\d-\d\d-\d\d-\d\d-\d\d\.png$/);
    expect(app.state.toast?.text).toMatch(/Screenshot saved as a-/);
  });

  it("hands it to a phone's share sheet, and downloads it only if sharing fails", async () => {
    const { app, engine, saved } = await screenshotSetup();
    engine.screen = new Uint16Array(240 * 240);
    const share = phone(() => Promise.resolve());
    app.screenshot();
    await Promise.resolve();
    expect(share).toHaveBeenCalledOnce();
    expect(share.mock.calls[0]![0].files![0]!.name).toMatch(/^a-.*\.png$/);
    expect(saved).toHaveLength(0);

    phone(() => Promise.reject(new DOMException("closed", "AbortError")));
    app.screenshot();
    await new Promise((r) => setTimeout(r));
    expect(saved).toHaveLength(0);

    phone(() => Promise.reject(new DOMException("denied", "NotAllowedError")));
    app.screenshot();
    await new Promise((r) => setTimeout(r));
    expect(saved).toHaveLength(1);
    expect(app.state.toast?.text).toMatch(/Screenshot saved as a-/);
  });

  it("waits for a switch to start or give up, so the screen is never saved under the wrong name", async () => {
    const { app, engine, db, saved } = await screenshotSetup();
    const b = entry("b", "hb");
    await addFirmware(app, db, b);
    engine.screen = new Uint16Array(240 * 240);
    const playB = app.play(b);
    await nextBoot(engine, "hb");
    expect(app.state.current?.id).toBe("b");
    app.screenshot();
    expect(app.state.toast?.text).toMatch(/still starting/);
    expect(saved).toHaveLength(0);
    // The switch fails and A plays on: its screen is A's again.
    engine.boots.splice(0)[0]!.reject(new Error("It crashed at start."));
    await playB;
    expect(app.state.current?.id).toBe("a");
    app.screenshot();
    expect(saved[0]!.download).toMatch(/^a-/);
  });

  it("says so when the browser can't draw it", async () => {
    const { app, engine, saved } = await screenshotSetup();
    engine.screen = new Uint16Array(240 * 240);
    vi.stubGlobal("document", { createElement: () => ({ getContext: () => null }) });
    app.screenshot();
    expect(app.state.toast).toMatchObject({ text: expect.stringMatching(/couldn't draw/) });
    expect(saved).toHaveLength(0);
  });
});

describe("Controller: DX7 banks", () => {
  it("loads a bank once, keeps it in the saved data, and does not load it again", async () => {
    const { app, engine, db } = setup();
    const fw = entry("mvave", "hm");
    await addFirmware(app, db, fw);
    const first = app.play(fw);
    await nextBoot(engine);
    engine.boots[0]!.resolve("none");
    await first;
    const bank = await app.addBank(bankFile());
    expect(bank?.names[0]).toBe("E.PIANO 1");

    const using = app.useBank(bank!.id);
    await nextBoot(engine);
    expect(engine.requests.at(-1)?.syx?.length).toBe(BANK_DATA + 8);
    const savesBefore = engine.saves;
    // The voices the bank put into flash, as the firmware's next save would hold them.
    const voices: Sector[] = [{ at: 0x1000, data: new Uint8Array([7, 8, 9]) }];
    engine.snapshot = voices;
    engine.boots[0]!.resolve("loaded");
    await using;
    await notice(app, /patch memory/);
    expect(app.state.bankId).toBe(bank!.id);
    // Saved at once, so the saved data holds the bank even if the firmware writes nothing.
    expect(engine.saves).toBeGreaterThan(savesBefore);
    expect(app.state.toast?.text).toMatch(/patch memory/);
    expect((await db.getSave(fw.hash))?.sectors).toEqual(voices);

    // The next start restores the saved data, and the bank is not loaded over it again.
    const again = app.restart();
    await nextBoot(engine);
    expect(engine.requests.at(-1)?.syx).toBeNull();
    expect(engine.requests.at(-1)?.sectors).toEqual(voices);
    engine.boots[0]!.resolve("none");
    await again;
    expect(app.state.bankId).toBe(bank!.id);

    // Removing the library copy leaves the voices in the firmware; re-adding it shows Load again.
    await app.removeBank(bank!.id);
    expect(app.state.bankId).toBe(bank!.id);
    await app.addBank(bankFile());
    expect(app.state.banks.map((b) => b.id)).toEqual([bank!.id]);
  });

  it("says the bank is kept at the next save when saving it at once fails", async () => {
    const { app, engine, db } = setup();
    const fw = entry("mvave", "hm");
    await addFirmware(app, db, fw);
    const first = app.play(fw);
    await nextBoot(engine);
    engine.boots[0]!.resolve("none");
    await first;
    const bank = await app.addBank(bankFile());

    const using = app.useBank(bank!.id);
    await nextBoot(engine);
    vi.spyOn(engine, "saveNow").mockRejectedValueOnce(new Error("No firmware is playing."));
    engine.boots[0]!.resolve("loaded");
    await using;
    await notice(app, /kept in the saved data the next time/);
    expect(app.state.bankId).toBe(bank!.id);
  });

  it("a Load whose restart does not happen is dropped, not kept for a later start", async () => {
    const { app, engine, db } = setup();
    const fw = entry("mvave", "hm");
    await addFirmware(app, db, fw);
    const first = app.play(fw);
    await nextBoot(engine);
    engine.boots[0]!.resolve("none");
    await first;
    const bank = await app.addBank(bankFile());

    // Leaving needs a save; while saves fail, the restart keeps the firmware playing.
    const putSave = vi.spyOn(db, "putSave").mockRejectedValue(new Error("quota"));
    const requests = engine.requests.length;
    await app.useBank(bank!.id);
    await settle();
    expect(engine.requests.length).toBe(requests);

    putSave.mockRestore();
    const again = app.restart();
    await nextBoot(engine);
    expect(engine.requests.at(-1)?.syx).toBeNull();
    engine.boots[0]!.resolve("none");
    await again;
  });

  it("a restart cancelled before it starts leaves the running firmware's bank as it was", async () => {
    const { app, engine, db } = setup();
    const fw = entry("mvave", "hm");
    const other = entry("other", "ho");
    await addFirmware(app, db, fw);
    await addFirmware(app, db, other);
    const first = app.play(fw);
    await nextBoot(engine);
    engine.boots[0]!.resolve("none");
    await first;
    const bank = await app.addBank(bankFile());
    const using = app.useBank(bank!.id);
    await nextBoot(engine);
    engine.boots[0]!.resolve("loaded");
    await using;
    await savedBank(db, fw.hash, bank!.id);
    // The restart reads a save that says otherwise (as when saves after the load failed).
    const getSave = db.getSave.bind(db);
    vi.spyOn(db, "getSave").mockImplementation(async (hash) => {
      const save = await getSave(hash);
      return save && { ...save, bankId: null };
    });

    const restarting = app.restart();
    await nextBoot(engine, fw.hash);
    const switching = app.play(other); // cancels the restart before it starts
    await nextBoot(engine, other.hash);
    await restarting;
    engine.boots[0]!.resolve("none");
    await switching;
    vi.mocked(db.getSave).mockRestore();
    // The session that ran on keeps its bank for what it saves (checked in that new save).
    const before = (await db.getSave(fw.hash))?.revision ?? 0;
    engine.events.saved(fw.hash, []);
    await savedBank(db, fw.hash, bank!.id, before);
  });

  it("says so when the bank asked for was removed before the restart used it", async () => {
    const { app, engine, db } = setup();
    const fw = entry("mvave", "hm");
    await addFirmware(app, db, fw);
    const first = app.play(fw);
    await nextBoot(engine);
    engine.boots[0]!.resolve("none");
    await first;
    const bank = await app.addBank(bankFile());
    const using = app.useBank(bank!.id);
    await app.removeBank(bank!.id);
    await nextBoot(engine);
    expect(engine.requests.at(-1)?.syx).toBeNull();
    engine.boots[0]!.resolve("none");
    await using;
    expect(app.state.toast?.text).toMatch(/removed from the library/);
  });

  it("does not load a bank that another tab removed since this one listed it", async () => {
    const { app, engine, db } = setup();
    const fw = entry("mvave", "hm");
    await addFirmware(app, db, fw);
    const first = app.play(fw);
    await nextBoot(engine);
    engine.boots[0]!.resolve("none");
    await first;
    const bank = await app.addBank(bankFile());
    await db.setValue("banks", []); // removed in another tab

    const using = app.useBank(bank!.id);
    await nextBoot(engine);
    expect(engine.requests.at(-1)?.syx).toBeNull();
    engine.boots[0]!.resolve("none");
    await using;
    expect(app.state.toast?.text).toMatch(/removed from the library/);
    expect(app.state.banks).toEqual([]);
  });

  it("erasing the saved data, or restoring a backup over it, shows no bank loaded", async () => {
    const { app, engine, db } = setup();
    const fw = entry("mvave", "a".repeat(64)); // a backup names its firmware by a full SHA-256
    await addFirmware(app, db, fw);
    const first = app.play(fw);
    await nextBoot(engine);
    engine.boots[0]!.resolve("none");
    await first;
    const bank = await app.addBank(bankFile());
    const using = app.useBank(bank!.id);
    await nextBoot(engine);
    engine.boots[0]!.resolve("loaded");
    await using;
    await savedBank(db, fw.hash, bank!.id);

    const erasing = app.eraseSave();
    await nextBoot(engine);
    engine.boots[0]!.resolve("none");
    await erasing;
    expect(app.state.bankId).toBeNull();
    expect(engine.requests.at(-1)?.syx).toBeNull();

    // Loaded again, then a backup restored over it: which bank that holds is not known.
    const using2 = app.useBank(bank!.id);
    await nextBoot(engine);
    engine.boots[0]!.resolve("loaded");
    await using2;
    await savedBank(db, fw.hash, bank!.id);
    expect(app.state.bankId).toBe(bank!.id);
    const backup = exportSave({ hash: fw.hash, name: fw.name, package: null, sectors: [] });
    const restoring = app.importBackup(new File([backup], "b.fm1save"));
    await nextBoot(engine);
    engine.boots[0]?.resolve("none");
    await restoring;
    expect(app.state.toast?.text).toMatch(/Restored/);
    expect(app.state.bankId).toBeNull();
  });

  it("a firmware with no patch memory starts without the bank and says so", async () => {
    const { app, engine, db } = setup();
    const fw = entry("other", "ho");
    await addFirmware(app, db, fw);
    const first = app.play(fw);
    await nextBoot(engine);
    engine.boots[0]!.resolve("none");
    await first;
    const bank = await app.addBank(bankFile());

    const using = app.useBank(bank!.id);
    await nextBoot(engine);
    engine.boots[0]!.resolve("unsupported");
    await using;
    await notice(app, /no DX7 patch memory/);
    expect(app.state.bankId).toBeNull();
    expect(app.state.toast?.text).toMatch(/no DX7 patch memory/);

    const again = app.restart();
    await nextBoot(engine);
    expect(engine.requests.at(-1)?.syx).toBeNull();
    engine.boots[0]!.resolve("none");
    await again;
  });
});

describe("Controller: files opened with Vaver or shared to it", () => {
  const fwFile = (name = "mine.fwsc") => new File([fakePackage() as Uint8Array<ArrayBuffer>], name);

  it("adds a firmware and waits for a tap to play it", async () => {
    const { app, engine } = setup();
    await app.receive([fwFile()]);
    expect(app.state.library.map((e) => e.name)).toEqual(["mine"]);
    expect(app.state.pending?.name).toBe("mine");
    expect(app.state.sheet).toBeNull();
    expect(engine.requests).toHaveLength(0); // nothing plays without a tap
  });

  it("offers to play it when a firmware is already playing", async () => {
    const { app, engine, db } = setup();
    const fw = entry("other", "h1");
    await addFirmware(app, db, fw);
    const playing = app.play(fw);
    await nextBoot(engine);
    engine.boots[0]!.resolve("none");
    await playing;

    await app.receive([fwFile(), bankFile()]);
    expect(app.state.current?.name).toBe("other");
    expect(app.state.pending).toBeNull();
    expect(app.state.toast?.action?.label).toBe("Play");
    // The bank that came with it is mentioned too.
    expect(app.state.toast?.text).toMatch(/mine is in your library\. The bank is in your bank library\./);
  });

  it("adds a bank to the bank library and shows it", async () => {
    const { app } = setup();
    await app.receive([bankFile()]);
    expect(app.state.banks).toHaveLength(1);
    expect(app.state.sheet).toBe("settings");
  });

  it("says which file is not a firmware, and keeps the rest", async () => {
    const { app } = setup();
    await app.receive([new File([new Uint8Array(10)], "notes.txt"), bankFile(), new File([new Uint8Array(8)], "bad.syx")]);
    expect(app.state.banks).toHaveLength(1);
    expect(app.state.library).toHaveLength(0);
    // The final notice names every file that was not added, banks included.
    expect(app.state.toast?.tone).toBe("error");
    expect(app.state.toast?.text).toMatch(/The bank is in your bank library\. Not added: notes\.txt: .+; bad\.syx: /);
  });

  it("says so when a share brings nothing it can use", async () => {
    vi.stubGlobal("location", new URL("https://vaver.test/?share-target=123-abc"));
    vi.stubGlobal("history", { replaceState: () => {} });
    vi.stubGlobal("fetch", () => Promise.reject(new Error("offline")));
    const { app } = setup();
    await app.init();
    expect(app.state.toast?.tone).toBe("error");
    expect(app.state.toast?.text).toMatch(/had no firmware, bank or https link/);
  });

  it("keeps a share stored until it is in the library", async () => {
    // A small Cache Storage: what the service worker stored for share "7-abc".
    const store = new Map<string, Response>();
    const base = "https://vaver.test/";
    store.set(`${base}shared/7-abc/file-0`, new Response(fakePackage() as Uint8Array<ArrayBuffer>, { headers: { "x-name": "kept.fwsc" } }));
    const cache = {
      keys: async () => [...store.keys()].map((u) => new Request(u)),
      match: async (r: Request) => store.get(r.url)?.clone(),
      delete: async (r: Request) => store.delete(r.url),
    };
    vi.stubGlobal("caches", { open: async () => cache });
    vi.stubGlobal("location", new URL(`${base}?share-target=7-abc`));
    const cleared: number[] = [];
    vi.stubGlobal("history", { replaceState: () => cleared.push(store.size) });
    vi.stubGlobal("fetch", () => Promise.reject(new Error("offline")));
    const { app, db } = setup();
    const addToLibrary = db.addToLibrary.bind(db);
    let storedWhileSaving = -1;
    vi.spyOn(db, "addToLibrary").mockImplementation(async (...args) => {
      storedWhileSaving = store.size; // a page closed now could still read the share again
      return addToLibrary(...args);
    });
    await app.init();
    expect(app.state.pending?.name).toBe("kept");
    expect(storedWhileSaving).toBe(1);
    expect(cleared).toEqual([1]); // the address went only once the firmware was in the library
    expect(store.size).toBe(0);
  });

  it("puts an update off when files arrive while the work is being stored", async () => {
    const { app } = setup();
    const update = vi.fn();
    // Asked once the work is stored, not before.
    const order: string[] = [];
    const saveAll = app.saveAll.bind(app);
    vi.spyOn(app, "saveAll").mockImplementation(async (...args) => {
      order.push("save");
      return saveAll(...args);
    });
    expect(await app.applyUpdate(update, () => (order.push("quiet"), false))).toBe(false);
    expect(order).toEqual(["save", "quiet"]);
    expect(update).not.toHaveBeenCalled();
    expect(await app.applyUpdate(update)).toBe(true);
    expect(update).toHaveBeenCalledOnce();
  });

  it("offers the shared link when none of the files could be added", async () => {
    vi.stubGlobal("location", new URL("https://vaver.test/"));
    const { app } = setup();
    await app.receive([new File([new Uint8Array(10)], "page.html")], "https://example.com/fw.fwsc", ["gone.fwsc: it could not be read"]);
    expect(app.state.toast?.action?.label).toBe("Open");
    expect(app.state.toast?.text).toMatch(/Not added: gone\.fwsc: it could not be read; page\.html: .+ Tap "Open"/);
  });

  it("offers to download a shared link", async () => {
    vi.stubGlobal("location", new URL("https://vaver.test/"));
    const { app } = setup();
    await app.receive([], "https://example.com/fw.fwsc");
    expect(app.state.toast?.action?.label).toBe("Open");
    expect(app.state.sheet).toBe("library");
  });
});

describe("Controller: saved work that cannot be read", () => {
  it("does not start a firmware whose saved work cannot be read", async () => {
    const { app, engine, db } = setup();
    await addFirmware(app, db, entry("fw", "h1"));
    await db.putSave({ hash: "h1", sectors: [{ at: 0x2000, data: new Uint8Array([1]) }], revision: 3, updatedAt: 1 });
    vi.spyOn(db, "getSave").mockRejectedValue(new Error("unreadable"));
    await app.play(app.state.library[0]!);
    expect(engine.requests).toHaveLength(0);
    expect(app.state.toast?.text).toMatch(/could not be read, so it was not started/);
    vi.mocked(db.getSave).mockRestore();
    expect((await db.getSave("h1"))?.revision).toBe(3);
  });
});

describe("Controller: watching a firmware build", () => {
  /** A build file whose contents the test changes, as a compiler writing it would. */
  class Build {
    readonly name = "my-fw.fwsc";
    bytes = fakePackage(4096);
    modified = 1;
    fail: Error | null = null;
    /** Reading the bytes fails this many more times (the file changed while it was read). */
    unreadable = 0;
    write(bytes: Uint8Array): void {
      this.bytes = bytes;
      this.modified++;
    }
    getFile(): Promise<File> {
      if (this.fail) return Promise.reject(this.fail);
      const file = new File([this.bytes as Uint8Array<ArrayBuffer>], this.name, { lastModified: this.modified });
      const read = file.arrayBuffer.bind(file);
      file.arrayBuffer = () => {
        if (this.unreadable <= 0) return read();
        this.unreadable--;
        return Promise.reject(new Error("The file changed while it was read."));
      };
      return Promise.resolve(file);
    }
  }

  /** Watch `build` and let its first start finish. */
  async function watched(app: Controller, engine: FakeEngine, build: Build): Promise<string> {
    const watching = app.watchBuild(build);
    await nextBoot(engine);
    engine.boots[0]!.resolve("none");
    await watching;
    return app.state.current!.hash;
  }

  it("plays each new build in place of the last, starting from its latest work", async () => {
    const { app, engine, db } = setup();
    const build = new Build();
    const first = await watched(app, engine, build);
    expect(app.state.watching).toBe("my-fw.fwsc");
    expect(app.state.current?.name).toBe("my-fw");

    // The firmware saves some work.
    const voices: Sector[] = [{ at: 0x2000, data: new Uint8Array([1, 2, 3]) }];
    engine.events.saved(first, voices);
    await until(async () => (await db.getSave(first))?.sectors.length === 1, "the save");

    // Unchanged: nothing restarts.
    const requests = engine.requests.length;
    await app.checkBuild();
    await settle();
    expect(engine.requests.length).toBe(requests);

    // Half written: not a whole package yet, so nothing restarts either.
    build.write(new Uint8Array(100));
    await app.checkBuild();
    await app.checkBuild();
    await settle();
    expect(engine.requests.length).toBe(requests);

    // A new build starts in its place once it stops changing, from what the last build holds
    // when it is paused for the switch (written after its last save).
    const latest: Sector[] = [{ at: 0x2000, data: new Uint8Array([4, 5, 6]) }];
    engine.snapshot = latest;
    build.write(fakePackage(8192));
    await app.checkBuild(); // still changing at this look
    await settle();
    expect(engine.requests.length).toBe(requests);
    const checking = app.checkBuild();
    await nextBoot(engine);
    expect(engine.requests.at(-1)?.sectors).toEqual(latest);
    engine.boots[0]!.resolve("none");
    await checking;
    const second = app.state.current!.hash;
    expect(second).not.toBe(first);
    // One entry for the build, and the last build is not kept as one of its own.
    expect(app.state.library.map((e) => [e.id, e.source])).toEqual([["dev:my-fw", "dev"]]);
    expect(app.state.toast?.text).toMatch(/Playing the build of/);
    // Its package is gone; its saved work is not copied, the new build's saves take over.
    expect(await db.getPackage(first)).toBeUndefined();
    expect(await db.getSave(second)).toBeUndefined();
    app.stopWatching();
  });

  it("does not start a build whose saved work cannot be read", async () => {
    const { app, engine, db } = setup();
    const build = new Build();
    const first = await watched(app, engine, build);
    engine.events.saved(first, [{ at: 0x2000, data: new Uint8Array([1]) }]);
    await until(async () => (await db.getSave(first))?.sectors.length === 1, "the save");

    const getSave = db.getSave.bind(db);
    vi.spyOn(db, "getSave").mockImplementation((hash) => (hash === first ? getSave(hash) : Promise.reject(new Error("unreadable"))));
    build.write(fakePackage(8192));
    await app.checkBuild();
    await app.checkBuild();
    await settle();
    expect(app.state.current?.hash).toBe(first);
    expect(app.state.toast?.text).toMatch(/could not be read, so it was not started/);
    vi.mocked(db.getSave).mockRestore();
  });

  it("tries a build again when it could not be added", async () => {
    const { app, engine, db } = setup();
    const build = new Build();
    const first = await watched(app, engine, build);
    const addToLibrary = db.addToLibrary.bind(db);
    vi.spyOn(db, "addToLibrary").mockRejectedValueOnce(new Error("The device is full.")).mockImplementation(addToLibrary);
    build.write(fakePackage(8192));
    await app.checkBuild();
    await app.checkBuild();
    expect(app.state.toast?.text).toMatch(/The device is full/);
    expect(app.state.current?.hash).toBe(first);
    // The same file, at the next look: added and played this time.
    const checking = app.checkBuild();
    await nextBoot(engine);
    engine.boots[0]!.resolve("none");
    await checking;
    expect(app.state.current?.hash).not.toBe(first);
  });

  it("leaves the library alone when the watch stops while a build is on its way", async () => {
    const { app, engine, db } = setup();
    const build = new Build();
    const first = await watched(app, engine, build);
    vi.spyOn(db, "addToLibrary");
    // Stopped while the build waits in its turn, before its entry is written: the check inside
    // the turn catches it.
    const getSave = db.getSave.bind(db);
    vi.spyOn(db, "getSave").mockImplementationOnce(async (hash) => {
      app.stopWatching();
      return getSave(hash);
    });
    build.write(fakePackage(8192));
    await app.checkBuild();
    await app.checkBuild();
    await settle();
    expect(app.state.library.map((e) => e.hash)).toEqual([first]);
    expect(db.addToLibrary).not.toHaveBeenCalled();
  });

  it("lets a build's write finish when the watch stops during it, without playing it", async () => {
    const { app, engine, db } = setup();
    const build = new Build();
    const first = await watched(app, engine, build);
    const addToLibrary = db.addToLibrary.bind(db);
    vi.spyOn(db, "addToLibrary").mockImplementation((...args) => {
      app.stopWatching(); // the write has begun
      return addToLibrary(...args);
    });
    const requests = engine.requests.length;
    build.write(fakePackage(8192));
    await app.checkBuild();
    await app.checkBuild();
    await settle();
    // The new build is in the library, not played: the last one plays on.
    const [only] = app.state.library;
    expect(app.state.library).toHaveLength(1);
    expect(only?.id).toBe("dev:my-fw");
    expect(only?.hash).not.toBe(first);
    expect(engine.requests.length).toBe(requests);
    expect(app.state.current?.hash).toBe(first);
    expect(app.state.watching).toBeNull();
  });

  it("starts a new build from the last one's work after a reload, until it saves its own", async () => {
    const { app, engine, db } = setup();
    const build = new Build();
    const first = await watched(app, engine, build);
    const voices: Sector[] = [{ at: 0x2000, data: new Uint8Array([1, 2, 3]) }];
    engine.snapshot = voices;
    engine.events.saved(first, voices);
    await until(async () => (await db.getSave(first))?.sectors.length === 1, "the save");
    // The new build starts, then Vaver closes before it saves anything.
    build.write(fakePackage(8192));
    await app.checkBuild();
    const checking = app.checkBuild();
    await nextBoot(engine);
    engine.boots[0]!.resolve("none");
    await checking;
    const second = app.state.current!.hash;
    expect(await db.getSave(second)).toBeUndefined();

    const reopen = async () => {
      const again = setup(db);
      again.app.store.set({ library: await db.library() });
      const playing = again.app.play(again.app.state.library[0]!);
      await nextBoot(again.engine);
      const sectors = again.engine.requests.at(-1)!.sectors;
      again.engine.boots[0]!.resolve("none");
      await playing;
      return { ...again, sectors };
    };
    const reopened = await reopen();
    expect(reopened.app.state.current?.hash).toBe(second);
    expect(reopened.sectors).toEqual(voices);
    // Once it has saved its own, that is what it starts from.
    const own: Sector[] = [{ at: 0x2000, data: new Uint8Array([9]) }];
    reopened.engine.events.saved(second, own);
    await until(async () => (await db.getSave(second))?.sectors.length === 1, "its own save");
    expect((await reopen()).sectors).toEqual(own);
  });

  it("starts a build from the work of the last one that had any", async () => {
    const { app, engine, db } = setup();
    const build = new Build();
    const first = await watched(app, engine, build);
    const voices: Sector[] = [{ at: 0x2000, data: new Uint8Array([7]) }];
    engine.snapshot = voices;
    engine.events.saved(first, voices);
    await until(async () => (await db.getSave(first))?.sectors.length === 1, "the save");
    // A build that fails to start, so it never has work of its own.
    build.write(fakePackage(8192));
    await app.checkBuild();
    const failing = app.checkBuild();
    await nextBoot(engine);
    engine.boots.splice(0)[0]!.reject(new Error("crashed"));
    await failing;
    expect(app.state.current?.hash).toBe(first);
    // The next one carries on from the first build's work.
    build.write(fakePackage(12288));
    await app.checkBuild();
    const checking = app.checkBuild();
    await nextBoot(engine);
    expect(engine.requests.at(-1)?.sectors).toEqual(voices);
    engine.boots[0]!.resolve("none");
    await checking;
    expect(app.state.current?.hash).not.toBe(first);
  });

  it("keeps every build it may continue while the last one's work cannot be read", async () => {
    const { app, engine, db } = setup();
    const build = new Build();
    const first = await watched(app, engine, build);
    const voices: Sector[] = [{ at: 0x2000, data: new Uint8Array([5]) }];
    engine.snapshot = voices;
    engine.events.saved(first, voices);
    await until(async () => (await db.getSave(first))?.sectors.length === 1, "the save");
    // A build that fails to start, so it has no work of its own and continues the first.
    build.write(fakePackage(8192));
    await app.checkBuild();
    const failing = app.checkBuild();
    await nextBoot(engine);
    engine.boots.splice(0)[0]!.reject(new Error("crashed"));
    await failing;
    const second = app.state.library.find((e) => e.id === "dev:my-fw")!.hash;
    // Its saved work cannot be read when the next build replaces it, and turns out to be none.
    const getSave = db.getSave.bind(db);
    const spy = vi.spyOn(db, "getSave").mockImplementation((hash) => (hash === second ? Promise.reject(new Error("unreadable")) : getSave(hash)));
    build.write(fakePackage(12288));
    await app.checkBuild();
    await app.checkBuild();
    await settle();
    spy.mockRestore();
    // So the next build starts from the first build's work.
    const playing = app.play(app.state.library.find((e) => e.id === "dev:my-fw")!);
    await nextBoot(engine);
    expect(engine.requests.at(-1)?.sectors).toEqual(voices);
    engine.boots[0]!.resolve("none");
    await playing;
  });

  /** Watch a build with saved work, then let a second build of it start without saving any. */
  async function twoBuilds(app: Controller, engine: FakeEngine, db: Db, build: Build): Promise<{ first: string; second: string; voices: Sector[] }> {
    const first = await watched(app, engine, build);
    const voices: Sector[] = [{ at: 0x2000, data: new Uint8Array([3]) }];
    engine.snapshot = voices;
    engine.events.saved(first, voices);
    await until(async () => (await db.getSave(first))?.sectors.length === 1, "the save");
    build.write(fakePackage(8192));
    await app.checkBuild();
    const checking = app.checkBuild();
    await nextBoot(engine);
    engine.boots[0]!.resolve("none");
    await checking;
    return { first, second: app.state.current!.hash, voices };
  }

  /** Write the next build and let it start; the sectors it starts from. */
  async function nextBuild(app: Controller, engine: FakeEngine, build: Build): Promise<Sector[]> {
    build.write(fakePackage(12288));
    await app.checkBuild();
    const checking = app.checkBuild();
    await nextBoot(engine);
    const sectors = engine.requests.at(-1)!.sectors;
    engine.boots[0]!.resolve("none");
    await checking;
    return sectors;
  }

  it("continues a build whose saved memory is as the firmware left it, not older work", async () => {
    const { app, engine, db } = setup();
    const build = new Build();
    const { second } = await twoBuilds(app, engine, db, build);
    // The second build saves its memory with nothing changed from the firmware's own.
    engine.snapshot = [];
    engine.events.saved(second, []);
    await until(async () => (await db.getSave(second)) !== undefined, "its empty save");
    expect(await nextBuild(app, engine, build)).toEqual([]);
  });

  it("picks the work to continue once the last build is paused, not before", async () => {
    const { app, engine, db } = setup();
    const build = new Build();
    await twoBuilds(app, engine, db, build);
    // The second build has saved nothing. Its save when the next build arrives fails; the one
    // when it is paused for the switch holds its latest work.
    const latest: Sector[] = [{ at: 0x2000, data: new Uint8Array([8]) }];
    engine.snapshot = latest;
    vi.spyOn(engine, "saveNow").mockRejectedValueOnce(new Error("Busy."));
    expect(await nextBuild(app, engine, build)).toEqual(latest);
  });

  it("starts a build afresh once its saved work is erased, even after a reload", async () => {
    const { app, engine, db } = setup();
    const build = new Build();
    const { second } = await twoBuilds(app, engine, db, build);
    engine.snapshot = [];
    const erasing = app.eraseSave();
    await nextBoot(engine);
    expect(engine.requests.at(-1)?.sectors).toEqual([]);
    engine.boots[0]!.resolve("none");
    await erasing;
    // Reopened: it does not go back to the first build's work.
    const again = setup(db);
    again.app.store.set({ library: await db.library() });
    const playing = again.app.play(again.app.state.library[0]!);
    await nextBoot(again.engine);
    expect(again.engine.requests.at(-1)?.hash).toBe(second);
    expect(again.engine.requests.at(-1)?.sectors).toEqual([]);
    again.engine.boots[0]!.resolve("none");
    await playing;
  });

  it("finds the work to continue however many builds failed to start since", async () => {
    const { app, engine, db } = setup();
    const build = new Build();
    const first = await watched(app, engine, build);
    const voices: Sector[] = [{ at: 0x2000, data: new Uint8Array([6]) }];
    engine.snapshot = voices;
    engine.events.saved(first, voices);
    await until(async () => (await db.getSave(first))?.sectors.length === 1, "the save");
    for (let i = 1; i <= 20; i++) {
      build.write(fakePackage(4096 + i * 1024));
      await app.checkBuild();
      const failing = app.checkBuild();
      await nextBoot(engine);
      engine.boots.splice(0)[0]!.reject(new Error("crashed"));
      await failing;
    }
    expect(app.state.current?.hash).toBe(first);
    expect(await nextBuild(app, engine, build)).toEqual(voices);
  });

  it("starts afresh after an erase while a build that failed to start waits", async () => {
    const { app, engine, db } = setup();
    const build = new Build();
    const { second } = await twoBuilds(app, engine, db, build);
    build.write(fakePackage(12288));
    await app.checkBuild();
    const failing = app.checkBuild();
    await nextBoot(engine);
    engine.boots.splice(0)[0]!.reject(new Error("crashed"));
    await failing;
    expect(app.state.current?.hash).toBe(second);
    // Erasing the build that plays on leaves a mark, so the one waiting starts afresh too.
    engine.snapshot = [];
    const erasing = app.eraseSave();
    await nextBoot(engine);
    expect(engine.requests.at(-1)?.sectors).toEqual([]);
    engine.boots[0]!.resolve("none");
    await erasing;
    expect(await db.getSave(second)).toMatchObject({ sectors: [] });
  });

  it("tries again to remove a replaced build's package when removing it fails", async () => {
    const { app, engine, db } = setup();
    const build = new Build();
    const first = await watched(app, engine, build);
    vi.spyOn(db, "removePackage").mockRejectedValueOnce(new Error("busy"));
    const second = await nextBuild(app, engine, build).then(() => app.state.current!.hash);
    await settle();
    expect(await db.getPackage(first)).toBeDefined();
    // The next build clears away both builds before it.
    build.write(fakePackage(16384));
    await app.checkBuild();
    const checking = app.checkBuild();
    await nextBoot(engine);
    engine.boots[0]!.resolve("none");
    await checking;
    await until(async () => (await db.getPackage(first)) === undefined, "the first package to go");
    await until(async () => (await db.getPackage(second)) === undefined, "the second package to go");
  });

  it("keeps the package of a build added back while it is cleared away", async () => {
    const { app, engine, db } = setup();
    const build = new Build();
    const first = await watched(app, engine, build);
    const firstBytes = build.bytes;
    // A new build fails to start: the first plays on, so its package stays for now.
    build.write(fakePackage(8192));
    await app.checkBuild();
    const failing = app.checkBuild();
    await nextBoot(engine);
    engine.boots.splice(0)[0]!.reject(new Error("crashed"));
    await failing;
    // The first build comes back (the same bytes). While it is written to the library, it stops
    // playing and the watch is stopped, which clears away replaced builds.
    const addToLibrary = db.addToLibrary.bind(db);
    vi.spyOn(db, "addToLibrary").mockImplementationOnce(async (...args) => {
      const writing = addToLibrary(...args);
      engine.running = engine.booted = null;
      app.store.set({ current: null });
      app.stopWatching();
      return writing;
    });
    build.write(firstBytes);
    await app.checkBuild();
    await app.checkBuild();
    await settle();
    expect(app.state.library.find((e) => e.id === "dev:my-fw")?.hash).toBe(first);
    await settle();
    expect(await db.getPackage(first)).toBeDefined();
  });

  it("does not start a build empty when the last build's work cannot be read", async () => {
    const { app, engine, db } = setup();
    const build = new Build();
    const first = await watched(app, engine, build);
    const voices: Sector[] = [{ at: 0x2000, data: new Uint8Array([1]) }];
    engine.snapshot = voices;
    engine.events.saved(first, voices);
    await until(async () => (await db.getSave(first))?.sectors.length === 1, "the save");

    // No saved work can be read: the last build's, nor the new build's own.
    const spy = vi.spyOn(db, "getSave").mockRejectedValue(new Error("unreadable"));
    build.write(fakePackage(8192));
    await app.checkBuild();
    await app.checkBuild();
    await settle();
    // The last build is kept with its work, and the new one waits until that can be read.
    expect(app.state.library).toHaveLength(2);
    expect(app.state.current?.hash).toBe(first);
    expect(app.state.toast?.text).toMatch(/could not be read, so it was not started/);
    spy.mockRestore();
    const next = app.state.library.find((e) => e.id === "dev:my-fw")!;
    const playing = app.play(next);
    await nextBoot(engine);
    expect(engine.requests.at(-1)?.sectors).toEqual(voices);
    engine.boots[0]!.resolve("none");
    await playing;
  });

  it("says a build plays only when it does", async () => {
    const { app, engine } = setup();
    const build = new Build();
    await watched(app, engine, build);
    app.toast("before");
    build.write(fakePackage(8192));
    await app.checkBuild();
    const checking = app.checkBuild();
    await nextBoot(engine);
    engine.boots[0]!.reject(new Error("It crashed at start."));
    await checking;
    expect(app.state.toast?.text).toMatch(/It crashed at start/);
  });

  it("removes a replaced build's package once it no longer plays", async () => {
    const { app, engine, db } = setup();
    const build = new Build();
    const first = await watched(app, engine, build);
    build.write(fakePackage(8192));
    await app.checkBuild();
    const checking = app.checkBuild();
    await nextBoot(engine);
    engine.boots[0]!.reject(new Error("It crashed at start."));
    await checking;
    // The last build plays on, so its package stays for now.
    expect(app.state.current?.hash).toBe(first);
    expect(await db.getPackage(first)).toBeDefined();
    // Once another firmware plays in its place, it goes.
    await app.receive([new File([fakePackage(5000) as Uint8Array<ArrayBuffer>], "other.fwsc")]);
    const playing = app.play(app.state.library.find((e) => e.source === "file")!);
    await nextBoot(engine);
    engine.boots.at(-1)!.resolve("none");
    await playing;
    await until(async () => (await db.getPackage(first)) === undefined, "the package to go");
  });

  it("never leaves a build's latest work behind when the next builds come quickly", async () => {
    const { app, engine } = setup();
    const build = new Build();
    const first = await watched(app, engine, build);
    // The firmware is still writing its memory, so pausing it to save fails, again and again.
    vi.spyOn(engine, "saveNow").mockRejectedValue(new Error("Still writing."));
    const requests = engine.requests.length;
    for (const size of [8192, 12288]) {
      build.write(fakePackage(size));
      await app.checkBuild();
      await app.checkBuild();
      await settle();
      // Each new build waits: a switch it makes by itself never goes ahead unsaved.
      expect(engine.requests.length).toBe(requests);
      expect(app.state.current?.hash).toBe(first);
      expect(app.state.toast?.text).toMatch(/could not be saved/);
    }
    // A tap to play it again, after the warning, leaves anyway: that one was asked for.
    const playing = app.play(app.state.library.find((e) => e.id === "dev:my-fw")!);
    await nextBoot(engine);
    engine.boots[0]!.resolve("none");
    await playing;
    expect(app.state.current?.hash).not.toBe(first);
  });

  it("removes a replaced build's package when the build is removed", async () => {
    const { app, engine, db } = setup();
    const build = new Build();
    const first = await watched(app, engine, build);
    build.write(fakePackage(8192));
    await app.checkBuild();
    const checking = app.checkBuild();
    await nextBoot(engine);
    engine.boots.splice(0)[0]!.reject(new Error("It crashed at start."));
    await checking;
    expect(await db.getPackage(first)).toBeDefined();
    // Stopped watching, then the build is removed: what played on stops, and its package goes.
    app.stopWatching();
    await app.remove(app.state.library.find((e) => e.id === "dev:my-fw")!);
    expect(engine.running).toBeNull();
    await until(async () => (await db.getPackage(first)) === undefined, "the package to go");
  });

  it("looks again when a build changes while it is read, and stops if it stays unreadable", async () => {
    const { app, engine } = setup();
    const build = new Build();
    const first = await watched(app, engine, build);
    build.write(fakePackage(8192));
    build.unreadable = 1;
    await app.checkBuild();
    await app.checkBuild(); // read fails once
    await app.checkBuild(); // changed, as far as it knows
    const checking = app.checkBuild();
    await nextBoot(engine);
    engine.boots[0]!.resolve("none");
    await checking;
    expect(app.state.current?.hash).not.toBe(first);

    build.write(fakePackage(12000));
    build.unreadable = 99;
    for (let i = 0; i < 8 && app.state.watching; i++) await app.checkBuild();
    expect(app.state.watching).toBeNull();
    expect(app.state.toast?.text).toMatch(/Stopped watching my-fw.fwsc/);
  });

  it("stops watching a build it can no longer read", async () => {
    const { app, engine } = setup();
    const build = new Build();
    await watched(app, engine, build);
    build.fail = new Error("The file was moved.");
    await app.checkBuild();
    expect(app.state.watching).toBeNull();
    expect(app.state.toast?.text).toMatch(/Stopped watching my-fw.fwsc/);
  });
});
