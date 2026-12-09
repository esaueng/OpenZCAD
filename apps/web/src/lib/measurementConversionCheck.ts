/**
 * I03 (#2361): kept Measure rows checked as part of a stored-unit
 * conversion's preflight.
 *
 * Kept measurements live beside the document, so the kernel's reference
 * re-capture never sees them, and a conversion gives every hash-named face
 * and edge (a Boolean result's, say) a new ADR-011 identity. The workbench
 * re-attaches a row after the conversion from the bodies it last saw in the
 * old unit; without those (they are held only while the project stays
 * open) the row came back Unresolved, and the preflight never said so.
 *
 * The preflight already builds the source document and the verified
 * converted one. {@link checkKeptMeasurementsAcrossConversion} re-attaches
 * every kept row between exactly those two builds, by the workbench's own
 * rule (`refreshMeasurements` with the source bodies as the old-unit
 * evidence: a unique match under the conversion's scale, never proximity).
 * The review screen lists each row that resolves before the conversion and
 * would not after it, and applying the conversion keeps each re-attached
 * row ({@link applyKeptMeasurementCheck}; undoing it restores the row as
 * checked), so the result no longer depends on what the workspace happened
 * to have cached.
 */
import type { DerivedBodyRepresentation, UnitSystem } from '@openzcad/shared';
import { refreshMeasurements, type Measurement } from './measurements';

/** One build's bodies, in the unit its document stores. */
export interface MeasurementCheckBuild {
  unit: UnitSystem;
  bodies: readonly DerivedBodyRepresentation[];
  /** The document version the build is of. */
  revision: number;
}

/** A kept row the conversion would leave unresolved. */
export interface LostKeptMeasurement {
  id: string;
  label: string;
}

/** What the preflight found for the open project's kept rows. */
export interface KeptMeasurementConversionCheck {
  /** The project whose rows were checked. */
  projectId: string;
  from: UnitSystem;
  to: UnitSystem;
  /**
   * Each row as it was checked, and the same row re-measured on the
   * converted build, in `to`: re-attached when its status is `current`.
   */
  rows: { before: Measurement; after: Measurement }[];
  /**
   * Rows that resolve on the source build but not on the converted one.
   * Each keeps its last reading, converted, and shows Unresolved.
   */
  lost: LostKeptMeasurement[];
}

const live = (bodies: readonly DerivedBodyRepresentation[]) =>
  bodies.filter((body) => !body.consumed);

/**
 * Re-attaches `rows` from `source` to `converted`; see the module comment.
 * A row that does not resolve on the source build either (already stale or
 * unresolved) is not the conversion's doing, so it is never listed as lost.
 */
export function checkKeptMeasurementsAcrossConversion(
  projectId: string,
  rows: readonly Measurement[],
  source: MeasurementCheckBuild,
  converted: MeasurementCheckBuild
): KeptMeasurementConversionCheck {
  const sourceBodies = live(source.bodies);
  const before = refreshMeasurements(rows, sourceBodies, source.revision, {
    force: true,
    unit: source.unit
  });
  const after = refreshMeasurements(
    rows,
    live(converted.bodies),
    converted.revision,
    {
      force: true,
      unit: converted.unit,
      previous: [{ unit: source.unit, bodies: sourceBodies }]
    }
  );
  const lost: LostKeptMeasurement[] = [];
  rows.forEach((row, index) => {
    if (
      before[index]?.status === 'current' &&
      after[index]?.status !== 'current'
    )
      lost.push({ id: row.id, label: row.label });
  });
  return {
    projectId,
    from: source.unit,
    to: converted.unit,
    rows: rows.map((row, index) => ({ before: row, after: after[index]! })),
    lost
  };
}

/** A row's content apart from the revisions it was measured or checked at. */
function contentKey(row: Measurement): string {
  const {
    sourceRevision: _sourceRevision,
    checkedRevision: _checkedRevision,
    ...content
  } = row;
  return JSON.stringify(content);
}

/**
 * `current` as the document now stored in `unit`, at `revision`, needs it
 * from the check. In the converted unit, each row the check re-attached and
 * still as it was checked becomes its converted self, measured at
 * `revision`; back in the source unit (the conversion undone), each such
 * converted row that has not changed since becomes the row as it was
 * checked, whose identity names its entity there again. A row changed since
 * either way (renamed, re-picked, deleted) is left to the workbench's
 * refresh. Returns `current` itself when nothing changes.
 */
export function applyKeptMeasurementCheck(
  current: Measurement[],
  check: KeptMeasurementConversionCheck,
  unit: UnitSystem,
  revision: number
): Measurement[] {
  const forward = unit === check.to;
  if (!forward && unit !== check.from) return current;
  const swaps = new Map<string, Measurement>();
  for (const { before, after } of check.rows) {
    if (after.status !== 'current') continue;
    if (forward) {
      const { checkedRevision: _checkedRevision, ...converted } = after;
      swaps.set(`${before.id}\n${contentKey(before)}`, {
        ...converted,
        sourceRevision: revision
      });
    } else swaps.set(`${after.id}\n${contentKey(after)}`, before);
  }
  let changed = false;
  const next = current.map((row) => {
    const swap = swaps.get(`${row.id}\n${contentKey(row)}`);
    if (!swap) return row;
    changed = true;
    return swap;
  });
  return changed ? next : current;
}

/**
 * The outcome's sentence for rows the conversion left unresolved, with a
 * leading space, or '' when there are none (or no check ran).
 */
export function lostKeptMeasurementsSentence(
  check: KeptMeasurementConversionCheck | undefined
): string {
  const lost = check?.lost ?? [];
  if (lost.length === 0) return '';
  const names = lost.map((row) => `“${row.label}”`).join(', ');
  return lost.length === 1
    ? ` The kept measurement ${names} could not be re-attached and shows Unresolved; measure it again.`
    : ` ${lost.length} kept measurements could not be re-attached and show Unresolved (${names}); measure them again.`;
}
