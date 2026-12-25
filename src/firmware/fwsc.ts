// FM-1 update packages (.fwsc): JieLi's UFW format, as M-VAVE's updater and the community
// installers use it. The emulator unpacks a package itself; this only checks that a file is
// one before it is kept or booted, so a wrong file gets a clear message.
//
// The header layout follows fm1-emu's web/fwsc.js (MIT, Copyright (c) 2026 Joakim Eriksson).

import { MAX_PACKAGE } from "../storage/flash";

/** Undo the CRC-16/CCITT keystream the headers are masked with. */
function unmask(buf: Uint8Array, off: number, len: number, key = 0xffff): void {
  for (let i = 0; i < len; i++) {
    buf[off + i]! ^= key & 0xff;
    key = ((key << 1) ^ (key & 0x8000 ? 0x1021 : 0)) & 0xffff;
  }
}

export function crc16(buf: Uint8Array, off: number, len: number): number {
  let crc = 0;
  for (let i = 0; i < len; i++) {
    crc ^= buf[off + i]! << 8;
    for (let b = 0; b < 8; b++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc;
}

const HEADER_BLOCKS = 20;
const BLOCK = 0x30;

/** The package's UFW header: its first 0x2F bytes of each of the first 20 blocks, unmasked. */
function header(file: Uint8Array): Uint8Array {
  const hdr = new Uint8Array(HEADER_BLOCKS * (BLOCK - 1));
  for (let i = 0; i < HEADER_BLOCKS; i++) {
    hdr.set(file.subarray(i * BLOCK, i * BLOCK + BLOCK - 1), i * (BLOCK - 1));
  }
  unmask(hdr, 0, 0x40);
  return hdr;
}

export type PackageCheck = { ok: true } | { ok: false; reason: string };

/** Whether `file` looks like an FM-1 update package. */
export function checkPackage(file: Uint8Array): PackageCheck {
  if (file.length > MAX_PACKAGE) return { ok: false, reason: "This file is too large to be an FM-1 firmware." };
  if (file.length < HEADER_BLOCKS * BLOCK) return { ok: false, reason: "This file is too small to be an FM-1 firmware." };
  const hdr = header(file);
  const stored = hdr[0]! | (hdr[1]! << 8);
  if (crc16(hdr, 2, 0x3e) !== stored) {
    return { ok: false, reason: "This is not an FM-1 firmware package (.fwsc)." };
  }
  return { ok: true };
}

/** A Hub package's version from its file name, <id>-<version>.fwsc (a "+build" suffix dropped). */
export function packageVersion(id: string, pkg: string): string | null {
  const base = String(pkg).split("/").pop()?.replace(/\.fwsc$/i, "") ?? "";
  return base.startsWith(`${id}-`) ? base.slice(id.length + 1).replace(/\+[0-9a-f]+$/, "") : null;
}

/** An https URL (resolved against `base`), else null: catalogs are other people's data. */
export function httpsUrl(u: unknown, base?: string): string | null {
  if (typeof u !== "string" || !u) return null;
  try {
    const url = new URL(u, base);
    return url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

/** A package URL to fetch: https, or `page`'s own origin (a package Vaver ships, also in local dev). */
export function packageUrl(u: unknown, page: string | undefined = globalThis.location?.href): string | null {
  if (typeof u !== "string" || !u) return null;
  try {
    const url = new URL(u, page);
    if (url.protocol === "https:") return url.href;
    return page && url.origin === new URL(page).origin ? url.href : null;
  } catch {
    return null;
  }
}

/** A file name for a package, from a URL or name. */
export function fileStem(name: string): string {
  return (name.split(/[/\\]/).pop() ?? name).replace(/\.fwsc$/i, "") || "firmware";
}
