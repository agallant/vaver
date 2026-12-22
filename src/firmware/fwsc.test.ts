import { describe, expect, it } from "vitest";
import { checkPackage, crc16, fileStem, httpsUrl, packageVersion } from "./fwsc";

/** A file with a valid UFW header: CRC over the header, masked, spread over 20 blocks. */
export function fakePackage(size = 4096): Uint8Array {
  const hdr = new Uint8Array(20 * 0x2f);
  for (let i = 2; i < 0x40; i++) hdr[i] = i * 7;
  const crc = crc16(hdr, 2, 0x3e);
  hdr[0] = crc & 0xff;
  hdr[1] = crc >> 8;
  let key = 0xffff;
  for (let i = 0; i < 0x40; i++) {
    hdr[i]! ^= key & 0xff;
    key = ((key << 1) ^ (key & 0x8000 ? 0x1021 : 0)) & 0xffff;
  }
  const file = new Uint8Array(size);
  for (let b = 0; b < 20; b++) file.set(hdr.subarray(b * 0x2f, (b + 1) * 0x2f), b * 0x30);
  return file;
}

describe("checkPackage", () => {
  it("accepts a package header", () => {
    expect(checkPackage(fakePackage())).toEqual({ ok: true });
  });

  it("refuses other files", () => {
    const bad = fakePackage();
    bad[5]! ^= 1;
    expect(checkPackage(bad).ok).toBe(false);
    expect(checkPackage(new Uint8Array(100)).ok).toBe(false);
    expect(checkPackage(new Uint8Array(9 << 20)).ok).toBe(false);
  });
});

describe("helpers", () => {
  it("reads Hub package versions", () => {
    expect(packageVersion("felucca", "fw/felucca-1.7.0.fwsc")).toBe("1.7.0");
    expect(packageVersion("x0x", "https://h/fw/x0x-1.1.0+abc123.fwsc")).toBe("1.1.0");
    expect(packageVersion("x0x", "fw/other-1.fwsc")).toBeNull();
  });

  it("only allows https", () => {
    expect(httpsUrl("fw/a.fwsc", "https://thefirmwarehub.com/")).toBe("https://thefirmwarehub.com/fw/a.fwsc");
    expect(httpsUrl("javascript:alert(1)")).toBeNull();
    expect(httpsUrl("http://example.com/a")).toBeNull();
    expect(httpsUrl(42)).toBeNull();
  });

  it("names files", () => {
    expect(fileStem("C:\\fw\\Felucca-1.7.fwsc")).toBe("Felucca-1.7");
    expect(fileStem("/x/y.FWSC")).toBe("y");
  });
});
