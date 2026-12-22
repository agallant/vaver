import type { LibraryEntry } from "../storage/db";
import type { Current } from "./controller";

/** What the app shows as playing, or offers to start. */
export interface Shown {
  current: Current | null;
  pending: LibraryEntry | null;
  savedAt: number;
}

/** What `started` is keyed by: a firmware and the clock it was started at. */
export function startedKey(hash: string, mhz: number): string {
  return `${hash}@${mhz}`;
}

/**
 * After a switch was cancelled or failed before its firmware replaced the running one, what to
 * show so it matches what the engine really runs: the firmware it runs (whichever switch started
 * it, even one that was overtaken since), or nothing, with the start offer for the firmware shown
 * until now. Null when what is shown already matches.
 */
export function reconcileShown(
  running: { hash: string; mhz: number } | null,
  shown: { current: Current | null; pending: LibraryEntry | null },
  started: ReadonlyMap<string, Current>,
  library: readonly LibraryEntry[],
  savedAts: ReadonlyMap<string, number>,
): Shown | null {
  const cur = shown.current;
  if (running ? cur?.hash === running.hash && cur.mhz === running.mhz : !cur) return null;
  const live = running ? started.get(startedKey(running.hash, running.mhz)) ?? null : null;
  if (live) return { current: live, pending: null, savedAt: savedAts.get(live.hash) ?? 0 };
  const pending = cur ? library.find((e) => e.id === cur.id) ?? null : shown.pending;
  return { current: null, pending, savedAt: 0 };
}

/**
 * The library entry to play for `entry`, which a replacement may have changed since it was
 * shown: the same version (kept under an entry of its own if it was replaced), or else the newer
 * version that took its place. Undefined if it is gone.
 */
export function findVersion<E extends { id: string; hash: string }>(library: readonly E[], entry: E): E | undefined {
  return library.find((e) => e.id === entry.id && e.hash === entry.hash)
    ?? library.find((e) => e.hash === entry.hash)
    ?? library.find((e) => e.id === entry.id);
}

/**
 * The entry a running version goes by now: itself, or the entry it was kept as after a newer
 * version replaced it (same package). As it was if it is no longer in the library.
 */
export function entryNow<E extends { id: string; hash: string }>(library: readonly E[], entry: E): E {
  return library.find((e) => e.id === entry.id && e.hash === entry.hash)
    ?? library.find((e) => e.hash === entry.hash)
    ?? entry;
}

/** A start in progress: the entry it was asked for, and its package once the version is picked. */
export interface Start {
  id: string;
  hash: string | null;
}

/**
 * The start in progress after the entry `replacedId` gets a newer version and its old one is
 * `kept` as an entry of its own: a start of that old version goes on as the kept entry.
 */
export function keptStart(start: Start | null, replacedId: string, kept: { id: string; hash: string } | undefined): Start | null {
  if (!start || !kept || start.id !== replacedId || start.hash !== kept.hash) return start;
  return { id: kept.id, hash: kept.hash };
}

/**
 * Moves what firmware was shown as when it started, for a version of entry `replacedId` that is
 * now `kept` as an entry of its own, onto the kept entry.
 */
export function rebindStarted<C extends { id: string; name: string; hash: string }>(
  started: Map<string, C>, replacedId: string, kept: { id: string; name: string; hash: string },
): void {
  for (const [key, c] of started) {
    if (c.id === replacedId && c.hash === kept.hash) started.set(key, { ...c, id: kept.id, name: kept.name });
  }
}
