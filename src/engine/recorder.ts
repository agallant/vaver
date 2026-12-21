// Recording what the FM-1 plays, to a WAV file for a DAW or for sharing.

/** Ten minutes of 44.1 kHz stereo: about 100 MB of 16-bit audio held in memory. */
export const MAX_RECORD_SECONDS = 600;

/** A 16-bit stereo PCM WAV file of the interleaved chunks. */
export function encodeWav(chunks: Int16Array[], sampleRate: number): Blob {
  const samples = chunks.reduce((n, c) => n + c.length, 0);
  const bytes = samples * 2;
  const header = new ArrayBuffer(44);
  const v = new DataView(header);
  const text = (at: number, s: string) => {
    for (let i = 0; i < s.length; i++) v.setUint8(at + i, s.charCodeAt(i));
  };
  text(0, "RIFF");
  v.setUint32(4, 36 + bytes, true);
  text(8, "WAVE");
  text(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 2, true); // stereo
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 4, true);
  v.setUint16(32, 4, true);
  v.setUint16(34, 16, true);
  text(36, "data");
  v.setUint32(40, bytes, true);
  // WAV is little-endian, as are the platforms browsers run on.
  return new Blob([header, ...chunks.map((c) => c as Int16Array<ArrayBuffer>)], { type: "audio/wav" });
}

export class Recording {
  private chunks: Int16Array[] = [];
  private frames = 0;
  readonly startedAt = Date.now();

  constructor(readonly sampleRate: number) {}

  /** Add a chunk; false once the recording is full. */
  add(pcm: Int16Array): boolean {
    if (this.full) return false;
    this.chunks.push(pcm);
    this.frames += pcm.length / 2;
    return !this.full;
  }

  get seconds(): number {
    return this.frames / this.sampleRate;
  }

  get full(): boolean {
    return this.seconds >= MAX_RECORD_SECONDS;
  }

  toWav(): Blob {
    return encodeWav(this.chunks, this.sampleRate);
  }
}
