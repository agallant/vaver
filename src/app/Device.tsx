import type { TargetedKeyboardEvent, TargetedPointerEvent } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type { Engine } from "../engine/engine";
import { BUTTONS, FIRST_KEY, KEY_COUNT, LED_COUNT, POT_MAX, type ButtonName } from "../engine/protocol";
import { ENCODER_KEYS, hintFor, keyToId } from "../input/keyboard";
import { Encoder, Pot } from "./Knob";
import { Lcd } from "./Lcd";

const NOTE_NAMES = ["F", "F♯", "G", "G♯", "A", "A♯", "B", "C", "C♯", "D", "D♯", "E"];
const BLACK = [false, true, false, true, false, true, false, false, true, false, true, false];

interface KeyInfo {
  id: number;
  black: boolean;
  name: string;
  octave: number;
}

/** F3 to G5. */
export const KEYS: KeyInfo[] = Array.from({ length: KEY_COUNT }, (_, n) => {
  const octave = 3 + Math.floor((n + 5) / 12);
  return { id: FIRST_KEY + n, black: BLACK[n % 12]!, name: NOTE_NAMES[n % 12]!, octave };
});

/** The function buttons in two rows of seven, as on a narrow screen. */
const ROW_A: ButtonName[] = ["OCT-", "FX", "SEL", "ENV", "LFO", "EDIT", "GLO"];
const ROW_B: ButtonName[] = ["OCT+", "HOME", "SAVE", "ARP", "SEQ", "PLAY", "REC"];

const LABELS: Partial<Record<ButtonName, string>> = { "OCT-": "OCT−" };

interface Props {
  engine: Engine;
  running: boolean;
  screenLabel: string;
  keyHints: boolean;
  /** Taps latch buttons and keys until tapped again (for button combinations on touch). */
  hold: boolean;
}

/** Ids held down by a pointer or latched by Hold / Shift + click. */
class Holds {
  private pointers = new Uint8Array(LED_COUNT);
  readonly latched = new Set<number>();

  constructor(private readonly engine: Engine, private readonly changed: () => void) {}

  press(id: number): void {
    if (this.pointers[id]!++ === 0 && !this.latched.has(id)) this.engine.key(id, true);
    this.changed();
  }

  release(id: number): void {
    if (this.pointers[id] && --this.pointers[id]! === 0 && !this.latched.has(id)) this.engine.key(id, false);
    this.changed();
  }

  toggleLatch(id: number): void {
    if (this.latched.delete(id)) {
      if (!this.pointers[id]) this.engine.key(id, false);
    } else {
      this.latched.add(id);
      this.engine.key(id, true);
    }
    this.changed();
  }

  releaseLatched(): void {
    for (const id of [...this.latched]) this.toggleLatch(id);
  }

  /** Forget latches after the engine has already let go of its keys. */
  forgetLatched(): void {
    if (!this.latched.size) return;
    this.latched.clear();
    this.changed();
  }

  isDown(id: number): boolean {
    return this.pointers[id]! > 0 || this.latched.has(id);
  }
}

export function Device({ engine, running, screenLabel, keyHints, hold }: Props) {
  const [, setTick] = useState(0);
  const [pot, setPot] = useState(engine.pot);
  const root = useRef<HTMLDivElement>(null);
  const holds = useRef<Holds | null>(null);
  holds.current ??= new Holds(engine, () => setTick((t) => t + 1));
  const h = holds.current;
  const holdRef = useRef(hold);
  holdRef.current = hold;
  // Turning Hold off lets go of what it latched.
  useEffect(() => {
    if (!hold) h.releaseLatched();
  }, [hold, h]);
  useEffect(() => engine.onRelease(() => h.forgetLatched()), [engine, h]);
  /** The pad pressed with Enter or Space, released when that key comes up or focus leaves. */
  const keyPad = useRef<{ id: number; key: string } | null>(null);
  const litCache = useRef(new Float32Array(LED_COUNT));

  // LEDs: written straight to the DOM, about 30 times a second, without re-rendering.
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const lit = litCache.current;
    const nodes: (HTMLElement[] | undefined)[] = [];
    for (const n of el.querySelectorAll<HTMLElement>("[data-led]")) {
      const id = Number(n.dataset.led);
      (nodes[id] ??= []).push(n);
    }
    return engine.onFrame((frame) => {
      for (let id = 0; id < LED_COUNT; id++) {
        const v = frame.leds[id] ?? 0;
        if (Math.abs(v - lit[id]!) < 0.02) continue;
        lit[id] = v;
        for (const n of nodes[id] ?? []) n.style.setProperty("--lit", v.toFixed(2));
      }
    });
  }, [engine]);

  useEffect(() => {
    if (!running) {
      // -1 differs from every LED value, so the next frame writes each LED again.
      litCache.current.fill(-1);
      for (const n of root.current?.querySelectorAll<HTMLElement>("[data-led]") ?? []) n.style.setProperty("--lit", "0");
    }
  }, [running]);

  // The computer keyboard.
  useEffect(() => {
    const held = new Map<string, number>();
    const typing = (t: EventTarget | null) =>
      t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement ||
      (t instanceof HTMLElement && t.isContentEditable);
    const blocked = (e: KeyboardEvent) =>
      e.metaKey || e.ctrlKey || e.altKey || typing(e.target) || document.querySelector("dialog[open]") !== null;
    const down = (e: KeyboardEvent) => {
      if (blocked(e)) return;
      if (e.key === "Escape") {
        h.releaseLatched();
        return;
      }
      // Arrow keys on a focused knob turn that knob instead.
      const enc = ENCODER_KEYS[e.key];
      if (enc && !(e.target instanceof HTMLElement && e.target.closest(".knob"))) {
        e.preventDefault();
        engine.turn(enc[0], enc[1]);
        return;
      }
      const id = keyToId(e.key, e.shiftKey);
      if (id < 0) return;
      // Space on a focused button presses that button; leave it to the browser.
      if (e.key === " " && e.target instanceof HTMLButtonElement) return;
      e.preventDefault();
      if (e.repeat || held.has(e.code)) return;
      held.set(e.code, id);
      h.press(id);
    };
    const up = (e: KeyboardEvent) => {
      const id = held.get(e.code);
      if (id === undefined) return;
      held.delete(e.code);
      h.release(id);
    };
    const releaseAll = () => {
      for (const id of held.values()) h.release(id);
      held.clear();
    };
    addEventListener("keydown", down);
    addEventListener("keyup", up);
    addEventListener("blur", releaseAll);
    return () => {
      removeEventListener("keydown", down);
      removeEventListener("keyup", up);
      removeEventListener("blur", releaseAll);
      releaseAll();
    };
  }, [engine, h]);

  const pressProps = (id: number) => ({
    onPointerDown: (e: TargetedPointerEvent<HTMLElement>) => {
      e.preventDefault();
      if (holdRef.current || e.shiftKey) {
        h.toggleLatch(id);
        return;
      }
      const target = e.currentTarget;
      const pointerId = e.pointerId;
      target.setPointerCapture(pointerId);
      h.press(id);
      // Each finger on the pad has its own listener: end only this one's press.
      const end = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return;
        h.release(id);
        target.removeEventListener("pointerup", end);
        target.removeEventListener("pointercancel", end);
      };
      target.addEventListener("pointerup", end);
      target.addEventListener("pointercancel", end);
    },
    // A keyboard press (Enter / Space) on the focused button.
    onKeyDown: (e: TargetedKeyboardEvent<HTMLElement>) => {
      if ((e.key === "Enter" || e.key === " ") && !e.repeat) {
        e.preventDefault();
        e.stopPropagation();
        if (holdRef.current) h.toggleLatch(id);
        else if (!keyPad.current) {
          keyPad.current = { id, key: e.key };
          h.press(id);
        }
      }
    },
    onKeyUp: (e: TargetedKeyboardEvent<HTMLElement>) => {
      if (keyPad.current?.id === id && keyPad.current.key === e.key) {
        e.stopPropagation();
        keyPad.current = null;
        h.release(id);
      }
    },
    // Focus moved away (Tab, or the window lost focus) before the key came up.
    onBlur: () => {
      if (keyPad.current?.id === id) {
        keyPad.current = null;
        h.release(id);
      }
    },
  });

  const button = (name: ButtonName) => {
    const id = BUTTONS.indexOf(name);
    return (
      <button
        key={name}
        type="button"
        class={`pad${h.isDown(id) ? " down" : ""}${h.latched.has(id) ? " latched" : ""}`}
        data-led={id}
        aria-pressed={h.isDown(id)}
        {...pressProps(id)}
      >
        <span class="pad-led" aria-hidden="true" />
        <span class="pad-label">{LABELS[name] ?? name}</span>
      </button>
    );
  };

  return (
    <div class="device" ref={root}>
      <div class="d-screen">
        <Lcd engine={engine} running={running} label={screenLabel} />
      </div>
      <div class="d-left">
        <Pot label="MASTER" value={pot} max={POT_MAX} onChange={(v) => { setPot(v); engine.setPot(v); }} />
        <Encoder label="SELECT" size="large" onTurn={(c) => engine.turn(0, c)} />
        <Encoder label="PRESETS" onTurn={(c) => engine.turn(6, c)} />
        <Encoder label="ALGORITHM" onTurn={(c) => engine.turn(1, c)} />
      </div>
      <div class="d-right">
        <div class="knobs">
          {[1, 2, 3, 4].map((k) => (
            <Encoder key={k} label={`KNOB${k}`} onTurn={(c) => engine.turn(1 + k, c)} />
          ))}
        </div>
        <div class="pads">
          <div class="pad-row">{ROW_A.map(button)}</div>
          <div class="pad-row">{ROW_B.map(button)}</div>
        </div>
      </div>
      <Keyboard holds={h} keyHints={keyHints} latch={hold} />
    </div>
  );
}

interface KeyboardProps {
  holds: Holds;
  keyHints: boolean;
  latch: boolean;
}

/** The 27 keys: one row when there is room, else two (the upper octave above). */
function Keyboard({ holds, keyHints, latch }: KeyboardProps) {
  const pointers = useRef(new Map<number, number>());
  const keyAt = (x: number, y: number): number => {
    const el = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-key]");
    return el ? Number(el.dataset.key) : -1;
  };

  const onDown = (e: TargetedPointerEvent<HTMLDivElement>) => {
    const id = keyAt(e.clientX, e.clientY);
    if (id < 0) return;
    e.preventDefault();
    if (latch || e.shiftKey) {
      holds.toggleLatch(id);
      return;
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, id);
    holds.press(id);
  };
  const onMove = (e: TargetedPointerEvent<HTMLDivElement>) => {
    const held = pointers.current.get(e.pointerId);
    if (held === undefined) return;
    const id = keyAt(e.clientX, e.clientY);
    if (id >= 0 && id !== held) {
      // A glide across the keys.
      holds.release(held);
      pointers.current.set(e.pointerId, id);
      holds.press(id);
    }
  };
  const onUp = (e: TargetedPointerEvent<HTMLDivElement>) => {
    const held = pointers.current.get(e.pointerId);
    if (held === undefined) return;
    pointers.current.delete(e.pointerId);
    holds.release(held);
  };

  const row = (keys: KeyInfo[]) => {
    const whites = keys.filter((k) => !k.black);
    // A black key at the row's start sits half off its left edge.
    const lead = keys[0]?.black ? 0.5 : 0;
    const width = 100 / (whites.length + lead);
    let white = 0;
    return (
      <div class="key-row">
        {keys.map((k) => {
          const hint = keyHints ? hintFor(k.id) : null;
          const left = k.black ? (white + lead) * width - width * 0.32 : (white++ + lead) * width;
          const label = `${k.name}${k.octave}`;
          return (
            <div
              key={k.id}
              class={`key ${k.black ? "black" : "white"}${holds.isDown(k.id) ? " down" : ""}`}
              data-key={k.id}
              data-led={k.id}
              role="button"
              aria-label={label}
              aria-pressed={holds.isDown(k.id)}
              style={{ left: `${left}%`, width: `${k.black ? width * 0.64 : width}%` }}
            >
              {k.name === "C" && <span class="key-name">{label}</span>}
              {hint && <span class="key-hint" aria-hidden="true">{hint}</span>}
            </div>
          );
        })}
      </div>
    );
  };

  // F3–F4 below, F♯4–G5 above.
  const split = KEYS.findIndex((k) => k.name === "F♯" && k.octave === 4);
  return (
    <div
      class="keyboard"
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div class="keys-one">{row(KEYS)}</div>
      <div class="keys-two">
        {row(KEYS.slice(split))}
        {row(KEYS.slice(0, split))}
      </div>
    </div>
  );
}
