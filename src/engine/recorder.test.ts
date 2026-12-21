import { describe, expect, it } from "vitest";
import { encodeWav, MAX_RECORD_SECONDS, Recording } from "./recorder";

describe("encodeWav", () => {
  it("writes a 16-bit stereo PCM header and the samples", async () => {
    const blob = encodeWav([new Int16Array([1, -1]), new Int16Array([32767, -32768])], 44100);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const v = new DataView(bytes.buffer);
    expect(new TextDecoder().decode(bytes.subarray(0, 4))).toBe("RIFF");
    expect(new TextDecoder().decode(bytes.subarray(8, 16))).toBe("WAVEfmt ");
    expect(v.getUint32(4, true)).toBe(36 + 8);
    expect(v.getUint16(22, true)).toBe(2);
    expect(v.getUint32(24, true)).toBe(44100);
    expect(v.getUint32(40, true)).toBe(8);
    expect(v.getInt16(44, true)).toBe(1);
    expect(v.getInt16(50, true)).toBe(-32768);
    expect(blob.type).toBe("audio/wav");
  });
});

describe("Recording", () => {
  it("stops taking audio when full", () => {
    const r = new Recording(10);
    expect(r.add(new Int16Array(2 * 10 * (MAX_RECORD_SECONDS - 1)))).toBe(true);
    expect(r.add(new Int16Array(2 * 10))).toBe(false);
    expect(r.add(new Int16Array(2))).toBe(false);
    expect(r.seconds).toBe(MAX_RECORD_SECONDS);
  });
});
