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
import { useInCompactShell } from './compact/compactSlots';

/** The view name each principal plane is known by; the id follows it. */
const PLANE_NAMES: Record<PlaneId, string> = {
  XY: 'Top',
  XZ: 'Front',
  YZ: 'Right'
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
  // A datum reference holds no offset of its own, so a typed offset would be
  // dropped without a word: datum buttons wait until it is back to zero.
  const offset = Number(offsetText);
  const offsetBlocksDatums = offsetText.trim() !== '' && offset !== 0;
  const datums = earlierDatumPlanes(document, null).filter(
    (datum) => document.derived.datumFrames?.[datum.featureId]
  );
  return (
    <div className="sketch-plane-prompt" role="status">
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
            <kbd>Esc</kbd>
            <span aria-hidden="true">×</span>
          </button>
        )}
      </div>
      <small className="sketch-plane-hint">
        {touchFirst
          ? 'Tap a plane or flat face, or choose one here.'
          : 'Click a plane or flat face, or choose one here.'}
      </small>
      <div className="sketch-plane-buttons">
        {(['XY', 'XZ', 'YZ'] as const).map((plane) => (
          <button
            key={plane}
            type="button"
            className={`sketch-plane-tile is-${plane.toLowerCase()}`}
            aria-label={PLANE_LABELS[plane]}
            onClick={() => onPickPlane(plane)}
          >
            <span className="sketch-plane-swatch" aria-hidden="true" />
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
              onClick={() =>
                onEnterSketch(
                  { type: 'datum', datumFeatureId: datum.featureId },
                  `Sketching on ${datum.name} · Finish Sketch when done.`
                )
              }
            >
              {datum.name}
            </button>
          ))}
        </div>
      ) : null}
      <label className="sketch-plane-offset">
        <span>Offset</span>
        <input
          type="number"
          step="any"
          value={offsetText}
          aria-label="Sketch plane offset"
          onChange={(event) => onOffsetTextChange(event.target.value)}
        />
        <span className="sketch-plane-offset-units">
          {displayLengthName(documentDisplayUnits(document))}
        </span>
      </label>
    </div>
  );
}
