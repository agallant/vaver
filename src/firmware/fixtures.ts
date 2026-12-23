// For tests: stand-ins for firmware files.
import { crc16 } from "./fwsc";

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
