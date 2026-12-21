// Saved work as the firmware wrote it: the 4 KiB flash sectors that differ from the package's
// fresh flash. Backups use the same JSON format as fm1-emu's .fm1save files, so a save moves
// between Vaver, fm1-emu's web page and its DAW plugin.

export const FLASH_SIZE = 1 << 20;
export const SECTOR_SIZE = 4096;
export const MAX_SECTORS = FLASH_SIZE / SECTOR_SIZE;
export const SAVE_FORMAT = "fm1-emulator-save";

export interface Sector {
  at: number;
  data: Uint8Array;
}

/** The sectors of `flash` that differ from `base`. */
export function changedSectors(base: Uint8Array, flash: Uint8Array): Sector[] {
  if (base.length !== flash.length || base.length % SECTOR_SIZE !== 0) throw new Error("flash sizes differ");
  const sectors: Sector[] = [];
  const aligned = base.byteOffset % 4 === 0 && flash.byteOffset % 4 === 0;
  if (aligned) {
    const a = new Uint32Array(base.buffer, base.byteOffset, base.length / 4);
    const b = new Uint32Array(flash.buffer, flash.byteOffset, flash.length / 4);
    const words = SECTOR_SIZE / 4;
    for (let at = 0; at < base.length; at += SECTOR_SIZE) {
      for (let i = at / 4, end = i + words; i < end; i++) {
        if (a[i] !== b[i]) {
          sectors.push({ at, data: flash.slice(at, at + SECTOR_SIZE) });
          break;
        }
      }
    }
    return sectors;
  }
  for (let at = 0; at < base.length; at += SECTOR_SIZE) {
    for (let i = at; i < at + SECTOR_SIZE; i++) {
      if (base[i] !== flash[i]) {
        sectors.push({ at, data: flash.slice(at, at + SECTOR_SIZE) });
        break;
      }
    }
  }
  return sectors;
}

export function validateSectors(sectors: unknown): Sector[] {
  if (!Array.isArray(sectors) || sectors.length > MAX_SECTORS) throw new Error("invalid flash sectors");
  const seen = new Set<number>();
  for (const s of sectors as Sector[]) {
    if (!s || !Number.isInteger(s.at) || s.at < 0 || s.at >= FLASH_SIZE || s.at % SECTOR_SIZE !== 0 ||
        !(s.data instanceof Uint8Array) || s.data.length !== SECTOR_SIZE || seen.has(s.at)) {
      throw new Error("invalid or duplicate flash sector");
    }
    seen.add(s.at);
  }
  return sectors as Sector[];
}

/** Sectors as the emulator restores them: a 4-byte little-endian offset, then the sector. */
export function packSectors(sectors: Sector[]): Uint8Array<ArrayBuffer> {
  validateSectors(sectors);
  const bytes = new Uint8Array(sectors.length * (4 + SECTOR_SIZE));
  const view = new DataView(bytes.buffer);
  sectors.forEach((s, i) => {
    const o = i * (4 + SECTOR_SIZE);
    view.setUint32(o, s.at, true);
    bytes.set(s.data, o + 4);
  });
  return bytes;
}

export function unpackSectors(bytes: Uint8Array): Sector[] {
  const record = 4 + SECTOR_SIZE;
  if (bytes.length % record !== 0) throw new Error("invalid packed sectors");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const sectors: Sector[] = [];
  for (let o = 0; o < bytes.length; o += record) {
    sectors.push({ at: view.getUint32(o, true), data: bytes.slice(o + 4, o + record) });
  }
  return validateSectors(sectors);
}

export function toBase64(bytes: Uint8Array): string {
  let text = "";
  for (let i = 0; i < bytes.length; i += 8192) {
    text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return btoa(text);
}

export function fromBase64(text: unknown, max: number): Uint8Array {
  if (typeof text !== "string" || text.length > 4 * Math.ceil(max / 3) || text.length % 4 !== 0 ||
      /[^A-Za-z0-9+/=]/.test(text)) {
    throw new Error("invalid backup data");
  }
  const bin = atob(text);
  if (bin.length > max) throw new Error("backup data too large");
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

export interface SaveFile {
  hash: string;
  name: string;
  /** The package itself, or null when the backup leaves it out. */
  package: Uint8Array | null;
  sectors: Sector[];
}

/** A backup in fm1-emu's .fm1save format (version 1). */
export function exportSave(save: SaveFile): string {
  validateSectors(save.sectors);
  return JSON.stringify({
    format: SAVE_FORMAT,
    version: 1,
    hash: save.hash,
    name: save.name,
    package: save.package ? toBase64(save.package) : null,
    sectors: save.sectors.map((s) => ({ at: s.at, data: toBase64(s.data) })),
  });
}

export const MAX_PACKAGE = 8 << 20;

/** Read a .fm1save backup. The package hash is checked by the caller. */
export function parseSave(text: string): SaveFile {
  if (text.length > 16 << 20) throw new Error("This backup is too large.");
  const notBackup = () => new Error("This is not a Vaver or fm1-emu backup (.fm1save).");
  const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw notBackup();
  }
  if (!isRecord(parsed)) throw notBackup();
  const r = parsed;
  if (r.format !== SAVE_FORMAT || r.version !== 1 || typeof r.name !== "string" || r.name.length > 256 ||
      !Array.isArray(r.sectors) || r.sectors.length > MAX_SECTORS) {
    throw notBackup();
  }
  if (typeof r.hash !== "string" || !/^[a-f0-9]{64}$/.test(r.hash)) throw new Error("The backup names no valid firmware.");
  const sectors = (r.sectors as unknown[]).map((s) => {
    if (!isRecord(s)) throw notBackup();
    return { at: s.at as number, data: fromBase64(s.data, SECTOR_SIZE) };
  });
  return {
    hash: r.hash,
    name: r.name,
    package: r.package == null ? null : fromBase64(r.package, MAX_PACKAGE),
    sectors: validateSectors(sectors),
  };
}
