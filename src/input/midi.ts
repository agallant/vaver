// MIDI in, where the browser has Web MIDI (Chrome, Edge, Firefox; not Safari). The chosen
// input plays the emulated FM-1 through its MIDI IN jack, so each firmware reads MIDI with its
// own driver, as on the instrument.

/** "" for none, "all" for every input, else an input's id. */
export type MidiChoice = string;

export interface MidiPort {
  id: string;
  name: string;
}

/**
 * The bytes to send on for one incoming message, or null to drop it: System Exclusive and
 * active sensing are dropped; with `channel` 1–16, channel messages move to that channel.
 */
export function rewriteMidi(data: ArrayLike<number>, channel: number): number[] | null {
  const status = data[0];
  if (status === undefined || status < 0x80) return null;
  if (status === 0xf0 || status === 0xf7 || status === 0xfe) return null;
  const bytes = Array.from(data, (b) => b & 0xff);
  if (status < 0xf0 && channel >= 1 && channel <= 16) bytes[0] = (status & 0xf0) | (channel - 1);
  return bytes;
}

type Send = (bytes: number[]) => void;

export class MidiIn {
  private access: MIDIAccess | null = null;
  private asking: Promise<MIDIAccess | null> | null = null;
  private choice: MidiChoice = "";
  private channel = 0;
  private listeners = new Set<() => void>();
  /** Set on each message, for an activity light. */
  lastMessageAt = 0;

  constructor(private readonly send: Send) {}

  get supported(): boolean {
    return typeof navigator !== "undefined" && typeof navigator.requestMIDIAccess === "function";
  }

  get ports(): MidiPort[] {
    if (!this.access) return [];
    return [...this.access.inputs.values()].map((i) => ({ id: i.id, name: i.name ?? i.id }));
  }

  get granted(): boolean {
    return this.access !== null;
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed(): void {
    for (const l of this.listeners) l();
  }

  /** Ask for access (the browser may ask the user), then listen to the chosen input. */
  async use(choice: MidiChoice, channel: number): Promise<void> {
    this.choice = choice;
    this.channel = channel;
    if (!choice || !this.supported) {
      this.attach();
      return;
    }
    if (!this.access) {
      this.asking ??= navigator.requestMIDIAccess({ sysex: false }).then(
        (access) => {
          access.onstatechange = () => {
            this.attach();
            this.changed();
          };
          return access;
        },
        () => null,
      );
      this.access = await this.asking;
      this.asking = null;
      if (!this.access) throw new Error("MIDI access was not allowed.");
    }
    this.attach();
    this.changed();
  }

  private attach(): void {
    if (!this.access) return;
    for (const input of this.access.inputs.values()) {
      const on = this.choice === "all" || input.id === this.choice;
      input.onmidimessage = on ? (e: MIDIMessageEvent) => this.receive(e) : null;
    }
  }

  private receive(e: MIDIMessageEvent): void {
    if (!e.data) return;
    const bytes = rewriteMidi(e.data, this.channel);
    if (!bytes) return;
    this.lastMessageAt = performance.now();
    this.send(bytes);
  }
}
