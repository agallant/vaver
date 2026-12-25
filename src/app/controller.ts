// What the app does, apart from how it looks: the firmware library, booting, saving, and the
// state the screens draw.
import { BootCancelled, Engine, type EngineEvents, type EngineState, type EngineStats } from "../engine/engine";
import { LCD_SIZE, type SyxResult } from "../engine/protocol";
import { dataUrlBytes, screenPixels } from "../engine/lcd";
import { addSample, perfReport, type PerfLog } from "../engine/perf";
import {
  fetchHubCatalog, loadBundledCatalog, mergeHub, minMhzFor,
  type Catalog, type CatalogEntry,
} from "../firmware/catalog";
import { fetchPackage, fetchUrl } from "../firmware/fetch";
import { fetchStats, parseStats, type CatalogStats } from "../firmware/stats";
import { checkPackage, fileStem } from "../firmware/fwsc";
import { kindOf, takeShared } from "./shared";
import { bulkDump, parseBank } from "../firmware/syx";
import { MidiIn } from "../input/midi";
import { Db, sha256, type LibraryEntry, type SaveRecord, type Source } from "../storage/db";
import { exportSave, parseSave, type Sector } from "../storage/flash";
import { loadSettings, storeSettings, type Settings } from "./settings";
import { entryNow, findVersion, keptStart, rebindStarted, reconcileShown, startedKey, type Start } from "./reconcile";
import { Store } from "./store";


/** How long after a failed save before a switch a second try leaves the firmware anyway. */
const UNSAVED_RETRY_MS = 30_000;
export type Sheet = null | "library" | "settings";

export interface Toast {
  id: number;
  text: string;
  tone: "info" | "error";
  action?: { label: string; run: () => void };
}

export interface Download {
  received: number;
  total: number;
}

export interface Current {
  id: string;
  name: string;
  version: string;
  hash: string;
  mhz: number;
}

/** A DX7 bank kept in the patch library. */
export interface BankRecord {
  id: string;
  name: string;
  names: string[];
  /** The 4096 bytes of voice data. */
  data: Uint8Array;
  addedAt: number;
}

export interface AppState {
  sheet: Sheet;
  engine: EngineState;
  engineDetail: string;
  current: Current | null;
  /** The firmware waiting for a tap to start (sound needs a gesture). */
  pending: LibraryEntry | null;
  library: LibraryEntry[];
  catalog: Catalog | null;
  /** The firmware list could not be loaded (it can be retried). */
  catalogFailed: boolean;
  hub: "idle" | "loading" | "live" | "offline";
  /** GitHub stats for the catalog's firmwares, for sorting (the last copy read). */
  repoStats: CatalogStats | null;
  downloads: Record<string, Download>;
  stats: EngineStats | null;
  /** The current firmware's run so far, for the performance readouts. */
  perf: PerfLog | null;
  settings: Settings;
  toast: Toast | null;
  updateReady: (() => void) | null;
  online: boolean;
  /** When the current firmware's work was last saved on this device. */
  savedAt: number;
  /** Taps latch the panel's buttons and keys. */
  hold: boolean;
  /** When the current recording started, or 0. */
  recordingSince: number;
  /** The recording is being stopped and its file made. */
  recordingStopping: boolean;
  /**
   * A finished recording not yet shared, on a device that shares files instead of downloading
   * them. It stays until shared, so a toast that replaces the offer does not lose it.
   */
  unsharedRecording: File | null;
  /** DX7 banks in the patch library. */
  banks: BankRecord[];
  /** The bank last loaded into the current firmware's patch memory, if any. */
  bankId: string | null;
  /** The build file being watched for changes (firmware development), if any. */
  watching: string | null;
}

/** A firmware build on disk, read again whenever it changes (File System Access API). */
export interface BuildFile {
  readonly name: string;
  getFile(): Promise<File>;
}

/** How often a watched build is looked at, while Vaver is in view. */
const WATCH_MS = 1000;
/** Looks in a row at which a watched build cannot be read before the watch stops. */
const UNREADABLE_LOOKS = 3;

/** A build that arrives after its watch was stopped. */
class WatchStopped extends Error {}

interface Switch {
  /** Throws BootCancelled once the switch has been overtaken. */
  current(): void;
  /** Whether the switch is still the latest one. */
  live(): boolean;
  /** Await this, or BootCancelled as soon as the switch is overtaken. */
  wait<T>(p: Promise<T>): Promise<T>;
}

const HUB_CACHE = "hub-catalog";
const STATS_CACHE = "catalog-stats";
/** How long a taken update has to reload the page before the paused firmware plays on. */
const UPDATE_RELOAD_MS = 10000;
const BANKS = "banks";

export interface ControllerDeps {
  db?: Db;
  engine?: (events: EngineEvents) => Engine;
  /** How often a watched build is looked at, in ms (tests look themselves). */
  watchMs?: number;
}

/** A replaced version kept as a library entry of its own, to play or export its saved work. */
function oldVersionEntry(replaced: LibraryEntry): LibraryEntry {
  const kept: LibraryEntry = {
    ...replaced,
    id: `file:${replaced.hash.slice(0, 16)}`,
    name: `${replaced.name}${replaced.version ? ` ${replaced.version}` : ""} (old version)`,
    source: "file",
  };
  delete kept.catalogId;
  return kept;
}

export class Controller {
  readonly store: Store<AppState>;
  readonly engine: Engine;
  readonly db: Db;
  readonly midi: MidiIn;
  private stopping: Promise<void> | null = null;
  private sharing: Promise<void> | null = null;
  private toastId = 0;
  private statsRun = 0;
  private saveRevisions = new Map<string, number>();
  private saveQueue: Promise<boolean> = Promise.resolve(true);
  /** The most recently queued save, so a caller can await its own write rather than the tail. */
  private lastPersist: Promise<boolean> = Promise.resolve(true);
  /** Bumped by every firmware switch and stop, so a switch that was overtaken stops there. */
  private switchToken = 0;
  /** Rejects the waits of the switch in progress, when a stop or a newer switch overtakes it. */
  private cancelSwitch: (() => void) | null = null;
  /** What each firmware was shown as when a switch started it: restored when a switch away fails. */
  private started = new Map<string, Current>();
  /** A firmware whose work could not be saved before a switch: switching again leaves it anyway. */
  private unsaved: { session: NonNullable<Engine["running"]>; at: number } | null = null;
  /** Packages that a play() has read or is about to read, by hash: not to be removed meanwhile. */
  private playing = new Map<string, number>();
  /**
   * The library entry the latest switch is starting, until it starts or gives up, with the
   * package it starts once the version is picked.
   */
  private starting: Start | null = null;
  /** Library entries being removed: no play may pick them meanwhile. */
  private removing = new Set<string>();
  /**
   * Library changes that replace a version, and the step of a play that picks the version it
   * starts, take turns here: a play sees the library either before a replacement or after it.
   */
  private libraryTurn: Promise<unknown> = Promise.resolve();
  private savedAts = new Map<string, number>();
  /** A bank to load at the next start of this firmware: set by useBank, used up by that start. */
  private bankRequest: { hash: string; id: string } | null = null;
  /** The bank in each firmware's patch memory as it runs now, saved with its data (persist). */
  private saveBanks = new Map<string, string | null>();
  /** The start that last set a firmware's entry in saveBanks, so a cancelled one undoes only its own. */
  private saveBankOwners = new Map<string, object>();
  /** The latest change to the bank library: the next waits for it. */
  private bankChanges: Promise<unknown> = Promise.resolve();
  /** Set while an app update is being applied: no firmware starts until the page reloads. */
  private updating = false;

  /** `deps` stand in for the database and sound engine in tests. */
  constructor(readonly base: string, deps: ControllerDeps = {}) {
    this.db = deps.db ?? new Db();
    this.watchMs = deps.watchMs ?? WATCH_MS;
    this.store = new Store<AppState>({
      sheet: null,
      engine: "idle",
      engineDetail: "",
      current: null,
      pending: null,
      library: [],
      catalog: null,
      catalogFailed: false,
      hub: "idle",
      repoStats: null,
      downloads: {},
      stats: null,
      perf: null,
      settings: loadSettings(),
      toast: null,
      updateReady: null,
      online: navigator.onLine,
      savedAt: 0,
      hold: false,
      recordingSince: 0,
      recordingStopping: false,
      unsharedRecording: null,
      banks: [],
      bankId: null,
      watching: null,
    });
    this.engine = (deps.engine ?? ((events) => new Engine(events)))({
      state: (engine, detail) => this.store.set({ engine, engineDetail: detail ?? "" }),
      saved: (hash, sectors) => this.persist(hash, sectors),
      // Also when the switch that started the failed boot has already been overtaken.
      restored: () => this.reconcile(),
      // A new run (a new boot) starts a new log; a firmware restored after a failed switch goes on.
      stats: (stats) => this.store.set({ stats, perf: addSample(this.state.perf, stats) }),
      recordingEnds: (reason) => void this.stopRecording(reason),
    });
    this.midi = new MidiIn((bytes) => this.engine.midi(bytes));
    addEventListener("online", () => {
      this.store.set({ online: true });
      void this.refreshHub();
    });
    addEventListener("offline", () => this.store.set({ online: false }));
    addEventListener("pagehide", () => void this.engine.saveNow().catch(() => {}));
  }

  get state(): AppState {
    return this.store.get();
  }

  // ------------------------------------------------------------------ start-up

  async init(): Promise<void> {
    this.engine.preload();
    const [library] = await Promise.all([
      this.db.library().catch((e: unknown) => {
        this.toast(errorText(e), "error");
        return [] as LibraryEntry[];
      }),
      this.loadCatalog(),
    ]);
    const banks = await this.db.getValue<BankRecord[]>(BANKS).catch(() => undefined);
    this.store.set({ library: sortLibrary(library), banks: banks ?? [] });
    const params = new URLSearchParams(location.search);
    const fw = params.get("fw");
    const pkg = params.get("package");
    const shared = params.get("share-target");
    // A share's address stays until the share is received, so a page closed midway reopens to it.
    if (pkg || fw || shared === "failed") {
      history.replaceState(null, "", location.pathname);
    }
    if (pkg) {
      this.offerLink(pkg);
      return;
    }
    if (shared === "failed") {
      this.toast("What you shared could not be received, so nothing was added. Try sharing it again.", "error");
    } else if (shared) {
      const received = await takeShared(this.base, shared).catch(() => null);
      if (!received) {
        this.toast("What you shared could not be read, so nothing was added. Try sharing it again.", "error");
      } else if (received.files.length || received.link) {
        await this.receive(received.files, received.link);
      } else {
        this.toast("What you shared had no firmware, bank or https link in it, so nothing was added.", "error");
      }
      // Received (or reported): now it can go.
      history.replaceState(null, "", location.pathname);
      await received?.done().catch(() => {});
      if (received && (received.files.length || received.link)) return;
    }
    const wanted = fw ? library.find((e) => e.catalogId === fw || e.id === fw) : undefined;
    const last = wanted ?? library.find((e) => e.id === this.state.settings.last);
    if (last) {
      this.store.set({ pending: last });
    } else if (fw) {
      const entry = this.catalogEntry(fw);
      if (entry) this.store.set({ sheet: "library" });
    } else if (!library.length) {
      this.store.set({ sheet: "library" });
    }
  }

  /** Load the firmware list (again, after a failure). */
  async loadCatalog(): Promise<void> {
    this.store.set({ catalogFailed: false });
    try {
      let catalog = await loadBundledCatalog(this.base);
      const cached = await this.db.getValue<unknown>(HUB_CACHE).catch(() => undefined);
      if (cached) catalog = mergeHub(catalog, cached);
      const stats = parseStats(await this.db.getValue<unknown>(STATS_CACHE).catch(() => undefined));
      this.store.set({ catalog, repoStats: stats ?? this.state.repoStats });
      void this.refreshHub();
    } catch (e) {
      this.store.set({ catalogFailed: true });
      this.toast(`The firmware list did not load: ${errorText(e)}`, "error");
    }
  }

  /** Bring the catalog up to date from the Hub, when online. */
  async refreshHub(): Promise<void> {
    if (!navigator.onLine || this.state.hub === "loading") {
      if (!navigator.onLine) this.store.set({ hub: "offline" });
      return;
    }
    this.store.set({ hub: "loading" });
    void this.refreshStats();
    try {
      const hub = await fetchHubCatalog(AbortSignal.timeout(15000));
      const bundled = await loadBundledCatalog(this.base);
      this.store.set({ catalog: mergeHub(bundled, hub), hub: "live" });
      await this.db.setValue(HUB_CACHE, hub).catch(() => {});
    } catch {
      this.store.set({ hub: "offline" });
    }
  }

  /** Bring the GitHub stats up to date; the last copy stays if this fails. */
  private async refreshStats(): Promise<void> {
    const run = ++this.statsRun;
    try {
      const { stats, data } = await fetchStats(AbortSignal.timeout(15000));
      if (run !== this.statsRun) return; // a later refresh answers instead
      this.store.set({ repoStats: stats });
      await this.db.setValue(STATS_CACHE, data).catch(() => {});
    } catch {
      // Keep what we have: the sorts fall back to the catalog's order without stats.
    }
  }

  catalogEntry(id: string): CatalogEntry | undefined {
    return this.state.catalog?.firmwares.find((f) => f.id === id || f.hub === id);
  }

  // ------------------------------------------------------------------ sheets and messages

  openSheet(sheet: Sheet): void {
    this.store.set({ sheet });
  }

  toast(text: string, tone: Toast["tone"] = "info", action?: Toast["action"]): void {
    const id = ++this.toastId;
    this.store.set({ toast: { id, text, tone, action } });
    if (!action) {
      setTimeout(() => {
        if (this.state.toast?.id === id) this.store.set({ toast: null });
      }, tone === "error" ? 8000 : 4000);
    }
  }

  dismissToast(): void {
    this.store.set({ toast: null });
  }

  /** Start recording what plays. Call from a gesture. */
  startRecording(): void {
    // One unshared recording at a time: the next one would replace it.
    if (this.state.unsharedRecording || this.stopping) return;
    if (!this.engine.running) {
      this.toast("Start a firmware first, then record.");
      return;
    }
    this.engine.startRecording();
    this.store.set({ recordingSince: Date.now() });
  }

  /**
   * Stop recording and keep the WAV file: downloaded, or, on a device that shares files, held
   * for the Share button until shared. Repeated calls share the one stop in progress.
   */
  stopRecording(reason?: "full" | "failed"): Promise<void> {
    this.stopping ??= this.finishRecording(reason).finally(() => {
      this.stopping = null;
      this.store.set({ recordingSince: 0, recordingStopping: false });
    });
    return this.stopping;
  }

  private async finishRecording(reason?: "full" | "failed"): Promise<void> {
    this.store.set({ recordingStopping: true });
    const wav = await this.engine.stopRecording();
    if (!wav) {
      if (reason === "failed") this.toast("The sound engine stopped before anything was recorded.", "error");
      return;
    }
    const stamp = new Date().toISOString().slice(0, 19).replace(/[T:]/g, "-");
    const name = `${fileStem(this.state.current?.name ?? "vaver")}-${stamp}.wav`;
    const file = new File([wav], name, { type: "audio/wav" });
    const why =
      reason === "full" ? "The recording reached its 10-minute limit. "
      : reason === "failed" ? "The sound engine stopped, so the recording ended there. "
      : "";
    if (navigator.canShare?.({ files: [file] })) {
      this.store.set({ unsharedRecording: file });
      this.toast(`${why}Your recording is ready: share it to another app, or save it to Files.`, "info", {
        label: "Share",
        run: () => void this.shareRecording(),
      });
    } else {
      downloadFile(file, name);
      this.toast(`${why}Recording saved as ${name}.`);
    }
  }

  /**
   * Share the finished recording (from a gesture). It is kept if the share sheet is dismissed.
   * Repeated calls share the one share sheet in progress.
   */
  shareRecording(): Promise<void> {
    this.sharing ??= this.shareOnce().finally(() => {
      this.sharing = null;
    });
    return this.sharing;
  }

  private async shareOnce(): Promise<void> {
    const file = this.state.unsharedRecording;
    if (!file) return;
    try {
      await navigator.share({ files: [file], title: file.name });
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return;
      downloadFile(file, file.name);
    }
    if (this.state.unsharedRecording === file) this.store.set({ unsharedRecording: null });
  }

  /** Let go of a finished recording that was not shared. */
  discardRecording(): void {
    if (this.sharing) return;
    this.store.set({ unsharedRecording: null });
  }

  setHold(hold: boolean): void {
    this.store.set({ hold });
    if (hold) this.toast("Hold is on: tap buttons and keys to latch them, for combinations such as SEL + another button.");
  }

  updateSettings(patch: Partial<Settings>): void {
    const settings = { ...this.state.settings, ...patch };
    storeSettings(settings);
    this.store.set({ settings });
    if ("midiInput" in patch || "midiChannel" in patch) void this.connectMidi(true);
  }

  /**
   * Listen to the MIDI input picked in Settings. `ask`: the user asked for it (picked an input or
   * pressed Connect MIDI), so ask the browser for access even if it was refused before. Without
   * it (a firmware start), a refused access stays refused and nothing is shown.
   */
  async connectMidi(ask: boolean): Promise<void> {
    const { midiInput, midiChannel } = this.state.settings;
    try {
      await this.midi.use(midiInput, midiChannel, ask);
    } catch (e) {
      this.toast(errorText(e), "error");
    }
  }

  // ------------------------------------------------------------------ playing

  /** Start the firmware that waits for a tap. Call from the tap. */
  async startPending(): Promise<void> {
    const entry = this.state.pending;
    if (!entry) return;
    await this.play(entry);
  }

  /** Play a library entry. Call from a user gesture. Says whether this play started it. */
  async play(entry: LibraryEntry, opts: { auto?: boolean } = {}): Promise<boolean> {
    if (this.updating) {
      this.toast("Vaver is updating. It will reload in a moment.");
      return false;
    }
    const sw = this.beginSwitch();
    const unlocking = this.engine.unlock().catch(() => {});
    this.starting = { id: entry.id, hash: null };
    let counted: string | null = null;
    try {
      // From here until it settles, this play keeps its version's package and entry from being
      // replaced away (see add()).
      entry = await sw.wait(this.exclusive(() => {
        const found = this.findVersion(entry);
        if (sw.live()) {
          // The start in progress is of the entry found (a kept old version has an id of its own).
          this.starting = { id: found.id, hash: found.hash };
          counted = found.hash;
          this.playing.set(found.hash, (this.playing.get(found.hash) ?? 0) + 1);
        }
        return found;
      }));
      const bytes = await sw.wait(this.db.getPackage(entry.hash));
      if (!bytes) throw new Error(`${entry.name} is no longer on this device. Download it again from the library.`);
      await sw.wait(unlocking);
      await this.boot(entry, bytes, sw, opts.auto ?? false);
      return sw.live();
    } catch (e) {
      // Stopped or replaced by another firmware before it started: nothing went wrong.
      if (e instanceof BootCancelled) return false;
      // This switch (or one it overtook) may have paused the firmware that is still playing, or
      // shown a firmware that never started; as the latest switch, it puts that right.
      if (sw.live()) {
        this.reconcile();
        this.engine.resume();
      }
      this.toast(errorText(e), "error");
      return false;
    } finally {
      if (sw.live()) this.starting = null;
      if (counted) {
        const n = (this.playing.get(counted) ?? 1) - 1;
        if (n > 0) this.playing.set(counted, n);
        else this.playing.delete(counted);
      }
      void this.sweepBuilds();
    }
  }

  /** Run `fn` in its turn with the library changes that replace a version. */
  private exclusive<T>(fn: () => T | Promise<T>): Promise<T> {
    const run = this.libraryTurn.then(fn);
    this.libraryTurn = run.catch(() => {});
    return run;
  }

  /**
   * The library entry to play for `entry`, which a replacement may have changed since it was
   * shown: the same version (kept under an entry of its own if it was replaced), or the newer
   * version that took its place.
   */
  private findVersion(entry: LibraryEntry): LibraryEntry {
    const found = findVersion(this.state.library, entry);
    if (!found || this.removing.has(found.id)) throw new Error(`${entry.name} is no longer in your library.`);
    return found;
  }

  /**
   * Whether a firmware runs, is shown, is being started, or is what a failed start falls back
   * to: its package must stay.
   */
  private inUse(hash: string): boolean {
    return this.engine.running?.hash === hash || this.engine.booted?.hash === hash
      || this.state.current?.hash === hash || this.playing.has(hash);
  }

  /**
   * Start a firmware switch, overtaking any switch in progress. Its `wait` settles a wait at once
   * (with BootCancelled) when a stop or a newer switch overtakes it.
   */
  private beginSwitch(): Switch {
    this.cancelSwitch?.();
    // A boot of the overtaken switch that has not yet replaced the running firmware stops here.
    // One that has is the running firmware now, and this switch saves and replaces it in turn.
    this.engine.cancelStarting();
    const token = ++this.switchToken;
    const cancelled = new Promise<never>((_, reject) => {
      this.cancelSwitch = () => reject(new BootCancelled());
    });
    cancelled.catch(() => {});
    const current = () => {
      if (token !== this.switchToken) throw new BootCancelled();
    };
    return {
      current,
      live: () => token === this.switchToken,
      wait: async <T>(p: Promise<T>): Promise<T> => {
        const value = await Promise.race([p, cancelled]);
        current();
        return value;
      },
    };
  }

  /** `auto`: a switch nobody asked for (a watched build), which never leaves work unsaved. */
  private async boot(entry: LibraryEntry, bytes: Uint8Array, sw: Switch, auto: boolean): Promise<void> {
    sw.current();
    // Keep the current firmware's work before switching away from it.
    const leaving = this.engine.running;
    if (leaving) {
      let snapshotted = false;
      try {
        await sw.wait(this.engine.saveNow(true));
        snapshotted = true;
      } catch (e) {
        if (e instanceof BootCancelled) throw e;
        // Still writing its memory (or unreadable): switching now loses what it wrote since its
        // last save, so only a second try, soon after this warning, goes ahead: one asked for.
        const again = !auto && this.unsaved?.session === leaving && performance.now() - this.unsaved.at < UNSAVED_RETRY_MS;
        if (!again) {
          this.unsaved = { session: leaving, at: performance.now() };
          throw new Error(`${leaving.name}'s latest changes could not be saved: it is still writing to its memory. Switch again to leave it anyway.`, { cause: e });
        }
      }
      // The snapshot handed its sectors to persist(); a write that fails must stop the switch
      // too (persist() has said why), and a retry takes and stores a fresh snapshot.
      if (snapshotted && !(await sw.wait(this.lastPersist))) {
        // A warning about a firmware still writing does not cover this: the next try warns again.
        this.unsaved = null;
        throw new Error(`${leaving.name}'s latest changes could not be stored on this device, so it keeps playing.`);
      }
      this.unsaved = null;
    }
    await sw.wait(this.saveQueue);
    const save = await sw.wait(this.startingSave(entry));
    const loadedId = save?.bankId ?? null;
    const catalogEntry = entry.catalogId ? this.catalogEntry(entry.catalogId) : undefined;
    const mhz = Math.max(this.state.settings.mhz, minMhzFor(catalogEntry, entry.hash));
    this.saveRevisions.set(entry.hash, save?.revision ?? 0);
    // Replacements take turns with the version lookup only, so one may have finished since:
    // the version goes by the entry it has now, here and again once it has started.
    entry = entryNow(this.state.library, entry);
    this.store.set({
      pending: null,
      sheet: null,
      current: { id: entry.id, name: entry.name, version: entry.version, hash: entry.hash, mhz },
      stats: null,
      savedAt: save?.updatedAt ?? 0,
    });
    this.savedAts.set(entry.hash, save?.updatedAt ?? 0);
    if (this.state.current) this.started.set(startedKey(entry.hash, this.state.current.mhz), this.state.current);
    // A newer switch settles this one at once, even while the worklet is still booting it.
    // A bank is loaded once, over the saved data; from then on the saved data carries it, with
    // any changes the firmware saves to its voices. The request is used up by this start.
    const request = this.bankRequest?.hash === entry.hash ? this.bankRequest : null;
    if (request) this.bankRequest = null;
    // From the library as stored: another tab may have removed the bank since this one listed it.
    const stored = request ? await sw.wait(this.db.getValue<BankRecord[]>(BANKS).catch(() => undefined)) : undefined;
    if (stored) this.store.set({ banks: stored });
    const bank = request ? (stored ?? this.state.banks).find((b) => b.id === request.id) : undefined;
    // Kept from its saved data, for the saves it makes from its first one on. A start that is
    // cancelled leaves the session it would have replaced (perhaps of this same firmware) running,
    // so that one's bank is put back.
    const hadBank = this.saveBanks.has(entry.hash);
    const previousBank = this.saveBanks.get(entry.hash);
    const owner = {};
    this.saveBankOwners.set(entry.hash, owner);
    this.saveBanks.set(entry.hash, loadedId);
    const booting = this.engine.boot({
      hash: entry.hash, name: entry.name, bytes, sectors: save?.sectors ?? [], mhz, syx: bank ? bulkDump(bank.data) : null,
    });
    booting.catch(() => {});
    let syx: SyxResult;
    try {
      syx = await sw.wait(booting);
    } catch (e) {
      // Unless a newer start of this firmware has set its own since.
      if (this.saveBankOwners.get(entry.hash) === owner) {
        this.saveBankOwners.delete(entry.hash);
        if (hadBank) this.saveBanks.set(entry.hash, previousBank ?? null);
        else this.saveBanks.delete(entry.hash);
      }
      throw e;
    }
    // Shown only once this firmware runs: a switch that falls back keeps the one from before.
    this.store.set({ bankId: loadedId });
    if (bank) await this.bankLoaded(entry, bank, syx);
    else if (request) this.toast(`The bank was removed from the library, so ${entry.name} started without it.`);
    if (this.state.settings.midiInput) void this.connectMidi(false);
    // Only on the entry as it still is: one removed or replaced by a newer version meanwhile is
    // left as it is (a replacement keeps this version as an entry of its own).
    const playedAt = Date.now();
    await this.db.markPlayed(entry.id, entry.hash, playedAt).catch(() => false);
    if (!sw.live()) return;
    const now = entryNow(this.state.library, entry);
    if (now.id !== entry.id && this.state.current?.id === entry.id) {
      this.store.set((s) => (s.current ? { current: { ...s.current, id: now.id, name: now.name } } : {}));
    }
    entry = now;
    this.updateSettings({ last: entry.id });
    this.store.set((s) => ({
      library: sortLibrary(s.library.map((e) => (e.id === entry.id && e.hash === entry.hash ? { ...e, playedAt } : e))),
    }));
  }

  /**
   * The saved work a firmware starts from. A new build of the firmware in development that has
   * none of its own starts from the last build's, read here: after the last build was paused and
   * its final work stored, so nothing it wrote since an earlier save is left behind. It is not
   * copied: the new build's own saves take over from its first one. The builds it continues are
   * kept with its library entry, so this holds across a reload until then, and it is the latest of
   * them with saved work of any kind (an empty save too: memory as the firmware left it) that it
   * continues; one that never saved is passed over. If a save it needs cannot be read, the
   * firmware does not start, rather than start without work it has, or write over it.
   */
  private async startingSave(entry: LibraryEntry): Promise<SaveRecord | undefined> {
    const read = (hash: string) => this.db.getSave(hash).catch(() => {
      throw new Error(`The saved work for ${entry.name} could not be read, so it was not started. Try again.`);
    });
    const own = await read(entry.hash);
    if (own) return own;
    for (const hash of entry.continues ?? []) {
      const last = await read(hash);
      if (last) return last.sectors.length ? { ...last, hash: entry.hash, revision: 0, updatedAt: 0 } : undefined;
    }
    return undefined;
  }

  /**
   * After a switch was cancelled or failed before its firmware replaced the running one, show
   * what the engine really runs: the firmware from before, or nothing (with the start offer).
   */
  private reconcile(): void {
    const shown = reconcileShown(this.engine.running, this.state, this.started, this.state.library, this.savedAts);
    if (shown) this.store.set({ ...shown, stats: null });
  }

  /** Stop the firmware, and any switch to another still on its way. */
  private stopEngine(): void {
    this.cancelSwitch?.();
    this.cancelSwitch = null;
    this.switchToken++;
    this.starting = null;
    this.started.clear();
    this.engine.stop();
  }

  /**
   * Give up the switch in progress before its firmware is shown, and go on with the firmware
   * from before (which the switch may have paused to save it).
   */
  private cancelStart(removed: LibraryEntry): void {
    this.cancelSwitch?.();
    this.cancelSwitch = null;
    this.switchToken++;
    this.starting = null;
    this.engine.cancelStarting();
    // Too late to give up: it already runs (its play was only noting that).
    if (this.engine.running?.hash === removed.hash && this.state.current?.id === removed.id) {
      this.stopEngine();
      return;
    }
    this.reconcile();
    this.engine.resume();
  }

  /** Restart the current firmware (after a clock change, or a crash). */
  async restart(): Promise<void> {
    const id = this.state.current?.id ?? this.state.pending?.id;
    const entry = this.state.library.find((e) => e.id === id);
    if (entry) await this.play(entry);
  }

  /** Download (if needed) and play a catalog firmware. Call from a user gesture. */
  async playCatalog(entry: CatalogEntry): Promise<void> {
    const have = this.state.library.find((e) => e.catalogId === entry.id && e.version === entry.version)
      ?? this.state.library.find((e) => e.catalogId === entry.id && !navigator.onLine);
    if (have) {
      await this.play(have);
      return;
    }
    const unlocking = this.engine.unlock().catch(() => {});
    const added = await this.download(entry);
    if (!added) return;
    await unlocking;
    await this.play(added);
  }

  /** Download a catalog firmware into the library, for offline use. */
  async download(entry: CatalogEntry): Promise<LibraryEntry | null> {
    if (this.state.downloads[entry.id]) return null;
    if (entry.byo) {
      this.toast(`${entry.name} cannot be downloaded here. Get the .fwsc from ${entry.download ?? entry.repo} and open the file.`, "info");
      return null;
    }
    this.setDownload(entry.id, { received: 0, total: 0 });
    try {
      const fetched = await fetchPackage(entry, fetch, (received, total) => this.setDownload(entry.id, { received, total }));
      return await this.add(fetched.bytes, {
        source: "catalog",
        catalogId: entry.id,
        name: entry.name,
        version: fetched.version ?? entry.version,
        author: entry.author,
        url: fetched.url,
      });
    } catch (e) {
      this.toast(errorText(e), "error");
      return null;
    } finally {
      this.setDownload(entry.id, null);
    }
  }

  private setDownload(id: string, d: Download | null): void {
    this.store.set((s) => {
      const downloads = { ...s.downloads };
      if (d) downloads[id] = d;
      else delete downloads[id];
      return { downloads };
    });
  }

  /** Open a .fwsc from this device. Call from the file picker's change (a gesture). */
  async openFile(file: File): Promise<void> {
    const unlocking = this.engine.unlock().catch(() => {});
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const entry = await this.add(bytes, { source: "file", name: fileStem(file.name), version: "", author: "" });
      await unlocking;
      if (entry) await this.play(entry);
    } catch (e) {
      this.toast(errorText(e), "error");
    }
  }

  // ------------------------------------------------------------------ firmware development

  /**
   * The watched build: the file's size and time when last looked at (`seen`), when last taken
   * (`taken`, played or found not to be a package), and when it last failed to be added
   * (`failed`, so that is said once).
   */
  private watch: {
    file: BuildFile; seen: string; taken: string; failed: string; unreadable: number; timer: ReturnType<typeof setInterval>;
  } | null = null;
  private checkingBuild: Promise<void> | null = null;
  private readonly watchMs: number;
  /** A new build that starts from the work of the build it replaced: its hash, to that one's. */
  /** Replaced builds whose packages go once nothing uses them. */
  private devLeftovers = new Set<string>();

  /**
   * Play a build from disk and play it again each time the file changes, for firmware
   * development. Call from a gesture (it unlocks sound). The build keeps one library entry, and
   * each new build starts from the last one's saved work.
   */
  async watchBuild(file: BuildFile): Promise<void> {
    this.stopWatching();
    const unlocking = this.engine.unlock().catch(() => {});
    const timer = setInterval(() => void this.checkBuild(), this.watchMs);
    this.watch = { file, seen: "", taken: "", failed: "", unreadable: 0, timer };
    this.store.set({ watching: file.name });
    await unlocking;
    await this.checkBuild();
  }

  stopWatching(): void {
    if (!this.watch) return;
    clearInterval(this.watch.timer);
    this.watch = null;
    this.store.set({ watching: null });
    void this.sweepBuilds();
  }

  /** Look at the watched build; if it changed and is a whole package, play it. */
  checkBuild(): Promise<void> {
    if (this.checkingBuild) return this.checkingBuild;
    this.checkingBuild = this.readBuild().finally(() => (this.checkingBuild = null));
    return this.checkingBuild;
  }

  private async readBuild(): Promise<void> {
    const watch = this.watch;
    if (!watch || (typeof document !== "undefined" && document.visibilityState === "hidden")) return;
    const stop = (e: unknown): void => {
      // Moved, deleted or no longer allowed: stop rather than fail every second.
      if (this.watch === watch) this.stopWatching();
      this.toast(`Stopped watching ${watch.file.name}: ${errorText(e)}`, "error");
    };
    let file: File;
    try {
      file = await watch.file.getFile();
    } catch (e) {
      stop(e);
      return;
    }
    const stamp = `${file.lastModified}:${file.size}`;
    if (stamp === watch.taken) return;
    // A build is taken once it has stopped changing: the same at two looks in a row, a second
    // apart (the file picked is taken at once). The package has no length to check it against.
    const first = !watch.seen;
    if (!first && stamp !== watch.seen) {
      watch.seen = stamp;
      return;
    }
    watch.seen = stamp;
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await file.arrayBuffer());
      watch.unreadable = 0;
    } catch (e) {
      // Changed while it was read: look again. A file that stays unreadable stops the watch.
      if (++watch.unreadable >= UNREADABLE_LOOKS) stop(e);
      else watch.seen = first ? "" : "-";
      return;
    }
    if (this.watch !== watch) return;
    const check = checkPackage(bytes);
    if (!check.ok) {
      watch.taken = stamp;
      this.toast(`${file.name}: ${check.reason}`, "error");
      return;
    }
    const before = this.state.library.find((e) => e.id === `dev:${fileStem(file.name)}`);
    if (before?.hash === (await sha256(bytes)) && this.state.current?.hash === before.hash) {
      watch.taken = stamp;
      return;
    }
    let entry: LibraryEntry;
    try {
      entry = await this.add(bytes, { source: "dev", name: fileStem(file.name), version: "", author: "" }, () => this.watch === watch);
    } catch (e) {
      if (e instanceof WatchStopped) return;
      // Not taken: tried again at the next look, and said once.
      if (watch.failed !== stamp) this.toast(errorText(e), "error");
      watch.failed = stamp;
      return;
    }
    watch.taken = stamp;
    if (this.watch !== watch) return;
    if ((await this.play(entry, { auto: true })) && this.state.current?.hash === entry.hash) {
      this.toast(`Playing the build of ${new Date(file.lastModified).toLocaleTimeString()}.`);
    }
  }

  /**
   * Remove the packages of replaced builds that nothing uses any more. It takes its turn with
   * library changes, so a package being added back meanwhile is in the library when it looks.
   */
  private sweepBuilds(): Promise<void> {
    return this.exclusive(async () => {
      for (const hash of [...this.devLeftovers]) {
        if (this.inUse(hash) || this.state.library.some((e) => e.hash === hash)) continue;
        // One that fails to go stays on the list, for the next sweep to try again.
        await this.db.removePackage(hash).then(() => this.devLeftovers.delete(hash), () => {});
      }
    });
  }

  /** Offer to load the firmware at a link: the download waits for a tap, which also unlocks sound. */
  private offerLink(url: string, lead = ""): void {
    this.store.set({ sheet: "library" });
    this.toast(`${lead}Tap "Open" to load the firmware from ${new URL(url, location.href).host}.`, lead ? "error" : "info", {
      label: "Open",
      run: () => void this.openUrl(url),
    });
  }

  /**
   * Files and links that reach Vaver from the system: opened with it, or shared to it. They come
   * without a tap, so nothing plays yet: firmware joins the library and waits for a tap, and banks
   * join the bank library. One notice at the end says what was added and names each file that
   * was not (with those in `failed`, files that could not even be read).
   */
  async receive(files: File[], link: string | null = null, failed: string[] = []): Promise<void> {
    let firmware: LibraryEntry | null = null;
    let banks = 0;
    const errors = [...failed];
    for (const file of files) {
      try {
        if (kindOf(file.name) === "bank") {
          await this.addBankFile(file);
          banks++;
        } else {
          const bytes = new Uint8Array(await file.arrayBuffer());
          firmware = await this.add(bytes, { source: "file", name: fileStem(file.name), version: "", author: "" });
        }
      } catch (e) {
        errors.push(`${file.name}: ${errorText(e)}`);
      }
    }
    const notes = [
      banks ? (banks === 1 ? "The bank is in your bank library." : `${banks} banks are in your bank library.`) : "",
      errors.length ? `Not added: ${errors.join("; ")}` : "",
    ].filter(Boolean).join(" ");
    const tone = errors.length ? "error" : "info";
    if (firmware) {
      const entry = firmware;
      if (this.state.current || this.starting) {
        this.toast(`${entry.name} is in your library.${notes ? ` ${notes}` : ""}`, tone, { label: "Play", run: () => void this.play(entry) });
      } else {
        // The big Play button offers it; the sheet stays shut so nothing hides that.
        this.store.set({ pending: entry, sheet: null });
        if (notes) this.toast(notes, tone);
      }
    } else if (banks) {
      this.store.set({ sheet: "settings" });
      this.toast(notes, tone);
    } else if (link) {
      this.offerLink(link, errors.length ? `${notes} ` : "");
    } else if (errors.length) {
      this.toast(notes, "error");
    }
  }

  /** Open a package from any https link that allows it. */
  async openUrl(url: string): Promise<void> {
    const unlocking = this.engine.unlock().catch(() => {});
    const key = `url:${url}`;
    this.setDownload(key, { received: 0, total: 0 });
    try {
      const fetched = await fetchUrl(url, fetch, (received, total) => this.setDownload(key, { received, total }));
      const entry = await this.add(fetched.bytes, {
        source: "url", name: fileStem(new URL(fetched.url).pathname), version: "", author: "", url: fetched.url,
      });
      await unlocking;
      if (entry) await this.play(entry);
    } catch (e) {
      this.toast(errorText(e), "error");
    } finally {
      this.setDownload(key, null);
    }
  }

  /** Add a package to the library. With `guard`, nothing changes once it says no. */
  private async add(
    bytes: Uint8Array,
    meta: { source: Source; name: string; version: string; author: string; catalogId?: string; url?: string },
    guard?: () => boolean,
  ): Promise<LibraryEntry> {
    const check = checkPackage(bytes);
    if (!check.ok) throw new Error(check.reason);
    const hash = await sha256(bytes);
    return this.exclusive(() => this.replace(bytes, hash, meta, guard));
  }

  /** add(), in its turn: no play picks a version meanwhile, so what is in use stays so. */
  private async replace(
    bytes: Uint8Array,
    hash: string,
    meta: { source: Source; name: string; version: string; author: string; catalogId?: string; url?: string },
    guard?: () => boolean,
  ): Promise<LibraryEntry> {
    if (guard && !guard()) throw new WatchStopped();
    // A watched build keeps one entry, whatever its contents, so each new build replaces it.
    const id = meta.catalogId
      ? `catalog:${meta.catalogId}`
      : meta.source === "dev" ? `dev:${meta.name}` : `${meta.source}:${hash.slice(0, 16)}`;
    const previous = this.state.library.find((e) => e.id === id);
    const entry: LibraryEntry = {
      id,
      hash,
      name: meta.name,
      version: meta.version,
      author: meta.author,
      source: meta.source,
      ...(meta.catalogId ? { catalogId: meta.catalogId } : {}),
      ...(meta.url ? { url: meta.url } : {}),
      size: bytes.length,
      addedAt: previous?.addedAt ?? Date.now(),
      playedAt: previous?.playedAt ?? 0,
    };
    // A newer version replaces the old package. Its saved work stays, by the old package's hash,
    // but the new version starts without it (it may not even read the old layout). So an old
    // version with saved work is kept as a library entry of its own, written in the same
    // transaction as its replacement, to play or export that work.
    const replaced = previous && previous.hash !== hash ? previous : undefined;
    let hasWork = false;
    // The same package added again keeps what it continues.
    let continues = previous?.hash === hash ? previous.continues : undefined;
    if (replaced) {
      // An old version that is playing may still save work (it can go on playing after the
      // download), so it is kept. Otherwise keep it if it has saved work, or if that cannot be
      // read, rather than risk losing the work.
      const usedBefore = this.inUse(replaced.hash);
      if (this.engine.running?.hash === replaced.hash) await this.saveAll();
      await this.saveQueue;
      const oldSave = await this.db.getSave(replaced.hash).then((v) => v ?? null, () => undefined);
      // Checked before and after the waits: a play of the old version may have started meanwhile,
      // and one of another firmware may have started and then failed back to it.
      hasWork = usedBefore || this.inUse(replaced.hash) || oldSave === undefined || (oldSave?.sectors.length ?? 0) > 0;
      if (meta.source === "dev") {
        // A new build of the firmware being developed replaces the last one, and starts from its
        // work, or from what it would have started from (see startingSave(), which picks once the
        // last build has stopped), so the last build is not kept as an entry: unless its work
        // cannot be read, which is kept with it rather than lost, and the new build then does not
        // start until it can be. Its package goes once unused.
        hasWork = oldSave === undefined;
        // A last build with saved work of its own (which stays, and holds its final work once it
        // is paused) is as far back as it needs to look. One without looks on past it.
        continues = oldSave ? [replaced.hash] : [replaced.hash, ...(replaced.continues ?? [])];
        if (!hasWork) this.devLeftovers.add(replaced.hash);
      }
    }
    if (continues) entry.continues = continues;
    // A watch stopped meanwhile changes nothing. One stopped once the write below has begun lets
    // it finish: the new build is then in the library, just not played.
    if (guard && !guard()) throw new WatchStopped();
    // Plays wait for their turn until this is done, so the old version is in use now only if it
    // was before: kept in the same transaction as its replacement, or not at all.
    const k = replaced && hasWork ? oldVersionEntry(replaced) : undefined;
    await this.db.addToLibrary(entry, bytes, k ? [k] : []);
    // The old version, if it plays on, does so as its kept entry: that is what restarting it,
    // or reopening Vaver, picks.
    const rebind = k && this.state.current?.id === id && this.state.current.hash === k.hash;
    // So does a start of it still in progress, so that removing the kept entry gives it up.
    this.starting = keptStart(this.starting, id, k);
    this.store.set((s) => ({
      library: sortLibrary([...s.library.filter((e) => e.id !== id && e.id !== k?.id), entry, ...(k ? [k] : [])]),
      // A firmware waiting for a tap to start is offered as its new version.
      pending: s.pending?.id === id ? entry : s.pending,
      ...(rebind && s.current ? { current: { ...s.current, id: k.id, name: k.name } } : {}),
    }));
    if (k) {
      // Also where the old version would show again if a start of another firmware fails (it
      // still runs underneath), and what reopening Vaver picks while it is the firmware running.
      rebindStarted(this.started, id, k);
      if (rebind && this.state.current) this.started.set(startedKey(k.hash, this.state.current.mhz), this.state.current);
      const runs = [this.engine.booted, this.engine.running, this.state.current].some((r) => r?.hash === k.hash);
      if (runs && this.state.settings.last === id) this.updateSettings({ last: k.id });
    }
    if (k) {
      this.toast(`${entry.name} ${entry.version} starts without the work saved in ${replaced?.version || "the old version"}. The old version stays in your library as "${k.name}" to play or export it.`, "info");
    } else if (replaced && !this.inUse(replaced.hash) && !this.state.library.some((e) => e.hash === replaced.hash)) {
      await this.db.removePackage(replaced.hash).catch(() => {});
    }
    return entry;
  }

  async remove(entry: LibraryEntry): Promise<void> {
    // A start of this entry still in progress is given up, and the firmware from before goes
    // on; once it is the firmware running, it is stopped.
    if (this.starting?.id === entry.id) this.cancelStart(entry);
    else if (this.state.current?.id === entry.id) this.stopEngine();
    else if (this.starting && [this.engine.booted, this.engine.running].some((r) => r?.hash === entry.hash)) {
      // It still runs underneath another firmware that is starting, and comes back if that
      // start fails: it stays until the start settles, so it can be restarted then.
      this.toast(`${entry.name} is still playing while another firmware starts. Remove it once that one has started.`, "info");
      return;
    }
    this.removing.add(entry.id);
    try {
      await this.db.removeFromLibrary(entry.id);
      this.store.set((s) => ({
        library: s.library.filter((e) => e.id !== entry.id),
        current: s.current?.id === entry.id ? null : s.current,
        pending: s.pending?.id === entry.id ? null : s.pending,
      }));
    } finally {
      this.removing.delete(entry.id);
    }
    this.toast(`Removed ${entry.name}. Its saved work stays on this device.`);
    // A replaced build that played on until now goes with it.
    void this.sweepBuilds();
  }

  // ------------------------------------------------------------------ saved work

  private persist(hash: string, sectors: Sector[]): void {
    this.lastPersist = this.saveQueue = this.saveQueue.then(async () => {
      const revision = (this.saveRevisions.get(hash) ?? 0) + 1;
      this.saveRevisions.set(hash, revision);
      const updatedAt = Date.now();
      try {
        await this.db.putSave({ hash, sectors, revision, updatedAt, bankId: this.saveBanks.get(hash) ?? null });
        this.savedAts.set(hash, updatedAt);
        if (this.state.current?.hash === hash) this.store.set({ savedAt: updatedAt });
        return true;
      } catch (e) {
        // A warning that let the next switch leave a firmware still writing does not cover a
        // write that failed since, whichever switch (if any) was waiting for it.
        this.unsaved = null;
        this.toast(`Your changes were not saved on this device (${errorText(e)}). Export a backup to keep them.`, "error");
        return false;
      }
    });
  }

  /**
   * Save the playing firmware's work on this device now. False (after saying why) if it could
   * not be read or stored. With `pause`, the firmware stays paused after a successful save (so
   * nothing it writes later is lost), and resumes if saving failed.
   */
  async saveAll(pause = false): Promise<boolean> {
    const token = this.switchToken;
    let own: Promise<boolean> = this.saveQueue;
    if (this.engine.running) {
      try {
        await this.engine.saveNow(pause);
        // saveNow queued this call's write synchronously: wait for that one, not a later one.
        own = this.lastPersist;
      } catch (e) {
        if (pause && token === this.switchToken) this.engine.resume();
        this.toast(`Your latest changes could not be saved: ${errorText(e)}`, "error");
        return false;
      }
    }
    const stored = await own;
    // A switch that started meanwhile owns the pause now; leave it to that switch.
    if (!stored && pause && token === this.switchToken) this.engine.resume();
    return stored;
  }

  /** Take a new version of the app, once the current work is safely stored (and frozen). */
  /**
   * Store the firmware's work, then take the update. `stillQuiet` is asked again once the work is
   * stored; if it says no (files arrived meanwhile), the update waits. Says whether it went ahead.
   */
  async applyUpdate(update: () => void, stillQuiet: () => boolean = () => true): Promise<boolean> {
    if (this.updating) return false;
    // No firmware may start until the page reloads: it would run unpaused and its work be lost.
    this.updating = true;
    this.cancelSwitch?.();
    this.cancelSwitch = null;
    this.switchToken++;
    this.starting = null;
    this.engine.cancelStarting();
    if (!(await this.saveAll(true)) || !stillQuiet()) {
      this.updating = false;
      this.reconcile();
      return false;
    }
    const token = this.switchToken;
    update();
    // The new version reloads the page. If it has not after a while, play on rather than stay
    // silent (the offer stays, to try again).
    setTimeout(() => {
      this.updating = false;
      if (token === this.switchToken) {
        this.reconcile();
        this.engine.resume();
      }
    }, UPDATE_RELOAD_MS);
    return true;
  }

  /**
   * Download the current firmware's work as a .fm1save backup, read from the running firmware
   * (so it does not depend on this device's storage working).
   */
  async exportBackup(includePackage: boolean): Promise<void> {
    const cur = this.state.current;
    if (!cur) return;
    let sectors: Sector[];
    try {
      sectors = await this.engine.saveNow();
    } catch (e) {
      // Not running (or not answering): offer the last save kept on this device, named as such.
      const save = await this.db.getSave(cur.hash).catch(() => undefined);
      if (!save) {
        this.toast(`The firmware's work could not be read: ${errorText(e)}`, "error");
        return;
      }
      const when = new Date(save.updatedAt).toLocaleString();
      this.toast(`The firmware's work could not be read now (${errorText(e)}).`, "error", {
        label: `Export save from ${when}`,
        run: () => void this.writeBackup(cur, save.sectors, includePackage, save.updatedAt),
      });
      return;
    }
    await this.writeBackup(cur, sectors, includePackage, Date.now());
  }

  private async writeBackup(cur: Current, sectors: Sector[], includePackage: boolean, at: number): Promise<void> {
    const pkg = includePackage ? await this.db.getPackage(cur.hash).catch(() => undefined) : undefined;
    const text = exportSave({
      hash: cur.hash,
      name: [cur.name, cur.version].filter(Boolean).join(" "),
      package: pkg ?? null,
      sectors,
    });
    const stamp = new Date(at).toISOString().slice(0, 10);
    downloadFile(new Blob([text], { type: "application/json" }), `${fileStem(cur.name)}-${stamp}.fm1save`);
  }

  /** Restore a .fm1save backup (Vaver's or fm1-emu's), and play it. Call from a gesture. */
  async importBackup(file: File): Promise<void> {
    const unlocking = this.engine.unlock().catch(() => {});
    try {
      const save = parseSave(await file.text());
      let entry = this.state.library.find((e) => e.hash === save.hash);
      if (!entry) {
        if (!save.package) {
          throw new Error(`This backup is for "${save.name}", which is not on this device. Open that firmware first, then import the backup again.`);
        }
        if ((await sha256(save.package)) !== save.hash) throw new Error("The firmware in this backup is damaged.");
        entry = await this.add(save.package, { source: "file", name: save.name, version: "", author: "" });
      }
      this.saveRevisions.set(save.hash, (this.saveRevisions.get(save.hash) ?? 0) + 1);
      await this.saveQueue;
      if (this.state.current?.hash === save.hash) this.stopEngine();
      // Which bank the backup's patch memory holds is not known: none is shown rather than a wrong one.
      await this.db.putSave({ hash: save.hash, sectors: save.sectors, revision: this.saveRevisions.get(save.hash)!, updatedAt: Date.now() });
      await unlocking;
      await this.play(entry);
      this.toast(`Restored ${save.name}.`);
    } catch (e) {
      this.toast(errorText(e), "error");
    }
  }

  /** Erase the current firmware's saved work and start it fresh. */
  async eraseSave(): Promise<void> {
    const cur = this.state.current;
    if (!cur) return;
    this.stopEngine();
    await this.saveQueue;
    // The bank goes with it: it starts from its own voices. A build that would start from the last
    // one's work keeps an empty save instead, so it starts afresh.
    // That is the one it plays, or a newer build that failed to start in its place and would
    // continue it.
    const continued = this.state.library.some((e) => (e.hash === cur.hash && e.continues?.length) || e.continues?.includes(cur.hash));
    if (continued) await this.db.putSave({ hash: cur.hash, sectors: [], revision: 0, updatedAt: Date.now(), bankId: null });
    else await this.db.deleteSave(cur.hash);
    this.saveRevisions.delete(cur.hash);
    await this.restartById(cur.id);
  }

  private async restartById(id: string): Promise<void> {
    const entry = this.state.library.find((e) => e.id === id);
    if (entry) await this.play(entry);
  }

  // ------------------------------------------------------------------ DX7 banks

  /** Add a .syx bank to the patch library. */
  async addBank(file: File): Promise<BankRecord | null> {
    try {
      return await this.addBankFile(file);
    } catch (e) {
      this.toast(errorText(e), "error");
      return null;
    }
  }

  /** addBank(), throwing what goes wrong. */
  private async addBankFile(file: File): Promise<BankRecord> {
    const { data, names } = parseBank(new Uint8Array(await file.arrayBuffer()));
    const id = (await sha256(data)).slice(0, 16);
    return this.banksTurn(() => this.storeBank(file, id, data, names));
  }

  /**
   * Changes to the bank library take turns. Each changes the list as stored, read and written in
   * one transaction, so neither a change just before nor one from another tab is lost.
   */
  private banksTurn<T>(change: () => Promise<T>): Promise<T> {
    const run = this.bankChanges.then(change, change);
    this.bankChanges = run.catch(() => {});
    return run;
  }

  private async storeBank(file: File, id: string, data: Uint8Array, names: string[]): Promise<BankRecord> {
    let existing: BankRecord | undefined;
    const bank: BankRecord = { id, name: fileStem(file.name).replace(/\.syx$/i, ""), names, data, addedAt: Date.now() };
    const banks = await this.db.updateValue<BankRecord[]>(BANKS, (stored = []) => {
      existing = stored.find((b) => b.id === id);
      return existing ? stored : [...stored, bank];
    });
    this.store.set({ banks });
    if (existing) this.toast(`“${existing.name}” is already in the library.`);
    return existing ?? bank;
  }

  async removeBank(id: string): Promise<void> {
    try {
      await this.banksTurn(async () => {
        const banks = await this.db.updateValue<BankRecord[]>(BANKS, (stored = []) => stored.filter((b) => b.id !== id));
        this.store.set({ banks }); // The firmware still holds its voices, so bankId stays.
      });
    } catch (e) {
      this.toast(errorText(e), "error");
    }
  }

  /**
   * Restart the current firmware with this bank loaded into its patch memory, in place of the
   * voices there. It stays there, in the firmware's saved data, until another bank is loaded.
   */
  async useBank(id: string): Promise<void> {
    const cur = this.state.current;
    if (!cur) return;
    const request = { hash: cur.hash, id };
    this.bankRequest = request;
    try {
      await this.restart();
    } finally {
      // Used up by the start, or not wanted later if this restart did not get that far.
      if (this.bankRequest === request) this.bankRequest = null;
    }
  }

  /** After a boot that was given a bank to load: say what became of it, and keep it. */
  private async bankLoaded(entry: LibraryEntry, bank: BankRecord, syx: SyxResult): Promise<void> {
    if (syx === "unsupported") {
      this.toast(`${entry.name} has no DX7 patch memory, so it started without the bank “${bank.name}”.`);
      return;
    }
    if (syx !== "loaded") return;
    // Saved with the firmware's data from now on, in the same write as the voices themselves.
    this.saveBanks.set(entry.hash, bank.id);
    if (this.state.current?.hash !== entry.hash) return; // another firmware started meanwhile
    this.store.set({ bankId: bank.id });
    // Keep it in the saved data now, so it is there next time even if the firmware writes nothing.
    try {
      await this.engine.saveNow();
      // saveNow queued the write; persist() says why if it fails.
      if (await this.lastPersist) {
        this.toast(`“${bank.name}” is in ${entry.name}'s patch memory. It stays there, with changes you save, until you load another bank.`);
      }
    } catch {
      this.toast(`“${bank.name}” is loaded. It is kept in the saved data the next time ${entry.name} saves.`);
    }
  }

  /** Download a bank as a standard .syx bulk dump. */
  exportBank(bank: BankRecord): void {
    downloadFile(new Blob([bulkDump(bank.data) as Uint8Array<ArrayBuffer>], { type: "application/octet-stream" }), `${fileStem(bank.name)}.syx`);
  }

  /**
   * Save the firmware's screen as a PNG, three times its size with sharp pixels. On a phone or
   * tablet it goes to the share sheet (made at once, while the tap still counts as one).
   */
  screenshot(): void {
    // While a switch is on its way, the screen may still be the firmware's before it, under the
    // new one's name: it waits until the switch has started or given up.
    if (this.starting) {
      this.toast("The firmware is still starting: try again in a moment.", "error");
      return;
    }
    const lcd = this.engine.screen;
    const current = this.state.current;
    if (!lcd || !current || this.engine.booted?.hash !== current.hash) {
      this.toast("There is no screen to capture yet.", "error");
      return;
    }
    const scale = 3;
    const size = LCD_SIZE * scale;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      this.toast("This browser couldn't draw the screenshot.", "error");
      return;
    }
    ctx.putImageData(new ImageData(screenPixels(lcd, scale), size, size), 0, 0);
    const stamp = new Date().toISOString().slice(0, 19).replace(/[T:]/g, "-");
    const name = `${fileStem(current.name)}-${stamp}.png`;
    const file = new File([dataUrlBytes(canvas.toDataURL("image/png"))], name, { type: "image/png" });
    const touch = globalThis.matchMedia?.("(pointer: coarse)").matches ?? false;
    const save = () => {
      downloadFile(file, name);
      this.toast(`Screenshot saved as ${name}.`);
    };
    if (touch && navigator.canShare?.({ files: [file] })) {
      // Closing the share sheet is a choice, not a failure: only a failure falls back to a download.
      navigator.share({ files: [file], title: name }).catch((e: unknown) => {
        if (!(e instanceof DOMException && e.name === "AbortError")) save();
      });
    } else {
      save();
    }
  }

  /** The performance report for the firmware playing, or null before its first second. */
  perfReport(): string | null {
    const { current, stats, perf, settings } = this.state;
    if (!current || !stats || !perf) return null;
    return perfReport({
      firmware: `${current.name} ${current.version}`.trim(),
      hash: current.hash,
      mhz: current.mhz,
      build: `${__BUILD_LABEL__} ${__BUILD_SHA__.slice(0, 7)}`,
      device: navigator.userAgent,
      latency: this.engine.latency ?? settings.latency,
    }, stats, perf);
  }

  /** Copy the performance report; where copying is not allowed, save it as a file instead. */
  async copyPerfReport(): Promise<void> {
    const text = this.perfReport();
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      this.toast("Performance report copied.", "info");
    } catch {
      downloadFile(new Blob([text], { type: "text/plain" }), "vaver-performance.txt");
      this.toast("Copying isn't allowed here, so the report was saved as vaver-performance.txt.");
    }
  }

  /** Ask the browser not to evict Vaver's storage (granted to installed apps, mostly). */
  async persistStorage(): Promise<boolean> {
    return (await navigator.storage?.persist?.()) ?? false;
  }
}

export function sortLibrary(entries: LibraryEntry[]): LibraryEntry[] {
  return [...entries].sort((a, b) => b.playedAt - a.playedAt || b.addedAt - a.addedAt || a.name.localeCompare(b.name));
}

export function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function downloadFile(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
