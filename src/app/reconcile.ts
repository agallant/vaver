import type { LibraryEntry } from "../storage/db";
import type { Current } from "./controller";

/** What the app shows as playing, or offers to start. */
export interface Shown {
  current: Current | null;
  pending: LibraryEntry | null;
  savedAt: number;
}

/**
 * After a switch was cancelled or failed before its firmware replaced the running one, what to
 * show so it matches what the engine really runs: the firmware it runs (whichever switch started
 * it, even one that was overtaken since), or nothing, with the start offer for the firmware shown
 * until now. Null when what is shown already matches.
 */
export function reconcileShown(
  runningHash: string | null,
  shown: { current: Current | null; pending: LibraryEntry | null },
  started: ReadonlyMap<string, Current>,
  library: readonly LibraryEntry[],
  savedAts: ReadonlyMap<string, number>,
): Shown | null {
  const cur = shown.current;
  if (runningHash === (cur?.hash ?? null)) return null;
  const live = runningHash ? started.get(runningHash) ?? null : null;
  if (live) return { current: live, pending: null, savedAt: savedAts.get(live.hash) ?? 0 };
  const pending = cur ? library.find((e) => e.id === cur.id) ?? null : shown.pending;
  return { current: null, pending, savedAt: 0 };
}
