import { useRef, useState, type CSSProperties, type PointerEvent } from 'react';

/** How strongly a notch holds the handle: 1 not at all. */
const PULL = 1.7;
/** Half the width a press may miss the handle by and still take hold of it. */
const REACH = 16;
/** How far a finger goes sideways before it moves the slider, in px. */
const SLOP = 4;
/** After a press on the track the handle glides over, then keeps up. */
const CATCH_UP_MS = 110;

interface Press {
  pointer: number;
  x: number;
  /** Where on the handle it was taken hold of, in px from its middle. */
  grip: number;
  /** When the handle was called over; null while a finger may yet scroll. */
  called: number | null;
  value: number;
}

const at = (position: number) => ({ '--at': position }) as CSSProperties;

/**
 * A slider whose handle stays under the pointer. The browser's own moves in
 * whole steps, so with four sizes to choose from it sits still, then leaps a
 * third of the way. Here the value steps and the handle does not: it lingers
 * by each notch, and settles onto the nearest when let go.
 *
 * A native range underneath keeps the keyboard and screen readers working.
 */
export default function ModelSlider({
  label,
  min,
  max,
  step,
  notched,
  value,
  valueText,
  unset,
  disabled,
  onChange
}: {
  label: string;
  min: number;
  max: number;
  step: number;
  /** Marks and numbers every step. */
  notched: boolean;
  value: number;
  valueText: string;
  /** Nothing valid is chosen; `value` is only where the handle waits. */
  unset: boolean;
  disabled: boolean;
  onChange: (value: number) => void;
}) {
  const rail = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const press = useRef<Press | null>(null);
  /** The handle's place while held, from 0 to 1. */
  const [held, setHeld] = useState<number | null>(null);
  const [keepingUp, setKeepingUp] = useState(false);
  const [keyboard, setKeyboard] = useState(true);
  const span = max - min;
  const position = held ?? (value - min) / span;

  function moveTo(hold: Press, x: number) {
    const { left, width } = rail.current!.getBoundingClientRect();
    if (!width) return;
    const raw = Math.min(1, Math.max(0, (x - hold.grip - left) / width));
    const steps = (raw * span) / step;
    const nearest = Math.round(steps);
    if (notched) {
      const off = steps - nearest;
      const pulled = (Math.sign(off) * Math.abs(off * 2) ** PULL) / 2;
      setHeld(((nearest + pulled) * step) / span);
    } else setHeld(raw);
    // 0.1 steps add up to 10.100000000000001.
    const next = Number(Math.min(max, min + nearest * step).toFixed(2));
    if (next === hold.value) return;
    hold.value = next;
    onChange(next);
  }

  /** Takes hold of the handle, or calls it over from elsewhere. */
  function take(hold: Press, x: number, now: number) {
    const { left, width } = rail.current!.getBoundingClientRect();
    const handle = left + position * width;
    const onHandle = Math.abs(hold.x - handle) <= REACH;
    hold.grip = onHandle ? x - handle : 0;
    hold.called = onHandle ? -Infinity : now;
    setKeepingUp(onHandle);
    if (onHandle && !unset) setHeld(position);
    else moveTo(hold, x);
  }

  function down(e: PointerEvent) {
    if (disabled || press.current || e.button !== 0) return;
    const hold: Press = {
      pointer: e.pointerId,
      x: e.clientX,
      grip: 0,
      called: null,
      value: unset ? NaN : value
    };
    press.current = hold;
    e.currentTarget.setPointerCapture(e.pointerId);
    input.current?.focus({ preventScroll: true });
    setKeyboard(false);
    // A finger may be about to scroll the page past this slider.
    if (e.pointerType !== 'touch') take(hold, e.clientX, e.timeStamp);
  }

  function move(e: PointerEvent) {
    const hold = press.current;
    if (hold?.pointer !== e.pointerId) return;
    if (hold.called === null) {
      if (Math.abs(e.clientX - hold.x) < SLOP) return;
      take(hold, e.clientX, e.timeStamp);
      return;
    }
    setKeepingUp(e.timeStamp - hold.called > CATCH_UP_MS);
    moveTo(hold, e.clientX);
  }

  function release(e: PointerEvent, chosen: boolean) {
    const hold = press.current;
    if (hold?.pointer !== e.pointerId) return;
    // A tap: the finger never moved the slider, nor scrolled.
    if (chosen && hold.called === null) take(hold, e.clientX, e.timeStamp);
    press.current = null;
    setHeld(null);
    setKeepingUp(false);
  }

  const marks = notched
    ? Array.from(
        { length: Math.round(span / step) + 1 },
        (_, i) => min + i * step
      )
    : [min, max];
  return (
    <div
      className={
        'model-slider' +
        (held === null ? '' : ' is-held') +
        (keepingUp ? ' is-keeping-up' : '') +
        (keyboard ? ' by-keyboard' : '') +
        (unset ? ' is-unset' : '')
      }
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={(e) => release(e, true)}
      onPointerCancel={(e) => release(e, false)}
      // Keeps the focus on the range below, and numbers from being selected.
      onMouseDown={(e) => e.preventDefault()}
    >
      <input
        ref={input}
        type="range"
        aria-label={label}
        aria-valuetext={valueText}
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onKeyDown={() => setKeyboard(true)}
        onBlur={() => setKeyboard(true)}
        onChange={(e) => onChange(Number(Number(e.target.value).toFixed(2)))}
      />
      <div className="slider-rail" ref={rail} style={at(position)} aria-hidden>
        <div className="slider-track">
          <div className="slider-fill" />
        </div>
        {notched &&
          marks.map((mark) => {
            const place = (mark - min) / span;
            return (
              <i
                key={mark}
                className={
                  !unset && place <= position
                    ? 'slider-notch is-passed'
                    : 'slider-notch'
                }
                style={at(place)}
              />
            );
          })}
        <div className="slider-carriage">
          <div className="slider-handle" />
        </div>
      </div>
      <div className="slider-scale" aria-hidden>
        {marks.map((mark) => (
          <span
            key={mark}
            className={
              notched && !unset && mark === value
                ? 'slider-mark is-current'
                : 'slider-mark'
            }
            style={at((mark - min) / span)}
          >
            {mark}
          </span>
        ))}
      </div>
    </div>
  );
}
