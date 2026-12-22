import { afterEach, describe, expect, it, vi } from "vitest";
import { HeldNotes, MidiIn, rewriteMidi } from "./midi";

describe("rewriteMidi", () => {
  it("passes channel and real-time messages on", () => {
    expect(rewriteMidi([0x90, 60, 100], 0)).toEqual([0x90, 60, 100]);
    expect(rewriteMidi([0xf8], 0)).toEqual([0xf8]);
  });

  it("moves channel messages to the chosen channel", () => {
    expect(rewriteMidi([0x93, 60, 100], 2)).toEqual([0x91, 60, 100]);
    expect(rewriteMidi([0xb0, 7, 64], 16)).toEqual([0xbf, 7, 64]);
    expect(rewriteMidi([0xfa], 5)).toEqual([0xfa]);
  });

  it("drops System Exclusive, active sensing and stray data", () => {
    expect(rewriteMidi([0xf0, 1, 2, 0xf7], 0)).toBeNull();
    expect(rewriteMidi([0xfe], 0)).toBeNull();
    expect(rewriteMidi([60, 100], 0)).toBeNull();
    expect(rewriteMidi([], 0)).toBeNull();
  });
});

describe("HeldNotes", () => {
  it("releases the notes and sustain still on, once", () => {
    const held = new HeldNotes();
    held.track([0x91, 60, 100]);
    held.track([0x91, 64, 100]);
    held.track([0x81, 64, 0]);
    held.track([0x92, 67, 90]);
    held.track([0x92, 67, 0]); // note on at velocity 0 is a release
    held.track([0xb1, 64, 127]);
    expect(held.release()).toEqual([
      [0x81, 60, 0],
      [0xb1, 64, 0],
    ]);
    expect(held.release()).toEqual([]);
  });

  it("leaves on what another holder has on the same channel", () => {
    const mine = new HeldNotes();
    const theirs = new HeldNotes();
    mine.track([0x90, 60, 100]);
    mine.track([0x90, 61, 100]);
    mine.track([0xb0, 64, 127]);
    theirs.track([0x90, 60, 100]);
    theirs.track([0xb0, 64, 127]);
    theirs.track([0x91, 61, 100]);
    expect(mine.release([theirs])).toEqual([[0x80, 61, 0]]);
  });

  it("forgets notes a pedal-up, all-notes-off or other message settles", () => {
    const held = new HeldNotes();
    held.track([0xb0, 64, 127]);
    held.track([0xb0, 64, 0]);
    held.track([0x93, 50, 80]);
    held.track([0xb3, 123, 0]);
    held.track([0xf8]);
    held.track([0xc0, 5]);
    expect(held.release()).toEqual([]);
  });
});

describe("MidiIn", () => {
  // A stand-in for Web MIDI: inputs that can send and be unplugged.
  function fakeMidi() {
    const inputs = new Map<string, { id: string; name: string; state: string; onmidimessage: ((e: unknown) => void) | null }>();
    const access = { inputs, onstatechange: null as (() => void) | null };
    const add = (id: string) => inputs.set(id, { id, name: id, state: "connected", onmidimessage: null });
    add("a");
    add("b");
    vi.stubGlobal("navigator", { requestMIDIAccess: () => Promise.resolve(access) });
    return {
      play: (id: string, data: number[]) => inputs.get(id)?.onmidimessage?.({ data: Uint8Array.from(data) }),
      unplug: (id: string) => {
        inputs.delete(id);
        access.onstatechange?.();
      },
    };
  }

  afterEach(() => vi.unstubAllGlobals());

  it("releases only what an unplugged input left on", async () => {
    const midi = fakeMidi();
    const sent: number[][] = [];
    const input = new MidiIn((bytes) => sent.push(bytes));
    await input.use("all", 0);
    midi.play("a", [0x90, 60, 100]);
    midi.play("b", [0x90, 64, 100]);
    midi.play("a", [0xb0, 64, 127]);
    sent.length = 0;
    midi.unplug("a");
    expect(sent).toEqual([
      [0x80, 60, 0],
      [0xb0, 64, 0],
    ]);
  });

  it("leaves on what a connected input still holds on the same channel", async () => {
    const midi = fakeMidi();
    const sent: number[][] = [];
    const input = new MidiIn((bytes) => sent.push(bytes));
    await input.use("all", 1);
    midi.play("a", [0x90, 60, 100]);
    midi.play("a", [0x90, 62, 100]);
    midi.play("a", [0xb0, 64, 127]);
    midi.play("b", [0x93, 60, 100]);
    midi.play("b", [0xb5, 64, 127]);
    sent.length = 0;
    midi.unplug("a");
    // Both inputs play on channel 1, so b's note 60 and pedal keep sounding.
    expect(sent).toEqual([[0x80, 62, 0]]);
    sent.length = 0;
    midi.unplug("b");
    expect(sent).toEqual([
      [0x80, 60, 0],
      [0xb0, 64, 0],
    ]);
  });

  it("releases held notes on a channel change, on the old channel", async () => {
    const midi = fakeMidi();
    const sent: number[][] = [];
    const input = new MidiIn((bytes) => sent.push(bytes));
    await input.use("a", 2);
    midi.play("a", [0x90, 60, 100]);
    sent.length = 0;
    await input.use("a", 3);
    expect(sent).toEqual([[0x81, 60, 0]]);
  });

  it("does not ask again after a refusal unless asked to", async () => {
    let asked = 0;
    vi.stubGlobal("navigator", {
      requestMIDIAccess: () => {
        asked++;
        return Promise.reject(new Error("denied"));
      },
    });
    const input = new MidiIn(() => {});
    await expect(input.use("all", 0)).rejects.toThrow();
    await input.use("all", 0, false);
    expect(asked).toBe(1);
    await expect(input.use("all", 0, true)).rejects.toThrow();
    expect(asked).toBe(2);
  });
});
