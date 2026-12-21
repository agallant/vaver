import { useRef, useState } from "preact/hooks";

/** Pixels of drag per encoder click. */
const DRAG_PER_CLICK = 10;
/** Wheel delta per encoder click. */
const WHEEL_PER_CLICK = 40;

interface EncoderProps {
  label: string;
  size?: "large" | "small";
  onTurn: (clicks: number) => void;
}

/** An endless encoder: drag up or right to turn it clockwise, scroll, or use the arrow keys. */
export function Encoder({ label, size = "small", onTurn }: EncoderProps) {
  const [angle, setAngle] = useState(0);
  const [turns, setTurns] = useState(0);
  const drag = useRef<{ id: number; x: number; y: number; acc: number } | null>(null);
  const wheel = useRef(0);

  const turn = (clicks: number) => {
    if (!clicks) return;
    onTurn(clicks);
    setAngle((a) => a + clicks * 15);
    setTurns((t) => t + clicks);
  };

  return (
    <div class={`control encoder ${size}`}>
      <div
        class="knob"
        role="spinbutton"
        tabIndex={0}
        aria-label={`${label} encoder`}
        aria-valuenow={turns}
        aria-valuetext={`${label}: drag, scroll or use the arrow keys`}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, acc: 0 };
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d || d.id !== e.pointerId) return;
          d.acc += e.clientX - d.x + (d.y - e.clientY);
          d.x = e.clientX;
          d.y = e.clientY;
          const clicks = Math.trunc(d.acc / DRAG_PER_CLICK);
          if (clicks) {
            d.acc -= clicks * DRAG_PER_CLICK;
            turn(clicks);
          }
        }}
        onPointerUp={(e) => { if (drag.current?.id === e.pointerId) drag.current = null; }}
        onPointerCancel={(e) => { if (drag.current?.id === e.pointerId) drag.current = null; }}
        onWheel={(e) => {
          e.preventDefault();
          wheel.current -= e.deltaY;
          const clicks = Math.trunc(wheel.current / WHEEL_PER_CLICK);
          if (clicks) {
            wheel.current -= clicks * WHEEL_PER_CLICK;
            turn(clicks);
          }
        }}
        onKeyDown={(e) => {
          const step = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1, PageUp: 5, PageDown: -5 }[e.key];
          if (step) {
            e.preventDefault();
            e.stopPropagation();
            turn(step);
          }
        }}
      >
        <span class="knob-cap" style={{ transform: `rotate(${angle}deg)` }}>
          <span class="knob-mark" />
        </span>
      </div>
      <span class="control-label" aria-hidden="true">{label}</span>
    </div>
  );
}

interface PotProps {
  label: string;
  value: number;
  max: number;
  onChange: (value: number) => void;
}

/** MASTER: a pot with end stops. */
export function Pot({ label, value, max, onChange }: PotProps) {
  const drag = useRef<{ id: number; x: number; y: number; start: number } | null>(null);
  const angle = -135 + (270 * value) / max;
  const set = (v: number) => onChange(Math.max(0, Math.min(max, Math.round(v))));
  return (
    <div class="control encoder large pot">
      <div
        class="knob"
        role="slider"
        tabIndex={0}
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={max}
        aria-valuenow={value}
        aria-valuetext={`${Math.round((value / max) * 100)}%`}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, start: value };
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d || d.id !== e.pointerId) return;
          set(d.start + (e.clientX - d.x + d.y - e.clientY) * 4);
        }}
        onPointerUp={(e) => { if (drag.current?.id === e.pointerId) drag.current = null; }}
        onPointerCancel={(e) => { if (drag.current?.id === e.pointerId) drag.current = null; }}
        onWheel={(e) => {
          e.preventDefault();
          set(value - e.deltaY);
        }}
        onKeyDown={(e) => {
          const step = { ArrowUp: 16, ArrowRight: 16, ArrowDown: -16, ArrowLeft: -16, PageUp: 128, PageDown: -128 }[e.key];
          if (step) {
            e.preventDefault();
            e.stopPropagation();
            set(value + step);
          } else if (e.key === "Home" || e.key === "End") {
            e.preventDefault();
            set(e.key === "Home" ? 0 : max);
          }
        }}
      >
        <svg class="pot-arc" viewBox="0 0 100 100" aria-hidden="true">
          <path class="pot-track" d="M 21.7 78.3 A 40 40 0 1 1 78.3 78.3" />
          <path
            class="pot-fill"
            d="M 21.7 78.3 A 40 40 0 1 1 78.3 78.3"
            pathLength={100}
            style={{ strokeDasharray: `${(value / max) * 100} 100` }}
          />
        </svg>
        <span class="knob-cap" style={{ transform: `rotate(${angle}deg)` }}>
          <span class="knob-mark" />
        </span>
      </div>
      <span class="control-label" aria-hidden="true">{label}</span>
    </div>
  );
}
