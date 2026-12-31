import { useRef, type KeyboardEvent } from 'react';
import { X } from 'lucide-react';
import {
  displayLengthName,
  documentDisplayUnits,
  type PlaneId,
  type ProjectDocument,
  type SketchPlaneRef
} from '@openzcad/shared';
import { earlierDatumPlanes } from '../lib/datumPlaneDisplay';
import { PLANE_LABELS } from '../lib/model';
import { isApplePhone } from '../lib/appleTouch';
import { TOUCH_ONLY_QUERY, useMediaQuery } from '../hooks/useMediaQuery';
import { useCardFocus } from '../lib/useCardFocus';
import { readTypedNumber } from '../lib/typedNumber';
import { useInCompactShell } from './compact/compactSlots';
import { NumberInput } from './forms/NumberInput';
import { useTypedRefusal } from './typedRefusal';

/** The view name each principal plane is known by; the id follows it. */
const PLANE_NAMES: Record<PlaneId, string> = {
  XY: 'Top',
  XZ: 'Front',
  YZ: 'Right'
};

/** The face of a cube each plane is, as the view cube shows it. */
const PLANE_FACES: Record<PlaneId, string> = {
  XY: 'M12 3.5 19.5 7.75 12 12 4.5 7.75Z',
  XZ: 'M4.5 7.75 12 12v8.5L4.5 16.25Z',
  YZ: 'M12 12l7.5-4.25v8.5L12 20.5Z'
};

export interface SketchPlanePromptProps {
  document: ProjectDocument;
  offsetText: string;
  /**
   * The exact projection matches this version. Until it does a datum's
   * frame is the previous build's, and a sketch entered on it would be drawn
   * against a plane that is about to move.
   */
  datumsReady: boolean;
  onOffsetTextChange(text: string): void;
  onPickPlane(plane: PlaneId): void;
  /** Enters a sketch on `plane`, saying `status` on the status line. */
  onEnterSketch(plane: SketchPlaneRef, status: string): void;
  onCancel(): void;
}

/**
 * The Sketch tool's plane chooser: a command card like any other. It floated
 * over the viewport's top edge, where the mode toggle and, at 1024 px, the
 * project name drew over its title and its ×. Loaded with the gesture (and
 * prefetched on idle), not with the workspace: the entry chunk has no room.
 *
 * Besides the principal planes it offers every resolved R01 datum plane; a
 * sketch started on one is attached to it by id.
 */
export function SketchPlanePrompt({
  document,
  offsetText,
  datumsReady,
  onOffsetTextChange,
  onPickPlane,
  onEnterSketch,
  onCancel
}: SketchPlanePromptProps) {
  // A phone or a tablet with no pointer is touch first (iPhone audit #5): it
  // taps rather than clicks, has no Esc key to name, and takes a labelled
  // Cancel rather than a ×.
  const touchOnly = useMediaQuery(TOUCH_ONLY_QUERY);
  const touchFirst = useInCompactShell() || isApplePhone() || touchOnly;
  // The first plane has the keyboard, so S, Enter starts a sketch. Canceled,
  // focus goes back to what opened this; a sketch that starts has its own.
  const started = useRef(false);
  const firstPlane = useCardFocus<HTMLButtonElement>({
    onClose: (opener) => (started.current ? null : opener)
  });
  const onTileKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step =
      event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (step === 0) return;
    const tiles = [...event.currentTarget.querySelectorAll('button')];
    const at = tiles.indexOf(event.target as HTMLButtonElement);
    if (at < 0) return;
    // The arrows orbit the view everywhere else.
    event.preventDefault();
    event.stopPropagation();
    tiles[(at + step + tiles.length) % tiles.length]?.focus();
  };
  // A datum reference holds no offset of its own, so a typed offset would be
  // dropped without a word: datum buttons wait until it is back to zero.
  const typedOffset = readTypedNumber(offsetText);
  const offsetBlocksDatums =
    offsetText.trim() !== '' && !(typedOffset.ok && typedOffset.value === 0);
  // One it cannot read starts no sketch: at zero, with nothing said, it was
  // drawn on another plane than the one asked for.
  const refusal = useTypedRefusal();
  const offsetRefused = () => {
    if (offsetText.trim() === '' || typedOffset.ok) return false;
    refusal.refuse(typedOffset.reason);
    return true;
  };
  const datums = earlierDatumPlanes(document, null).filter(
    (datum) => document.derived.datumFrames?.[datum.featureId]
  );
  return (
    <div className="sketch-plane-prompt" role="status" data-card-focus="">
      <div className="sketch-plane-head">
        <strong>Pick a sketch plane</strong>
        {touchFirst ? (
          <button
            type="button"
            className="sketch-plane-dismiss is-labelled"
            aria-label="Cancel sketch"
            onClick={onCancel}
          >
            Cancel
          </button>
        ) : (
          <button
            type="button"
            className="sketch-plane-dismiss"
            aria-label="Cancel sketch"
            title="Cancel sketch (Esc)"
            onClick={onCancel}
          >
            <X size={14} aria-hidden="true" />
          </button>
        )}
      </div>
      {/* With a pointer the step's own words stand over the command bar. */}
      {touchFirst ? (
        <small className="sketch-plane-hint">
          Tap a plane or flat face, or choose one here.
        </small>
      ) : null}
      <div
        className="sketch-plane-buttons"
        role="group"
        aria-label="Planes"
        onKeyDown={onTileKeyDown}
      >
        {(['XY', 'XZ', 'YZ'] as const).map((plane, index) => (
          <button
            key={plane}
            ref={index === 0 ? firstPlane : undefined}
            type="button"
            className={`sketch-plane-tile is-${plane.toLowerCase()}`}
            aria-label={PLANE_LABELS[plane]}
            onClick={() => {
              if (offsetRefused()) return;
              started.current = true;
              onPickPlane(plane);
            }}
          >
            <svg
              className="sketch-plane-swatch"
              viewBox="0 0 24 24"
              aria-hidden="true"
            >
              <path d="M12 3.5 19.5 7.75v8.5L12 20.5l-7.5-4.25v-8.5ZM4.5 7.75 12 12l7.5-4.25M12 12v8.5" />
              <path className="sketch-plane-face" d={PLANE_FACES[plane]} />
            </svg>
            <span className="sketch-plane-name">{PLANE_NAMES[plane]}</span>
            <span className="sketch-plane-id">{plane}</span>
          </button>
        ))}
      </div>
      {datums.length > 0 ? (
        <div className="sketch-plane-datums">
          {datums.map((datum) => (
            <button
              key={datum.featureId}
              type="button"
              className="sketch-plane-datum"
              aria-label={`Sketch on ${datum.name}`}
              disabled={offsetBlocksDatums || !datumsReady}
              title={
                !datumsReady
                  ? `Waiting for exact geometry before sketching on ${datum.name}.`
                  : offsetBlocksDatums
                    ? `Offset is for principal planes only. Set it to 0 to use ${datum.name}.`
                    : `Sketch on the datum plane ${datum.name}`
              }
              onClick={() => {
                started.current = true;
                onEnterSketch(
                  { type: 'datum', datumFeatureId: datum.featureId },
                  `Sketching on ${datum.name}.`
                );
              }}
            >
              {datum.name}
            </button>
          ))}
        </div>
      ) : null}
      <label className="sketch-plane-offset">
        <span>Offset</span>
        <span className="sketch-plane-offset-field">
          <NumberInput
            {...refusal.inputProps}
            value={offsetText}
            aria-label="Sketch plane offset"
            onText={(text) => {
              refusal.refuse(null);
              onOffsetTextChange(text);
            }}
            onBlur={offsetRefused}
          />
          <span className="sketch-plane-offset-units">
            {displayLengthName(documentDisplayUnits(document))}
          </span>
        </span>
      </label>
      {refusal.note}
    </div>
  );
}
