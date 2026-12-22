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

/**
 * The notes and sustain a route has turned on and not yet off, as sent to the FM-1, so they can
 * be released when the route changes (another input, None, or another channel) and the release
 * the player sends would no longer arrive on the same channel, or at all.
 */
export class HeldNotes {
  /** channel * 128 + note */
  private notes = new Set<number>();
  private sustained = new Set<number>();

  /** Note what one outgoing message turns on or off. */
  track(bytes: readonly number[]): void {
    const status = bytes[0] ?? 0;
    if (status < 0x80 || status >= 0xf0) return;
    const kind = status & 0xf0;
    const channel = status & 0x0f;
    const d1 = bytes[1] ?? 0;
    const d2 = bytes[2] ?? 0;
    if (kind === 0x90 && d2 > 0) this.notes.add(channel * 128 + d1);
    else if (kind === 0x80 || kind === 0x90) this.notes.delete(channel * 128 + d1);
    else if (kind === 0xb0 && d1 === 64) {
      if (d2 >= 64) this.sustained.add(channel);
      else this.sustained.delete(channel);
    } else if (kind === 0xb0 && (d1 === 120 || d1 === 123)) {
      for (const n of [...this.notes]) if (n >> 7 === channel) this.notes.delete(n);
    }
  }

  holdsNote(channel: number, note: number): boolean {
    return this.notes.has(channel * 128 + note);
  }

  holdsSustain(channel: number): boolean {
    return this.sustained.has(channel);
  }

  /**
   * The messages that release everything held, which then counts as released. A note or pedal
   * that one of `others` also holds on the same channel is left on, since a release would end
   * theirs too (they share the FM-1's channel).
   */
  release(others: readonly HeldNotes[] = []): number[][] {
    const out: number[][] = [];
    for (const n of this.notes) {
      const channel = n >> 7;
      const note = n & 0x7f;
      if (!others.some((o) => o.holdsNote(channel, note))) out.push([0x80 | channel, note, 0]);
    }
    for (const c of this.sustained) if (!others.some((o) => o.holdsSustain(c))) out.push([0xb0 | c, 64, 0]);
    this.notes.clear();
    this.sustained.clear();
    return out;
  }
}

type Send = (bytes: number[]) => void;

export class MidiIn {
  private access: MIDIAccess | null = null;
  private asking: Promise<MIDIAccess | null> | null = null;
  private choice: MidiChoice = "";
  private channel = 0;
  /** What each input (by id) has left on, so one that goes away can be released alone. */
  private held = new Map<string, HeldNotes>();
  /** The browser refused access; asked again only when the user asks. */
  private denied = false;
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

  /**
   * Listen to the chosen input, asking for access first if needed (the browser may ask the user).
   * After a refusal, access is asked for again only with `ask`.
   */
  async use(choice: MidiChoice, channel: number, ask = true): Promise<void> {
    if (choice !== this.choice || channel !== this.channel) this.releaseHeld();
    this.choice = choice;
    this.channel = channel;
    if (!choice || !this.supported) {
      this.attach();
      return;
    }
    if (!this.access) {
      if (this.denied && !ask) return;
      this.asking ??= navigator.requestMIDIAccess({ sysex: false }).then(
        (access) => {
          access.onstatechange = () => {
            this.releaseGone(access);
            this.attach();
            this.changed();
          };
          return access;
        },
        () => null,
      );
      this.access = await this.asking;
      this.asking = null;
      this.denied = !this.access;
      if (!this.access) throw new Error("MIDI access was not allowed.");
    }
    this.attach();
    this.changed();
  }

  /** Release what the old route left on, before its releases stop arriving or change channel. */
  private releaseHeld(): void {
    for (const notes of this.held.values()) for (const bytes of notes.release()) this.send(bytes);
    this.held.clear();
  }

  /** Release what an input left on when it disconnects, since its releases can no longer arrive. */
  private releaseGone(access: MIDIAccess): void {
    const gone = [...this.held.keys()].filter((id) => access.inputs.get(id)?.state !== "connected");
    for (const id of gone) {
      const notes = this.held.get(id);
      this.held.delete(id);
      // What a connected input still holds on the same channel stays on.
      if (notes) for (const bytes of notes.release([...this.held.values()])) this.send(bytes);
    }
  }

  private attach(): void {
    if (!this.access) return;
    for (const input of this.access.inputs.values()) {
      const on = this.choice === "all" || input.id === this.choice;
      input.onmidimessage = on ? (e: MIDIMessageEvent) => this.receive(input.id, e) : null;
    }
  }

  private receive(id: string, e: MIDIMessageEvent): void {
    if (!e.data) return;
    const bytes = rewriteMidi(e.data, this.channel);
    if (!bytes) return;
    this.lastMessageAt = performance.now();
    let notes = this.held.get(id);
    if (!notes) this.held.set(id, (notes = new HeldNotes()));
    notes.track(bytes);
    this.send(bytes);
  }
}
