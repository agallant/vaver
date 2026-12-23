// Everything Vaver keeps lives on the device, in one IndexedDB database:
//   packages  firmware packages by SHA-256 (what makes a firmware playable offline)
//   library   the firmwares you have, by id ("hub:<id>", "file:<hash>", "url:<hash>")
//   saves     each firmware's saved flash sectors, by package hash
//   kv        small values (the last Hub catalog read)
import type { Sector } from "./flash";

export type Source = "catalog" | "file" | "url";

export interface LibraryEntry {
  id: string;
  hash: string;
  name: string;
  version: string;
  author: string;
  source: Source;
  /** The catalog entry it came from. */
  catalogId?: string;
  url?: string;
  size: number;
  addedAt: number;
  playedAt: number;
}

export interface SaveRecord {
  hash: string;
  sectors: Sector[];
  revision: number;
  updatedAt: number;
}

const DB_NAME = "vaver";
const DB_VERSION = 1;
const STORES = ["packages", "library", "saves", "kv"] as const;
type StoreName = (typeof STORES)[number];

function promise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("storage request failed"));
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = tx.onerror = () => reject(tx.error ?? new Error("storage transaction failed"));
  });
}

export class Db {
  private connection: Promise<IDBDatabase> | null = null;

  constructor(private readonly factory: IDBFactory | undefined = globalThis.indexedDB) {}

  private open(): Promise<IDBDatabase> {
    this.connection ??= new Promise<IDBDatabase>((resolve, reject) => {
      if (!this.factory) {
        reject(new Error("This browser has no storage for Vaver (private browsing?)."));
        return;
      }
      const request = this.factory.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        for (const name of STORES) if (!db.objectStoreNames.contains(name)) db.createObjectStore(name);
      };
      request.onerror = () => reject(request.error ?? new Error("could not open storage"));
      request.onblocked = () => reject(new Error("Close Vaver's other tabs so it can update its storage."));
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          this.connection = null;
        };
        resolve(db);
      };
    }).catch((error: unknown) => {
      this.connection = null;
      throw error;
    });
    return this.connection;
  }

  private async read<T>(store: StoreName, key: IDBValidKey): Promise<T | undefined> {
    const db = await this.open();
    return promise(db.transaction(store, "readonly").objectStore(store).get(key)) as Promise<T | undefined>;
  }

  private async write(store: StoreName, key: IDBValidKey, value: unknown): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(store, "readwrite");
    tx.objectStore(store).put(value, key);
    return done(tx);
  }

  private async all<T>(store: StoreName): Promise<T[]> {
    const db = await this.open();
    return promise(db.transaction(store, "readonly").objectStore(store).getAll()) as Promise<T[]>;
  }

  getPackage(hash: string): Promise<Uint8Array | undefined> {
    return this.read<Uint8Array>("packages", hash);
  }

  /**
   * Keep a package and its library entry together, in one transaction with any other entries
   * that must land with it (an old version kept alongside its replacement).
   */
  async addToLibrary(entry: LibraryEntry, bytes: Uint8Array, alongside: LibraryEntry[] = []): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(["packages", "library"], "readwrite");
    tx.objectStore("packages").put(bytes, entry.hash);
    tx.objectStore("library").put(entry, entry.id);
    for (const e of alongside) tx.objectStore("library").put(e, e.id);
    return done(tx);
  }

  async removePackage(hash: string): Promise<void> {
    const db = await this.open();
    const tx = db.transaction("packages", "readwrite");
    tx.objectStore("packages").delete(hash);
    return done(tx);
  }

  getEntry(id: string): Promise<LibraryEntry | undefined> {
    return this.read<LibraryEntry>("library", id);
  }

  putEntry(entry: LibraryEntry): Promise<void> {
    return this.write("library", entry.id, entry);
  }

  /**
   * Note that a firmware was played, only if its entry is still there for the same package: one
   * removed or replaced meanwhile is not brought back. One transaction, so a removal or
   * replacement lands wholly before or after it. True if the entry was updated.
   */
  async markPlayed(id: string, hash: string, playedAt: number): Promise<boolean> {
    const db = await this.open();
    const tx = db.transaction("library", "readwrite");
    const library = tx.objectStore("library");
    let updated = false;
    // A callback, not an await: the transaction must not see an idle moment between requests.
    const get = library.get(id);
    get.onsuccess = () => {
      const entry = get.result as LibraryEntry | undefined;
      if (!entry || entry.hash !== hash) return;
      library.put({ ...entry, playedAt }, id);
      updated = true;
    };
    await done(tx);
    return updated;
  }

  library(): Promise<LibraryEntry[]> {
    return this.all<LibraryEntry>("library");
  }

  /** Forget a firmware; its package goes too unless another entry uses it. Saves stay. */
  async removeFromLibrary(id: string): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(["packages", "library"], "readwrite");
    const library = tx.objectStore("library");
    // Callbacks, not awaits: the transaction must not see an idle moment between requests.
    const all = library.getAll();
    all.onsuccess = () => {
      const entries = all.result as LibraryEntry[];
      const entry = entries.find((e) => e.id === id);
      if (!entry) return;
      library.delete(id);
      if (!entries.some((e) => e.hash === entry.hash && e.id !== id)) tx.objectStore("packages").delete(entry.hash);
    };
    return done(tx);
  }

  getSave(hash: string): Promise<SaveRecord | undefined> {
    return this.read<SaveRecord>("saves", hash);
  }

  saves(): Promise<SaveRecord[]> {
    return this.all<SaveRecord>("saves");
  }

  putSave(record: SaveRecord): Promise<void> {
    return this.write("saves", record.hash, record);
  }

  async deleteSave(hash: string): Promise<void> {
    const db = await this.open();
    const tx = db.transaction("saves", "readwrite");
    tx.objectStore("saves").delete(hash);
    return done(tx);
  }

  getValue<T>(key: string): Promise<T | undefined> {
    return this.read<T>("kv", key);
  }

  setValue(key: string, value: unknown): Promise<void> {
    return this.write("kv", key, value);
  }

  async deleteValue(key: string): Promise<void> {
    const db = await this.open();
    const tx = db.transaction("kv", "readwrite");
    tx.objectStore("kv").delete(key);
    return done(tx);
  }

  /**
   * Replace a value with `change(stored value)`, read and written in one transaction, so a change
   * made meanwhile elsewhere (another tab) is never written over. Returns what was stored.
   */
  async updateValue<T>(key: string, change: (value: T | undefined) => T): Promise<T> {
    const db = await this.open();
    const tx = db.transaction("kv", "readwrite");
    const store = tx.objectStore("kv");
    let next: T | undefined;
    let failure: unknown;
    store.get(key).onsuccess = (e) => {
      try {
        next = change((e.target as IDBRequest).result as T | undefined);
        store.put(next, key);
      } catch (err) {
        failure = err;
        tx.abort();
      }
    };
    try {
      await done(tx);
    } catch (e) {
      throw failure ?? e;
    }
    return next as T;
  }

  /** Delete a value only if it is still `expected`, in one transaction. Says whether it was. */
  async clearValueIf(key: string, expected: unknown): Promise<boolean> {
    const db = await this.open();
    const tx = db.transaction("kv", "readwrite");
    const store = tx.objectStore("kv");
    let cleared = false;
    store.get(key).onsuccess = (e) => {
      if ((e.target as IDBRequest).result === expected) {
        store.delete(key);
        cleared = true;
      }
    };
    await done(tx);
    return cleared;
  }
}

export async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
