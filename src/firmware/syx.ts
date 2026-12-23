// DX7 32-voice banks (.syx): the patch format M-VAVE's own FM-1 firmware loads.

export const BANK_DATA = 4096;
export const VOICES = 32;
const VOICE_BYTES = 128;
const NAME_AT = 118;

export interface Bank {
  /** The 4096 bytes of packed voice data. */
  data: Uint8Array;
  names: string[];
}

/** The bank in a file: a bulk dump (F0 43 0n 09 20 00 … F7) or the bare 4096 bytes. */
export function parseBank(file: Uint8Array): Bank {
  let data: Uint8Array;
  if (file[0] === 0xf0) {
    // Yamaha (43), sub-status 0 with any channel, format 9 (32 voices), 4096 bytes (20 00).
    const framed = file.length >= BANK_DATA + 8 && file[1] === 0x43 && (file[2]! & 0xf0) === 0 && file[3] === 0x09
      && file[4] === 0x20 && file[5] === 0x00 && file[7 + BANK_DATA] === 0xf7;
    if (!framed) throw new Error("This is not a DX7 32-voice bank (.syx).");
    data = file.slice(6, 6 + BANK_DATA);
    let sum = file[6 + BANK_DATA]!;
    for (const b of data) sum += b;
    if ((sum & 0x7f) !== 0 || data.some((b) => b > 0x7f)) {
      throw new Error("This DX7 bank's checksum does not match its data: the file may be damaged.");
    }
  } else if (file.length === BANK_DATA) {
    data = file.slice();
  } else {
    throw new Error("This is not a DX7 32-voice bank (.syx).");
  }
  const names: string[] = [];
  for (let v = 0; v < VOICES; v++) {
    let name = "";
    for (let i = 0; i < 10; i++) {
      const c = data[v * VOICE_BYTES + NAME_AT + i]! & 0x7f;
      name += c >= 0x20 && c < 0x7f ? String.fromCharCode(c) : " ";
    }
    names.push(name.trimEnd() || `Voice ${v + 1}`);
  }
  return { data, names };
}

/** A bulk dump of the bank, with its checksum, as the core and other tools take it. */
export function bulkDump(data: Uint8Array): Uint8Array {
  if (data.length !== BANK_DATA) throw new Error("A DX7 bank holds 4096 bytes.");
  const out = new Uint8Array(BANK_DATA + 8);
  out.set([0xf0, 0x43, 0x00, 0x09, 0x20, 0x00]);
  out.set(data, 6);
  let sum = 0;
  for (const b of data) sum += b;
  out[6 + BANK_DATA] = -sum & 0x7f;
  out[7 + BANK_DATA] = 0xf7;
  return out;
}
