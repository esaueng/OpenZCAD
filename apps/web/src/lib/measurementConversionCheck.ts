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
 * row ({@link applyKeptMeasurementCheck}) on the refreshes against the
 * converted bodies (and back, on the source unit's), so the result no
 * longer depends on what the workspace happened to have cached.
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

/**
 * What names a row's measured entities: its id, kind and each target's
 * identity with the unit it was captured in. A refresh changes none of it
 * (status, reading, annotation and revisions are all it rewrites, and a
 * rescale to another stored unit keeps each identity's own unit), so a row
 * the workbench re-measured since the check still matches; a re-pick does
 * change it.
 */
function identityKey(row: Measurement): string {
  return JSON.stringify([
    row.id,
    row.kind,
    row.targets.map((target) => {
      const named =
        target.topologyId !== undefined ||
        target.hash !== undefined ||
        target.reference !== undefined;
      return [
        target.bodyId,
        target.kind,
        target.semantic,
        target.topologyId ?? null,
        target.hash ?? null,
        target.reference ?? null,
        named ? (target.identityUnit ?? row.sourceUnit) : null
      ];
    })
  ]);
}

/**
 * Whether `now`, the kept list as it is when the conversion commits, names
 * only what the check read in `checked`: a row added or re-picked since
 * (a newer cloud record, say) would carry an identity the check never saw,
 * so nothing would re-attach it without the old-unit bodies (#2999). A row
 * deleted, renamed or re-measured since still counts as checked.
 */
export function keptMeasurementsChecked(
  checked: readonly Measurement[],
  now: readonly Measurement[]
): boolean {
  const read = new Set(checked.map(identityKey));
  return now.every((row) => read.has(identityKey(row)));
}

/**
 * `installed` carrying what the user set on `row` since the check: its
 * visibility and note, and its title only when they renamed it (a
 * generated title names the reading in the unit it was taken in).
 */
function withUserFields(installed: Measurement, row: Measurement): Measurement {
  const { renamed: _renamed, note: _note, ...rest } = installed;
  return {
    ...rest,
    ...(row.renamed ? { label: row.label, renamed: true } : {}),
    visible: row.visible,
    ...(row.note !== undefined ? { note: row.note } : {})
  };
}

/**
 * Whether every entity `row` names is in `bodies`, once: each target's
 * body, and exactly one face or edge with the identity the row carries.
 */
function namesPresent(
  row: Measurement,
  bodies: readonly DerivedBodyRepresentation[]
): boolean {
  return row.targets.every((target) => {
    const body = bodies.find((candidate) => candidate.bodyId === target.bodyId);
    if (!body) return false;
    if (target.kind === 'body') return true;
    const entries =
      (target.kind === 'face' ? body.topology?.faces : body.topology?.edges) ??
      [];
    // Exactly one: two entities sharing a fingerprint would leave the row
    // ambiguous there, and its original identity is what an undo (or a
    // restored checkpoint) resolves it by.
    if (target.hash !== undefined)
      return entries.filter((entry) => entry.hash === target.hash).length === 1;
    if (target.topologyId !== undefined)
      return (
        entries.filter((entry) => entry.topologyId === target.topologyId)
          .length === 1
      );
    return true;
  });
}

/**
 * `current`, as the workbench refreshes it against `bodies` (stored in
 * `unit`, the document at `revision`), with each row the check re-attached
 * given the identity it has in that unit:
 *
 * - in the converted unit, a row still naming what it named when checked
 *   becomes its converted self;
 * - back in the source unit (an undo, a restored safety checkpoint), a row
 *   naming its converted self becomes the row it was when checked.
 *
 * Either way the row is measured again on `bodies` before it is installed,
 * so its reading and revision are those of the model on screen, not of
 * the build the check ran on (an edit since that kept a face's
 * fingerprint changes the reading, #2999). A row is installed only while
 * `bodies` have every entity it would name, once each; otherwise it keeps
 * the identity it has, for a later refresh to try again (the face edited
 * away and back, #2999). The workbench applies this on every refresh of
 * the project in either unit, so neither direction depends on it still
 * holding the bodies of the other unit. A row re-picked or deleted since
 * is left alone, and what the user set on a row (title, note, visibility)
 * is kept. Returns `current` itself when nothing changes.
 */
export function applyKeptMeasurementCheck(
  current: Measurement[],
  check: KeptMeasurementConversionCheck,
  unit: UnitSystem,
  revision: number,
  bodies: readonly DerivedBodyRepresentation[]
): Measurement[] {
  const forward = unit === check.to;
  if (!forward && unit !== check.from) return current;
  const swaps = new Map<string, Measurement>();
  for (const { before, after } of check.rows) {
    if (after.status !== 'current') continue;
    if (forward) swaps.set(identityKey(before), after);
    else swaps.set(identityKey(after), before);
  }
  if (swaps.size === 0) return current;
  const liveBodies = live(bodies);
  let changed = false;
  const next = current.map((row) => {
    const swap = swaps.get(identityKey(row));
    if (!swap || !namesPresent(swap, liveBodies)) return row;
    const [measured] = refreshMeasurements([swap], liveBodies, revision, {
      force: true,
      unit
    });
    if (measured?.status !== 'current') return row;
    changed = true;
    return withUserFields(measured, row);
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

/**
 * The outcome's sentence for a check whose kept rows never loaded, with a
 * leading space, or ''.
 */
export function uncheckedKeptMeasurementsSentence(unchecked: boolean): string {
  return unchecked
    ? ' Kept measurements could not be read, so they were not checked; any on a Boolean result may show Unresolved.'
    : '';
}
