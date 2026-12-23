import { describe, expect, it } from "vitest";
import { BANK_DATA, bulkDump, parseBank } from "./syx";

function bank(): Uint8Array {
  const data = new Uint8Array(BANK_DATA);
  const name = "E.PIANO 1 ";
  for (let i = 0; i < 10; i++) data[118 + i] = name.charCodeAt(i);
  data[128 + 118] = 0; // voice 2: unnamed
  return data;
}

describe("DX7 banks", () => {
  it("reads voice names from a bulk dump and bare data", () => {
    const dump = bulkDump(bank());
    expect(dump.length).toBe(4104);
    expect(dump[0]).toBe(0xf0);
    expect(dump[4103]).toBe(0xf7);
    const parsed = parseBank(dump);
    expect(parsed.names[0]).toBe("E.PIANO 1");
    expect(parsed.names[1]).toBe("Voice 2");
    expect(parsed.names).toHaveLength(32);
    expect(parseBank(bank()).data).toEqual(bank());
  });

  it("computes the 7-bit checksum", () => {
    const data = new Uint8Array(BANK_DATA).fill(1);
    data[0] = 2; // the sum is no longer a multiple of 128: the checksum is not 0
    const dump = bulkDump(data);
    expect(dump[4102]).not.toBe(0);
    let sum = dump[4102]!;
    for (const b of data) sum += b;
    expect(sum & 0x7f).toBe(0);
  });

  it("refuses other files", () => {
    expect(() => parseBank(new Uint8Array(100))).toThrow(/DX7/);
    const wrongFormat = bulkDump(bank());
    wrongFormat[3] = 0x00; // a single voice, not a bank
    expect(() => parseBank(wrongFormat)).toThrow(/not a DX7 32-voice bank/);
  });

  it("refuses a bulk dump whose checksum does not match", () => {
    const damaged = bulkDump(bank());
    damaged[6 + 200]! ^= 0x01;
    expect(() => parseBank(damaged)).toThrow(/checksum/);
    const highBit = bulkDump(bank());
    highBit[6 + BANK_DATA]! |= 0x80; // the same 7 bits, but not a valid MIDI data byte
    expect(() => parseBank(highBit)).toThrow(/checksum/);
  });
});
