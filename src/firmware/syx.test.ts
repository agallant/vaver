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
    const dump = bulkDump(data);
    let sum = dump[4102]!;
    for (const b of data) sum += b;
    expect(sum & 0x7f).toBe(0);
  });

  it("refuses other files", () => {
    expect(() => parseBank(new Uint8Array(100))).toThrow(/DX7/);
  });
});
